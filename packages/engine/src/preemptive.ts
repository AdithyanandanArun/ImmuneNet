import type { ImmunityLockV2, ImmunityState } from "./immunity-memory.ts";

export interface PreemptiveConstraint {
  id: string;
  title: string;
  family: string;
  constraint: string;
  checkHint: string;
  score: number;
}

export interface PreemptiveCandidate {
  id: string;
  title: string;
  symptom: string;
  context: string;
  rootCause?: string;
  resolution: string;
  verification: { check: string };
}

const PROMPT_LIMIT = 500;
const LINE_LIMIT = 220;
const MIN_SCORE = 2;
const HEADER = "Preemptive immunity (satisfy before coding):";

// Behavioral cues that tie a request and a remembered failure to the same bug family.
const FAMILIES: ReadonlyArray<{ family: string; cue: RegExp }> = [
  { family: "concurrency", cue: /concurren|parallel|race condition|in-?flight|dedup|worker|throttl|bulkhead|\basync\b|\bpromise/ },
  { family: "caching", cue: /\bcach|memo|\bttl\b|\bstale|invalidat/ },
  { family: "abort", cue: /abort|cancel|timeout|\bsignal\b/ },
  { family: "retry", cue: /retr(?:y|ies)|backoff|idempoten/ },
  { family: "transaction", cue: /transaction|rollback|\bcommit|atomic/ },
  { family: "connection-pool", cue: /connection pool|\bpool\b|max connections|connection leak/ },
  { family: "cookie-auth", cue: /cookie|session|\bauth(?:entication|orization|n)?\b|\btoken|csrf|login|jwt|oauth/ },
  { family: "timezone", cue: /timezone|time zone|\butc\b|\bdst\b|\btz\b|utc offset/ },
  { family: "listeners-timers", cue: /listener|event ?emitter|\btimer|setinterval|subscri|teardown|cleanup/ },
  { family: "esm-env", cue: /\besm\b|commonjs|require\(|dotenv|process\.env|environment variable|import\.meta/ },
];

// Language cues so a JavaScript request is not handed constraints learned from, say, a Python library.
const LANGUAGES: ReadonlyArray<{ language: string; cue: RegExp }> = [
  { language: "python", cue: /\.py\b|\bpython|\bpytest\b|\bdjango\b|\bflask\b|\bpip\b|asyncio|urllib3|\bsqlalchemy\b/ },
  { language: "go", cue: /\.go\b|\bgolang\b|\bgoroutine|\bgo\.mod\b/ },
  { language: "rust", cue: /\.rs\b|\brust\b|\bcargo\b|\btokio\b/ },
  { language: "java", cue: /\.java\b|\bjava\b|\bmaven\b|\bgradle\b|\bspring\b|\bkotlin\b/ },
  { language: "ruby", cue: /\.rb\b|\bruby\b|\brails\b|\bgem\b/ },
  { language: "javascript", cue: /\.(?:m|c)?[jt]sx?\b|\bnode(?:\.js)?\b|\bnpm\b|\btypescript\b|\bjavascript\b|\breact\b|\bpromise|\bjest\b|\bvitest\b|\bdeno\b/ },
];

export function detectLanguages(text: string): Set<string> {
  const lower = text.toLowerCase();
  return new Set(LANGUAGES.filter(({ cue }) => cue.test(lower)).map(({ language }) => language));
}

const STOP = new Set([
  "the", "and", "with", "for", "add", "use", "make", "support", "new", "from", "that", "this", "into",
  "all", "per", "via", "each", "its", "our", "your", "not", "are", "was", "when", "then", "should", "must",
  "can", "will", "code", "implement", "implementation", "feature", "function", "fix", "update", "change",
  "file", "files", "handle", "need", "needs", "make", "way", "has", "have",
]);

function stem(word: string): string {
  const stripped = word.replace(/(?:ing|ed|es|s)$/, "").replace(/e$/, "");
  return stripped.length >= 3 ? stripped : word;
}

function tokenize(text: string): Set<string> {
  return new Set(
    text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !STOP.has(word)).map(stem),
  );
}

export function detectFamilies(text: string): Set<string> {
  const lower = text.toLowerCase();
  return new Set(FAMILIES.filter(({ cue }) => cue.test(lower)).map(({ family }) => family));
}

function oneLine(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

function firstSentence(text: string): string {
  return text.trim().split(/(?<=[.!?])\s/)[0] ?? "";
}

function formatPromptInjection(matched: readonly PreemptiveConstraint[]): string {
  const lines: string[] = [];
  for (const item of matched) {
    const line = oneLine(`- [${item.family}] ${item.constraint} Check: ${item.checkHint}`, LINE_LIMIT);
    const next = [HEADER, ...lines, line].join("\n");
    if (next.length > PROMPT_LIMIT) break;
    lines.push(line);
  }
  return lines.length === 0 ? "" : [HEADER, ...lines].join("\n");
}

/**
 * Scores remembered candidates against a coding-agent implementation request and returns the
 * strongest behavioral constraints, plus a compact (<= 500 chars) block to inject before code generation.
 */
export function analyzeImplementationRequest(
  request: string,
  candidates: ReadonlyArray<PreemptiveCandidate>,
  options: { maxConstraints?: number; language?: string; boostIds?: ReadonlySet<string> } = {},
): { matched: PreemptiveConstraint[]; promptInjection: string } {
  const maxConstraints = options.maxConstraints ?? 3;
  const requestLanguages = detectLanguages(request);
  const language = options.language ?? (requestLanguages.size === 1 ? [...requestLanguages][0] : undefined);
  const requestFamilies = detectFamilies(request);
  const requestTokens = tokenize(request);
  const scored: PreemptiveConstraint[] = [];

  for (const candidate of candidates) {
    const text = [
      candidate.title, candidate.symptom, candidate.context, candidate.rootCause ?? "",
      candidate.resolution, candidate.verification.check,
    ].join(" ");
    const boosted = options.boostIds?.has(candidate.id) ?? false;
    if (language && !boosted) {
      const languages = detectLanguages(text);
      if (languages.size > 0 && !languages.has(language)) continue;
    }
    const families = detectFamilies(text);
    const sharedFamilies = [...families].filter((family) => requestFamilies.has(family));
    const candidateTokens = tokenize(text);
    let overlap = 0;
    for (const token of requestTokens) if (candidateTokens.has(token)) overlap++;
    const score = sharedFamilies.length * 2 + Math.min(overlap, 4) * 0.5 + (boosted && sharedFamilies.length ? 2 : 0);
    if (score < MIN_SCORE) continue;
    scored.push({
      id: candidate.id,
      title: candidate.title,
      family: sharedFamilies[0] ?? [...families][0] ?? "general",
      constraint: firstSentence(candidate.resolution),
      checkHint: candidate.verification.check,
      score,
    });
  }

  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const matched = scored.slice(0, Math.max(0, maxConstraints));
  return { matched, promptInjection: formatPromptInjection(matched) };
}

/** Lists non-rejected, non-unresolved lock entries whose watched paths were changed. */
export function detectProtectedCapabilityChanges(
  changedPaths: readonly string[],
  lock: ImmunityLockV2,
): Array<{ digest: string; matchedPaths: string[]; state: ImmunityState }> {
  const changed = new Set(changedPaths);
  if (changed.size === 0) return [];
  return lock.vaccines.flatMap((entry) => {
    if (entry.state === "rejected" || entry.state === "unresolved") return [];
    const matchedPaths = entry.watchPaths.filter((path) => changed.has(path));
    return matchedPaths.length > 0 ? [{ digest: entry.digest, matchedPaths, state: entry.state }] : [];
  });
}
