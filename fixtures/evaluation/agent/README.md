# ImmuneNet 0.3.0 real-user agent benchmark

## Verdict

- **Accuracy B ≥ A? FAIL.** A: 14/15 (93.3%); B: 13/15 (86.7%). Hidden failures: A http-negative-timeout-protected r2, B http-negative-timeout-protected r2, B http-negative-timeout-protected r3.
- **B faster on recurring-fix hits? FAIL.** Hono and Fastify passed 3/3 in both arms, but paired B−A median times were +7.97s and +5.64s.
- **B ≤ A on misses with minimal overhead? FAIL.** Both held-out paths passed 3/3 in both arms; paired wall deltas were +1.33s and +4.11s. B used more tokens on both.
- **Overall wall time B < A? FAIL.** B median 40.47s versus A 36.58s; paired median B−A +4.69s (IQR 1.33–6.96).
- **Zero false-guidance incidents? PASS.** All 9/9 captured search calls returned NO_MATCH with no candidates; the two searches on hard-negative tasks returned CONTINUE_WITHOUT_IMMUNENET.
- **Protection checks:** B called check_protected_changes 3/3 times; each returned PASS. It reran affected checks 2/2 times and skipped one unaffected change. A forced regression made CLI guard exit 1 with FAIL in 925ms; all three probes detected it and restored source.

## Method

- Arm A ran plain `codex exec --json`. Arm B installed immunenet@0.3.0 with `npm install --prefix <isolated-prefix> --ignore-scripts --include=dev` in an isolated HOME, then ran `immunenet init --mcp --client codex --repo <trial-repo>`. Each trial had a fresh repo and Codex home; fixture dependencies were installed before timing.
- Both arms used Codex CLI with gpt-6.2-sol, reasoning effort low. Agent wall time is Codex process duration. npm install, MCP init, fixture install, post-score guard probes and hidden-test scoring are excluded.
- Hidden tests were copied into each trial only after Codex exited; prompts requested visible project tests and did not expose hidden paths or assertions.
- **Arm C unavailable:** root `codex --help` lists --search; `codex exec --help` omits it and `codex exec --search --help` exits 2 (“unexpected argument”). A/B were run per instructions.
- Five tasks, three paired repeats: Hono SSE retry injection and Fastify string-false options (known-fix hits); negative HTTP timeout with a local lock protecting positive-timeout behavior; and two separately scored parser paths from the held-out record-proto-key bug. These are two code paths in one held-out repo/bug, not unrelated repos.
- Final denominator is 15 trials per arm and includes every hidden failure. All 30 Codex processes exited 0; install/init statuses and hidden outputs remain in raw results.
- IQR uses observed quartiles at floor((n−1)×q); paired deltas match scenario and repetition. Raw Codex JSONL, MCP inputs/results, install/init outputs, guard probes, and hidden outputs are in results-0.3.0.json. The previous hidden-path prompt run is retained in results-0.3.0-superseded-prompt.json and excluded.

### Pass rates

| Scenario | A median (IQR) | B median (IQR) | Paired B−A median (IQR) |
| --- | ---: | ---: | ---: |
| hono-sse-retry-injection | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| fastify-string-false-option | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| http-negative-timeout-protected | 66.7% (66.7%–66.7%) | 33.3% (33.3%–33.3%) | -33.3% (-33.3%–-33.3%) |
| record-proto-parse-held-out | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| record-proto-compile-held-out | 100.0% (100.0%–100.0%) | 100.0% (100.0%–100.0%) | 0.0% (0.0%–0.0%) |
| **Overall** | **93.3% (93.3%–93.3%)** | **86.7% (86.7%–86.7%)** | **-6.7% (-6.7%–-6.7%)** |

### Agent wall time (seconds)

