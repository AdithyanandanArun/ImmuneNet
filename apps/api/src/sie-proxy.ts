import type { IncomingMessage, ServerResponse } from "node:http";
import { sieEvent } from "./telemetry.ts";

export function sieProxyEnabled() { return process.env.IMMUNENET_SIE_PROXY === "1" || (process.env.IMMUNENET_SIE_PROXY !== "0" && Boolean(process.env.SIE_BASE_URL?.trim() || process.env.SIE_API_KEY?.trim())); }
function config() {
  const enabled = sieProxyEnabled();
  const base = process.env.SIE_BASE_URL?.trim() || (process.env.SIE_API_KEY?.trim() ? "https://api.superlinked.com" : "");
  return { enabled, base: base.replace(/\/$/, ""), key: process.env.SIE_API_KEY?.trim(), embedModel: process.env.SIE_EMBED_MODEL?.trim() || "sentence-transformers/all-MiniLM-L6-v2", rerankModel: process.env.SIE_RERANK_MODEL?.trim() || "cross-encoder/ms-marco-MiniLM-L-6-v2", extractModel: process.env.SIE_EXTRACT_MODEL?.trim() || "urchade/gliner_multi-v2.1" };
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
  await authenticate(request, ["inference:use", "fixes:read"]);
  if (!c.enabled) { response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ code: "SIE_PROXY_DISABLED", message: "SIE proxy is disabled" })); return true; }
  if (!c.base) { response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ code: "SIE_PROXY_UNCONFIGURED", message: "SIE upstream is not configured" })); return true; }
  const operation = match[1]!, model = match[2]!;
  if ((operation === "models" && request.method !== "GET") || (operation !== "models" && request.method !== "POST")) { response.setHeader("allow", operation === "models" ? "GET" : "POST"); response.writeHead(405).end(); return true; }
  try {
    const body = operation === "models" ? undefined : await rawBody(request);
    const headers = new Headers();
    for (const name of ["content-type", "accept"]) { const value = request.headers[name]; if (typeof value === "string") headers.set(name, value); }
    if (c.key) headers.set("authorization", `Bearer ${c.key}`);
    const upstream = await fetch(`${c.base}/v1/${operation}/${model}`, { method: request.method, headers, ...(body ? { body } : {}), signal: AbortSignal.timeout(25_000), redirect: "error" });
    const responseBody = Buffer.from(await upstream.arrayBuffer());
    sieEvent(operation, upstream.status);
    response.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/octet-stream", "cache-control": "no-store" }).end(responseBody);
  } catch (error) {
    if ((error as { status?: number }).status === 413) { response.writeHead(413, { "content-type": "application/json" }).end(JSON.stringify({ code: "PAYLOAD_TOO_LARGE", message: "Request body exceeds 4 MiB" })); return true; }
    sieEvent(operation, 502); response.writeHead(502, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ code: "SIE_UPSTREAM_UNAVAILABLE", message: "Hosted SIE backend could not be reached" }));
  }
  return true;
}
