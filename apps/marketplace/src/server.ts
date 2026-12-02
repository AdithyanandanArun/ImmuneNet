import { createServer } from "node:http";
import { layout, type Page } from "./html.ts";
import { explore, vaccineDetail } from "./pages/vaccines.ts";
import { jobPage, jobsPage, patchLookupPage, patchPage, repositoriesPage, repositoryPage, runPage } from "./pages/organization.ts";
import { publishPage } from "./pages/publish.ts";

const port = Number(process.env.IMMUNENET_MARKETPLACE_PORT ?? 4200);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("Invalid marketplace port");

// Decodes one path segment. A malformed escape yields null so the page can answer with a 400 instead of throwing.
function segment(pathname: string, prefix: string): string | null {
  try {
    return decodeURIComponent(pathname.slice(prefix.length));
  } catch {
    return null;
  }
}

const notFoundPage = (): Page => ({
  status: 404,
  html: layout("Not found", `<section class="notice"><p class="eyebrow">404</p><h1>Page not found</h1><p>The requested marketplace page does not exist.</p><a class="button" href="/">Explore vaccines</a></section>`),
});

async function route(url: URL): Promise<Page> {
  const { pathname } = url;
  if (pathname === "/") return explore(url);
  if (pathname.startsWith("/vaccines/")) return vaccineDetail(segment(pathname, "/vaccines/"));
  if (pathname === "/repositories") return repositoriesPage();
  if (pathname.startsWith("/repositories/")) return repositoryPage(segment(pathname, "/repositories/") ?? "");
  if (pathname === "/jobs") return jobsPage(url);
  if (pathname.startsWith("/jobs/")) return jobPage(segment(pathname, "/jobs/") ?? "");
  if (pathname.startsWith("/runs/")) return runPage(segment(pathname, "/runs/") ?? "");
  if (pathname === "/patches") return patchLookupPage(url);
  if (pathname.startsWith("/patches/")) return patchPage(segment(pathname, "/patches/") ?? "", url.searchParams.get("digest"));
  if (pathname === "/publish") return publishPage(url);
  return notFoundPage();
}

// Organization pages hold registry data behind a server-side token, so they must not be stored by caches.
const organizationPath = /^\/(repositories|jobs|runs|patches)(\/|$)/;

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const securityHeaders = {
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
  if (request.method !== "GET") {
    response.writeHead(405, {
      ...securityHeaders,
      allow: "GET",
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
    });
    response.end(layout("Method not allowed", `<section class="notice"><h1>Method not allowed</h1><p>This page accepts GET requests.</p></section>`));
    return;
  }
  let page: Page;
  try {
    page = await route(url);
  } catch {
    // Route handlers already map registry failures. Anything left is an internal fault, reported without detail.
    page = { status: 500, html: layout("Marketplace error", `<section class="notice error" role="alert"><h1>Marketplace error</h1><p>The page could not be rendered. Try again later.</p><a class="button" href="/">Explore vaccines</a></section>`) };
  }
  const cache = organizationPath.test(url.pathname) ? "no-store" : "no-cache";
  if (page.location) {
    response.writeHead(page.status, { ...securityHeaders, location: page.location, "cache-control": cache });
    response.end();
    return;
  }
  response.writeHead(page.status, {
    ...securityHeaders,
    "content-type": "text/html; charset=utf-8",
    "cache-control": cache,
  });
  response.end(page.html);
});

const host = process.env.IMMUNENET_MARKETPLACE_HOST ?? "127.0.0.1";
server.listen(port, host, () => {
  console.log(`ImmuneNet Marketplace listening on http://${host}:${port}`);
});