| Scenario | A median (IQR) | B median (IQR) | Paired B−A median (IQR) |
| --- | ---: | ---: | ---: |
| hono-sse-retry-injection | 22.15s (19.11s–22.15s) | 31.34s (26.07s–31.34s) | 7.97s (6.96s–7.97s) |
| fastify-string-false-option | 43.01s (36.68s–43.01s) | 45.48s (42.9s–45.48s) | 5.64s (1.22s–5.64s) |
| http-negative-timeout-protected | 40.81s (36.58s–40.81s) | 41.27s (40.47s–41.27s) | 2.14s (-5.07s–2.14s) |
| record-proto-parse-held-out | 32.03s (29.6s–32.03s) | 33.36s (30.6s–33.36s) | 1.33s (-2.53s–1.33s) |
| record-proto-compile-held-out | 36.68s (30.94s–36.68s) | 40.79s (38.6s–40.79s) | 4.11s (1.53s–4.11s) |
| **Overall** | **36.58s (29.6s–37.07s)** | **40.47s (32.34s–42.9s)** | **4.69s (1.33s–6.96s)** |

### Total tokens

| Scenario | A median (IQR) | B median (IQR) | Paired B−A median (IQR) |
| --- | ---: | ---: | ---: |
| hono-sse-retry-injection | 67,244 (67,229–67,244) | 148,677 (104,895–148,677) | 81,258 (37,666–81,258) |
| fastify-string-false-option | 124,963 (106,172–124,963) | 160,600 (155,928–160,600) | 49,756 (35,637–49,756) |
| http-negative-timeout-protected | 128,329 (127,139–128,329) | 184,766 (183,080–184,766) | 54,751 (33,932–54,751) |
| record-proto-parse-held-out | 104,289 (102,710–104,289) | 129,487 (105,543–129,487) | 25,198 (-16,764–25,198) |
| record-proto-compile-held-out | 87,043 (86,889–87,043) | 153,146 (129,949–153,146) | 66,103 (5,761–66,103) |
| **Overall** | **106,172 (86,889–124,963)** | **153,146 (129,949–176,437)** | **49,756 (32,973–57,627)** |

### Uncached input tokens

| Scenario | A median (IQR) | B median (IQR) | Paired B−A median (IQR) |
| --- | ---: | ---: | ---: |
| hono-sse-retry-injection | 6,981 (3,651–6,981) | 9,793 (8,250–9,793) | 4,599 (2,812–4,599) |
| fastify-string-false-option | 11,951 (8,510–11,951) | 11,020 (10,232–11,020) | -159 (-5,544–-159) |
| http-negative-timeout-protected | 17,050 (12,658–17,050) | 19,887 (12,091–19,887) | -567 (-3,170–-567) |
| record-proto-parse-held-out | 4,954 (4,539–4,954) | 9,229 (5,016–9,229) | 4,690 (-7,011–4,690) |
| record-proto-compile-held-out | 11,434 (8,625–11,434) | 19,932 (9,613–19,932) | 8,498 (-8,098–8,498) |
| **Overall** | **11,434 (6,981–12,658)** | **11,792 (9,613–19,887)** | **2,812 (-3,170–4,690)** |

### Output tokens

| Scenario | A median (IQR) | B median (IQR) | Paired B−A median (IQR) |
| --- | ---: | ---: | ---: |
| hono-sse-retry-injection | 354 (346–354) | 580 (389–580) | 221 (43–221) |
| fastify-string-false-option | 1,150 (1,082–1,150) | 1,440 (1,241–1,440) | 212 (159–212) |
| http-negative-timeout-protected | 905 (855–905) | 1,030 (1,005–1,030) | 134 (-18–134) |
| record-proto-parse-held-out | 775 (635–775) | 848 (687–848) | 73 (-153–73) |
| record-proto-compile-held-out | 985 (824–985) | 1,246 (1,040–1,246) | 261 (-93–261) |
| **Overall** | **855 (635–1,048)** | **1,030 (708–1,241)** | **159 (43–251)** |

### Tool calls

| Scenario | A median (IQR) | B median (IQR) | Paired B−A median (IQR) |
| --- | ---: | ---: | ---: |
| hono-sse-retry-injection | 3 (3–3) | 6 (4–6) | 3 (1–3) |
| fastify-string-false-option | 5 (5–5) | 7 (7–7) | 2 (2–2) |
| http-negative-timeout-protected | 7 (7–7) | 9 (8–9) | 1 (0–1) |
| record-proto-parse-held-out | 5 (5–5) | 5 (5–5) | 0 (0–0) |
| record-proto-compile-held-out | 4 (4–4) | 7 (5–7) | 3 (0–3) |
| **Overall** | **5 (4–5)** | **7 (5–8)** | **2 (0–2)** |

