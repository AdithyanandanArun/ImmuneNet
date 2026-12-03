# Retrieval ablation: vaccine → repository

The harness checks whether ranking a pinned repository against a vaccine puts the code that the fix actually touched
near the top. It covers only the retrieval step (G2). The frontier-model arm and the three-way A / B / C comparison
are in `fixtures/evaluation/comparison/`.

```sh
SIE_BASE_URL=http://127.0.0.1:18080 SIE_ALLOW_INSECURE_HTTP=true \
SIE_EMBED_MODEL=sentence-transformers/all-MiniLM-L6-v2 \
SIE_EXTRACT_MODEL=urchade/gliner_multi-v2.1 \
SIE_RERANK_MODEL=cross-encoder/ms-marco-MiniLM-L-6-v2 \
node fixtures/evaluation/retrieval/run.ts '{"p-queue-source":"<clone>","qyu-transfer":"<clone>","swr-source":"<clone>","async-cache-dedupe-source":"<clone>"}' > fixtures/evaluation/retrieval/results.json
```

SIE runs as the pinned local server image listed in `packages/inference/README.md`. `cases.json` froze the labels before
any ranking ran: the relevant files are the non-test source files that each upstream fix changed, or the Qyu
implementation cited by the transfer decision. Every arm uses the same snapshot, the same limits, and `maxDocuments`
5000 (the swr snapshot has 3,721 chunks, above the 2,000 default).

## Cache isolation (fixed)

The previous run shared one client across all arms and pairs. That made `C-full` cold reuse `C-dense-norerank`'s
embeddings, and it let the 2,048-entry content cache evict embeddings between pairs, so the "warm" pass did not
reliably hit. That run's cold/warm timings are superseded and are not reported here.

Now each (pair, SIE arm) gets its own `InferenceClient` and its own content cache, sized at 8,192 entries (the swr
snapshot has 3,721 chunks). Its cold pass runs first. The warm pass then runs on that same client, so every warm hit
comes from that arm's own cold pass. Nothing is shared across pairs or arms. Model verification, index building, and
an untimed server warm-up are excluded from the wall times.

Cache lookups confirm the isolation. Every warm pass hit the content cache for every text (1 query plus every chunk)
and sent nothing to SIE for embedding. Each warm ranking matched its cold ranking exactly (`sameRankingAsCold`: all 8
SIE warm passes and all 4 B-lexical warm passes).

| Pair | Chunks | Cache lookups, cold (hit / miss) | Cache lookups, warm (hit / miss) |
| --- | ---: | ---: | ---: |
| p-queue-source | 820 | 0 / 821 | 821 / 0 |
| qyu-transfer | 250 | 0 / 251 | 251 / 0 |
| swr-source | 3,721 | 0 / 3,722 | 3,722 / 0 |
| async-cache-dedupe-source | 1,059 | 0 / 1,060 | 1,060 / 0 |

The extra lookup per pair is the query text.

## Corpus coverage

Qyu's labelled file, `src/QyuBase.ts`, is excluded by the indexer (`excludedByReason`: `secretContent`). The secret
pattern in `packages/indexer/src/index.ts` is case-insensitive and matches TypeScript `private` class members, so
`private whenEmptyDeferred: …` and similar lines trip it. That makes this a false positive, and it is out of scope for
this change. Because the file never reaches ranking, every arm misses Qyu by construction. Its 0 says nothing about
retrieval. The labels are unchanged.

`results.json` records `corpus.relevantMissing` for every run. The `scorable` summary block covers the three pairs
whose labels are all indexed (p-queue, swr, async-cache-dedupe). The swr snapshot also has one `secretContent`
exclusion. That file is unlabelled, and I did not inspect it.

## Quality (cold; warm reproduced the same rankings)

| Arm | Retrieval | recall@1 | recall@5 | MRR |
| --- | --- | --- | --- | --- |
| B-lexical | BM25 only | 0/4 | 0/4 | 0.070 |
| C-dense-norerank | BM25 + dense, reciprocal rank fusion | 0/4 | 1/4 | 0.153 |
| C-full | BM25 + dense + SIE cross-encoder rerank of the top 20 | 0/4 | 2/4 | 0.221 |

Scorable subset (three pairs, Qyu excluded):

| Arm | recall@1 | recall@5 | MRR |
| --- | --- | --- | --- |
| B-lexical | 0/3 | 0/3 | 0.093 |
| C-dense-norerank | 0/3 | 1/3 | 0.204 |
| C-full | 0/3 | 2/3 | 0.295 |

First relevant chunk rank per pair (B / dense / full): p-queue 8 / 16 / 19, swr 16 / 2 / 3,
async-cache-dedupe 11 / 20 / 2. Qyu: not in the corpus. These ranks count chunks, so a file with several chunks
occupies several ranks. The comparison uses file-level ranks.

## Timing: cold vs warm (wall ms, single run per cell)

| Arm | Cold total (4 pairs) | Warm total (4 pairs) | Texts sent to SIE for embedding (cold / warm) | Rerank docs (cold / warm) |
| --- | ---: | ---: | ---: | ---: |
| B-lexical | 242 | 222 | 0 / 0 | 0 / 0 |
| C-dense-norerank | 182,751 | 300 | 5,854 / 0 | 0 / 0 |
| C-full | 180,827 | 8,045 | 5,854 / 0 | 80 / 80 |

Per pair (cold → warm, ms):

| Pair | C-dense-norerank | C-full |
| --- | ---: | ---: |
| p-queue-source | 25,422 → 40 | 26,815 → 1,752 |
| qyu-transfer | 8,631 → 14 | 7,943 → 1,663 |
| swr-source | 113,905 → 193 | 115,864 → 2,331 |
| async-cache-dedupe-source | 34,793 → 53 | 30,205 → 2,299 |

Cold time is dominated by SIE embedding of every chunk on a fresh client. Warm time for C-full is the SIE rerank call
alone (4 calls, 80 documents in total). Cold C-dense and cold C-full differ by 15% or less on every pair, so there is no
visible reuse of server-side embeddings across fresh clients.

## Caveats

- Four pairs are too few for statistical claims. The table shows direction only. The held-out Qyu pair cannot test
  retrieval for the reason given under "Corpus coverage", so only three pairs are scorable.
- Reranking is mixed on the scorable pairs. It hurt p-queue (16 → 19), where the top results are README sections that
  describe abort behaviour. It helped async-cache-dedupe (20 → 2) and left swr slightly worse (2 → 3).
- Each cell is a single measurement with no repeats. Cold SIE times varied between runs of this harness (swr C-full
  cold: 134 s, 136 s, 116 s across three runs), so treat differences under about 15% as noise.
- SIE's internal caching is not directly controlled. The evidence that it is not reused across fresh clients is the
  near-equal cold C-dense and C-full times above, which is indirect.
- SIE reports no usage. `budget` shows `settledCredits` 0 and 386 requests with unknown usage. That is 378 embedding
  batch requests on the cold passes (189 per SIE arm) plus 8 rerank requests (cold and warm). Warm passes sent no
  embedding requests. Cost is unknown.
- The client does not cache rerank results, so warm C-full still makes one SIE rerank call per pair.
