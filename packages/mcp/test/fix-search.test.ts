import assert from "node:assert/strict";
import { test } from "node:test";
import type { InferenceClient } from "@immunenet/inference";
import { searchSavedFixes } from "../src/fix-search.ts";
import type { SavedFix } from "../src/fix-store.ts";

const fix: SavedFix = {
  id: "test-a", createdAt: "2026-12-02T00:00:00Z", title: "Queue cancellation",
  symptom: "An already-aborted task stays pending.", context: "A JavaScript job queue",
  resolution: "Reject the promise before adding the task to the queue.",
  verification: { check: "A local regression test", outcome: "passed" },
};

test("semantic search returns relevant resolutions and only sends bug summaries to SIE", async () => {
  const unrelated = { ...fix, id: "test-b", title: "PDF spacing", symptom: "Headers overlap in a report", context: "PDF printer" };
  const query = { symptom: "Adding a previously cancelled job leaves it unresolved." };
  const inference: Pick<InferenceClient, "embed"> = { async embed(texts, mode) {
    assert.deepEqual(texts, [query.symptom, `${fix.title}\n${fix.symptom}\n${fix.context}`,
      `${unrelated.title}\n${unrelated.symptom}\n${unrelated.context}`]);
    assert.equal(mode, "dense");
    return { mode, vectors: [Float32Array.of(1, 0), Float32Array.of(3, 1), Float32Array.of(1, 3)], items: [] };
  } };
  const result = await searchSavedFixes(query, [fix, unrelated], inference);
  assert.equal(result.status, "CANDIDATES");
  assert.deepEqual(result.candidates.map(candidate => [candidate.id, candidate.resolution, candidate.verificationSource]),
    [[fix.id, fix.resolution, "agent-reported"]]);
});

test("below-threshold scores are a miss and invalid embeddings are a failure", async () => {
  const query = { symptom: "A PDF export changes line spacing." };
  const inference = (vector: Float32Array): Pick<InferenceClient, "embed"> => ({ async embed() {
    return { mode: "dense", vectors: [Float32Array.of(1, 0), vector], items: [] };
  } });
  assert.deepEqual((await searchSavedFixes(query, [fix], inference(Float32Array.of(0, 1)))).candidates, []);
  await assert.rejects(searchSavedFixes(query, [fix], inference(Float32Array.of(0, 0))), /unusable embedding/);
});