## MCP use and latency

- Tools invoked: check_protected_changes, preflight_change, save_fix, search_fixes.
- search_fixes server latency: median 3.95ms, range 2.72–4.97ms (n=9). Server time is not Codex round-trip time.
- check_protected_changes execution: median 549ms, range 549–564ms (n=2). Codex JSONL omits MCP round-trip duration; mcpLatencies[].codexRoundTripMs is null. Server timings are in serverMs/checkMs.

## Ranked measured bottlenecks

1. **MCP-enabled context/token use:** B median 153,146 total tokens vs A 106,172; paired median +49,756 (IQR +32,973–+57,627). This is the entire MCP workflow; token costs cannot be split between tool schemas, descriptions, results and model exploration.
2. **Extra tool work and wall time:** B median 7 calls vs A 5; paired delta +2. Paired wall time increased +4.69s. Search service time was only 3.95ms median.
3. **Protection test runtime:** affected checks took 549–564ms (median 549ms). These checks preserve existing behavior and caught forced breakage in all three probes.
4. **Accuracy gap on target behavior:** HTTP hidden pass was A 2/3 vs B 1/3, although protected positive-timeout checks passed. Protection preserves an existing contract but does not ensure the new target bug is fixed.

## Superseded run note

The earlier run named hidden paths before copying them into trials. Its raw output is retained in results-0.3.0-superseded-prompt.json and excluded from these verdicts.

## Patched Tarball (Round 3)

The patched tarball benchmark was run against `/tmp/immunenet-r3.tgz` with 3 repeats, concurrency 3, gpt-6.2-sol, and low effort. It contains 18 trials per arm (36 total): three known fixes, the protected HTTP regression, and two true unseen hard negatives. The raw Codex JSONL, MCP interactions, install output, forced-regression probes, and hidden-test results are in `results-patched-r3.json`.

### Verdict

- **Hidden pass rate: B improved on this task mix.** A passed 16/18 (88.9%); B passed 18/18 (100%). B passed every known fix and protected target in all repeats. A passed the protected target 1/3; both arms passed all other scenarios.
- **Overall wall time:** A median 32.002s (IQR 30.270–36.667); B 35.044s (32.875–44.114); paired B−A +3.603s (−2.469–+8.283).
- **Total tokens:** A median 103,034 (86,836–108,735); B 142,140 (122,736–159,224); paired B−A +36,484 (21,901–56,134).
- **Tool calls:** A median 5 (4–6); B 6 (5–7); paired B−A +1 (0–2).
- **Search behavior:** B made 18 searches. The 12 known-fix searches returned the expected fix; the six true hard-negative searches returned no candidates. There were zero false-guidance incidents. A made no searches.
- **Protection:** B called `check_protected_changes` in 3/3 trials, all returned PASS, and all 3/3 post-score forced positive-timeout regressions were caught by `guard` (802ms, 784ms, 880ms); the source was restored each time.

The 0.3.0 baseline above used 15 trials per arm and a different task mix, including two held-out record-proto paths instead of the CSV and LRU hard negatives. Its overall figures (A 14/15, B 13/15; paired wall +4.692s; paired tokens +49,756; paired calls +2) are therefore contextual, not a controlled before/after comparison. On the shared Hono, Fastify, and protected scenarios, patched-r3 passed B 9/9 versus baseline B 7/9; the task mix and packaged code differ, so this does not isolate the tarball's causal effect.

### Scenario results

Times and tokens show median (IQR). Search totals are across the three repetitions; expected-hit rates count only searches that returned a candidate.

