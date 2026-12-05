#!/usr/bin/env node
/**
 * Harvests real, merged bug-fix pull requests with regression tests from
 * permissively licensed (MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC,
 * Unlicense) open-source GitHub repositories via the official GitHub REST API.
 *
 * Uses `gh auth token` (or GITHUB_TOKEN) for authenticated 5,000 req/hr quota.
 * Outputs verified candidates (repo, SPDX license, PR URL, merge commit SHA,
 * linked issue, touched source & test files, and truncated body/diff summary)
 * so they can be curated into data/community-fixes.json with full attribution.
 */

import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const ALLOWED_LICENSES = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "Unlicense",
]);

const REPOS = [
  // TypeScript / Node.js / Async / Networking
  { repo: "sindresorhus/p-queue", stack: "TypeScript / Node" },
  { repo: "vercel/swr", stack: "React / Frontend" },
  { repo: "TanStack/query", stack: "React / Frontend" },
  { repo: "nodejs/undici", stack: "TypeScript / Node" },
  { repo: "fastify/fastify", stack: "TypeScript / Node" },
  { repo: "expressjs/express", stack: "TypeScript / Node" },
  { repo: "colinhacks/zod", stack: "TypeScript / Node" },
  // Frontend / React / Next.js / Vite
  { repo: "facebook/react", stack: "React / Frontend" },
  { repo: "vercel/next.js", stack: "React / Frontend" },
  { repo: "vitejs/vite", stack: "React / Frontend" },
  // Databases / Postgres / Redis / ORMs
  { repo: "brianc/node-postgres", stack: "Postgres / DB" },
  { repo: "porsager/postgres", stack: "Postgres / DB" },
  { repo: "redis/ioredis", stack: "Postgres / DB" },
  { repo: "drizzle-team/drizzle-orm", stack: "Postgres / DB" },
  { repo: "prisma/prisma", stack: "Postgres / DB" },
  // Python / FastAPI / Pydantic / SQLAlchemy / HTTPX / Pytest
  { repo: "fastapi/fastapi", stack: "Python / Backend" },
  { repo: "pydantic/pydantic", stack: "Python / Backend" },
  { repo: "encode/httpx", stack: "Python / Backend" },
  { repo: "sqlalchemy/sqlalchemy", stack: "Python / Backend" },
  { repo: "pytest-dev/pytest", stack: "Python / Backend" },
  // Systems / Go / Rust / Containers / Runtimes
  { repo: "tokio-rs/tokio", stack: "Systems / Infra" },
  { repo: "gin-gonic/gin", stack: "Systems / Infra" },
  { repo: "docker/compose", stack: "Systems / Infra" },
  { repo: "oven-sh/bun", stack: "Systems / Infra" },
];

function getToken() {
  if (process.env.GITHUB_TOKEN?.trim()) return process.env.GITHUB_TOKEN.trim();
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

const token = getToken();
const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": "ImmuneNet-OSS-Harvester/0.1",
  "X-GitHub-Api-Version": "2022-11-28",
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
};

async function ghJson(url) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} for ${url}: ${text.slice(0, 160)}`);
  }
  return res.json();
}

const BUG_TITLE_RE = /\b(fix|fixes|bug|race|leak|deadlock|stale|crash|hang|abort|cancel|timeout|memory|hydration|infinite|duplicate|corrupt|overflow|regression|panic|retry|pool|ssl|tls|cors|cookie|csrf|stream|backpressure|flush|reconnect|unhandled|reject)\b/i;
const NOISE_TITLE_RE = /\b(typo|docs?|readme|chore|bump|deps?|release|version|ci:|workflow|lint|format|prettier|eslint|translation|i18n|changelog|benchmark|refactor\(test\)|types?:|typing)\b/i;
const TEST_FILE_RE = /(test|spec|__tests__)/i;
const SOURCE_FILE_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|zig|c|cpp)$/i;

function cleanText(raw, maxLen) {
  if (!raw) return "";
  return String(raw)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\s\S]*?```/g, (block) => (block.length > 400 ? block.slice(0, 400) + "\n```" : block))
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxLen);
}

