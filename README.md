**Workflow** — An engineer hits a bug, searches for a prior fix, and verifies the resolution in the current repository.

**Input** — The observed failure, relevant context, and a local regression check.

**Action** — Reuse an applicable fix or save a newly verified resolution for the next agent. Maintainers can also build, transfer, and distribute pinned regression experiments.

**Proof** — Two production CLI-to-MCP runs verified cross-machine reuse. Pinned replays establish the behavior of the historical cases, and the benchmarks below report retrieval quality and time to a verified fix.

# ImmuneNet

ImmuneNet gives coding agents a shared memory of bug fixes. Connect Claude Code, Codex, or Cursor, then let the agent look up a failure before changing code. The shared record contains the symptom, context, resolution, and the check that passed. A teammate can use that record to investigate or adapt the fix in another repository.

The goal is to reduce **time to a verified fix** when a bug recurs. Cross-machine reuse works in production. The current agent benchmark shows that lookup and feedback can outweigh the time saved on small tasks.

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

1. **Search.** The agent calls `search_fixes` with the symptom and relevant context. It gets up to three candidates, a no-match result, or a search-unavailable result. Search combines SQLite full-text retrieval and SIE embeddings, with reranking when configured.
2. **Verify.** The agent checks whether the candidate applies, adapts it to the current code, and runs a local regression check. It can record `helped` or `failed` with `report_fix_outcome`. Feedback is agent-reported.
3. **Save.** When a new resolution passes its check, the agent calls `save_fix`. The store deduplicates repeated saves. Use `list_fixes` to inspect records and `retire_fix` to remove outdated fixes from recommendations.

The MCP server runs over stdio. A local SQLite store holds fix records and cached vectors. Hosted sync exchanges saved fixes, feedback, and retirements as organization-scoped events backed by PostgreSQL. The agent can continue debugging if lookup is unavailable. [MCP tools, local SIE, and team sync](packages/mcp/README.md)

### Workspaces and the public library

| Workspace | Default sharing |
| --- | --- |
| Personal | Eligible fixes are shared to the public community library. An admin can turn sharing off in Account. |
| Team | Fixes are private to the organization. An admin can opt in to community sharing. |

The public library had **270 open-source fixes from 59 repositories** in the December 5, 2026 snapshot. It is searchable and filterable. The site reads the library count dynamically and shows account and agent setup links after sign-in. Two internal test entries were removed from the public library before that snapshot.

