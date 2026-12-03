# A / B / C comparison: vaccine → repository

For the four frozen pairs, does ranking the repository's files put the file that the upstream fix touched near the top?
The three arms differ in what they see and in how they rank:

- **A-frontier-only**: a frontier model with no ImmuneNet retrieval, no chunks, and no repository hints.
- **B-lexical**: ImmuneNet `matchVaccineToRepository`, BM25 only.
- **C-sie-full**: ImmuneNet `matchVaccineToRepository`, SIE dense + reciprocal rank fusion + SIE cross-encoder rerank.

`A-control-blind` is an extra control, not one of the three arms. It is Arm A with paths and exported names replaced by
opaque IDs. It measures how much of Arm A's result depends on recognising the public repositories.

Reproduce (needs the local SIE server and an authenticated `claude` CLI on `PATH`; override the binary with `CLAUDE_BIN`):

```sh
SIE_BASE_URL=http://127.0.0.1:18080 SIE_ALLOW_INSECURE_HTTP=true \
SIE_EMBED_MODEL=sentence-transformers/all-MiniLM-L6-v2 \
SIE_EXTRACT_MODEL=urchade/gliner_multi-v2.1 \
SIE_RERANK_MODEL=cross-encoder/ms-marco-MiniLM-L-6-v2 \
node fixtures/evaluation/comparison/run.ts '{"p-queue-source":"<clone>","qyu-transfer":"<clone>","swr-source":"<clone>","async-cache-dedupe-source":"<clone>"}' > fixtures/evaluation/comparison/results.json
```

## Inputs

- **Frozen**: `fixtures/evaluation/retrieval/cases.json` (sha256 `391d3fa37fec…`, recorded in `results.json`). Pairs,
  revisions, and relevant-file labels are read, never edited.
- **Vaccines**: the same three manifests as the retrieval harness. Qyu uses the p-queue vaccine.
- **Arm A prompt**: the vaccine's title, contract, prerequisites, and exclusions. Then the indexed file list at the
  pinned commit, each path with its exported symbols. Excluded: provenance URLs and SHAs, operations, the experiment
  and oracle, chunk excerpts, and any hint about the repository. The model gets no tools and runs in an empty temporary
  directory with `--no-session-persistence`. It returns `{"files":[...]}` (top 5), with a 60 s timeout per pair.
- **Arm B and C**: the full chunk corpus, `maxDocuments` 5000, identical limits to the retrieval harness.
- **Scoring**: file-level. A file's rank is the position of its first chunk in the arm's ranking. Arm A returns five
  files, so `mrrAt5` is the apples-to-apples MRR. The `mrr` field uses each arm's own list, and B and C use their
  candidate union.

## Results (four pairs, as frozen)

| Metric | A-frontier-only | A-control-blind | B-lexical | C-sie-full |
| --- | ---: | ---: | ---: | ---: |
| recall@1 | 3/4 | 1/4 | 0/4 | 0/4 |
| recall@5 | 3/4 | 2/4 | 2/4 | 2/4 |
| MRR (own list) | 0.750 (top 5 only) | 0.313 (top 5 only) | 0.171 | 0.244 |
| MRR@5 | 0.750 | 0.313 | 0.146 | 0.208 |
| Wall ms, total (mean per pair) | 35,549 (8,887) | 32,911 (8,228) | 245 cold / 240 warm (61 / 60) | 186,707 cold / 7,821 warm (46,677 / 1,955) |
| Model or SIE calls | 4 Claude calls | 4 Claude calls | 0 | 197 SIE requests: 189 embedding batches and 4 rerank calls on cold, 4 rerank calls on warm |
| Input / cache-create / cache-read / output tokens | 1,755 / 19,994 / 45,976 / 441 (68,166 total) | 12 / 17,467 / 48,100 / 156 (65,735 total) | n/a | n/a |
| Reported cost (USD) | 0.137059 | 0.121608 | 0 | unknown (SIE reports no usage) |

Per-pair first relevant file rank (cold):

