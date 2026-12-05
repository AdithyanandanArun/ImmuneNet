import { readFile } from "node:fs/promises";
import { RegistryError } from "./registry-client.ts";

const css = await readFile(new URL("./style.css", import.meta.url), "utf8");

export type Page = { status: number; html: string; location?: string; cookies?: string[] };
export type Section = "explore" | "fixes" | "repositories" | "jobs" | "patches" | "publish" | "account";

export const escapeHtml = (value: unknown): string => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]!));

export function statusClass(state: unknown): string {
  const normalized = String(state ?? "").trim().toLowerCase();
  if (["published", "verified", "succeeded", "pass", "ready", "enforced", "approved", "done"].includes(normalized)) return "verified";
  if (["review", "needs_review", "unknown", "pending_review", "waiting_approval", "pending", "partial", "inconclusive", "not_enforced", "unconfirmed"].includes(normalized)) return "review";
  if (["confirmed", "revoked", "failed", "fail", "denied"].includes(normalized)) return "danger";
  return "neutral";
}

export function badge(state: unknown, label?: string): string {
  const text = (label ?? String(state ?? "").replaceAll("_", " ")).trim() || "Status unavailable";
  return `<span class="status ${statusClass(state)}">${escapeHtml(text)}</span>`;
}

const navigation: [Section, string, string][] = [
  ["explore", "/", "Explore"],
  ["fixes", "/fixes", "Fix library"],
  ["repositories", "/repositories", "Repositories"],
  ["jobs", "/jobs", "Run console"],
  ["patches", "/patches", "Repair review"],
  ["publish", "/publish", "Publish"],
  ["account", "/account", "API keys"],
];

export function layout(title: string, body: string, section?: Section): string {
  const links = navigation.map(([key, href, label]) =>
    `<a href="${href}"${key === section ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>${escapeHtml(title)} · ImmuneNet</title>
  <style>${css}</style>
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="topbar">
    <a class="brand" href="/" aria-label="ImmuneNet Marketplace home"><span class="brand-mark" aria-hidden="true">I</span><span>ImmuneNet<span class="brand-sub">MARKETPLACE</span></span></a>
    <nav aria-label="Main navigation">${links}</nav>
    <span class="connection"><span class="connection-dot" aria-hidden="true"></span>Public registry</span>
  </header>
  <main id="main" tabindex="-1">${body}</main>
</body>
</html>`;
}

export function notice(heading: string, bodyHtml: string, kind: "error" | "warning" | "info" = "info"): string {
  const role = kind === "error" ? ' role="alert"' : "";
  return `<section class="notice ${kind}"${role}><h1>${escapeHtml(heading)}</h1>${bodyHtml}</section>`;
}

export function notFound(subject: string): Page {
  return {
    status: 404,
    html: layout(`${subject} not found`, notice(`${subject} not found`, `<p>No record matches this link in the registry.</p><a class="button" href="/">Back to Explore</a>`), undefined),
  };
}

export function tokenRequired(subject: string): Page {
  return {
    status: 503,
    html: layout(`${subject} · API token`, `<section class="notice warning" aria-labelledby="token-title"><p class="eyebrow">ORGANIZATION VIEW</p><h1 id="token-title">Organization views need an API token</h1><p>${escapeHtml(subject)} reads organization data from the registry API. Set <code>IMMUNENET_MARKETPLACE_API_TOKEN</code> on the marketplace server to a bearer token with the <code>read</code> scope, then restart the marketplace.</p><p class="muted">Public pages such as Explore and Publish work without a token.</p><a class="button secondary" href="/">Back to Explore</a></section>`),
  };
}

/** Maps a failed registry call to a distinct status and message. Upstream bodies are never shown. */
export function upstreamProblem(error: unknown, subject: string): { status: number; heading: string; message: string } {
  const upstream = error instanceof RegistryError ? error.status : 0;
  switch (upstream) {
    case 404:
      return { status: 404, heading: `${subject} not found`, message: "No record matches this link in the registry." };
    case 410:
      return { status: 410, heading: `${subject} is no longer available`, message: "The registry returned HTTP 410. The record was revoked or removed." };
    case 401:
      return { status: 502, heading: "Registry rejected the marketplace token", message: "The registry answered HTTP 401 to the marketplace API token. Check IMMUNENET_MARKETPLACE_API_TOKEN on the marketplace server." };
    case 403:
      return { status: 502, heading: "Marketplace token lacks read access", message: "The registry answered HTTP 403. The token in IMMUNENET_MARKETPLACE_API_TOKEN needs the read scope." };
    case 422:
      return { status: 422, heading: "Request rejected", message: "The registry rejected a parameter in this request." };
    default:
      return { status: 503, heading: "Registry unavailable", message: "The registry could not answer this request. Try again later." };
  }
}

export function upstreamPage(error: unknown, subject: string, section?: Section): Page {
  const problem = upstreamProblem(error, subject);
  const kind = problem.status === 404 ? "info" : "error";
  return {
    status: problem.status,
    html: layout(problem.heading, notice(problem.heading, `<p>${escapeHtml(problem.message)}</p><a class="button" href="/">Back to Explore</a>`, kind), section),
  };
}
