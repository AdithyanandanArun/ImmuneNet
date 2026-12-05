import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type pg from "pg";
import { authEvent } from "./telemetry.ts";
import { sieProxyEnabled } from "./sie-proxy.ts";
import { communitySeedEnabled, seedCommunityFixesForOrg } from "./community.ts";

export class AuthError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
type Result = { status: number; body: unknown };
const ok = (body: unknown, status = 200): Result => ({ status, body });
const enabled = () => process.env.IMMUNENET_SELF_SERVE_AUTH === "1";
const sessionHash = (token: string) => createHash("sha256").update(token).digest();
const slugPattern = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/;
const scopesAllowed = ["read", "fixes:read", "fixes:write", "inference:use", "jobs:write", "registry:write", "registry:approve"];
const defaultScopes = ["read", "fixes:read", "fixes:write", "inference:use", "jobs:write", "registry:write"];
function bad(message: string): never { throw new AuthError(422, "INVALID_INPUT", message); }
function bodyObject(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) bad("Expected a JSON object");
  return value as Record<string, unknown>;
}
async function readBody(req: IncomingMessage) {
  const parts: Buffer[] = []; let size = 0;
  for await (const part of req) { const b = Buffer.from(part); size += b.length; if (size > 1024 * 1024) throw new AuthError(413, "PAYLOAD_TOO_LARGE", "Request body exceeds 1 MiB"); parts.push(b); }
  try { return bodyObject(JSON.parse(Buffer.concat(parts).toString("utf8"))); } catch (e) { if (e instanceof AuthError) throw e; throw new AuthError(400, "INVALID_JSON", "Request body must be valid JSON"); }
}
function validateEmail(value: unknown) { if (typeof value !== "string") bad("Email is required"); const email = value.trim().toLowerCase(); if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad("Email is invalid"); return email; }
function validateSlug(value: unknown) { if (typeof value !== "string" || !slugPattern.test(value)) bad("Organization slug is invalid"); return value; }
function sessionToken() { return `imns_${randomBytes(24).toString("base64url")}`; }
async function createSession(client: pg.Pool | pg.PoolClient, userId: string, orgId: string | null) {
  const token = sessionToken(), expiresAt = new Date(Date.now() + 30 * 86400_000);
  await client.query("INSERT INTO immunenet.user_sessions(token_hash,user_id,active_org_id,expires_at) VALUES($1,$2,$3,$4)", [sessionHash(token), userId, orgId, expiresAt]);
  return { token, expiresAt };
}
async function organizations(client: pg.Pool | pg.PoolClient, userId: string) {
  return (await client.query(`SELECT o.id,o.slug,m.role FROM immunenet.memberships m JOIN immunenet.organizations o ON o.id=m.org_id WHERE m.user_id=$1 ORDER BY o.slug`, [userId])).rows as { id: string; slug: string; role: string }[];
}
async function requireSession(pool: pg.Pool, req: IncomingMessage) {
  const token = req.headers["x-immunenet-session"];
  if (typeof token !== "string" || !token.startsWith("imns_")) throw new AuthError(401, "SESSION_REQUIRED", "A valid session is required");
  const { rows: [session] } = await pool.query(`SELECT s.user_id,s.active_org_id,s.expires_at,coalesce(c.email,i.email) AS email,coalesce(c.display_name,i.login) AS display_name,i.login FROM immunenet.user_sessions s JOIN immunenet.users u ON u.id=s.user_id LEFT JOIN immunenet.user_credentials c ON c.user_id=u.id LEFT JOIN immunenet.user_identities i ON i.user_id=u.id AND i.provider='github' WHERE s.token_hash=$1`, [sessionHash(token)]);
  if (!session || new Date(session.expires_at).getTime() <= Date.now()) throw new AuthError(401, "SESSION_REQUIRED", "A valid session is required");
  return { ...session, organizations: await organizations(pool, session.user_id) as { id: string; slug: string; role: string }[] };
}
async function membership(pool: pg.Pool, userId: string, orgId: string) {
  const { rows: [row] } = await pool.query("SELECT role FROM immunenet.memberships WHERE user_id=$1 AND org_id=$2", [userId, orgId]);
  if (!row) throw new AuthError(403, "ORG_FORBIDDEN", "You are not a member of this organization");
  return row.role as string;
}
function userPayload(s: any) { return { id: s.user_id ?? s.id, email: s.email ?? null, displayName: s.display_name ?? s.displayName ?? s.login ?? "GitHub user", ...(s.githubLogin || s.login ? { githubLogin: s.githubLogin ?? s.login } : {}) }; }

