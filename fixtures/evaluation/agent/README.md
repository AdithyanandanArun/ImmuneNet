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
