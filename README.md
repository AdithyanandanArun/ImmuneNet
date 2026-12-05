**Workflow** — An engineer hits a bug, searches for a prior fix, and verifies the resolution in the current repository.

**Input** — The observed failure, relevant context, and a local regression check.

**Action** — Reuse an applicable fix or save a newly verified resolution for the next agent. Maintainers can also build, transfer, and distribute pinned regression experiments.

**Proof** — Two production CLI-to-MCP runs verified cross-machine reuse. Pinned replays establish the behavior of the historical cases, and the benchmarks below report retrieval quality and time to a verified fix.

# ImmuneNet

ImmuneNet gives coding agents a shared memory of bug fixes. Connect Claude Code, Codex, or Cursor, then let the agent look up a failure before changing code. The shared record contains the symptom, context, resolution, and the check that passed. A teammate can use that record to investigate or adapt the fix in another repository.

The goal is to reduce **time to a verified fix** when a bug recurs. Cross-machine reuse works in production. With adaptive L0–L3 retrieval, root-cause applicability filtering, compact top-1 repair artifacts, and optional feedback, paired Codex runs across the three pinned open-source repositories cut total wall time by **24.2%** (`312.7 s` vs `412.5 s`) and total tokens by **23.9%** (`1.40M` vs `1.84M`, median **19.7% fewer**), while eliminating all distractor false positives (**0/12**) on the 600-fix benchmark.