export async function handleAuthRoute(pool: pg.Pool, req: IncomingMessage, pathname: string, searchParams: URLSearchParams): Promise<Result | null> {
  if (pathname === "/api/v1/auth/providers" && req.method === "GET") {
    const self = enabled(); return ok({ enabled: self, password: self, github: self && Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) });
  }
  const paths = ["/api/v1/auth/register", "/api/v1/auth/login", "/api/v1/auth/github/exchange", "/api/v1/auth/logout", "/api/v1/auth/me", "/api/v1/auth/active-org", "/api/v1/orgs", "/api/v1/tokens", "/api/v1/community/import"];
  const revokePath = /^\/api\/v1\/tokens\/([^/]+)(?:\/revoke)?$/.exec(pathname);
  if (!paths.includes(pathname) && !revokePath) return null;
  if (pathname !== "/api/v1/auth/providers" && !enabled()) throw new AuthError(503, "SELF_SERVE_AUTH_DISABLED", "Self-serve authentication is disabled");
  if (pathname === "/api/v1/auth/register" && req.method === "POST") {
    const input = await readBody(req), email = validateEmail(input.email), password = input.password;
    if (typeof password !== "string" || password.length < 8 || password.length > 200) bad("Password must contain 8 to 200 characters");
    const displayName = input.displayName === undefined ? email.split("@")[0]!.slice(0, 120) : input.displayName;
    if (typeof displayName !== "string" || displayName.length < 1 || displayName.length > 120) bad("Display name must contain 1 to 120 characters");
    let slug = input.orgSlug === undefined ? `${email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 38) || "user"}-${randomBytes(3).toString("hex")}` : validateSlug(input.orgSlug);
    const salt = randomBytes(16), hash = scryptSync(password, salt, 64), client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows: [user] } = await client.query("INSERT INTO immunenet.users(subject) VALUES($1) RETURNING id", [`email:${email}`]);
      await client.query("INSERT INTO immunenet.user_credentials(user_id,email,display_name,password_salt,password_hash) VALUES($1,$2,$3,$4,$5)", [user.id, email, displayName, salt, hash]);
      if (input.orgSlug === undefined) {
        for (let i = 0; i < 5; i++) { const exists = await client.query("SELECT 1 FROM immunenet.organizations WHERE slug=$1", [slug]); if (!exists.rowCount) break; slug = `${email.split("@")[0]!.replace(/[^a-z0-9-]/g, "-").slice(0, 35)}-${randomBytes(4).toString("hex")}`; }
      }
      const { rows: [org] } = await client.query("INSERT INTO immunenet.organizations(slug) VALUES($1) RETURNING id,slug", [slug]);
      await client.query("INSERT INTO immunenet.memberships(org_id,user_id,role) VALUES($1,$2,'admin')", [org.id, user.id]);
      const session = await createSession(client, user.id, org.id), orgs = [{ id: org.id, slug: org.slug, role: "admin" }];
      await client.query("COMMIT"); authEvent("register");
      if (communitySeedEnabled()) await seedCommunityFixesForOrg(pool, org.id, user.id).catch(() => undefined);
      return ok({ sessionToken: session.token, expiresAt: session.expiresAt, user: { id: user.id, email, displayName }, activeOrgId: org.id, organizations: orgs }, 201);
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); throw e; } finally { client.release(); }
  }
  if (pathname === "/api/v1/auth/login" && req.method === "POST") {
    const input = await readBody(req), email = validateEmail(input.email);
    const { rows: [cred] } = await pool.query("SELECT user_id,email,display_name,password_salt,password_hash FROM immunenet.user_credentials WHERE email=$1", [email]);
    const candidate = typeof input.password === "string" && input.password.length <= 200 ? scryptSync(input.password, cred?.password_salt ?? Buffer.alloc(16), 64) : Buffer.alloc(64);
    if (!cred || !timingSafeEqual(candidate, cred.password_hash)) { authEvent("login_failure"); throw new AuthError(401, "INVALID_CREDENTIALS", "Email or password is incorrect"); }
    const orgs = await organizations(pool, cred.user_id), orgId = orgs[0]?.id ?? null, session = await createSession(pool, cred.user_id, orgId);
    authEvent("login"); return ok({ sessionToken: session.token, expiresAt: session.expiresAt, user: { id: cred.user_id, email: cred.email, displayName: cred.display_name }, activeOrgId: orgId, organizations: orgs });
  }
  if (pathname === "/api/v1/auth/github/exchange" && req.method === "POST") {
    if (!process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET) throw new AuthError(503, "GITHUB_OAUTH_DISABLED", "GitHub OAuth is not configured");
    const input = await readBody(req); if (typeof input.code !== "string" || !input.code) bad("OAuth code is required");
    const oauthBase = (process.env.IMMUNENET_GITHUB_OAUTH_BASE_URL || "https://github.com").replace(/\/$/, ""), apiBase = (process.env.IMMUNENET_GITHUB_API_BASE_URL || "https://api.github.com").replace(/\/$/, "");
    const tokenResponse = await fetch(`${oauthBase}/login/oauth/access_token`, { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ client_id: process.env.GITHUB_CLIENT_ID, client_secret: process.env.GITHUB_CLIENT_SECRET, code: input.code, ...(typeof input.redirectUri === "string" ? { redirect_uri: input.redirectUri } : {}) }) });
    const token = await tokenResponse.json() as any; if (!token.access_token) throw new AuthError(401, "GITHUB_OAUTH_FAILED", "GitHub authorization failed");
    const profileResponse = await fetch(`${apiBase}/user`, { headers: { authorization: `Bearer ${token.access_token}`, "user-agent": "ImmuneNet", accept: "application/json" } });
    if (!profileResponse.ok) throw new AuthError(401, "GITHUB_OAUTH_FAILED", "GitHub profile could not be loaded");
    const profile = await profileResponse.json() as any; if (!profile.id || typeof profile.login !== "string") bad("GitHub profile is invalid");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const subject = `github:${profile.id}`;
      let { rows: [user] } = await client.query("INSERT INTO immunenet.users(subject) VALUES($1) ON CONFLICT(subject) DO NOTHING RETURNING id", [subject]);
      if (!user) ({ rows: [user] } = await client.query("SELECT id FROM immunenet.users WHERE subject=$1", [subject]));
      await client.query("INSERT INTO immunenet.user_identities(provider,provider_user_id,user_id,login,email) VALUES('github',$1,$2,$3,$4) ON CONFLICT(provider,provider_user_id) DO UPDATE SET login=EXCLUDED.login,email=EXCLUDED.email", [String(profile.id), user.id, profile.login, profile.email ?? null]);
      let orgs = await organizations(client, user.id);
      const createdOrg = !orgs.length;
      if (createdOrg) { const slug = `${profile.login.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 35) || "github"}-${randomBytes(3).toString("hex")}`; const { rows: [org] } = await client.query("INSERT INTO immunenet.organizations(slug) VALUES($1) RETURNING id,slug", [slug]); await client.query("INSERT INTO immunenet.memberships(org_id,user_id,role) VALUES($1,$2,'admin')", [org.id, user.id]); orgs = [{ id: org.id, slug: org.slug, role: "admin" }]; }
      const session = await createSession(client, user.id, orgs[0]?.id ?? null); await client.query("COMMIT"); authEvent("github_login");
      if (createdOrg && communitySeedEnabled()) await seedCommunityFixesForOrg(pool, orgs[0]!.id, user.id).catch(() => undefined);
      return ok({ sessionToken: session.token, expiresAt: session.expiresAt, user: { id: user.id, email: profile.email ?? null, displayName: profile.name || profile.login, githubLogin: profile.login }, activeOrgId: orgs[0]?.id ?? null, organizations: orgs });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); throw e; } finally { client.release(); }
  }
  if (pathname === "/api/v1/auth/logout" && req.method === "POST") {
    const token = req.headers["x-immunenet-session"]; if (typeof token === "string") await pool.query("DELETE FROM immunenet.user_sessions WHERE token_hash=$1", [sessionHash(token)]); authEvent("logout"); return ok({ ok: true });
  }
  if (pathname === "/api/v1/auth/me" && req.method === "GET") { const s = await requireSession(pool, req); return ok({ user: userPayload({ ...s, user_id: s.user_id }), activeOrgId: s.active_org_id, organizations: s.organizations, sieProxyEnabled: sieProxyEnabled() }); }
  if (pathname === "/api/v1/orgs" && req.method === "POST") {
    const s = await requireSession(pool, req), input = await readBody(req), slug = validateSlug(input.slug), client = await pool.connect();
    try { await client.query("BEGIN"); const { rows: [org] } = await client.query("INSERT INTO immunenet.organizations(slug) VALUES($1) RETURNING id,slug", [slug]); await client.query("INSERT INTO immunenet.memberships(org_id,user_id,role) VALUES($1,$2,'admin')", [org.id, s.user_id]); await client.query("UPDATE immunenet.user_sessions SET active_org_id=$1 WHERE token_hash=$2", [org.id, sessionHash(String(req.headers["x-immunenet-session"]))]); await client.query("COMMIT"); if (communitySeedEnabled()) await seedCommunityFixesForOrg(pool, org.id, s.user_id).catch(() => undefined); return ok({ org: { id: org.id, slug: org.slug, role: "admin" }, activeOrgId: org.id }, 201); } catch (e) { await client.query("ROLLBACK").catch(() => undefined); throw e; } finally { client.release(); }
  }
  if (pathname === "/api/v1/community/import" && req.method === "POST") {
    const s = await requireSession(pool, req);
    if (!s.active_org_id) bad("No active organization");
    return ok(await seedCommunityFixesForOrg(pool, s.active_org_id, s.user_id));
  }
  if (pathname === "/api/v1/auth/active-org" && req.method === "POST") { const s = await requireSession(pool, req), input = await readBody(req); if (typeof input.orgId !== "string") bad("orgId is required"); await membership(pool, s.user_id, input.orgId); await pool.query("UPDATE immunenet.user_sessions SET active_org_id=$1 WHERE token_hash=$2", [input.orgId, sessionHash(String(req.headers["x-immunenet-session"]))]); return ok({ activeOrgId: input.orgId }); }
  if (pathname === "/api/v1/tokens" && req.method === "GET") {
    const s = await requireSession(pool, req), orgId = searchParams.get("orgId") || s.active_org_id; if (!orgId) bad("No active organization"); await membership(pool, s.user_id, orgId);
    const { rows } = await pool.query(`SELECT id,label,token_prefix AS "tokenPrefix",scopes,created_at AS "createdAt",last_used_at AS "lastUsedAt",revoked_at AS "revokedAt" FROM immunenet.api_tokens WHERE org_id=$1 ORDER BY created_at DESC`, [orgId]); return ok({ orgId, items: rows });
  }
  if (pathname === "/api/v1/tokens" && req.method === "POST") {
    const s = await requireSession(pool, req), input = await readBody(req), label = input.label; if (typeof label !== "string" || label.length < 1 || label.length > 120) bad("Label must contain 1 to 120 characters");
    const orgId = typeof input.orgId === "string" ? input.orgId : s.active_org_id; if (!orgId) bad("No active organization"); await membership(pool, s.user_id, orgId);
    const scopes = input.scopes === undefined ? defaultScopes : input.scopes; if (!Array.isArray(scopes) || !scopes.length || scopes.some((scope) => typeof scope !== "string" || !scopesAllowed.includes(scope))) bad("Token scopes are invalid");
    const raw = `imn_${randomBytes(24).toString("base64url")}`, prefix = raw.slice(0, 12);
    const { rows: [item] } = await pool.query(`INSERT INTO immunenet.api_tokens(token_hash,user_id,org_id,scopes,label,token_prefix) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,label,token_prefix AS "tokenPrefix",scopes,created_at AS "createdAt",last_used_at AS "lastUsedAt",revoked_at AS "revokedAt"`, [sessionHash(raw), s.user_id, orgId, scopes, label, prefix]); return ok({ token: raw, item }, 201);
  }
  if (revokePath && (req.method === "POST" || req.method === "DELETE")) {
    const s = await requireSession(pool, req), id = revokePath[1]!; const { rows: [token] } = await pool.query("SELECT id,user_id,org_id FROM immunenet.api_tokens WHERE id=$1", [id]); if (!token) throw new AuthError(404, "NOT_FOUND", "API token was not found");
    const role = await membership(pool, s.user_id, token.org_id).catch((e) => { if (e instanceof AuthError) return null; throw e; }); if (token.user_id !== s.user_id && role !== "admin") throw new AuthError(403, "TOKEN_FORBIDDEN", "You cannot revoke this token");
    const { rows: [revoked] } = await pool.query("UPDATE immunenet.api_tokens SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1 RETURNING id,revoked_at AS \"revokedAt\"", [id]); return ok(revoked);
  }
  if (paths.includes(pathname)) throw new AuthError(405, "METHOD_NOT_ALLOWED", "Method not allowed");
  return null;
}
