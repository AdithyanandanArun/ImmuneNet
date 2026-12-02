import { digestJson } from "@immunenet/protocol";
import type { InferenceClient } from "@immunenet/inference";

const github = "https://github.com";
const api = "https://api.github.com";
const issuePath = /^\/([a-zA-Z0-9-]{1,39})\/([a-zA-Z0-9._-]{1,100})\/(issues|pull)\/([1-9][0-9]{0,9})\/?$/;
const sha = /^[0-9a-f]{40}$/;
const maxResponseBytes = 512 * 1024;
const maxExcerptChars = 8_000;

export function parseGitHubSource(reference: string) {
  const url = new URL(reference);
  const match = issuePath.exec(url.pathname);
  if (url.origin !== github || url.username || url.password || !match) {
    throw new Error("Expected a public github.com issue or pull request URL");
  }
  const [, owner, repo, kind, number] = match;
  return {
    repository: `${owner}/${repo}`,
    kind: kind === "pull" ? "pull_request" as const : "issue" as const,
    number: Number(number),
    sourceUrl: `${github}/${owner}/${repo}/${kind}/${number}`,
    apiUrl: `${api}/repos/${owner}/${repo}/${kind === "pull" ? "pulls" : "issues"}/${number}`,
  };
}

export class SourceUnavailableError extends Error {}

async function fetchSource(url: string, request: typeof fetch): Promise<Record<string, unknown>> {
  try {
    const response = await request(url, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "ImmuneNet" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SourceUnavailableError(`GitHub source request returned HTTP ${response.status}`);
    }
    if (!response.body) throw new SourceUnavailableError("GitHub returned an empty source response");
    const chunks: Uint8Array[] = [];
    let length = 0;
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > maxResponseBytes) {
          await reader.cancel();
          throw new SourceUnavailableError("GitHub source response exceeded the size limit");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      throw new SourceUnavailableError("GitHub source response was not a JSON record");
    }
    return data as Record<string, unknown>;
  } catch (error) {
    if (error instanceof SourceUnavailableError) throw error;
    throw new SourceUnavailableError("Could not read the public GitHub source", { cause: error });
  }
}

export async function importSource(reference: string, request: typeof fetch = fetch) {
  const { apiUrl, ...identity } = parseGitHubSource(reference);
  const raw = await fetchSource(apiUrl, request);
  if (raw.number !== identity.number || typeof raw.title !== "string" || !raw.title.trim()) {
    throw new SourceUnavailableError("GitHub response did not identify the requested issue or pull request");
  }
  const sourceText = typeof raw.body === "string" ? raw.body.trim() : "";
  const record = {
    ...identity,
    title: raw.title.trim().slice(0, 512).toWellFormed(),
    excerpt: sourceText.slice(0, maxExcerptChars).toWellFormed(),
    excerptTruncated: sourceText.length > maxExcerptChars,
    updatedAt: typeof raw.updated_at === "string" ? raw.updated_at : null,
    mergeCommitHint: identity.kind === "pull_request" && raw.merged === true &&
      typeof raw.merge_commit_sha === "string" && sha.test(raw.merge_commit_sha) ? raw.merge_commit_sha : null,
  };
  return { ...record, evidenceDigest: digestJson(record), status: "CANDIDATE" as const };
}

export type SourceEvidence = Awaited<ReturnType<typeof importSource>>;

export async function extractSourceClaims(source: SourceEvidence, inference: Pick<InferenceClient, "extract">) {
  const evidenceText = `${source.title}\n\n${source.excerpt}`;
  const result = await inference.extract({ id: source.evidenceDigest, text: evidenceText }, [
    { name: "trigger", label: "failure trigger" },
    { name: "observed", label: "observed behavior" },
    { name: "expected", label: "expected behavior" },
    { name: "precondition", label: "precondition" },
  ]);
  const claims = result.fields.flatMap(({ field, values }) => values.flatMap(({ text }) => {
    const span = text.trim();
    return span && evidenceText.includes(span) ? [{ field, span, evidenceDigest: source.evidenceDigest }] : [];
  }));
  return { claims, provenance: result.provenance };
}