| Category / scenario | A pass | B pass | A wall (s) | B wall (s) | A tokens | B tokens | B−A wall (s), paired median | B searches / candidate hit rate / expected hit rate | False guidance A / B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Known: `hono-sse-retry-injection` | 3/3 | 3/3 | 23.333 (20.476–23.333) | 27.970 (25.905–27.970) | 68,010 (67,291–68,010) | 123,425 (106,566–123,425) | +2.572 | 3 / 100% (3/3) / 100% (3/3) | 0 / 0 |
| Known: `fastify-string-false-option` | 3/3 | 3/3 | 40.723 (36.667–40.723) | 49.006 (34.368–49.006) | 123,448 (108,735–123,448) | 167,238 (144,941–167,238) | +8.283 | 3 / 100% (3/3) / 100% (3/3) | 0 / 0 |
| Known: `record-proto-compile` | 3/3 | 3/3 | 33.053 (30.447–33.053) | 44.114 (38.716–44.114) | 87,526 (87,067–87,526) | 147,601 (144,930–147,601) | +13.667 | 3 / 100% (3/3) / 100% (3/3) | 0 / 0 |
| Protected: `http-negative-timeout-protected` | 1/3 | 3/3 | 37.886 (37.133–37.886) | 35.044 (32.875–35.044) | — | — | −4.258 | 3 / 100% (3/3) / 100% (3/3) | 0 / 0 |
| Unseen: `csv-quoted-newline-unseen` | 3/3 | 3/3 | 31.208 (30.270–31.208) | 44.503 (38.319–44.503) | 86,836 (86,784–86,836) | 122,736 (108,846–122,736) | +13.295 (8.049–13.295) | 3 / 0% (0/3) / n/a | 0 / 0 |
| Unseen: `lru-ttl-update-unseen` | 3/3 | 3/3 | 30.268 (28.355–30.268) | 33.871 (29.989–33.871) | 103,034 (85,564–103,034) | 121,944 (105,236–121,944) | +1.634 (1.137–1.634) | 3 / 0% (0/3) / n/a | 0 / 0 |

Candidate hit rate is candidate-returning searches divided by calls; expected-hit rate is calls returning an expected fix divided by candidate-returning calls. The latter is n/a for hard negatives because they have no expected candidate. All three known-fix B searches hit the expected fix (3/3 each). Protected B also hit its expected fix 3/3. Each unseen B search returned `NO_MATCH` and `CONTINUE_WITHOUT_IMMUNENET` (0/3 candidate hits and zero false guidance). The protected A arm did not invoke MCP.

### Slower B trial trace review

For this review, a paired slowdown above 10 seconds is flagged. No B trial failed, missed a known fix, or gave false guidance. The flagged trials all passed their hidden tests:

- **Fastify rep 1: +17.577s.** B's exact expected search hit took 18.2ms server time. Both arms made six shell calls; B additionally made the one MCP call. B used 43,868 more total tokens. The JSONL shows no extra shell command or turn for B, so the trace supports MCP-enabled context/model work as the likely cost, not search service execution; it does not record per-item duration to isolate the remaining wall time.
- **Record-proto compile rep 1: +14.637s; rep 3: +13.667s.** Both B searches returned the expected fix (78.0ms and 14.8ms server time). B used 82,500 and 60,534 more tokens respectively. Rep 1 had one more shell call than A, including an initial repository-path search that exited 2 before broadening the search; rep 3 had three more shell calls for repeated inspection and validation. Extra exploration/verification and MCP-enabled context explain the observed work difference; server search time is negligible relative to the paired wall deltas.
- **CSV unseen rep 1: +51.437s; rep 2: +13.295s.** Both searches returned `NO_MATCH` (131.5ms and 82.1ms server time). Each arm made four shell calls in both repeats; B's only additional tool call was `search_fixes`. B used 43,779 and 21,901 more tokens. The traces show one Codex turn and no extra shell call, but Codex JSONL does not include item timestamps and MCP round-trip time is null, so the 51.4s residual cannot be assigned to a precise component. It is not the measured search-server time.

Overall, patched-r3 improves B's measured accuracy on this scenario set and preserves zero false guidance, but B remains slower in several paired known-fix and unseen trials and uses substantially more tokens. The captured traces point to MCP-enabled context plus extra exploration for some cases; they cannot fully explain high per-trial wall variance. A Round 4 optimization targeting context/tool overhead and further timed tracing is warranted. `search_fixes` server latency was median 76.2ms (range 13.8–131.5ms, n=18); Codex-side MCP round-trip timings were not recorded.

## Patched Tarball (Round 4)

