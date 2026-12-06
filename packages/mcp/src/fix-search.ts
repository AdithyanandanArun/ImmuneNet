import type { InferenceClient } from "@immunenet/inference";
import { assessApplicability, type ApplicabilityAssessment } from "./fix-applicability.ts";
import type { DetectedEnvironment } from "./fix-context.ts";
import { compatibleFixMechanism } from "./fix-mechanism.ts";
import type { FixInput, SavedFix } from "./fix-store.ts";

export const DEFAULT_MIN_SIMILARITY = 0.50;
export const DEFAULT_MIN_RERANK_SCORE = 0.50;
function reciprocalRankFusion(lists: readonly (readonly string[])[], k = 60) {
  const scores = new Map<string, number>();
  for (const list of lists) [...new Set(list)].forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1)));
  return scores;
}
export type SearchableFix = SavedFix;
export type FixSearchInference = Pick<InferenceClient, "embed"> & Partial<Pick<InferenceClient, "rerank">>;

const OFFLINE_STOP = new Set("error timeout cache option header request async parse bug fix issue application handler function value code behavior".split(" "));
type OfflineIndex = { documents: Array<Set<string>>; frequency: Map<string, number>; byId: Map<string, { fix: SavedFix; index: number }> };
let cachedOfflineIndex: { key: string; index: OfflineIndex } | undefined;
export function searchSavedFixesOffline(query: { symptom: string; context?: string; rootCause?: string; rawError?: string; env?: DetectedEnvironment }, savedFixes: readonly SavedFix[], lexicalIds: readonly string[] = []) {
  const started = performance.now();
  const queryText = [query.symptom, query.context, query.rootCause, query.rawError].filter(Boolean).join(" ").toLowerCase();
  const tokens = new Set(queryText.match(/[\p{L}\p{N}_]+/gu) ?? []);
  const useful = [...tokens].filter(token => token.length > 2 && !OFFLINE_STOP.has(token));
  const indexKey = `${savedFixes.length}:${savedFixes[0]?.id ?? ""}:${savedFixes.at(-1)?.id ?? ""}`;
  let index = cachedOfflineIndex?.key === indexKey ? cachedOfflineIndex.index : undefined;
  if (!index) {
    const documents = savedFixes.map(fix => new Set(fixDocument(fix).toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []));
    const frequency = new Map<string, number>();
    for (const document of documents) for (const token of document) frequency.set(token, (frequency.get(token) ?? 0) + 1);
    const byId = new Map(savedFixes.map((fix, index) => [fix.id, { fix, index }] as const));
    index = { documents, frequency, byId };
    cachedOfflineIndex = { key: indexKey, index };
  }
  const documentTokens = index.documents;
  const lexical = new Set(lexicalIds);
  const compatible = compatibleFixMechanism(query);
  const shortlist = [...lexical].flatMap(id => index!.byId.has(id) ? [index!.byId.get(id)!] : []);
  const ranked = shortlist.flatMap(({ fix, index: i }) => {
    if (!compatible(fix)) return [];
    const doc = documentTokens[i]!;
    const overlap = useful.filter(token => doc.has(token));
    const rare = overlap.reduce((sum, token) => sum + Math.log(1 + savedFixes.length / (1 + (index!.frequency.get(token) ?? 0))), 0);
    const titleOverlap = useful.filter(token => fix.title.toLowerCase().includes(token)).length;
    const concrete = overlap.filter(token => token.length >= 5 || /\d|[_-]/.test(token)).length;
    if (overlap.length < 2 || concrete < 1 || rare < 2.2) return [];
    const score = rare + titleOverlap * 0.8 + concrete * 0.35 + Number(lexical.has(fix.id)) * 0.3;
    if (score < 16) return [];
    const applicability = assessApplicability(query, fix, { similarity: Math.min(0.94, 0.58 + rare / 18), lexicalRank: lexical.has(fix.id) ? 1 : null });
    if (applicability.verdict === "NOT_APPLICABLE") return [];
    return [{ ...fix, score, similarity: Math.min(0.98, 0.55 + score / 24), rerankScore: null, applicability }];
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 3);
  const high = ranked.length > 0 && (!ranked[1] || ranked[0]!.score - ranked[1]!.score >= 0.7);
  return { status: ranked.length ? "CANDIDATES" as const : "NO_MATCH" as const, action: high ? "APPLY_AND_VERIFY" : "REVIEW_CANDIDATES", candidates: ranked, highConfidence: high, search: { provider: "local-lexical", tier: "L1", timing: { totalMs: performance.now() - started } } };
}

type SearchOptions = {
  model?: string;
  minSimilarity?: number;
  minRerankScore?: number;
  rerank?: boolean;
  adaptive?: boolean;
  rerankMode?: "adaptive" | "always" | "off";
  lexicalIds?: readonly string[];
  maxSyncEmbed?: number;
  getVector?: (id: string) => Float32Array | undefined;
  putVector?: (id: string, vector: Float32Array) => void;
};

export function fixDocument(fix: Pick<FixInput, "title" | "symptom" | "context" | "rootCause">) {
  return [fix.title, fix.symptom, fix.context, fix.rootCause?.trim()].filter(Boolean).join("\n");
}

export function normalized(vector: Float32Array): Float32Array {
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!magnitude || !Number.isFinite(magnitude)) throw new Error("SIE returned an unusable embedding");
  return vector.map(value => value / magnitude);
}

