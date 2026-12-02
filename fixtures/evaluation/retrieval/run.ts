// Retrieval ablation for the vaccine -> repository direction.
// Usage: node fixtures/evaluation/retrieval/run.ts '{"<pair id>":"<local clone path>",...}' > results.json
// Arms: B = lexical only; C-norerank = lexical + dense RRF; C = lexical + dense RRF + SIE rerank.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { matchVaccineToRepository } from "../../../packages/engine/src/match/index.ts";
import type { MatchInferenceDriver } from "../../../packages/engine/src/match/types.ts";
import { indexRepository } from "../../../packages/indexer/src/index.ts";
import { createInferenceClient, loadInferenceConfig } from "../../../packages/inference/src/index.ts";
import { parseManifest } from "../../../packages/protocol/src/index.ts";

const root = resolve(import.meta.dirname, "../../..");
const spec = JSON.parse(await readFile(resolve(import.meta.dirname, "cases.json"), "utf8"));
const clones: Record<string, string> = JSON.parse(process.argv[2] ?? "{}");
const config = loadInferenceConfig();
const client = await createInferenceClient({ config });
const calls = { embed: 0, embedTexts: 0, rerank: 0, rerankDocs: 0 };
const driver: MatchInferenceDriver = {
  embed: async (texts, mode, options) => { calls.embed++; calls.embedTexts += texts.length; return client.embed(texts, mode, options); },
  rerank: async (query, docs, options) => { calls.rerank++; calls.rerankDocs += docs.length; return client.rerank(query, docs, options); },
};
const arms = {
  "B-lexical": { inference: undefined, rerank: false },
  "C-dense-norerank": { inference: driver, rerank: false },
  "C-full": { inference: driver, rerank: true },
} as const;

const runs = [];
for (const cache of ["cold", "warm"] as const) {
  for (const pair of spec.pairs) {
    const repoPath = clones[pair.id];
    if (!repoPath) { runs.push({ pair: pair.id, cache, status: "SKIPPED", reason: "NO_LOCAL_CLONE" }); continue; }
    const manifest = parseManifest(JSON.parse(await readFile(resolve(root, pair.vaccine), "utf8")));
    const snapshot = indexRepository({ repoPath, revision: pair.revision });
    for (const [arm, { inference, rerank }] of Object.entries(arms)) {
      const before = { ...calls };
      const started = performance.now();
      let result;
      try {
        result = await matchVaccineToRepository({ manifest, snapshot, inference, options: { rerank, limits: spec.limits } });
      } catch (error) {
        runs.push({ pair: pair.id, split: pair.split, arm, cache, status: "ERROR", error: (error as Error).name + ": " + (error as Error).message.slice(0, 200) });
        continue;
      }
      const ms = Math.round(performance.now() - started);
      const ranked = result.candidates.map((candidate) => candidate.chunk?.path ?? "");
      const first = ranked.findIndex((path) => pair.relevant.includes(path));
      runs.push({
        pair: pair.id, split: pair.split, arm, cache, status: "OK", commit: snapshot.commit, chunks: snapshot.chunks.length,
        firstRelevantRank: first < 0 ? null : first + 1,
        hitAt1: first === 0, hitAt5: first >= 0 && first < 5, reciprocalRank: first < 0 ? 0 : 1 / (first + 1),
        top5: result.shortlist.map((candidate) => `${candidate.chunk?.path}:${candidate.chunk?.startLine}`),
        wallMs: ms,
        calls: { embed: calls.embed - before.embed, embedTexts: calls.embedTexts - before.embedTexts,
          rerank: calls.rerank - before.rerank, rerankDocs: calls.rerankDocs - before.rerankDocs },
      });
    }
  }
}

const summary: Record<string, unknown> = {};
for (const arm of Object.keys(arms)) {
  const scored = runs.filter((run) => run.arm === arm && run.cache === "cold" && run.status === "OK") as any[];
  const errors = runs.filter((run) => run.arm === arm && run.cache === "cold" && run.status !== "OK").length;
  const n = scored.length;
  summary[arm] = {
    pairs: n, errors,
    recallAt1: `${scored.filter((run) => run.hitAt1).length}/${n}`,
    recallAt5: `${scored.filter((run) => run.hitAt5).length}/${n}`,
    mrr: n ? Number((scored.reduce((sum, run) => sum + (run.reciprocalRank ?? 0), 0) / n).toFixed(3)) : null,
  };
}
console.log(JSON.stringify({
  frozen: spec.frozen, labeling: spec.labeling, limits: spec.limits,
  models: { embed: config.models.embed, rerank: config.models.rerank }, budget: client.budgetStatus(),
  note: "SIE server models were already loaded; cold/warm refers to the client content cache only.",
  summary, runs,
}, null, 2));
await client.close();
