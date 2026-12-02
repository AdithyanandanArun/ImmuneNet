import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import pg from "pg";
import { RegistryInputError, registryQueries } from "./registry.ts";

const database = process.env.IMMUNENET_DATABASE_URL;
if (!database) throw new Error("Set IMMUNENET_DATABASE_URL to the registry database connection URL");
const port = Number(process.env.IMMUNENET_API_PORT ?? 4100);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("Invalid API port");

const pool = new pg.Pool({ connectionString: database, max: 8, connectionTimeoutMillis: 2500, statement_timeout: 2500 });
pool.on("error", () => console.error("An idle registry database connection failed"));
const registry = registryQueries(pool);

function send(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
  }).end(JSON.stringify(value));
}

const server = createServer(async (request, response) => {
  const correlationId = randomUUID();
  response.setHeader("x-request-id", correlationId);
  const error = (status: number, code: string, message: string, retryable = false) =>
    send(response, status, { code, message, retryable, correlation_id: correlationId, details: {} });
  if (request.method !== "GET") {
    response.setHeader("allow", "GET");
    return error(405, "METHOD_NOT_ALLOWED", "This endpoint accepts GET");
  }
  try {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://localhost");
    if (pathname === "/healthz") {
      if (await registry.ready()) return send(response, 200, { ready: true });
      return error(503, "NOT_READY", "Registry schema is unavailable", true);
    }
    if (pathname === "/api/v1/vaccines") return send(response, 200, await registry.explore(searchParams));
    if (pathname === "/api/v1/changes") return send(response, 200, await registry.changes(searchParams));
    const detail = /^\/api\/v1\/versions\/([^/]+)$/.exec(pathname);
    if (detail?.[1]) {
      const version = await registry.version(decodeURIComponent(detail[1]));
      if (!version) return error(404, "NOT_FOUND", "Vaccine version was not found");
      if (version.state === "revoked") return send(response, 410, version);
      const etag = `"sha256:${createHash("sha256").update(JSON.stringify(version)).digest("hex")}"`;
      response.setHeader("etag", etag);
      if (request.headers["if-none-match"] === etag && version.state === "published") {
        return response.writeHead(304, { "cache-control": "no-cache" }).end();
      }
      return send(response, 200, version);
    }
    return error(404, "NOT_FOUND", "Unknown endpoint");
  } catch (cause) {
    if (cause instanceof RegistryInputError || cause instanceof URIError) {
      return error(422, "INVALID_INPUT", "The registry request contains an invalid parameter");
    }
    console.error(`Registry request failed (${correlationId})`);
    return error(503, "REGISTRY_UNAVAILABLE", "The registry is temporarily unavailable", true);
  }
});

server.requestTimeout = 5000;
server.listen(port, process.env.IMMUNENET_API_HOST ?? "127.0.0.1", () => console.log(`ImmuneNet API listening on port ${port}`));
process.once("SIGTERM", () => {
  server.close(() => void pool.end());
});
