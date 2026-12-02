import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

type Vaccine = {
  id: string;
  version: string;
  digest: string;
  title: string;
  failureFamily: string;
  contract: string;
  level: number;
  state: string;
};
type Evidence = { kind: string; digest: string; sourceUri: string | null };
type VaccineDetail = Vaccine & {
  manifest: Record<string, unknown>;
  evidence: Evidence[];
};

const apiBase = process.env.IMMUNENET_API_URL ?? "http://127.0.0.1:4100";
const port = Number(process.env.IMMUNENET_MARKETPLACE_PORT ?? 4200);
const css = await readFile(new URL("./style.css", import.meta.url), "utf8");
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("Invalid marketplace port");

class ApiResponseError extends Error {
  status: number;

  constructor(status: number) {
    super("Registry request failed");
    this.status = status;
  }
}

const escapeHtml = (value: unknown): string => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]!));

function statusClass(state: unknown): string {
  const normalized = String(state ?? "").toLowerCase();
  if (normalized === "published" || normalized === "verified") return "verified";
  if (["review", "needs_review", "unknown"].includes(normalized)) return "review";
  if (["confirmed", "revoked"].includes(normalized)) return "danger";
  return "neutral";
}

function badge(state: unknown): string {
  const label = String(state || "Status unavailable").replaceAll("_", " ");
  return `<span class="status ${statusClass(state)}">${escapeHtml(label)}</span>`;
}

