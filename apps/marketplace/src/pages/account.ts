import { escapeHtml, layout, notice } from "../html.ts";

// Self-serve account pages. Every function here returns a complete HTML document. The server chooses the status code,
// cookies, and redirects. Raw session tokens never reach these functions, and a newly minted API key is passed in once.

export type Organization = { id: string; slug: string; role: string };
export type Me = {
  user: { id: string; email: string; displayName?: string | null; githubLogin?: string | null };
  activeOrgId: string | null;
  organizations: Organization[];
  sieProxyEnabled: boolean;
};
export type ApiKey = {
  id: string;
  label: string;
  tokenPrefix: string;
  scopes: string[] | string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

type AuthFrame = { csrfToken: string; error?: string; githubEnabled: boolean; authEnabled: boolean };

const SELF_SERVE_HINT = "Email sign-in is turned off on this API instance. Ask the operator to set IMMUNENET_SELF_SERVE_AUTH=1 on the API server and restart it.";
const quickstartPlaceholder = "<YOUR_API_TOKEN>";

// Text nodes need only &, <, and >. Keeping quotes literal lets copy-paste commands read as typed.
const escapeText = (value: unknown): string => String(value ?? "").replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[char]!));

const csrfField = (csrfToken: string): string => `<input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}">`;

const errorBlock = (message?: string): string => message ? `<p class="notice-inline error" role="alert">${escapeHtml(message)}</p>` : "";

const githubLink = (enabled: boolean): string => enabled
  ? `<a class="button github-button" href="/auth/github/start">Continue with GitHub</a><p class="divider" aria-hidden="true"><span>or use email</span></p>`
  : "";

const authUnavailable = (enabled: boolean): string => enabled ? "" : notice("Email sign-in is off", `<p>${escapeHtml(SELF_SERVE_HINT)}</p>`, "warning");

function formatTime(value: string | null | undefined): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return escapeHtml(value);
  const iso = date.toISOString();
  return `<time datetime="${escapeHtml(iso)}">${escapeHtml(iso.slice(0, 16).replace("T", " "))} UTC</time>`;
}

const scopeText = (scopes: ApiKey["scopes"]): string => {
  if (Array.isArray(scopes)) return scopes.length ? scopes.map((scope) => escapeHtml(scope)).join(", ") : "default";
  return scopes ? escapeHtml(scopes) : "default";
};

export function loginPage({ csrfToken, error, githubEnabled, authEnabled, next }: AuthFrame & { next?: string }): string {
  const body = `<section class="auth-shell">
    <div class="auth-card">
      <p class="eyebrow">ACCOUNT ACCESS</p>
      <h1>Sign in</h1>
      <p class="lead">Manage your organizations and API keys for the marketplace and the MCP server.</p>
      ${errorBlock(error)}
      ${authUnavailable(authEnabled)}
      ${githubLink(githubEnabled)}
      <form method="post" action="/login" class="auth-form">
        ${csrfField(csrfToken)}
        ${next ? `<input type="hidden" name="next" value="${escapeHtml(next)}">` : ""}
        <fieldset class="form-grid" ${authEnabled ? "" : "disabled"}>
          <label class="field">Email
            <input name="email" type="email" autocomplete="username" required maxlength="254" placeholder="you@company.dev">
          </label>
          <label class="field">Password
            <input name="password" type="password" autocomplete="current-password" required maxlength="1024">
          </label>
          <button class="button" type="submit">Sign in</button>
        </fieldset>
      </form>
      <p class="auth-switch muted">New to ImmuneNet? <a href="/signup">Create a free workspace</a></p>
    </div>
  </section>`;
  return layout("Sign in", body);
}

export function signupPage({ csrfToken, error, githubEnabled, authEnabled, values = {} }: AuthFrame & { values?: { email?: string; displayName?: string; orgSlug?: string } }): string {
  const body = `<section class="auth-shell">
    <div class="auth-card">
      <p class="eyebrow">NEW WORKSPACE</p>
      <h1>Create your workspace</h1>
      <p class="lead">One sign-up creates your login and an organization you administer. You can mint API keys straight away.</p>
      ${errorBlock(error)}
      ${authUnavailable(authEnabled)}
      ${githubLink(githubEnabled)}
      <form method="post" action="/signup" class="auth-form">
        ${csrfField(csrfToken)}
        <fieldset class="form-grid" ${authEnabled ? "" : "disabled"}>
          <label class="field">Email
            <input name="email" type="email" autocomplete="username" required maxlength="254" value="${escapeHtml(values.email ?? "")}">
          </label>
          <label class="field">Display name <span class="hint">optional</span>
            <input name="displayName" type="text" autocomplete="name" maxlength="80" value="${escapeHtml(values.displayName ?? "")}">
          </label>
          <label class="field">Password <span class="hint">at least 8 characters</span>
            <input name="password" type="password" autocomplete="new-password" required minlength="8" maxlength="1024">
          </label>
          <label class="field">Workspace slug <span class="hint">optional, for example acme-eng</span>
            <input name="orgSlug" type="text" autocomplete="off" maxlength="63" placeholder="acme-eng" value="${escapeHtml(values.orgSlug ?? "")}">
          </label>
          <button class="button" type="submit">Create workspace</button>
        </fieldset>
      </form>
      <p class="auth-switch muted">Already have an account? <a href="/login">Sign in</a></p>
    </div>
  </section>`;
  return layout("Create workspace", body);
}

