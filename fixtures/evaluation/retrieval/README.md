# Retrieval ablation: vaccine → repository

The harness checks whether ranking a pinned repository against a vaccine puts the code that the fix actually touched
near the top. It covers only the retrieval step (G2). It is **not** the frontier-agent A/B/C comparison from the
execution plan. No frontier model was available, so that arm has not been run.

```sh
SIE_BASE_URL=http://127.0.0.1:18080 SIE_ALLOW_INSECURE_HTTP=true \
SIE_EMBED_MODEL=sentence-transformers/all-MiniLM-L6-v2 \
SIE_EXTRACT_MODEL=urchade/gliner_multi-v2.1 \
SIE_RERANK_MODEL=cross-encoder/ms-marco-MiniLM-L-6-v2 \
node fixtures/evaluation/retrieval/run.ts '{"p-queue-source":"<clone>","qyu-transfer":"<clone>","swr-source":"<clone>","async-cache-dedupe-source":"<clone>"}'
```

SIE runs as the pinned local server image listed in `packages/inference/README.md`. `cases.json` froze the
labels before any ranking ran: the relevant files are the non-test source files that each upstream fix changed, or
the Qyu implementation cited by the transfer decision. Every arm uses the same snapshot, the same limits, and
`maxDocuments` 5000 (the swr snapshot has 3,721 chunks, above the 2,000 default).

| Arm | Retrieval | recall@1 | recall@5 | MRR |
| --- | --- | --- | --- | --- |
| B-lexical | BM25 only | 0/4 | 0/4 | 0.070 |
| C-dense-norerank | BM25 + dense, reciprocal rank fusion | 0/4 | 1/4 | 0.153 |
| C-full | BM25 + dense + SIE cross-encoder rerank of the top 20 | 0/4 | 2/4 | 0.221 |

First relevant rank per pair (B / dense / full): p-queue 8 / 16 / 19, swr 16 / 2 / 3,
async-cache-dedupe 11 / 20 / 2. Qyu: not ranked in any arm.

## Caveats

- Four pairs are too few for statistical claims; the table shows direction only. Only Qyu is held out, and every
  arm misses it. All of its top candidates are `src/qyu.spec.ts` cancellation tests, which are useful
  applicability evidence but not the labeled implementation file. The labels were not changed after the run.
- Reranking hurt on p-queue: its top results are README sections that describe abort behavior.
- Timing is confounded. Within each pair the arms run in the order B, dense, full, so the full arm reuses
  embeddings that the dense arm already cached. The "warm" pass did not reliably hit the client cache: dense
  times barely changed, probably because the bounded content cache evicts between pairs. The server models were
  already loaded in both passes. Read the wall times as rough upper bounds, not as cold-versus-warm measurements.
- Usage and cost are unknown: the local server reported no usage for any of the 435 requests (`budget` in
  `results.json`).