function layout(title: string, body: string): string {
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
    <nav aria-label="Main navigation"><a href="/" aria-current="page">Explore</a></nav>
    <span class="connection"><span class="connection-dot" aria-hidden="true"></span>Public registry</span>
  </header>
  <main id="main" tabindex="-1">${body}</main>
</body>
</html>`;
}

function apiUrl(path: string): URL {
  const base = new URL(apiBase);
  if (base.protocol !== "http:" && base.protocol !== "https:") throw new Error("Marketplace API URL must use HTTP or HTTPS.");
  return new URL(path, base);
}

async function getJson<T>(path: string): Promise<{ status: number; data: T }> {
  const response = await fetch(apiUrl(path), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!response.ok && response.status !== 410) {
    await response.body?.cancel();
    throw new ApiResponseError(response.status);
  }
  let data: T;
  try {
    data = await response.json() as T;
  } catch {
    throw new Error(`Marketplace API returned HTTP ${response.status} without valid JSON.`);
  }
  return { status: response.status, data };
}

function errorPage(message: string): string {
  return layout("Registry unavailable", `<section class="notice error" role="alert"><h1>Registry unavailable</h1><p>${escapeHtml(message)}</p><a class="button" href="/">Try again</a></section>`);
}

function exploreUrl(params: URLSearchParams, cursor?: string | null): string {
  const next = new URLSearchParams(params);
  if (cursor) next.set("cursor", cursor);
  else next.delete("cursor");
  const query = next.toString();
  return query ? `/?${query}` : "/";
}

async function explore(url: URL): Promise<{ status: number; html: string }> {
  const filters = new URLSearchParams();
  for (const key of ["q", "family", "level", "version", "cursor"]) {
    const value = url.searchParams.get(key)?.trim();
    if (value) filters.set(key, value);
  }
  try {
    const { data } = await getJson<{ items: Vaccine[]; nextCursor: string | null }>(`/api/v1/vaccines${filters.size ? `?${filters}` : ""}`);
    const items = Array.isArray(data.items) ? data.items : [];
    const body = `<section class="page-heading"><h1>Regression vaccines</h1><p>Browse portable checks for JavaScript and TypeScript behavior.</p></section>
      <section class="filter-panel" aria-labelledby="filter-title"><h2 id="filter-title">Filter vaccines</h2>
      <form action="/" method="get" role="search">
        <label class="query-label">Capability or failure family<input name="q" value="${escapeHtml(filters.get("q"))}" placeholder="e.g. queued cancellation" autocomplete="off"></label>
        <label>Failure family<select name="family"><option value="">Any family</option>${[
          ["stale_completion", "Stale completion"], ["queued_cancellation", "Queued cancellation"], ["duplicate_execution", "Duplicate execution"],
        ].map(([value, label]) => `<option value="${value}"${filters.get("family") === value ? " selected" : ""}>${label}</option>`).join("")}</select></label>
        <label>Minimum evidence<select name="level"><option value="">All published</option>${[
          ["2", "L2 · Source validated"], ["3", "L3 · Transferred"], ["4", "L4 · Generalized"],
        ].map(([value, label]) => `<option value="${value}"${filters.get("level") === value ? " selected" : ""}>${label}</option>`).join("")}</select></label>
        <label>Version<input name="version" value="${escapeHtml(filters.get("version"))}" placeholder="e.g. 1.2.0"></label>
        <button class="button" type="submit">Apply filters</button>
      </form></section>
      <section class="results" aria-labelledby="results-title"><div class="section-head"><h2 id="results-title">Vaccines</h2>${filters.size ? `<a class="quiet-link" href="/">Clear filters</a>` : ""}</div>
      ${items.length ? `<div class="vaccine-list">${items.map((item) => `<article class="vaccine-card"><div class="card-top"><span class="family">${escapeHtml(item.failureFamily.replaceAll("_", " "))}</span>${badge(item.state)}</div><h3><a href="/vaccines/${encodeURIComponent(item.digest)}">${escapeHtml(item.title)}</a></h3><p class="contract">${escapeHtml(item.contract)}</p><dl class="meta-grid"><div><dt>Version</dt><dd>${escapeHtml(item.version)}</dd></div><div><dt>Qualification</dt><dd>${escapeHtml(item.level)}</dd></div><div><dt>Vaccine ID</dt><dd class="mono">${escapeHtml(item.id)}</dd></div></dl></article>`).join("")}</div>${data.nextCursor ? `<nav class="pagination" aria-label="Vaccine results pages"><a class="button secondary" href="${escapeHtml(exploreUrl(filters, data.nextCursor))}">Next page <span aria-hidden="true">→</span></a></nav>` : ""}` : `<div class="empty-state"><span class="empty-mark" aria-hidden="true">—</span><h3>No vaccines found</h3><p>Try a broader capability, family, level, or version filter.</p></div>`}</section>`;
    return { status: 200, html: layout("Explore vaccines", body) };
  } catch (error) {
    if (error instanceof ApiResponseError && error.status === 422) {
      return { status: 422, html: layout("Invalid filter", '<section class="notice"><h1>Invalid filter</h1><a class="button" href="/">Clear filters</a></section>') };
    }
    return { status: 503, html: errorPage("The registry could not load vaccine results.") };
  }
}

function listSection(title: string, values: unknown): string {
  const list = Array.isArray(values) ? values : [];
  return list.length ? `<section class="detail-panel"><h2>${escapeHtml(title)}</h2><ul class="plain-list">${list.map((value) => `<li>${escapeHtml(value)}</li>`).join("")}</ul></section>` : "";
}

function safeSourceUrl(raw: unknown): string | null {
  try {
    const parsed = new URL(String(raw));
    return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

async function detail(digest: string): Promise<{ status: number; html: string }> {
  try {
    const { data, status } = await getJson<VaccineDetail>(`/api/v1/versions/${encodeURIComponent(digest)}`);
    const state = status === 410 ? "revoked" : data.state;
    const manifest = data.manifest && typeof data.manifest === "object" ? data.manifest : {};
    const provenance = manifest.provenance && typeof manifest.provenance === "object" ? manifest.provenance as Record<string, unknown> : {};
    const oracle = manifest.oracle && typeof manifest.oracle === "object" ? JSON.stringify(manifest.oracle, null, 2) : "No oracle supplied.";
    const sourceUrl = safeSourceUrl(provenance.source_url);
    const evidence = Array.isArray(data.evidence) ? data.evidence : [];
    const controls = Array.isArray(manifest.controls) ? manifest.controls.map((control) => control?.id) : [];
    const body = `<p class="breadcrumb"><a href="/">Explore</a><span aria-hidden="true">/</span><span>Vaccine detail</span></p>
      ${status === 410 ? `<div class="revoked-banner" role="alert"><strong>Revoked version</strong><span>This digest has been revoked and must not be used.</span></div>` : ""}
      <section class="detail-heading"><div><p class="eyebrow">${escapeHtml(data.failureFamily.replaceAll("_", " "))} / ${escapeHtml(data.id)}</p><h1>${escapeHtml(data.title)}</h1><p class="lead">${escapeHtml(data.contract)}</p></div><div class="heading-status">${badge(state)}</div></section>
      <div class="detail-grid"><div class="detail-main">
        <section class="detail-panel"><h2>Version</h2><dl class="meta-grid">
          <div><dt>Release</dt><dd>${escapeHtml(data.version)}</dd></div>
          <div><dt>Qualification</dt><dd>L${escapeHtml(data.level)}</dd></div>
          <div><dt>Failure family</dt><dd>${escapeHtml(data.failureFamily.replaceAll("_", " "))}</dd></div>
        </dl></section>
        ${listSection("Prerequisites", manifest.prerequisites)}
        ${listSection("Exclusions", manifest.exclusions)}
        <section class="detail-panel"><h2>Oracle</h2><pre>${escapeHtml(oracle)}</pre></section>
        ${listSection("Controls", controls)}
        <section class="detail-panel"><p class="eyebrow">LINEAGE</p><h2>Source and revision</h2><dl class="meta-grid"><div><dt>Source revision</dt><dd class="mono break-word">${escapeHtml(provenance.buggy_sha || "Not supplied")}</dd></div><div><dt>Attribution</dt><dd>${escapeHtml(provenance.attribution || "Not supplied")}</dd></div><div><dt>License</dt><dd>${escapeHtml(provenance.license || "Not supplied")}</dd></div></dl>${sourceUrl ? `<a class="quiet-link source-link" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">Open source reference <span aria-hidden="true">↗</span></a>` : `<p class="muted">No safe HTTP or HTTPS source link was supplied.</p>`}${provenance.fixed_sha ? `<p class="revision"><span class="muted">Fixed revision</span><code>${escapeHtml(provenance.fixed_sha)}</code></p>` : ""}${data.manifest && typeof data.manifest.parent_digest === "string" ? `<p class="revision"><span class="muted">Parent digest</span><code>${escapeHtml(data.manifest.parent_digest)}</code></p>` : ""}</section>
      </div><aside class="detail-side"><section class="detail-panel"><p class="eyebrow">EVIDENCE</p><h2>Qualification records</h2>${evidence.length ? `<ul class="evidence-list">${evidence.map((item) => { const uri = safeSourceUrl(item.sourceUri); return `<li><span class="evidence-kind">${escapeHtml(item.kind)}</span><code>${escapeHtml(item.digest)}</code>${uri ? `<a href="${escapeHtml(uri)}" target="_blank" rel="noopener noreferrer">View source <span aria-hidden="true">↗</span></a>` : `<span class="muted">Source unavailable</span>`}</li>`; }).join("")}</ul>` : `<p class="muted">No evidence records supplied for this version.</p>`}</section><section class="detail-panel digest-panel"><p class="eyebrow">PINNED VERSION</p><code>${escapeHtml(data.digest)}</code><p class="muted">Review scope, prerequisites, and source evidence before use.</p></section></aside></div>`;
    return { status, html: layout(`${data.title} · ${data.version}`, body) };
  } catch (error) {
    if (error instanceof ApiResponseError && error.status === 404) {
      return { status: 404, html: layout("Vaccine unavailable", '<section class="notice"><h1>Vaccine unavailable</h1><p>No published version matches this digest.</p><a class="button" href="/">Explore vaccines</a></section>') };
    }
    return { status: 503, html: errorPage("This version's evidence could not be loaded.") };
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  let status = 200;
  let html: string;
  if (request.method !== "GET") {
    status = 405;
    response.setHeader("Allow", "GET");
    html = layout("Method not allowed", `<section class="notice"><h1>Method not allowed</h1><p>This page accepts GET requests.</p></section>`);
  } else if (url.pathname === "/") {
    ({ status, html } = await explore(url));
  } else if (url.pathname.startsWith("/vaccines/")) {
    try {
      const digest = decodeURIComponent(url.pathname.slice("/vaccines/".length));
      if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error("Invalid vaccine digest");
      ({ status, html } = await detail(digest));
    } catch {
      status = 400;
      html = errorPage("The vaccine digest is malformed.");
    }
  } else {
    status = 404;
    html = layout("Not found", `<section class="notice"><p class="eyebrow">404</p><h1>Page not found</h1><p>The requested marketplace page does not exist.</p><a class="button" href="/">Explore vaccines</a></section>`);
  }
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-cache",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  });
  response.end(html);
});

const host = process.env.IMMUNENET_MARKETPLACE_HOST ?? "127.0.0.1";
server.listen(port, host, () => {
  console.log(`ImmuneNet Marketplace listening on http://${host}:${port}`);
});