[Website](https://immunenet-marketplace.onrender.com/) · [Community fix library](https://immunenet-marketplace.onrender.com/fixes) · [npm package](https://www.npmjs.com/package/immunenet)

## Quickstart

Use Node.js **24.23+ in the 24.x series** or **26.x**. Run these commands inside the repository you want to connect.

```sh
npm install -g immunenet
immunenet auth login
immunenet init --mcp
immunenet doctor --mcp
```

Sign in or create a workspace in the browser, then pick the workspace for this CLI session. The hosted flow uses browser device login and needs no manually copied API key. Use `immunenet auth status` to check your session and `immunenet auth logout` to revoke it. For a terminal without a browser, use `immunenet auth login --no-browser` and open the displayed URL yourself.

`init --mcp` configures Claude Code, Codex, and Cursor by default. Use `--client claude`, `--client codex`, or `--client cursor` to configure one. For Claude Code, add `--hooks` to enable optional reminders around bug prompts and test commands. Reload the repository in your agent, trust the project configuration, and make sure `immunenet` is on the agent's `PATH`. [MCP setup and troubleshooting](packages/mcp/README.md#quickstart-browser-sign-in-no-api-keys-needed)

## How agents reuse fixes

1. **Search.** The agent calls `search_fixes` with a symptom and/or `rawError` trace (with optional `repoPath` for automatic environment and stack-frame extraction). A local-first L0–L3 pipeline checks exact normalized fingerprints (L0), combines SQLite FTS5 with in-memory cached dense vectors (L1/L2), runs root-cause applicability and contradiction checks on the shortlist, and adaptively invokes reranking (L3) only when top-1 confidence is ambiguous. High-confidence matches return a single compact `APPLY_AND_VERIFY` repair artifact; lookup timeouts fall back cleanly without blocking the agent.
2. **Verify.** The agent adapts the candidate to the current repository and runs a local regression check. Feedback via `report_fix_outcome` is optional and only needed when a suggested fix fails or causes issues, avoiding extra post-verification turns on successful reuse.
3. **Save.** When a new resolution passes its check, the agent calls `save_fix`. The store deduplicates repeated saves and keeps sync non-blocking on local hits. Use `list_fixes` to inspect records and `retire_fix` to remove outdated fixes from recommendations.

The MCP server runs over stdio. A local SQLite store holds fix records and cached vectors, backed by an adaptive routing engine, deterministic repair templates, and a persistent per-repository adapter cache. Hosted sync exchanges saved fixes, feedback, and retirements as organization-scoped events backed by PostgreSQL, with `Server-Timing` instrumentation and bounded LRU caching on the SIE proxy. The agent can continue debugging if lookup is unavailable. [MCP tools, local SIE, and team sync](packages/mcp/README.md)

### Workspaces and the public library

| Workspace | Default sharing |
| --- | --- |
| Personal | Eligible fixes are shared to the public community library. An admin can turn sharing off in Account. |
| Team | Fixes are private to the organization. An admin can opt in to community sharing. |

The public library had **270 open-source fixes from 59 repositories** in the December 5, 2026 snapshot. It is searchable and filterable. The site reads the library count dynamically and shows account and agent setup links after sign-in. Two internal test entries were removed from the public library before that snapshot.

The community filter rejects summaries with detected secrets, email addresses, home paths, internal hostnames, prompt-injection directives, or malicious shell/exfiltration commands. Keep those details and raw logs out of saved summaries. Eligible submissions are published automatically when sharing is enabled. [Browse the community library](https://immunenet-marketplace.onrender.com/fixes)

## Production verification

The production test installed **`immunenet@0.2.0`** fresh from npm and used separate client environments in a throwaway Team workspace. **All 26 steps passed on two consecutive runs**, each taking about 55–57 seconds. [Production test script](scripts/e2e-live.mjs)

| Check | Observed result |
| --- | --- |
| Browser device login and setup | Both clients signed in through the device flow, with approvals issued through the API. The auth file had mode `0600`. MCP and hook setup passed, and `doctor` reported `ok`. |
| Find a known community fix | The Axios negative-timeout fix ranked first in 6.9–9.3 s. |
| Search for a new failure and save its verified fix | Search returned `NO_MATCH` in 0.8–0.9 s. Save took 0.9–1.3 s. |
| Reuse the saved fix on a second client | The second client found it using different wording in 9.6–11.7 s. |
| Feedback, deduplication, and retirement | Feedback was recorded, a repeated save returned `ALREADY_SAVED`, and a retired fix disappeared from search. |
| Session and sharing boundaries | Unauthenticated requests and the revoked CLI token returned HTTP 401. The Team workspace left the public library count unchanged. |

The script logs out its sessions and retires its test fixes. Each run leaves a throwaway account on production and needs access to npm and the hosted services.

```sh
node scripts/e2e-live.mjs
```

The disposable-PostgreSQL integration suite covers Personal and Team defaults, admin-only sharing controls, organization isolation, scoped tokens and revocation, the device-code lifecycle, SIE proxy `Server-Timing` and LRU caching, community contribution safety checks, and input size/JSON handling. [Sharing and isolation test](apps/api/test/e2e-sharing-isolation.test.ts) · [Marketplace account tests](apps/marketplace/test/account.test.ts)

## Current benchmark results

### Time to a verified fix (post-upgrade, real repositories)

After adding local-first L0–L3 adaptive retrieval, in-memory vector caching, shortlist applicability/contradiction filtering, compact top-1 `APPLY_AND_VERIFY` responses, and optional outcome reporting, we re-ran paired **Codex CLI (`gpt-6.2-sol`, low reasoning effort)** benchmarks across all three pinned open-source repositories (`n = 1` per case × arm, local SIE, commit `2363935`). Each run started from a fresh repo snapshot and had to pass both the full upstream test suite and the hidden regression check.

| Repository | Arm A (Codex alone) Wall Time | Arm B (ImmuneNet) Wall Time | Wall Time Savings | Arm A Total / Uncached Tokens | Arm B Total / Uncached Tokens | Total Token Savings |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `sindresorhus/p-queue` (`#241`) | 118.2 s | 120.5 s | -1.9% | 396,222 / 15,038 | 499,454 / 34,942 | -26.1% |
| `mcollina/async-cache-dedupe` (`#164`) | 121.3 s | **66.8 s** | **+45.0%** | 621,701 / 33,925 | **322,001** / 35,921 | **+48.2%** |
| `vercel/swr` (`#4355`) | 173.0 s | **125.4 s** | **+27.5%** | 823,561 / 70,665 | **579,447 / 26,871** | **+29.6%** (**+62.0%** uncached) |
| **Aggregate (sum across 3 repos)** | **412.5 s** | **312.7 s** | **+24.2%** | **1,841,484 / 119,628** | **1,400,902 / 97,734** | **+23.9%** (**+18.3%** uncached) |
| **Aggregate (median)** | **121.3 s** | **120.5 s** | **+0.7%** | **621,701 / 33,925** | **499,454 / 34,942** | **+19.7%** |

All **6/6** runs passed both existing tests and hidden regressions. Arm B achieved **100% retrieval accuracy (3/3 right fix)** with exactly **1 MCP call per repository** (`search=100%`, `right=100%`, `outcome=0%`, `save=0%`), flipping median total token usage on real repositories from **+18% overhead** in the pre-upgrade pilot to **19.7% savings** (**23.9% fewer total tokens** and **24.2% less wall time** across the three repositories). Because `n = 1` per case × arm, single-run variance (such as `p-queue` running 19 commands in Arm B vs 8 in Arm A) remains a confounder; multi-rep runs are the next step. [Upgraded Codex report](fixtures/evaluation/savings/CODEX_UPGRADED_REPORT.md) · [Upgraded Codex data](fixtures/evaluation/savings/codex-upgraded-results.json)

#### Earlier pre-upgrade pilot baseline

The earlier December 5, 2026 pilot (before adaptive reranking, compact top-1 responses, and optional feedback) ran four workflows (`A`, `B`, `C`, `C2`) across seven bugs (three real repositories + four small reproductions) on Codex (`gpt-6.2-sol`, low effort) and a 20-run Claude Code Haiku pilot on two small reproductions. In that baseline, mandatory outcome reporting and unoptimized reranking caused higher median wall time (`45.0 s` vs `38.6 s` on Codex) and `+18%` more total tokens on the three real repositories. [Baseline Codex report](fixtures/evaluation/savings/CODEX_REPORT.md) · [Baseline Codex data](fixtures/evaluation/savings/codex-results.json) · [Claude report](fixtures/evaluation/savings/REPORT.md) · [Claude data](fixtures/evaluation/savings/results.json) · [Benchmark runner](scripts/bench-savings.mjs)

### Where lookup time goes

- **Adaptive L0–L3 lookup.** Exact normalized symptom hits resolve at L0 without remote inference; confident L1/L2 dense+FTS5 hits skip L3 cross-encoder reranking automatically (e.g., `p-queue` matched at similarity `0.845` with `rerankScore: null`), and ambiguous shortlists cap reranking at the top 5 candidates after applicability filtering.
- **Hosted SIE proxy instrumentation & caching.** `apps/api/src/sie-proxy.ts` and `/api/v1/fixes` emit `Server-Timing` (`auth`, `body`, `upstream`, `db`, `total`) and Prometheus latency histograms, with a bounded 512-entry 10-minute LRU cache (`x-immunenet-sie-cache: HIT|MISS|BYPASS`) for deterministic `encode`/`score` responses.
- **Non-blocking local hits & optional feedback.** Local hits return immediately while team sync runs in the background, lookup timeouts fall back cleanly (`CONTINUE_WITHOUT_IMMUNENET`), and skipping `report_fix_outcome` on successful reuse eliminated the extra post-verification turn observed in the pre-upgrade pilot.

### Retrieval quality

- **600-fix search benchmark (post-upgrade).** With shortlist root-cause applicability/contradiction filtering and adaptive L3 reranking (commit `2363935`), hybrid retrieval achieved **24/24 (1.00) Recall@1 / Recall@3 / MRR** and **0/12 (0.0%) distractor false positives** — eliminating all **5/12 (41.7%)** same-domain near-miss false positives from the baseline — while cutting warm hybrid p50 from **408.8 ms to 304.6 ms** and warm p95 from **1742.0 ms to 431.8 ms** (**4.0× faster**). Warm dense-only ran at **60.9 ms p50 / 97.7 ms p95** with **2/12** false positives (down from 7/12). [Scale benchmark and full results](fixtures/evaluation/fix-memory/README.md)
- **Repository retrieval ablation.** Across four frozen repository pairs, including held-out Qyu, the reported chunk-level recall@5 and MRR were `0/4` and `0.092` for lexical search, `1/4` and `0.178` for dense search without reranking, and `2/4` and `0.263` for full SIE retrieval. The full arm took 8.5 s warm across all four pairs. [Ablation results](fixtures/evaluation/retrieval/README.md)
- **Three-way file ranking.** Lexical search reached MRR `0.254` and recall@5 `3/4`. Full SIE reached MRR `0.327` and recall@5 `3/4` at 2.2 s warm per pair with zero frontier calls. The frontier-only agent scored MRR `1.000` on named public repositories and `0.350` on the anonymized control. [Comparison results](fixtures/evaluation/comparison/README.md)

## Repair, protect, and discover

Fix memory answers "has this bug been solved before?". The commands below keep it solved, catch it before it ships, and find variants nobody has reported yet. All repository state lives in `.immunenet/` (commit `immunity.lock.json`; caches and snapshots are git-ignored).

- **Repair with rollback.** `prepare_repair` snapshots the target files, optionally reproduces the failure first (and refuses if the check already passes), and returns the execution path, template guidance, earlier failed attempts, and the callers and protections a change can affect. `verify_repair` runs the regression command argv-only with secrets stripped and test files guarded against modification, rolls back on request, and asks for explicit approval before commits to shared branches. A pass caches the verified adapter, reports an evidence-backed outcome, and records a protection. `rollback_repair` restores the snapshot.
- **Repository immune memory.** Each protection pins a command, the files it watches, the environment hash, and its last evidence. Evidence hashes each watched file together with everything it imports, so unchanged code reuses cached passes at zero cost and a changed helper re-runs every protection that depends on it. `immunenet immunity push|pull` shares verified state across devices; pulled commands stay unresolved until `immunenet immunity approve <digest>`.
- **Preemptive checks.** `preflight_change` (or `immunenet preflight --task "..."`) returns concise constraints from known failures before code is written, filtered to the repository's language. `immunenet guard` re-runs affected protections with exit codes 0 pass, 1 regression, 2 inconclusive, 3 invalid lock. `immunenet init --mcp --hooks` adds Claude Code preflight and post-edit guard hooks; `immunenet init --ci` writes a least-privilege GitHub Actions gate to make a required status check.
- **Failure discovery.** `immunenet discover --scenario .immunenet/scenarios/<name>.mjs` explores timing, interleaving, latency inversion, cancellation, rejection, retry bursts, duplication and state transitions over the repository's own code in an isolated child process, guided by V8 coverage. Confirmed violations are minimized, emitted as standalone `node:test` files, and qualified against `--corrected <checkout>` before they become publishable derivatives. `--protect` registers them with `guard`; `--coordinate` shares the explored schedule ledger with teammates. [Fixture](fixtures/discovery/stale-cache/target/.immunenet/scenarios/cache.scenario.mjs)
- **Collective learning.** `immunenet propagate --enable` opts a repository in; later runs match newly synced fixes against its language, dependencies, behavior and identifiers, and `--run` re-executes what they touch. `report_fix_outcome` records `not_applicable` transfers with a reason, which refines applicability without counting as a defect. `immunenet graph` (or MCP `immunity_graph`) links failure families to fixes, verified reuse, protections and discoveries.
- **Library quality.** `immunenet library stats` reports corpus coverage and gaps. `immunenet library qualify --id <fixId>` replays the fix commit's regression tests on the parent and fixed revisions in a network-less container and records whether the fix reproduces.

## Portable regression experiments

ImmuneNet began as an Infer-a-Thon Track 2 project. It calls a portable regression experiment a *vaccine*. The manifest pins expected behavior, prerequisites, test steps, and pass criteria. A reviewed adapter connects those steps to a repository. The examples focus on JavaScript and TypeScript behavior in Node.js.

| Historical case | Verified repair | Independent transfer |
| --- | --- | --- |
| [p-queue #241 · queued cancellation](fixtures/cases/p-queue-241-queued-abort/README.md) | One-file repair passed the frozen check and all 166 upstream tests. Six bounded evolution variants produced `NO_DISCOVERY`. [Repair](fixtures/cases/p-queue-241-queued-abort/repair/README.md) · [Evolution](fixtures/cases/p-queue-241-queued-abort/evolution/README.md) | [Qyu](fixtures/transfer/queue-cancellation.md#isolated-qyu-transfer-replay), three passing runs, Level 3 qualification |
| [SWR #4355 · stale page completion](fixtures/cases/swr-4355-stale-page/README.md) | One-file repair went from three failures to three passes, with 397/397 non-skipped upstream tests passing serially in a network-isolated run. [Repair](fixtures/cases/swr-4355-stale-page/repair/README.md) | [TanStack Query](fixtures/transfer/stale-completion.md), three passing runs |
| [async-cache-dedupe #164 · duplicate background refresh](fixtures/cases/async-deduplication/README.md) | One-file repair went from three failures to three passes under `verifyReviewedRepair`, with 103/103 offline upstream tests passing. [Repair](fixtures/cases/async-deduplication/repair/README.md) | [stale-while-revalidate-cache](fixtures/transfer/async-deduplication.md), three passing runs |

- **Import.** `immunenet import <github-issue-or-pr-url> --draft` emits a private proposal with source citations, revision pins, changed-file evidence, and review gaps. `--extract` adds SIE-backed source spans when configured. The queued-abort template proposes a schedule. Review it and provide an adapter and replay plan before qualification.
- **Scan.** `immunenet scan --vaccine <manifest.json> --repo <path>` ranks evidence from a pinned local revision. `--sie` adds dense retrieval and reranking. For the supported queued-abort contract, `--binding --json` emits the typed plan and generated Qyu adapter. Applicability remains unknown for unsupported contracts or source shapes. [Generated Qyu replay](fixtures/transfer/queue-cancellation.md#generated-qyu-binding)
- **Distribute and check.** `immunenet sync --registry <origin> --key <public.pem> --repo <path>` verifies Ed25519-signed changes and caches only digests approved in `immunenet.lock.json`. Revocation removes cached manifests and missing or revoked pins produce exit code 2. `immunenet check` replays approved checks at an exact local revision for CI. The host recomputes assertions from the runner's trace, which depends on a reviewed adapter and pinned Docker image. [Required check setup](docs/CHECKS.md)
- **Review and publish.** The writable Compose demo covers approved publication, signed sync across two repositories, side-by-side repair review, worker path-policy enforcement, and revocation with HTTP 410. [Release demo](docs/demo/README.md)

## Develop and self-host

```sh
npm ci --include=dev --ignore-scripts
npm run verify
node --test apps/api/test/*.test.ts
```

`npm run verify` typechecks, builds, and runs the workspace and marketplace suites with an isolated test home. The separate API integration suite needs Docker for disposable PostgreSQL. The December 5, 2026 check passed **319 workspace tests** and **22 API tests**. Use `npm exec --offline -- immunenet --help` to explore the local CLI or `npm run pack:cli` to build an installable tarball.

The GitHub Verify workflow also checks the API, worker, and runner isolation. Verified pushes to `main` trigger deployment of the API and marketplace to Render. Idle hosted services can add cold-start latency. [Verify workflow](.github/workflows/verify.yml) · [Regression check workflow](.github/workflows/immunenet-check.yml) · [Compose and operations](docs/operations/README.md) · [Render deployment](docs/operations/CLOUD_DEPLOY.md) · [Marketplace](apps/marketplace/README.md)

[Technical design PDF](docs/Immunenet_Technical_Design.pdf) · [Execution plan](docs/EXECUTION_PLAN.md) · [Release demo](docs/demo/README.md)

## License

Released under the [MIT License](LICENSE).

Superlinked has permission to republish this project as an example.
