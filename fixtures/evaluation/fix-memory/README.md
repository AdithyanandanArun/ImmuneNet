# Fix memory retrieval benchmark

This fixture measures retrieval over a deterministic 600-fix corpus. It contains 24 labeled positive queries (four per family) and 12 `NO_MATCH` distractors. The query labels and target fixes are defined in `corpus.ts` before the measured run. Six distractors are same-domain near misses; six are unrelated UI issues.

## Reproduce

From the repository root, with the local SIE service available at `http://127.0.0.1:18080`:

```sh
node --experimental-strip-types fixtures/evaluation/fix-memory/run.ts
```

The runner uses the configured `SIE_BASE_URL`, `SIE_EMBED_MODEL`, and `SIE_RERANK_MODEL` when set; otherwise it uses the local URL and the model IDs shown below. It creates a temporary SQLite store, embeds all fixes, runs the queries, writes `results.json`, prints the same JSON, then removes the store. The reranker remains enabled for full search. `warmDenseOnly` disables reranking for comparison.

## Measured result

Measured 2026-12-04 against local SIE using `sentence-transformers/all-MiniLM-L6-v2` (384 dimensions) and `cross-encoder/ms-marco-MiniLM-L-6-v2`; batch size 32, max in-flight 4.

| Pass | Recall@1 | Recall@3 | MRR | Distractor false positives | Query p50 | Query p95 |
|---|---:|---:|---:|---:|---:|---:|
| Cold hybrid + rerank | 24/24 (1.00) | 24/24 (1.00) | 1.00 | 5/12 (41.7%) | 2703.8 ms | 4793.0 ms |
| Warm hybrid + rerank | 24/24 (1.00) | 24/24 (1.00) | 1.00 | 5/12 (41.7%) | 408.8 ms | 1742.0 ms |
| Warm dense-only | 24/24 (1.00) | 24/24 (1.00) | 1.00 | 7/12 (58.3%) | 60.0 ms | 90.2 ms |

The initial 600-document embedding index warm-up took **12,827.95 ms** across 19 SIE calls. Full hybrid reranking returned a candidate for 5 of 6 same-domain near misses and none of the 6 unrelated queries. The near misses intentionally reuse symptoms that match planted fixes while describing a conflicting cause; this exposes a limit in symptom-led matching. Their rerank scores overlap with positive scores, so a global score cutoff would trade away positive recall without cleanly resolving those cases. No search or SQLite optimization was made: the measured warm reranker path dominates latency, while dense-only search is much faster and SQLite did not emerge as a bottleneck.

“Cold” is the first query pass after document embedding, with query embeddings uncached. “Warm” repeats the same queries and benefits from SIE's query embedding cache; reranker calls still run. Query timings include lexical lookup, the 600-vector scan, query embedding when uncached, and reranking when enabled. Full per-query outcomes, returned candidates/scores, and model provenance are in `results.json`.

## Caveats

- The corpus is synthetic, not sampled from production fix history. Its variety and near misses are hand-authored, and its 24 positive targets are deliberately represented in the corpus. These recall and false-positive rates are not production estimates.
- Latency depends on the machine running the local SIE server and its model/runtime state. That host's hardware was not recorded. The observed latency varied substantially between the first and repeated passes; use this run as a reproducible local benchmark, not a hardware-independent service-level guarantee.
- A `NO_MATCH` false positive means the search returned at least one candidate, even when the candidate might still help a human investigate.
