import type { InferenceClient } from "@immunenet/inference";
import type { SavedFix } from "./fix-store.ts";

// shortcut: use the tested MiniLM cosine cutoff until a larger set of real queries can calibrate it.
const minSimilarity = 0.60;
const maxCandidates = 3;

function normalized(vector: Float32Array): number[] {
  const magnitude = Math.hypot(...vector);
  if (!magnitude || !Number.isFinite(magnitude)) throw new Error("SIE returned an unusable embedding");
  return Array.from(vector, value => value / magnitude);
}

export async function searchSavedFixes(
  input: { symptom: string; context?: string }, fixes: readonly SavedFix[], inference: Pick<InferenceClient, "embed">,
) {
  const query = [input.symptom, input.context].filter(Boolean).join("\n");
  // Rank with symptom and context only. Resolutions and test reports remain in the local store.
  const texts = fixes.map(({ title, symptom, context }) => `${title}\n${symptom}\n${context}`);
  const { vectors, items } = await inference.embed([query, ...texts], "dense");
  if (vectors.length !== fixes.length + 1 || !vectors[0]) throw new Error("SIE returned incomplete embeddings");
  const queryVector = normalized(vectors[0]);
  const candidates = fixes.flatMap((fix, index) => {
    const vector = vectors[index + 1];
    if (!vector || vector.length !== queryVector.length) throw new Error("SIE returned inconsistent embedding dimensions");
    const similarity = normalized(vector).reduce((sum, value, i) => sum + value * queryVector[i]!, 0);
    return similarity >= minSimilarity ? [{ ...fix, similarity: Math.min(1, similarity), verificationSource: "agent-reported" }] : [];
  }).sort((a, b) => b.similarity - a.similarity || a.id.localeCompare(b.id)).slice(0, maxCandidates);
  return {
    status: candidates.length === 0 ? "NO_MATCH" : "CANDIDATES",
    candidates,
    search: { provider: "sie", model: items[0]?.provenance.modelId ?? null },
  };
}