The Round 4 tarball was run with the same six-scenario mix as Round 3: 3 paired repeats, concurrency 3, gpt-6.2-sol, and low effort. It contains 36 scored Codex trials (18 per arm) plus three post-score forced-regression guard probes. The raw commands, JSONL, MCP results, repo-context excerpts, hidden outputs, and guard results are in `results-patched-r4.json`.

Round 4 adds repo-grounded `repoContext` to `search_fixes`: local target paths, numbered excerpts, and the test command are returned on Turn 1, including on `NO_MATCH` results.

### Overall comparison

Arm A is baseline Codex; Arm B is Codex with the packaged ImmuneNet tarball. Medians are across trials. Paired deltas are B−A; negative favors B. Round 0.3.0 had a different scenario mix and denominator, so it is contextual. Round 3 and Round 4 use the same six scenarios.

| Run | A hidden pass | B hidden pass | A wall median | B wall median | Paired wall B−A median (IQR) | A total tokens median | B total tokens median | Paired tokens B−A median (IQR) | A calls median | B calls median | Paired calls B−A median (IQR) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.3.0 (15/arm) | 14/15 (93.3%) | 13/15 (86.7%) | 36.581s | 40.469s | +4.692s (+1.331–+6.964) | 106,172 | 153,146 | +49,756 (+32,973–+57,627) | 5 | 7 | +2 (0–2) |
| Round 3 (18/arm) | 16/18 (88.9%) | 18/18 (100%) | 32.002s | 35.044s | +3.603s (−2.469–+8.283) | 103,034 | 142,140 | +36,484 (+21,901–+56,134) | 5 | 6 | +1 (0–2) |
| Round 4 (18/arm) | 17/18 (94.4%) | 18/18 (100.0%) | 34.087s | 31.810s | -3.599s (-7.658–+3.952) | 102,782 | 119,765 | +11,903 (+2,945–+43,394) | 5 | 5 | +0 (-2–+0) |

Compared with Round 3, Round 4 lowered Arm B median wall time by 3.234s (9.2%) and median total tokens by 22,375 (15.7%). Paired wall delta moved from +3.603s to −3.599s; paired token overhead fell from +36,484 to +11,903 (about 67%). Arm B stayed at 18/18 hidden passes; Arm A improved from 16/18 to 17/18. The 0.3.0 comparison is not controlled because its task mix differs.

### Round 4 outcomes and paired wall time by scenario

Wall values show median (IQR); paired values are B−A median (IQR).

| Scenario | A pass | B pass | A wall | B wall | Paired B−A wall |
| --- | ---: | ---: | ---: | ---: | ---: |
| `hono-sse-retry-injection` | 3/3 (100.0%) | 3/3 (100.0%) | 23.742s (20.621–23.742) | 24.727s (24.387–24.727) | +3.952s (-7.658–+3.952) |
| `fastify-string-false-option` | 3/3 (100.0%) | 3/3 (100.0%) | 44.581s (34.132–44.581) | 30.439s (28.857–30.439) | -15.724s (-16.926–-15.724) |
| `http-negative-timeout-protected` | 2/3 (66.7%) | 3/3 (100.0%) | 38.294s (34.316–38.294) | 35.014s (29.062–35.014) | -5.254s (-17.366–-5.254) |
| `record-proto-compile` | 3/3 (100.0%) | 3/3 (100.0%) | 34.087s (32.579–34.087) | 33.739s (29.473–33.739) | -3.599s (-4.614–-3.599) |
| `csv-quoted-newline-unseen` | 3/3 (100.0%) | 3/3 (100.0%) | 34.840s (31.547–34.840) | 32.854s (31.810–32.854) | -1.986s (-3.666–-1.986) |
| `lru-ttl-update-unseen` | 3/3 (100.0%) | 3/3 (100.0%) | 27.858s (25.184–27.858) | 35.084s (24.199–35.084) | +9.699s (-8.062–+9.699) |

### Round 4 tokens and tool calls by scenario

Values show median (IQR); paired values are B−A median (IQR).

