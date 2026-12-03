import { reciprocalRankFusion } from "@immunenet/engine";
import type { InferenceClient } from "@immunenet/inference";
import { compatibleFixMechanism } from "./fix-mechanism.ts";
import type { FixInput, SavedFix } from "./fix-store.ts";

export const DEFAULT_MIN_SIMILARITY = 0.50;
export const DEFAULT_MIN_RERANK_SCORE = 0.50;
export type SearchableFix = SavedFix;
export type FixSearchInference = Pick<InferenceClient, "embed"> & Partial<Pick<InferenceClient, "rerank">>;

type SearchOptions = {
  model?: string;
  minSimilarity?: number;
  minRerankScore?: number;
  rerank?: boolean;
  lexicalIds?: readonly string[];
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

export async function searchSavedFixes(
  query: { symptom: string; context?: string; rootCause?: string },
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
  const fixes = savedFixes.filter(compatibleFixMechanism(query));
  if (!fixes.length) {
    return {
      status: "NO_MATCH",
      candidates: [],
      search: { provider: "sie", model: options.model ?? null, reranked: false },
    };
  }

  const queryText = [query.symptom, query.context, query.rootCause].filter(Boolean).join("\n");
  const embedded = await inference.embed([queryText], "dense", { isQuery: true });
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
    const batch = await inference.embed(missing.map(fixDocument), "dense", { isQuery: false });
    if (batch.vectors.length !== missing.length) throw new Error("SIE returned incomplete embeddings");
    for (const [i, { id }] of missing.entries()) {
      const vector = normalized(batch.vectors[i]!);
      if (vector.length !== queryVector.length) throw new Error("SIE returned inconsistent embedding dimensions");
      vectors.set(id, vector);
      options.putVector?.(id, vector);
    }
  }

  const candidatesById = new Map(fixes.map(fix => {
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
  const shortlist = [...reciprocalRankFusion([dense, lexical])].map(([id, rrfScore]) => {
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

  let rerankModel: string | undefined;
  const reranked = Boolean(shortlist.length && options.rerank !== false && inference.rerank);
  let candidates = shortlist.filter(item => item.similarity >= minSimilarity);
  if (reranked && inference.rerank) {
    const rerankSet = shortlist.slice(0, 10);
    const ranked = await inference.rerank(queryText, rerankSet.map(item => ({ id: item.id, text: fixDocument(item) })));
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

  return {
    status: candidates.length ? "CANDIDATES" : "NO_MATCH",
    candidates: candidates.slice(0, 3).map(({ feedback: _feedback, ...item }) => item),
    search: { provider: "sie", model, reranked, ...(rerankModel ? { rerankModel } : {}) },
  };
}
