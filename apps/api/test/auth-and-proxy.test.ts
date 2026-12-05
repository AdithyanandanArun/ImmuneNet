import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { digestJson } from "@immunenet/protocol";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const serverPath = fileURLToPath(new URL("../src/server.ts", import.meta.url));
const image = "pgvector/pgvector@sha256:b513c48566e4777cd3370451400000c78eda6a08131d68f4c31d4a76f27bd8fd";
const hashToken = (token: string) => createHash("sha256").update(token).digest();

test("self-serve auth, token revocation, hosted SIE proxy, migrations and telemetry", { timeout: 240_000 }, async () => {
  const name = `immunenet-auth-test-${randomBytes(5).toString("hex")}`;
  const secret = () => randomBytes(24).toString("hex");
  const passwords = { reader: secret(), writer: secret(), worker: secret(), owner: secret() };
  const children: ChildProcess[] = [];
  let owner: pg.Client | undefined, oauth: ReturnType<typeof createHttpServer> | undefined, sie: ReturnType<typeof createHttpServer> | undefined;
  spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  execFileSync("docker", ["run", "--rm", "-d", "--network", "bridge", "-p", "127.0.0.1::5432", "-e", `POSTGRES_PASSWORD=${passwords.owner}`,
    "-v", `${join(root, "infra/db")}:/migrations:ro`, "-v", `${join(root, "infra/compose/migrate.sh")}:/opt/immunenet-migrate.sh:ro`, "--name", name, image], { stdio: "ignore" });
  try {
    let mappedPort = "";
    for (let attempt = 0; attempt < 120 && !mappedPort; attempt++) {
      try { mappedPort = execFileSync("docker", ["port", name, "5432/tcp"], { encoding: "utf8" }).trim().split(":").at(-1) ?? ""; } catch { await delay(250); }
      if (mappedPort) {
        const logs = execFileSync("docker", ["logs", name], { encoding: "utf8" });
        if (!logs.includes("PostgreSQL init process complete; ready for start up.") || !logs.includes("database system is ready to accept connections")) { mappedPort = ""; await delay(250); }
      }
    }
    assert.ok(mappedPort, "throwaway Postgres became ready");
    const ownerUrl = `postgres://postgres:${passwords.owner}@127.0.0.1:${mappedPort}/postgres`;
    for (let attempt = 0; attempt < 80 && !owner; attempt++) {
      const candidate = new pg.Client({ connectionString: ownerUrl });
      try { await candidate.connect(); await candidate.query("SELECT 1"); owner = candidate; }
      catch { await candidate.end().catch(() => undefined); await delay(100); }
    }
    assert.ok(owner, "Postgres accepts TCP connections");
    const migrationOutput = execFileSync("docker", ["exec", "-e", "PGHOST=/var/run/postgresql", "-e", "PGUSER=postgres", "-e", "PGDATABASE=postgres", "-e", `PGPASSWORD=${passwords.owner}`, "-e", `IMMUNENET_READER_PASSWORD=${passwords.reader}`, "-e", `IMMUNENET_API_WRITER_PASSWORD=${passwords.writer}`, "-e", `IMMUNENET_WORKER_PASSWORD=${passwords.worker}`, name, "sh", "/opt/immunenet-migrate.sh"], { encoding: "utf8" });
    assert.match(migrationOutput, /apply 007_auth_tokens\.sql/);
    for (let i = 0; i < 2; i++) {
      const result = execFileSync(process.execPath, [join(root, "infra/db/migrate.mjs")], { cwd: root, encoding: "utf8", env: { ...process.env, IMMUNENET_DATABASE_URL: ownerUrl } });
      assert.match(result, /migrations applied in this run: 0/);
      assert.match(result, /skip 007_auth_tokens\.sql/);
    }

    let sieAuth = "", sieBody = Buffer.alloc(0), sieType = "";
    sie = createHttpServer((req, res) => {
      const chunks: Buffer[] = []; req.on("data", (c: Buffer) => chunks.push(c)); req.on("end", () => {
        sieAuth = req.headers.authorization ?? ""; sieType = req.headers["content-type"] ?? ""; sieBody = Buffer.concat(chunks);
        if (req.url === "/healthz") { res.writeHead(200).end("ok"); return; }
        if (req.method === "GET") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ model: req.url })); return; }
        res.writeHead(201, { "content-type": "application/msgpack" }).end(Buffer.from([0x81, 0xa1, 0x78, 0x01]));
      });
    });
    await new Promise<void>((resolve) => sie!.listen(0, "127.0.0.1", resolve));
    const siePort = (sie.address() as { port: number }).port;

    oauth = createHttpServer((req, res) => {
      if (req.url === "/login/oauth/access_token") { req.resume(); res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: "mock-access" })); }
      else if (req.url === "/user") { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: 74123, login: "mockuser", name: "Mock User", email: "mock@example.test" })); }
      else { res.writeHead(404).end(); }
    });
    await new Promise<void>((resolve) => oauth!.listen(0, "127.0.0.1", resolve));
    const oauthPort = (oauth.address() as { port: number }).port;

    const { privateKey } = generateKeyPairSync("ed25519");
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const portProbe = createNetServer(); await new Promise<void>((resolve) => portProbe.listen(0, "127.0.0.1", resolve));
    const apiPort = (portProbe.address() as { port: number }).port; await new Promise<void>((resolve) => portProbe.close(() => resolve()));
    const baseEnv = { ...process.env } as Record<string, string>;
    for (const key of ["IMMUNENET_API_WRITES", "IMMUNENET_REGISTRY_SIGNING_KEY_FILE", "IMMUNENET_SELF_SERVE_AUTH", "IMMUNENET_SIE_PROXY", "SIE_BASE_URL", "SIE_API_KEY", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "IMMUNENET_GITHUB_OAUTH_BASE_URL", "IMMUNENET_GITHUB_API_BASE_URL"]) delete baseEnv[key];
    const writerUrl = `postgres://immunenet_api_writer:${passwords.writer}@127.0.0.1:${mappedPort}/postgres`;
    const api = spawn(process.execPath, [serverPath], { cwd: root, env: { ...baseEnv, IMMUNENET_DATABASE_URL: writerUrl, IMMUNENET_API_HOST: "127.0.0.1", IMMUNENET_API_PORT: String(apiPort), IMMUNENET_API_WRITES: "1", IMMUNENET_REGISTRY_SIGNING_KEY_PEM: pem, IMMUNENET_FIX_SYNC: "1", IMMUNENET_SELF_SERVE_AUTH: "1", IMMUNENET_SIE_PROXY: "1", SIE_BASE_URL: `http://127.0.0.1:${siePort}`, SIE_API_KEY: "mock-upstream-key", GITHUB_CLIENT_ID: "mock-id", GITHUB_CLIENT_SECRET: "mock-secret", IMMUNENET_GITHUB_OAUTH_BASE_URL: `http://127.0.0.1:${oauthPort}`, IMMUNENET_GITHUB_API_BASE_URL: `http://127.0.0.1:${oauthPort}`, IMMUNENET_QUIET_LOGS: "1" }, stdio: ["ignore", "ignore", "pipe"] });
    children.push(api); let stderr = ""; api.stderr?.on("data", (c: Buffer) => { stderr += c.toString(); });
    const base = `http://127.0.0.1:${apiPort}`;
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/healthz")).status === 200) break; } catch { /* wait for boot */ } await delay(100); }
    assert.equal((await fetch(base + "/healthz")).status, 200, stderr);
    const call = async (path: string, method = "GET", body?: unknown, session?: string, token?: string) => {
      const r = await fetch(base + path, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(session ? { "x-immunenet-session": session } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await r.text(); return { response: r, status: r.status, body: text ? JSON.parse(text) as any : {} };
    };

    const registered = await call("/api/v1/auth/register", "POST", { email: `Test-${name}@example.test`, password: "password-123", displayName: "Test User" });
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    const session = registered.body.sessionToken as string;
    assert.match(pem, /BEGIN PRIVATE KEY/); // Server boot confirms PEM env loading while write routes are enabled.
    const login = await call("/api/v1/auth/login", "POST", { email: `test-${name}@example.test`, password: "password-123" }); assert.equal(login.status, 200);
    const me = await call("/api/v1/auth/me", "GET", undefined, session); assert.equal(me.status, 200, `${JSON.stringify(me.body)} ${stderr}`);
    const org = await call("/api/v1/orgs", "POST", { slug: `extra-${name}` }, session); assert.equal(org.status, 201);
    assert.equal((await call("/api/v1/auth/active-org", "POST", { orgId: registered.body.activeOrgId }, session)).status, 200);
    const tokenCreate = await call("/api/v1/tokens", "POST", { label: "integration token", scopes: ["read", "fixes:read", "fixes:write", "inference:use"] }, session); assert.equal(tokenCreate.status, 201);
    const apiToken = tokenCreate.body.token as string, tokenId = tokenCreate.body.item.id as string;
    const listed = await call("/api/v1/tokens", "GET", undefined, session); assert.equal(listed.status, 200); assert.ok(!JSON.stringify(listed.body).includes(apiToken));
    const fixBody = { title: "A fix", symptom: "broken", context: "test", rootCause: "bad state", resolution: "repair it", verification: { check: "test", outcome: "passed" } };
    const fix = { eventId: randomUUID(), type: "save", id: digestJson(fixBody), createdAt: new Date().toISOString(), fix: fixBody };
    assert.equal((await call("/api/v1/fixes", "POST", fix, undefined, apiToken)).status, 201);
    const config = await call("/api/v1/sie/config", "GET", undefined, undefined, apiToken); assert.equal(config.status, 200);
    const getModel = await fetch(base + "/api/v1/sie/v1/models/org/model%20name", { headers: { authorization: `Bearer ${apiToken}` } }); assert.equal(getModel.status, 200); assert.equal(sieAuth, "Bearer mock-upstream-key");
    const binary = Buffer.from([0x81, 0xa1, 0x71, 0x01]);
    const encoded = await fetch(base + "/api/v1/sie/v1/encode/model/name", { method: "POST", headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/msgpack", accept: "application/msgpack" }, body: binary });
    assert.equal(encoded.status, 201); assert.equal(sieType, "application/msgpack"); assert.deepEqual(sieBody, binary); assert.equal(sieAuth, "Bearer mock-upstream-key");
    for (const operation of ["score", "extract"]) assert.equal((await fetch(base + `/api/v1/sie/v1/${operation}/model`, { method: "POST", headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" }, body: "{}" })).status, 201);
    assert.equal((await call("/readyz")).status, 200);
    const metrics = await fetch(base + "/metrics"); assert.match(await metrics.text(), /immunenet_http_requests_total/);
    assert.ok((await fetch(base + "/healthz")).headers.get("x-request-id"));
    assert.equal((await call(`/api/v1/tokens/${tokenId}/revoke`, "POST", {}, session)).status, 200);
    assert.equal((await call("/api/v1/fixes", "GET", undefined, undefined, apiToken)).status, 401);

    const github = await call("/api/v1/auth/github/exchange", "POST", { code: "mock-code" }); assert.equal(github.status, 200, `${JSON.stringify(github.body)} ${stderr}`);
    assert.equal(github.body.user.githubLogin, "mockuser");
  } finally {
    for (const child of children) child.kill();
    await new Promise<void>((resolve) => oauth ? oauth.close(() => resolve()) : resolve());
    await new Promise<void>((resolve) => sie ? sie.close(() => resolve()) : resolve());
    await owner?.end().catch(() => undefined);
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  }
});