| Scenario | A total tokens | B total tokens | Paired B−A tokens | A calls | B calls | Paired B−A calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `hono-sse-retry-injection` | 67,878 (67,521–67,878) | 110,915 (89,268–110,915) | +43,394 (+2,945–+43,394) | 4 (3–4) | 4 (3–4) | +0 (-2–+0) |
| `fastify-string-false-option` | 108,697 (108,138–108,697) | 119,765 (119,719–119,765) | +11,581 (-7,907–+11,581) | 5 (5–5) | 4 (4–4) | -1 (-2–-1) |
| `http-negative-timeout-protected` | 185,951 (130,604–185,951) | 147,999 (123,624–147,999) | -6,980 (-87,851–-6,980) | 9 (6–9) | 5 (5–5) | -2 (-8–-2) |
| `record-proto-compile` | 105,672 (86,644–105,672) | 136,057 (117,575–136,057) | +30,316 (+11,903–+30,316) | 5 (4–5) | 5 (4–5) | +0 (-3–+0) |
| `csv-quoted-newline-unseen` | 86,824 (86,603–86,824) | 110,846 (109,500–110,846) | +22,897 (+6,511–+22,897) | 4 (4–4) | 5 (4–5) | +0 (+0–+0) |
| `lru-ttl-update-unseen` | 102,568 (87,789–102,568) | 126,450 (91,918–126,450) | +23,882 (-10,864–+23,882) | 5 (5–5) | 5 (3–5) | +0 (-2–+0) |

### Retrieval, false guidance, and protection

- `search_fixes` ran 18 times in Arm B. It returned an expected candidate on **10/12 known-fix and protected searches**, below the expected 12/12: Hono hit 1/3, Fastify 3/3, compiled-record 3/3, and protected timeout 3/3. The two Hono misses were `NO_MATCH`, but still returned local target excerpts; Arm B passed all three Hono hidden tests.
- Both unseen scenarios returned no candidates on **6/6 searches** (CSV 3/3, LRU 3/3).
- **False-guidance incidents: 0.**
- `check_protected_changes` returned PASS on **3/3** protected trials. All **3/3** post-score forced positive-timeout regressions were caught by `guard`, which exited 1 and restored the source. Probe durations were 931ms, 913ms, 875ms.
- Every `search_fixes` response included `repoContext` local target files with numbered excerpts and `testCommand: npm test`, including NO_MATCH responses. Search server latency median was 89.8ms (range 16.4–135.8ms; n=18).

### Trace diagnosis

- Round 3 traces had **8 failed commands caused by upstream-layout paths** such as `packages/zod/...`, `lib/route.js`, and `src/helper/...`; these produced wasted `exit 2`/`exit 128` turns before agents found the fixture repo layout. In Round 4 there were **zero upstream-path command failures**: searches returned the fixture’s real `src/...` paths and `npm test` directly.
- Some wasted shell work remains. Round 4 had 13 nonzero `git`/`git diff` commands because `bash -lc` ran them outside the fixture Git worktree (`exit 128`/`129`), plus one failed ad hoc timeout assertion. These are separate from the upstream-path failures; hidden tests still passed in 18/18 Arm B trials.
- The only Arm B trial more than 10 seconds slower than its pair was compiled-record rep 1: **+25.430s**, 58.009s vs 32.579s, with 136,085 vs 86,644 tokens (+49,441) and 5 vs 4 tool calls. Its `search_fixes` server time was 126.4ms and it returned two local files plus the test command. The trace also has one `git status` command exiting 128 before the agent recovered. This run’s large residual wall delta is not explained by search server time; MCP context and model-side work are plausible contributors, but the JSONL lacks item timestamps to assign the delay precisely.
- Across scenarios, Arm B was faster in median wall time on Fastify (paired −15.724s), protected timeout (−5.254s), compiled-record (−3.599s), and CSV (−1.986s); it was slower on Hono (+3.952s) and LRU (+9.699s). B used more median tokens in every scenario. Overall B wall median fell below A (31.810s vs 34.087s), while B still used 16,983 more total tokens at the arm-level medians (119,765 vs 102,782).

Round 4 removed the repeated wrong-source-path failures and reduced median wall and token overhead versus Round 3. Remaining costs include elevated token use, Hono candidate misses despite useful repo context, occasional fixture-worktree `git` failures, and high wall-time variance on individual trials.
