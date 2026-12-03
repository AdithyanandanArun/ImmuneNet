**Workflow** — Engineers repeatedly investigate related behavioural failures across repositories.

**Input** — Historical issues and patches, repository code and tests, and developer tasks.

**Action** — Generate, transfer, verify, repair, evolve and distribute portable regression experiments.

**Proof** — Pinned fail/pass traces, existing test results, and a measured retrieval comparison.

# ImmuneNet

ImmuneNet is an Infer-a-Thon Track 2 project. It calls a portable regression experiment a *vaccine*. A vaccine specifies the expected behaviour, prerequisites, test steps, and pass/fail criteria. A repository-specific adapter connects those steps to the target code.

The MVP focuses on JavaScript and TypeScript concurrency behaviour in Node.js, including stale results, cancelled operations, and duplicate execution where the API promises deduplication.

Run `immunenet init --mcp` (or add `--hooks` for optional Claude Code hooks) after installing the CLI to configure Claude Code, Codex, or Cursor, and run `immunenet doctor --mcp` to verify the setup. Agents can search prior fixes across six bug families, verify and report reuse, and save new resolutions after a passing regression check. [MCP setup and usage](packages/mcp/README.md#remember-and-reuse-bug-fixes)

## Project status

All three historical cases replay from pinned source revisions and now have both scoped verified repairs and independent transfers:

- **Queued cancellation** ([p-queue #241](fixtures/cases/p-queue-241-queued-abort/README.md)): reached Level 3 with an independent [Qyu transfer](fixtures/transfer/queue-cancellation.md#isolated-qyu-transfer-replay) (3× pass) and a [scoped one-file repair](fixtures/cases/p-queue-241-queued-abort/repair/README.md) passing the frozen check and all 166 upstream tests. Bounded evolution searched six variants and recorded `NO_DISCOVERY`.
- **Stale page completion** ([SWR #4355](fixtures/cases/swr-4355-stale-page/README.md)): [scoped one-file repair](fixtures/cases/swr-4355-stale-page/repair/README.md) verified 3× FAIL → 3× PASS with 397/397 non-skipped upstream Jest tests passing serially under `unshare -rn`, plus an independent [`@tanstack/query-core` transfer](fixtures/transfer/stale-completion.md) (3× pass).
- **Duplicate background refresh** ([async-cache-dedupe #164](fixtures/cases/async-deduplication/README.md)): [scoped one-file repair](fixtures/cases/async-deduplication/repair/README.md) verified 3× FAIL → 3× PASS via `verifyReviewedRepair` (`network: none`) with 103/103 offline upstream tests, plus an independent [`stale-while-revalidate-cache` transfer](fixtures/transfer/async-deduplication.md) (3× pass).

Live SIE extraction, embedding, and reranking passed against a local server:

- **Repository retrieval ablation** ([`fixtures/evaluation/retrieval/README.md`](fixtures/evaluation/retrieval/README.md)): with isolated per-arm cold/warm caches across all four frozen pairs (including held-out Qyu), chunk-level recall@5 / MRR progressed from `0/4` / `0.092` (`B-lexical`) to `1/4` / `0.178` (`C-dense-norerank`) to `2/4` / `0.263` (`C-full`, 8.5 s warm across all four pairs).
- **Three-way A / B / C comparison** ([`fixtures/evaluation/comparison/README.md`](fixtures/evaluation/comparison/README.md)): on file-level ranking across the four pairs, `B-lexical` achieved MRR `0.254` (recall@5 `3/4`), `C-sie-full` achieved MRR `0.327` (recall@5 `3/4`, 2.2 s warm/pair, zero frontier calls), and `A-frontier-only` (`claude-sonnet-4-6`) scored MRR `1.000` on named public repos—dropping to MRR `0.350` (recall@1 `1/4`) under the anonymised `A-control-blind` control.
- **MCP fix-memory scale benchmark** ([`fixtures/evaluation/fix-memory/README.md`](fixtures/evaluation/fix-memory/README.md)): on a deterministic synthetic 600-fix SQLite library across six bug families against live SIE, hybrid+rerank achieved recall@1 `1.00`, recall@3 `1.00`, MRR `1.00`, 0/6 unrelated false positives (5/6 hard same-symptom near-miss false positives), and 408.8 ms warm p50 (60.0 ms dense-only).

- [Technical design PDF](docs/Immunenet_Technical_Design.pdf)
- [Execution plan](docs/EXECUTION_PLAN.md)
- [Run the release demo](docs/demo/README.md)
- [Run the local Compose stack](docs/operations/README.md)
- [Replay the queued-cancellation case](fixtures/cases/p-queue-241-queued-abort/README.md) and [Qyu transfer](fixtures/transfer/queue-cancellation.md#isolated-qyu-transfer-replay)
- [Replay stale page completion](fixtures/cases/swr-4355-stale-page/README.md) and [TanStack Query transfer](fixtures/transfer/stale-completion.md)
- [Replay duplicate background refresh](fixtures/cases/async-deduplication/README.md) and [SWR-cache transfer](fixtures/transfer/async-deduplication.md)
- [Retrieval ablation](fixtures/evaluation/retrieval/README.md), [A/B/C comparison](fixtures/evaluation/comparison/README.md), and [600-fix MCP benchmark](fixtures/evaluation/fix-memory/README.md)
- [Run the marketplace](apps/marketplace/README.md)

Install the workspace and verify it from the repository root:

```sh
npm ci --include=dev --ignore-scripts
npm run verify
```

Run `npm exec --offline -- immunenet --help` for the CLI or `npm run pack:cli` for an installable local tarball. The [MCP server](packages/mcp/README.md) exposes discovery, inspection, approved local checks, and bug-fix memory to a client over stdio. Import reads public GitHub issues and pull requests. The optional `--extract` flag uses SIE to suggest source-backed fields.

To propose a private draft from the queued-cancellation case, run

```sh
npm exec --offline -- immunenet import https://github.com/sindresorhus/p-queue/issues/241 --draft > draft.json
```

The JSON contains an unqualified schedule proposal, source citations, candidate revision pins, changed-file evidence, and review gaps. Claim offsets refer to the normalized title followed by two newlines and the body excerpt. The initial schedule generator covers already-aborted queued work with a reported pending promise and an expected `AbortError`. Other reports still produce the evidence bundle. Add `--extract` to augment the draft with SIE source spans, or pass an existing manifest path with `--draft` to record its digest and declared revisions. Review attribution and the proposed schedule, then supply an adapter and replay plan to qualify the candidate separately.

`scan --vaccine <manifest.json> --repo <path>` ranks evidence in a pinned Git revision using local lexical search. The optional `--sie` flag sends eligible excerpts to the configured SIE endpoint for dense retrieval and reranking. For the supported queued-abort contract, scan cites the public export and matching upstream tests before deciding applicability. Add `--binding --json` to emit the typed plan and generated adapter for the Qyu runner image. Other contracts or unsupported source shapes leave applicability unknown. [Generated Qyu replay](fixtures/transfer/queue-cancellation.md#generated-qyu-binding)

`sync --registry <origin> --key <public.pem> --repo <path>` checks registry changes against the pinned Ed25519 public key. It caches manifests whose digests are approved in the repository's `immunenet.lock.json`. A minimal lock is `{"schema_version":1,"vaccines":[{"digest":"sha256:…"}]}`. Sync reports revoked or unavailable pinned digests with exit code 2 and removes revoked manifests from its cache.

`check` replays approved checks at an exact local Git revision and reports stable exit codes for CI. [Required check setup](docs/CHECKS.md) and the live [ImmuneNet check workflow](.github/workflows/immunenet-check.yml).

The Docker runner handles reviewed local fixtures. The host verifier recomputes each assertion from the returned trace. Evidence still depends on the adapter observing the target accurately, so publishing or reusing results requires a reviewed adapter and pinned runner image.

The writable Compose demo verifies approved publication, signed sync into two local repositories, two-pane repair review, worker path-policy denial, and revocation (`HTTP 410` + refused syncs). Both `.github/workflows/verify.yml` and `.github/workflows/immunenet-check.yml` run live on GitHub Actions.

## License

Released under the [MIT License](LICENSE).

Superlinked has permission to republish this project as an example.
