**Workflow** — Engineers repeatedly investigate related behavioural failures across repositories.

**Input** — Historical issues and patches, repository code and tests, and developer tasks.

**Action** — Generate, transfer, verify, repair, evolve and distribute portable regression experiments.

**Proof** — Pinned fail/pass traces, existing test results, and a measured retrieval comparison.

# ImmuneNet

ImmuneNet is an Infer-a-Thon Track 2 project. It calls a portable regression experiment a *vaccine*. A vaccine specifies the expected behaviour, prerequisites, test steps, and pass/fail criteria. A repository-specific adapter connects those steps to the target code.

The MVP focuses on JavaScript and TypeScript concurrency behaviour in Node.js, including stale results, cancelled operations, and duplicate execution where the API promises deduplication.

Run `immunenet init --mcp` after installing the CLI to configure Claude Code, Codex, or Cursor. Agents can search prior fixes, verify and report reuse, and save new resolutions after a passing regression check. [MCP setup and usage](packages/mcp/README.md#remember-and-reuse-bug-fixes)

## Project status

Three historical cases replay from pinned source revisions. The queued-cancellation case reached Level 3 with a reviewed Qyu adapter. A scoped p-queue repair passed the original frozen check and all 166 upstream tests. Bounded evolution searched six variants and recorded no distinct discovery.

Live SIE extraction, embedding, and reranking passed against a local server. On four pinned repository pairs, lexical retrieval placed the expected file in the top five for zero pairs, dense plus lexical for one, and full SIE retrieval with reranking for two. The [ablation](fixtures/evaluation/retrieval/README.md) records the held-out miss and timing and usage limitations.

- [Technical design PDF](docs/Immunenet_Technical_Design.pdf)
- [Execution plan](docs/EXECUTION_PLAN.md)
- [Run the release demo](docs/demo/README.md)
- [Run the local Compose stack](docs/operations/README.md)
- [Replay the first historical case](fixtures/cases/p-queue-241-queued-abort/README.md)
- [Replay the Qyu transfer](fixtures/transfer/queue-cancellation.md#isolated-qyu-transfer-replay)
- [Replay stale page completion](fixtures/cases/swr-4355-stale-page/README.md)
- [Replay duplicate background refresh](fixtures/cases/async-deduplication/README.md)
- [Run the marketplace](apps/marketplace/README.md)

Install the workspace and verify it from the repository root:

```sh
npm ci --include=dev --ignore-scripts
npm run verify
```

Run `npm exec --offline -- immunenet --help` for the CLI or `npm run pack:cli` for an installable local tarball. The [MCP server](packages/mcp/README.md) exposes discovery, inspection and approved local checks to a client over stdio. Import reads public GitHub issues and pull requests. The optional `--extract` flag uses SIE to suggest source-backed fields.

To propose a private draft from the queued-cancellation case, run

```sh
npm exec --offline -- immunenet import https://github.com/sindresorhus/p-queue/issues/241 --draft > draft.json
```

The JSON contains an unqualified schedule proposal, source citations, candidate revision pins, changed-file evidence, and review gaps. Claim offsets refer to the normalized title followed by two newlines and the body excerpt. The initial schedule generator covers already-aborted queued work with a reported pending promise and an expected `AbortError`. Other reports still produce the evidence bundle. Add `--extract` to augment the draft with SIE source spans, or pass an existing manifest path with `--draft` to record its digest and declared revisions. Review attribution and the proposed schedule, then supply an adapter and replay plan to qualify the candidate separately.

`scan --vaccine <manifest.json> --repo <path>` ranks evidence in a pinned Git revision using local lexical search. The optional `--sie` flag sends eligible excerpts to the configured SIE endpoint for dense retrieval and reranking. For the supported queued-abort contract, scan cites the public export and matching upstream tests before deciding applicability. Add `--binding --json` to emit the typed plan and generated adapter for the Qyu runner image. Other contracts or unsupported source shapes leave applicability unknown. [Generated Qyu replay](fixtures/transfer/queue-cancellation.md#generated-qyu-binding)

`sync --registry <origin> --key <public.pem> --repo <path>` checks registry changes against the pinned Ed25519 public key. It caches manifests whose digests are approved in the repository's `immunenet.lock.json`. A minimal lock is `{"schema_version":1,"vaccines":[{"digest":"sha256:…"}]}`. Sync reports revoked or unavailable pinned digests with exit code 2 and removes revoked manifests from its cache.

`check` replays approved checks at an exact local Git revision and reports stable exit codes for CI. [Required check setup](docs/CHECKS.md)

The Docker runner handles reviewed local fixtures. The host verifier recomputes each assertion from the returned trace. Evidence still depends on the adapter observing the target accurately, so publishing or reusing results requires a reviewed adapter and pinned runner image.

The writable demo shows approved publication, signed sync into two local repositories, revocation, and a denied job. Separate independent transfers and verified repairs for SWR and async-cache-dedupe, the frontier-agent comparison, and a live GitHub required check remain open.

## License

Released under the [MIT License](LICENSE).

Superlinked has permission to republish this project as an example.