export function unitSimilarity(left: Float32Array, right: Float32Array): number {
  if (left.length !== right.length) throw new Error("SIE returned inconsistent embedding dimensions");
  const dot = left.reduce((sum, value, index) => sum + value * right[index]!, 0);
  return Math.min(1, Math.max(-1, dot));
}

export function cosineSimilarity(left: Float32Array, right: Float32Array): number {
  return unitSimilarity(normalized(left), normalized(right));
}

export function normalizedFingerprint(text: string) {
  return text.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, " ").trim().replace(/\s+/g, " ");
}

export async function searchSavedFixes(
  query: { symptom: string; context?: string; rootCause?: string; rawError?: string; env?: DetectedEnvironment },
  savedFixes: readonly SavedFix[],
  inference: FixSearchInference,
  options: SearchOptions = {},
) {
  const minSimilarity = options.minSimilarity ?? DEFAULT_MIN_SIMILARITY;
  const minRerankScore = options.minRerankScore ?? DEFAULT_MIN_RERANK_SCORE;
  if (!Number.isFinite(minSimilarity) || minSimilarity < 0 || minSimilarity > 1) {
    throw new Error("minSimilarity must be a finite number between 0 and 1");
  }
  if (!Number.isFinite(minRerankScore)) throw new Error("minRerankScore must be finite");
  const started = performance.now();
  const emptyTiming = { totalMs: 0, syncMs: 0, storeMs: 0, embedMs: 0, rerankMs: 0 };
  const compatible = compatibleFixMechanism(query);
  const fingerprint = normalizedFingerprint(query.symptom);
  if (options.adaptive !== false && fingerprint.length >= 20) {
    const exact = savedFixes.find(fix =>
      normalizedFingerprint(fix.symptom) === fingerprint &&
      compatible(fix) &&
      assessApplicability(query, fix, { similarity: 1 }).verdict !== "NOT_APPLICABLE",
    );
    if (exact) {
      const applicability = assessApplicability(query, exact, { similarity: 1, lexicalRank: 1 });
      return {
        status: "CANDIDATES",
        candidates: [{ ...exact, similarity: 1, rrfScore: 1, denseRank: 1, lexicalRank: 1, rerankScore: null, rerankRank: null, score: 1, verificationSource: "agent-reported", applicability }],
        search: { provider: "sie", model: options.model ?? null, reranked: false, tier: "L0", timing: { ...emptyTiming, totalMs: performance.now() - started } },
      };
    }
  }
  const fixes = savedFixes.filter(compatible);
  if (!fixes.length) {
    return {
      status: "NO_MATCH",
      candidates: [],
      search: { provider: "sie", model: options.model ?? null, reranked: false, tier: "L1", timing: { ...emptyTiming, totalMs: performance.now() - started } },
    };
  }

  const queryText = [query.symptom, query.context, query.rootCause].filter(Boolean).join("\n");
  let embedMs = 0;
  const embedStart = performance.now();
  const embedded = await inference.embed([queryText], "dense", { isQuery: true });
  embedMs += performance.now() - embedStart;
  if (embedded.vectors.length !== 1) throw new Error("SIE returned incomplete embeddings");
  const queryVector = normalized(embedded.vectors[0]!);
  const model = embedded.items[0]?.provenance.modelId ?? options.model ?? null;
  const vectors = new Map<string, Float32Array>();
  const missing = fixes.filter(({ id }) => {
    const vector = options.getVector?.(id);
    if (vector?.length !== queryVector.length || !vector.every(Number.isFinite) || !vector.some(Boolean)) return true;
    vectors.set(id, vector);
    return false;
  });

  if (missing.length) {
    let toEmbed = missing;
    if (options.maxSyncEmbed !== undefined && missing.length > options.maxSyncEmbed) {
      const missingById = new Map(missing.map(fix => [fix.id, fix]));
      const prioritized: SavedFix[] = [];
      const seen = new Set<string>();
      for (const id of options.lexicalIds ?? []) {
        const hit = missingById.get(id);
        if (hit && !seen.has(id)) {
          prioritized.push(hit);
          seen.add(id);
          if (prioritized.length >= options.maxSyncEmbed) break;
        }
      }
      if (vectors.size + prioritized.length < options.maxSyncEmbed) {
        const budget = options.maxSyncEmbed - vectors.size;
        for (let i = missing.length - 1; i >= 0 && prioritized.length < budget; i--) {
          const fix = missing[i]!;
          if (!seen.has(fix.id)) {
            prioritized.push(fix);
            seen.add(fix.id);
          }
        }
      }
      toEmbed = prioritized;
    }
    if (toEmbed.length) {
      const missingStart = performance.now();
      const batch = await inference.embed(toEmbed.map(fixDocument), "dense", { isQuery: false });
      embedMs += performance.now() - missingStart;
      if (batch.vectors.length !== toEmbed.length) throw new Error("SIE returned incomplete embeddings");
      for (const [i, { id }] of toEmbed.entries()) {
        const vector = normalized(batch.vectors[i]!);
        if (vector.length !== queryVector.length) throw new Error("SIE returned inconsistent embedding dimensions");
        vectors.set(id, vector);
        options.putVector?.(id, vector);
      }
    }
  }

  const candidatesById = new Map(fixes.filter(fix => vectors.has(fix.id)).map(fix => {
    const helped = fix.helpedCount ?? 0;
    const failed = fix.failedCount ?? 0;
    return [fix.id, {
      ...fix,
      similarity: unitSimilarity(queryVector, vectors.get(fix.id)!),
      feedback: (helped - failed) / (helped + failed + 2),
    }] as const;
  }));
  const dense = [...candidatesById.values()].filter(item => item.similarity >= minSimilarity)
    .sort((a, b) => b.similarity - a.similarity || a.id.localeCompare(b.id)).slice(0, 20).map(item => item.id);
  const lexical = [...new Set(options.lexicalIds)].filter(id => candidatesById.has(id)).slice(0, 20);
  const rawShortlist = [...reciprocalRankFusion([dense, lexical])].map(([id, rrfScore]) => {
    const item = candidatesById.get(id)!;
    return {
      ...item,
      rrfScore,
      denseRank: dense.indexOf(id) + 1 || null,
      lexicalRank: lexical.indexOf(id) + 1 || null,
      rerankScore: null as number | null,
      rerankRank: null as number | null,
      score: rrfScore + 0.005 * item.feedback,
      verificationSource: "agent-reported",
    };
  }).sort((a, b) => b.score - a.score || b.similarity - a.similarity || a.id.localeCompare(b.id));

  // Filter contradicted/incompatible candidates on the small shortlist BEFORE adaptive reranking.
  const shortlist = rawShortlist
    .map(item => ({
      ...item,
      applicability: assessApplicability(query, item, { similarity: item.similarity, lexicalRank: item.lexicalRank }),
    }))
    .filter(item => item.applicability.verdict !== "NOT_APPLICABLE");

  let rerankModel: string | undefined;
  const mode = options.rerankMode ?? (options.rerank === false ? "off" : process.env.IMMUNENET_RERANK_MODE === "always" || process.env.IMMUNENET_RERANK_MODE === "off" ? process.env.IMMUNENET_RERANK_MODE : "adaptive");
  const first = shortlist[0];
  const second = shortlist[1];
  const confident = Boolean(first && first.similarity >= 0.80 && (!second || first.similarity - second.similarity >= 0.08) && (first.lexicalRank === 1 || first.similarity >= 0.84));
  const reranked = Boolean(shortlist.length && mode !== "off" && inference.rerank && (mode === "always" || !confident));
  let candidates = shortlist.filter(item => item.similarity >= minSimilarity);
  let rerankMs = 0;
  let tier: "L2" | "L3" = "L2";
  if (reranked && inference.rerank) {
    tier = "L3";
    const rerankSet = shortlist.slice(0, 5);
    const rerankStart = performance.now();
    const ranked = await inference.rerank(queryText, rerankSet.map(item => ({ id: item.id, text: fixDocument(item) })));
    rerankMs = performance.now() - rerankStart;
    const scores = new Map(ranked.map(row => [row.id ?? rerankSet[row.index]?.id, row.score]));
    if (ranked.length !== rerankSet.length || rerankSet.some(item => !Number.isFinite(scores.get(item.id)))) {
      throw new Error("SIE returned incomplete reranker scores");
    }
    rerankModel = ranked[0]?.provenance.modelId;
    candidates = rerankSet.map(item => ({ ...item, rerankScore: scores.get(item.id)! }))
      .sort((a, b) => b.rerankScore - a.rerankScore || b.score - a.score)
      .map((item, index) => ({ ...item, rerankRank: index + 1, score: item.rerankScore + 0.05 * item.feedback }))
      .filter(item => item.rerankScore >= minRerankScore)
      .sort((a, b) => b.score - a.score);
  }

  const assessed = candidates
    .map(({ feedback: _feedback, ...item }) => {
      const applicability: ApplicabilityAssessment = item.rerankScore !== null
        ? assessApplicability(query, item, { similarity: item.similarity, rerankScore: item.rerankScore, lexicalRank: item.lexicalRank })
        : item.applicability;
      return { ...item, applicability };
    })
    .filter(item => item.applicability.verdict !== "NOT_APPLICABLE")
    .slice(0, 3);

  return {
    status: assessed.length ? "CANDIDATES" : "NO_MATCH",
    candidates: assessed,
    search: { provider: "sie", model, reranked, tier, timing: { ...emptyTiming, embedMs, rerankMs, totalMs: performance.now() - started }, ...(rerankModel ? { rerankModel } : {}) },
  };
}