The community filter rejects summaries with detected secrets, email addresses, home paths, or internal hostnames. Keep those details and raw logs out of saved summaries. Eligible submissions are published automatically when sharing is enabled. [Browse the community library](https://immunenet-marketplace.onrender.com/fixes)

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

The disposable-PostgreSQL integration suite covers Personal and Team defaults, admin-only sharing controls, organization isolation, scoped tokens and revocation, the device-code lifecycle, and input size and JSON handling. It also caught the internal-hostname sharing gap. The sanitizer now rejects those hostnames, and the marketplace sends HSTS on HTTPS responses. [Sharing and isolation test](apps/api/test/e2e-sharing-isolation.test.ts) · [Marketplace account tests](apps/marketplace/test/account.test.ts)

## Current benchmark results

### Time to a verified fix

The December 5, 2026 Codex pilot used **gpt-6.2-sol** at low reasoning effort with local SIE. It ran four workflows on each of seven bugs, including three pinned open-source repositories and four small reproductions. Each run used a fresh repository copy. A pass required both the existing tests and the hidden regression check. Total tokens include cached input. Uncached tokens include uncached input and output.

| Workflow | Passed | Median wall time | Median total tokens | Median uncached tokens |
| --- | ---: | ---: | ---: | ---: |
| A · Codex alone | 7/7 | 38.6 s | 106,092 | 13,676 |
| B · Retrieve an existing fix | 7/7 | 45.0 s | 161,779 | 20,979 |
| C · Start with an empty store | 7/7 | 43.0 s | 145,251 | 19,990 |
| C2 · Reuse a fix saved in C | 7/7 | 51.8 s | 166,060 | 20,140 |

The existing-fix workflow retrieved the correct fix in **7/7** runs. The empty-store agent saved a fix in **6/7** runs, and the teammate workflow retrieved the saved fix in **6/7** runs. All three ImmuneNet workflows had higher median wall time and token use in the balanced pilot. On the three real repositories, B was about **4% faster** at the median and used **18% more total tokens**. One run per case and workflow gives a preliminary result.

The first complete repeat, on p-queue, brought the matched set to eight case/repetition groups. On that set the medians were **65.7 s** for A, **69.5 s** for B, **62.8 s** for C, and **64.0 s** for C2. A passed **7/8** and each other workflow passed **8/8**. Each ImmuneNet workflow still used more total and uncached tokens at the median. The small sample, the extra weight on p-queue, and the failed baseline run make the wall-time differences exploratory.

A separate Claude Code Haiku pilot reached **20 runs** on two small reproductions before hitting its usage limit. All 20 passed. The existing-fix median was **23.6 s** versus **23.5 s** for baseline, with **7.8% fewer total tokens** and **10.8% more uncached tokens**. The empty-store and teammate arms were incomplete, so results from the two agents are reported separately.

The Codex follow-up was stopped at **34 of 56 planned runs**. The archived reports include every scored run's measurements. The current benchmark runner covers five ordinary functional bugs and seeds their corresponding fixes. Its runs use a smaller corpus than the archived experiments. [Codex report](fixtures/evaluation/savings/CODEX_REPORT.md) · [Codex data](fixtures/evaluation/savings/codex-results.json) · [Claude report](fixtures/evaluation/savings/REPORT.md) · [Claude data](fixtures/evaluation/savings/results.json) · [Benchmark runner](scripts/bench-savings.mjs)

### Where lookup time goes

- On two known hits with a seeded 58-fix store and local SIE, six reranked MCP searches took **1.54–1.92 s**. Reranking accounted for **1.21–1.60 s** of each lookup. Four embed-only searches took **0.24–0.28 s** and still ranked the expected fix first. This experiment covered two known hits.
- In the instrumented HTTP fixture, the outcome write itself took **7 ms**. The agent spent **6.4 s** from its final command to turn completion with the outcome report in that interval, versus **4.4 s** in the baseline. Both passed. End-to-end times were **39.9 s** with ImmuneNet and **39.2 s** without it.
- The production runs measured **roughly 7–12 s** for successful retrieval. The production timing includes synchronization and remote inference. The hosted breakdown is still open.

The next performance test is a short response for high-confidence matches, reranking for ambiguous matches, and optional feedback after verification. Repeated, matched runs on real repositories will measure the time to a verified fix, with retrieval accuracy and false positives checked alongside speed.

### Retrieval quality

- **Repository retrieval ablation.** Across four frozen repository pairs, including held-out Qyu, the reported chunk-level recall@5 and MRR were `0/4` and `0.092` for lexical search, `1/4` and `0.178` for dense search without reranking, and `2/4` and `0.263` for full SIE retrieval. The full arm took 8.5 s warm across all four pairs. [Ablation results](fixtures/evaluation/retrieval/README.md)
- **Three-way file ranking.** Lexical search reached MRR `0.254` and recall@5 `3/4`. Full SIE reached MRR `0.327` and recall@5 `3/4` at 2.2 s warm per pair with zero frontier calls. The frontier-only agent scored MRR `1.000` on named public repositories and `0.350` on the anonymized control. [Comparison results](fixtures/evaluation/comparison/README.md)
- **600-fix search benchmark.** Full hybrid retrieval found the expected fix first for all 24 synthetic positive queries. Warm median lookup was **408.8 ms** with reranking and **60.0 ms** in the dense-only arm. The hybrid arm returned candidates for five of six hard same-symptom near misses and zero of six unrelated queries. [Scale benchmark and full results](fixtures/evaluation/fix-memory/README.md)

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

`npm run verify` typechecks, builds, and runs the workspace and marketplace suites with an isolated test home. The separate API integration suite needs Docker for disposable PostgreSQL. The December 5, 2026 check passed **270 workspace tests** and **15 API tests**. Use `npm exec --offline -- immunenet --help` to explore the local CLI or `npm run pack:cli` to build an installable tarball.

The GitHub Verify workflow also checks the API, worker, and runner isolation. Verified pushes to `main` trigger deployment of the API and marketplace to Render. Idle hosted services can add cold-start latency. [Verify workflow](.github/workflows/verify.yml) · [Regression check workflow](.github/workflows/immunenet-check.yml) · [Compose and operations](docs/operations/README.md) · [Render deployment](docs/operations/CLOUD_DEPLOY.md) · [Marketplace](apps/marketplace/README.md)

[Technical design PDF](docs/Immunenet_Technical_Design.pdf) · [Execution plan](docs/EXECUTION_PLAN.md) · [Release demo](docs/demo/README.md)

## License

Released under the [MIT License](LICENSE).

Superlinked has permission to republish this project as an example.