function quickstart(publicUrl: string, token: string | undefined, sieProxyEnabled: boolean): string {
  const sie = sieProxyEnabled
    ? `<span class="status verified">Hosted SIE proxy active</span> Embedding and reranking run on the hosted proxy, so no local Docker or SIE setup is needed.`
    : `<span class="status neutral">Hosted SIE proxy off</span> This API instance does not proxy SIE. Retrieval needs a local SIE setup.`;
  const value = token ?? quickstartPlaceholder;
  return `<section class="detail-panel quickstart" aria-labelledby="quickstart-title">
    <p class="eyebrow">60-SECOND SETUP</p>
    <h2 id="quickstart-title">MCP quickstart</h2>
    <p class="muted quickstart-sie">${sie}</p>
    <pre class="quickstart-pre" tabindex="0" aria-label="MCP quickstart commands"><code>export IMMUNENET_API_URL="${escapeText(publicUrl)}"
export IMMUNENET_API_TOKEN="${escapeText(value)}"
npx immunenet init --mcp --hooks
npx immunenet doctor --mcp</code></pre>
    ${token ? "" : `<p class="muted">Mint an API key below to fill in the token. Until then, replace the placeholder yourself.</p>`}
  </section>`;
}

function organizationsPanel(me: Me, csrfToken: string): string {
  const items = me.organizations.map((org) => {
    const active = org.id === me.activeOrgId;
    const roleClass = ["admin", "reviewer", "member"].includes(org.role) ? org.role : "member";
    const action = active
      ? `<span class="status verified">active</span>`
      : `<form method="post" action="/account/active-org" class="inline-form">${csrfField(csrfToken)}<input type="hidden" name="orgId" value="${escapeHtml(org.id)}"><button class="button secondary compact" type="submit" aria-label="Switch to ${escapeHtml(org.slug)}">Switch</button></form>`;
    return `<li><span class="org-slug">${escapeHtml(org.slug)}</span><span class="role-badge role-${roleClass}">${escapeHtml(org.role)}</span>${action}</li>`;
  }).join("");
  return `<section class="detail-panel" aria-labelledby="orgs-title">
    <p class="eyebrow">WORKSPACES</p>
    <h2 id="orgs-title">Organizations</h2>
    ${me.organizations.length ? `<ul class="org-list">${items}</ul>` : `<p class="muted">You are not a member of an organization yet.</p>`}
    <form method="post" action="/account/orgs" class="inline-form create-org" aria-label="Create organization">
      ${csrfField(csrfToken)}
      <label class="field">Workspace slug
        <input name="slug" type="text" required maxlength="63" autocomplete="off" placeholder="acme-eng">
      </label>
      <button class="button secondary" type="submit">Create organization</button>
    </form>
  </section>`;
}

function tokensPanel(me: Me, tokens: ApiKey[], csrfToken: string): string {
  const active = me.organizations.find((org) => org.id === me.activeOrgId);
  const mint = active
    ? `<form method="post" action="/account/tokens" class="inline-form mint-form" aria-label="Mint new API key">
        ${csrfField(csrfToken)}
        <label class="field">Key label
          <input name="label" type="text" required maxlength="80" autocomplete="off" placeholder="laptop-claude-code">
        </label>
        <button class="button" type="submit">Mint new API key</button>
      </form>`
    : `<p class="notice-inline">Create or switch to an organization before minting API keys.</p>`;
  const rows = tokens.map((token) => {
    const revoked = Boolean(token.revokedAt);
    const status = revoked ? `<span class="status danger">revoked</span>` : `<span class="status verified">active</span>`;
    const action = revoked ? "" : `<form method="post" action="/account/tokens/revoke" class="inline-form">${csrfField(csrfToken)}<input type="hidden" name="tokenId" value="${escapeHtml(token.id)}"><button class="button secondary compact" type="submit" aria-label="Revoke ${escapeHtml(token.label)}">Revoke</button></form>`;
    return `<tr><th scope="row">${escapeHtml(token.label)}</th><td class="mono">${escapeHtml(token.tokenPrefix)}…</td><td>${scopeText(token.scopes)}</td><td>${formatTime(token.createdAt)}</td><td>${formatTime(token.lastUsedAt)}</td><td>${status}</td><td>${action}</td></tr>`;
  }).join("");
  const table = tokens.length
    ? `<div class="table-wrap"><table class="data-table"><caption class="sr-only">API keys for the active organization</caption><thead><tr><th scope="col">Label</th><th scope="col">Prefix</th><th scope="col">Scopes</th><th scope="col">Created</th><th scope="col">Last used</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>`
    : `<div class="empty-state"><span class="empty-mark" aria-hidden="true">◇</span><h3>No API keys yet</h3><p>Mint a key to connect the MCP server to this organization.</p></div>`;
  return `<section class="detail-panel" aria-labelledby="tokens-title">
    <p class="eyebrow">CREDENTIALS</p>
    <h2 id="tokens-title">API tokens</h2>
    <p class="muted">Keys act for ${active ? `<strong>${escapeHtml(active.slug)}</strong>` : "no organization yet"}. Only the prefix is shown after the key is minted.</p>
    ${mint}
    ${table}
  </section>`;
}