function extractIssueNumber(body, repo) {
  if (!body) return null;
  const sameRepo = new RegExp(`(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\\s+(?:https://github\\.com/${repo}/issues/|#)(\\d+)`, "i");
  const m = sameRepo.exec(body);
  return m ? Number(m[1]) : null;
}

async function harvestRepo({ repo, stack }, targetPerRepo) {
  const meta = await ghJson(`https://api.github.com/repos/${repo}`);
  const spdx = meta.license?.spdx_id ?? "UNKNOWN";
  if (!ALLOWED_LICENSES.has(spdx)) {
    console.error(`[skip] ${repo}: license ${spdx} not in allow-list`);
    return [];
  }

  // Pull recently updated closed PRs (up to 60) and pick merged bug fixes with tests + clear bodies.
  const prs = await ghJson(`https://api.github.com/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=60`);
  const candidates = [];

  for (const pr of prs) {
    if (candidates.length >= targetPerRepo) break;
    if (!pr.merged_at || !pr.merge_commit_sha) continue;
    const title = String(pr.title ?? "").trim();
    if (!BUG_TITLE_RE.test(title) || NOISE_TITLE_RE.test(title)) continue;
    const body = cleanText(pr.body, 2200);
    if (body.length < 80) continue;

    let files;
    try {
      files = await ghJson(`https://api.github.com/repos/${repo}/pulls/${pr.number}/files?per_page=25`);
    } catch {
      continue;
    }
    if (!Array.isArray(files) || files.length === 0 || files.length > 20) continue;

    const testFiles = files.filter((f) => TEST_FILE_RE.test(f.filename)).map((f) => f.filename);
    const srcFiles = files.filter((f) => !TEST_FILE_RE.test(f.filename) && SOURCE_FILE_RE.test(f.filename)).map((f) => f.filename);
    if (testFiles.length === 0 || srcFiles.length === 0) continue;

    let issueTitle = null;
    let issueBody = null;
    const issueNum = extractIssueNumber(pr.body, repo);
    if (issueNum) {
      try {
        const issue = await ghJson(`https://api.github.com/repos/${repo}/issues/${issueNum}`);
        issueTitle = cleanText(issue.title, 200);
        issueBody = cleanText(issue.body, 1500);
      } catch {
        // Optional linked issue
      }
    }

    const patchSummary = files
      .filter((f) => !TEST_FILE_RE.test(f.filename) && f.patch)
      .slice(0, 3)
      .map((f) => `--- ${f.filename}\n${String(f.patch).slice(0, 900)}`)
      .join("\n");

    candidates.push({
      repo,
      stack,
      license: spdx,
      prNumber: pr.number,
      prUrl: pr.html_url,
      mergedAt: pr.merged_at,
      commitSha: pr.merge_commit_sha,
      title,
      body,
      issueNumber: issueNum,
      issueTitle,
      issueBody,
      srcFiles: srcFiles.slice(0, 6),
      testFiles: testFiles.slice(0, 4),
      patchSummary: patchSummary.slice(0, 2200),
    });
  }

  console.error(`[ok] ${repo} (${spdx}): harvested ${candidates.length} bug-fix PRs with tests`);
  return candidates;
}

const outPath = resolve(process.argv[2] ?? "/tmp/immunenet-oss-harvest.json");
const perRepo = Number(process.argv[3] ?? 4);
const results = [];

// Process 4 repos concurrently for speed while staying gentle on GitHub API
for (let i = 0; i < REPOS.length; i += 4) {
  const batch = REPOS.slice(i, i + 4);
  const settled = await Promise.allSettled(batch.map((entry) => harvestRepo(entry, perRepo)));
  for (const outcome of settled) {
    if (outcome.status === "fulfilled") results.push(...outcome.value);
    else console.error(`[err] ${outcome.reason?.message ?? outcome.reason}`);
  }
}

await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, JSON.stringify({ harvestedAt: new Date().toISOString(), count: results.length, items: results }, null, 2));
console.log(`Wrote ${results.length} verified permissive-license bug-fix PRs to ${outPath}`);