| Pair (split) | A-frontier-only | A-control-blind | B-lexical | C-sie-full |
| --- | ---: | ---: | ---: | ---: |
| p-queue-source (development) | 1 | 1 | 3 | 7 |
| qyu-transfer (held-out) | not in corpus | not in corpus | not in corpus | not in corpus |
| swr-source (development) | 1 | 4 | 10 | 3 |
| async-cache-dedupe-source (development) | 1 | not ranked | 4 | 2 |

## Scorable subset (three pairs, excluding Qyu)

Qyu's labelled file is excluded by the indexer, so no arm can rank it (see caveats). On the three pairs whose labels are
all indexed:

| Metric | A-frontier-only | A-control-blind | B-lexical | C-sie-full |
| --- | ---: | ---: | ---: | ---: |
| recall@1 | 3/3 | 1/3 | 0/3 | 0/3 |
| recall@5 | 3/3 | 2/3 | 2/3 | 2/3 |
| MRR (own list) | 1.000 | 0.417 | 0.228 | 0.325 |
| MRR@5 | 1.000 | 0.417 | 0.194 | 0.278 |

## Timing and calls

- **Arm A**: one Claude CLI call per pair, 8.1–9.6 s wall each (API time 1.4–5.1 s). Cost is the CLI's reported
  `total_cost_usd`, which includes CLI context overhead on every call (cache creation and reads). A
  `claude-haiku-5-5` usage entry appeared in the first call only, and its cost is included in the total. Cache state
  affects the cost, so the figure is not a clean price per task.
- **Arm B**: BM25 is about 60 ms per pair, cold and warm alike. It makes no SIE calls.
- **Arm C**: each pair uses a fresh client and content cache, so cold time includes embedding every chunk through SIE.
  Warm time is the SIE rerank call alone. The warm pass embedded nothing: all 5,854 texts were served from the client
  cache (cache hits per pair equal the chunk count plus the query). Cold per-pair times were 25.9 s (p-queue), 10.9 s
  (Qyu), 116.0 s (swr) and 33.9 s (async-cache-dedupe). Warm times were 1.7 s, 1.7 s, 2.1 s and 2.3 s.
- **Budget**: `unknownUsageRequests` is 197, and `settledCredits` is 0. SIE reports no usage, so C's cost is unknown.

## Caveats

- **Qyu cannot be scored.** The indexer excludes `src/QyuBase.ts` (the labelled implementation) as `secretContent`. Its
  secret pattern matches TypeScript `private` class members, so this is a false positive in `packages/indexer`. That
  is out of scope here. The label is unchanged. Qyu's 0 in every arm is a corpus-coverage failure, not a ranking
  result, and the `scorableSubset` section excludes it. Fixing the indexer would likely make Qyu scorable, but it
  would also change the pipeline, so that needs an owner decision.
- **Contamination.** p-queue, swr and async-cache-dedupe are public repositories, and Arm A's named file list may let the
  model recognise them. Arm A's recall@1 falls from 3/3 (named) to 1/3 on the scorable pairs (blind), and MRR falls from
  1.000 to 0.417. Read Arm A's lead as mostly recognition plus structure, not as a measure of task skill on unseen
  code. Arms B and C see the same source excerpts as the retrieval harness, so the blind control is not a like-for-like
  comparison for them either.
- **Not the same task.** Arm A sees paths and exported symbols only. It cannot read file bodies, tests, or the README,
  and it has no verifier. Arms B and C score excerpts of every chunk. Arm C's rerank only reorders the top 20 fused
  candidates. B and C's `mrr` also depends on the union of top-30 dense and top-30 lexical chunks, so a relevant file
  outside that union scores 0.
- **Single samples.** Each Arm A pair is one stochastic sample with no repeats. Across three Arm A runs with the same
  prompt (the two earlier ones were superseded during development), recall@1, recall@5 and MRR were identical. The
  lower-ranked files and the cost differed ($0.137 to $0.194). Cold SIE times also varied between retrieval runs
  (swr, Arm C cold: 116 to 136 s across three runs). Treat differences under about 15% as noise.
- **Four pairs.** Three are development pairs and one is held out, which is not enough for statistical claims. The
  numbers show direction only.