function communityPanel(csrfToken: string, hasOrganization: boolean): string {
  return `<section class="detail-panel community-panel" aria-labelledby="community-title">
    <p class="eyebrow">OPEN SOURCE</p>
    <h2 id="community-title">Community fix library</h2>
    <p class="muted">Browse verified fixes from open-source projects, or import them into the active workspace for MCP search.</p>
    <div class="inline-form"><a class="button secondary" href="/fixes">Browse fix library</a>
      <form method="post" action="/account/import-community" class="inline-form">
        ${csrfField(csrfToken)}
        <button class="button" type="submit"${hasOrganization ? "" : " disabled"}>Import community fixes</button>
      </form>
    </div>
    ${hasOrganization ? "" : `<p class="muted">Create or switch to a workspace before importing fixes.</p>`}
  </section>`;
}

export function accountPage({ csrfToken, me, tokens, newToken, flash, error, publicApiUrl }: {
  csrfToken: string;
  me: Me;
  tokens: ApiKey[];
  newToken?: string;
  flash?: string;
  error?: string;
  publicApiUrl: string;
}): string {
  const active = me.organizations.find((org) => org.id === me.activeOrgId);
  const name = me.user.displayName || me.user.email;
  const reveal = newToken
    ? `<section class="token-reveal" aria-labelledby="reveal-title" role="status">
        <p class="eyebrow">NEW API KEY</p>
        <h2 id="reveal-title">Copy this key now — it will not be shown again.</h2>
        <pre class="token-value" tabindex="0" aria-label="New API key"><code>${escapeText(newToken)}</code></pre>
      </section>`
    : "";
  const body = `<section class="page-heading account-heading">
      <p class="eyebrow">ACCOUNT · API KEYS</p>
      <h1>${escapeHtml(name)}</h1>
      <p class="lead">${escapeHtml(me.user.email)}${me.user.githubLogin ? ` · GitHub <span class="mono">@${escapeHtml(me.user.githubLogin)}</span>` : ""}</p>
      <div class="identity-row">
        ${active ? `<span class="status verified">Active org · ${escapeHtml(active.slug)}</span>` : `<span class="status review">No active organization</span>`}
        <form method="post" action="/logout" class="inline-form">${csrfField(csrfToken)}<button class="button secondary compact" type="submit">Sign out</button></form>
      </div>
    </section>
    ${flash ? `<p class="notice-inline" role="status">${escapeHtml(flash)}</p>` : ""}
    ${errorBlock(error)}
    ${reveal}
    ${quickstart(publicApiUrl, newToken, me.sieProxyEnabled)}
    ${communityPanel(csrfToken, Boolean(active))}
    <div class="account-grid">
      ${organizationsPanel(me, csrfToken)}
      ${tokensPanel(me, tokens, csrfToken)}
    </div>`;
  return layout("Account", body, "account");
}

// Mapping from API results to inline copy. Upstream bodies are never shown, only these fixed sentences.
export type MessageContext = "login" | "signup" | "github" | "org" | "switch" | "token" | "revoke";

export function apiMessage(context: MessageContext, status: number, code?: string): string {
  if (code && /DISABLED/i.test(code)) return "Self-serve auth is disabled on this API instance. Set IMMUNENET_SELF_SERVE_AUTH=1 on the API server.";
  if (status === 429) return "Too many attempts. Wait a minute and try again.";
  if (status === 502 || status === 503 || status === 504) return "The API is unavailable right now. Try again shortly.";
  switch (context) {
    case "login":
      if (status === 401 || status === 400 || status === 422) return "Invalid email or password.";
      break;
    case "signup":
      if (status === 409 || code === "EMAIL_TAKEN") return "Email already registered. Sign in instead.";
      if (status === 400 || status === 422) return "Check the fields. Passwords need at least 8 characters.";
      break;
    case "github":
      if (status === 401 || status === 400 || status === 422) return "GitHub sign-in could not be completed. Start again.";
      break;
    case "org":
      if (status === 409 || code === "SLUG_TAKEN") return "That workspace slug is already taken.";
      if (status === 400 || status === 422) return "Use 1 to 63 lowercase letters, digits, or dashes for the slug.";
      if (status === 403) return "Your role does not allow creating organizations here.";
      break;
    case "switch":
      if (status === 403 || status === 404) return "You are not a member of that organization.";
      break;
    case "token":
      if (status === 403) return "Your role in the active organization cannot mint API keys.";
      if (status === 400 || status === 422) return "Enter a label of up to 80 characters.";
      break;
    case "revoke":
      if (status === 403 || status === 404) return "That key could not be revoked. It may already be gone.";
      break;
  }
  if (status === 401) return "Your session expired. Sign in again.";
  return "The request could not be completed. Try again.";
}
