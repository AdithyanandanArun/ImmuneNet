import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { sieEvent, sieLatency } from "./telemetry.ts";

const CACHE_MAX_ENTRIES = 512;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_BODY = 256 * 1024;
type CacheEntry = { body: Buffer; contentType: string; expiresAt: number };
const cache = new Map<string, CacheEntry>();
let coldStartServed = false;

function cacheEnabled() { return process.env.IMMUNENET_SIE_CACHE !== "0"; }
function cacheKey(operation: string, model: string, body: Buffer) {
  return createHash("sha256").update(Buffer.from(`${operation}\0${model}\0`)).update(body).digest("hex");
}
function cacheGet(key: string) {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) { cache.delete(key); return undefined; }
  cache.delete(key); cache.set(key, entry);
  return entry;
}
function cacheSet(key: string, entry: CacheEntry) {
  cache.delete(key); cache.set(key, entry);
  while (cache.size > CACHE_MAX_ENTRIES) { const oldest = cache.keys().next().value; if (oldest === undefined) break; cache.delete(oldest); }
}
function serverTiming(authMs: number, bodyMs: number, upstreamMs: number, totalMs: number, coldStart: boolean) {
  return `auth;dur=${authMs.toFixed(1)}, body;dur=${bodyMs.toFixed(1)}, upstream;dur=${upstreamMs.toFixed(1)}, total;dur=${totalMs.toFixed(1)}, cold;desc="${coldStart ? 1 : 0}"`;
}
export function sieProxyEnabled() { return process.env.IMMUNENET_SIE_PROXY === "1" || (process.env.IMMUNENET_SIE_PROXY !== "0" && Boolean(process.env.SIE_BASE_URL?.trim() || process.env.SIE_API_KEY?.trim())); }
function config() {
  const enabled = sieProxyEnabled();
  const base = process.env.SIE_BASE_URL?.trim() || (process.env.SIE_API_KEY?.trim() ? "https://api.superlinked.com" : "");
  return { enabled, base: base.replace(/\/$/, ""), key: process.env.SIE_API_KEY?.trim(), embedModel: process.env.SIE_EMBED_MODEL?.trim() || "Snowflake/snowflake-arctic-embed-l-v2.0", rerankModel: process.env.SIE_RERANK_MODEL?.trim() || "Qwen/Qwen3-Reranker-0.6B", extractModel: process.env.SIE_EXTRACT_MODEL?.trim() || "urchade/gliner_multi-v2.1" };
}
export async function probeSieProxy(): Promise<"disabled" | "unconfigured" | "ready" | "unavailable"> {
  const c = config(); if (!c.enabled) return "disabled"; if (!c.base) return "unconfigured";
  try { const r = await fetch(c.base + "/healthz", { signal: AbortSignal.timeout(1000), redirect: "error" }); return r.ok ? "ready" : "unavailable"; } catch { return "unavailable"; }
}
async function rawBody(request: IncomingMessage) {
  const parts: Buffer[] = []; let size = 0;
  for await (const chunk of request) { const b = Buffer.from(chunk); size += b.length; if (size > 4 * 1024 * 1024) throw Object.assign(new Error("large"), { status: 413 }); parts.push(b); }
  return Buffer.concat(parts);
}
export async function handleSieProxy(request: IncomingMessage, response: ServerResponse, pathname: string, authenticate: (req: IncomingMessage, scopes: string[]) => Promise<unknown>) {
  const startedAt = performance.now();
  const c = config();
  if (pathname === "/api/v1/sie/config" && request.method === "GET") {
    await authenticate(request, ["inference:use", "fixes:read"]);
    if (!c.enabled) return response.writeHead(503).end(JSON.stringify({ code: "SIE_PROXY_DISABLED", message: "SIE proxy is disabled" }));
    if (!c.base) return response.writeHead(503).end(JSON.stringify({ code: "SIE_PROXY_UNCONFIGURED", message: "SIE upstream is not configured" }));
    response.setHeader("content-type", "application/json; charset=utf-8");
    return response.writeHead(200).end(JSON.stringify({ enabled: true, embedModel: c.embedModel, rerankModel: c.rerankModel, extractModel: c.extractModel }));
  }
  const match = /^\/api\/v1\/sie\/v1\/(models|encode|score|extract)\/(.+)$/.exec(pathname);
  if (!match) return false;
  const coldStart = !coldStartServed;
  coldStartServed = true;
  const authStartedAt = performance.now();
  await authenticate(request, ["inference:use", "fixes:read"]);
  const authMs = performance.now() - authStartedAt;
  if (!c.enabled) { response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ code: "SIE_PROXY_DISABLED", message: "SIE proxy is disabled" })); return true; }
  if (!c.base) { response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ code: "SIE_PROXY_UNCONFIGURED", message: "SIE upstream is not configured" })); return true; }
  const operation = match[1]!, model = match[2]!;
  if ((operation === "models" && request.method !== "GET") || (operation !== "models" && request.method !== "POST")) { response.setHeader("allow", operation === "models" ? "GET" : "POST"); response.writeHead(405).end(); return true; }
  try {
    let body: Buffer | undefined;
    let bodyMs = 0;
    if (operation !== "models") {
      const bodyStartedAt = performance.now();
      body = await rawBody(request);
      bodyMs = performance.now() - bodyStartedAt;
    }
    const cacheable = (operation === "encode" || operation === "score") && request.method === "POST" && Boolean(body);
    let cacheStatus: "HIT" | "MISS" | "BYPASS" = "BYPASS";
    let key: string | undefined;
    if (cacheable && body && cacheEnabled()) {
      key = cacheKey(operation, model, body);
      const cached = cacheGet(key);
      if (cached) {
        const totalMs = performance.now() - startedAt;
        sieLatency(operation, { authMs, upstreamMs: 0, cacheHit: true });
        response.writeHead(200, { "content-type": cached.contentType, "cache-control": "no-store", "server-timing": serverTiming(authMs, bodyMs, 0, totalMs, coldStart), "x-immunenet-sie-cache": "HIT" }).end(cached.body);
        return true;
      }
      cacheStatus = "MISS";
    }
    const headers = new Headers();
    for (const name of ["content-type", "accept"]) { const value = request.headers[name]; if (typeof value === "string") headers.set(name, value); }
    if (c.key) headers.set("authorization", `Bearer ${c.key}`);
    const upstreamStartedAt = performance.now();
    const upstream = await fetch(`${c.base}/v1/${operation}/${model}`, { method: request.method, headers, ...(body ? { body: body as unknown as RequestInit["body"] } : {}), signal: AbortSignal.timeout(25_000), redirect: "error" });
    const responseBody = Buffer.from(await upstream.arrayBuffer());
    const upstreamMs = performance.now() - upstreamStartedAt;
    sieEvent(operation, upstream.status);
    const contentType = upstream.headers.get("content-type") ?? "application/octet-stream";
    if (cacheStatus === "MISS" && key) {
      if (upstream.status === 200 && responseBody.length <= CACHE_MAX_BODY) cacheSet(key, { body: responseBody, contentType, expiresAt: Date.now() + CACHE_TTL_MS });
      else cacheStatus = "BYPASS";
    }
    const totalMs = performance.now() - startedAt;
    sieLatency(operation, { authMs, upstreamMs, cacheHit: false });
    response.writeHead(upstream.status, { "content-type": contentType, "cache-control": "no-store", "server-timing": serverTiming(authMs, bodyMs, upstreamMs, totalMs, coldStart), "x-immunenet-sie-cache": cacheStatus }).end(responseBody);
  } catch (error) {
    if ((error as { status?: number }).status === 413) { response.writeHead(413, { "content-type": "application/json" }).end(JSON.stringify({ code: "PAYLOAD_TOO_LARGE", message: "Request body exceeds 4 MiB" })); return true; }
    sieEvent(operation, 502); response.writeHead(502, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ code: "SIE_UPSTREAM_UNAVAILABLE", message: "Hosted SIE backend could not be reached" }));
  }
  return true;
}
