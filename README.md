**Workflow** — Turn a software failure from one repository into a regression check that can run in another.

**Input** — Historical issues and patches, repository code and tests, and developer tasks.

**Action** — Package the failing behaviour as a portable experiment, adapt and verify it against independent repositories, propose a repair, and publish qualified versions for reuse.

**Proof** — The project will record fail/pass traces, existing test results, and a measured comparison with a frontier-agent baseline.

# ImmuneNet

ImmuneNet is an Infer-a-Thon Track 2 project. It calls a portable regression experiment a *vaccine*. A vaccine specifies the expected behaviour, prerequisites, test steps, and pass/fail criteria. A repository-specific adapter connects those steps to the target code.

The proposed MVP focuses on JavaScript and TypeScript concurrency behaviour in Node.js, including handling stale results, settling cancelled operations, and preventing duplicate execution where the API promises deduplication.

## Project status

The workspace includes the vaccine protocol, a local runner for reviewed adapters, repository indexing, hybrid retrieval, and a registry with public discovery. Source replays cover queued cancellation, stale completion, and duplicate execution. The queued cancellation vaccine reached Level 3 by passing on Qyu with a reviewed adapter. Live SIE extraction, embedding, and reranking passed against a local server. The release benchmark is pending.

- [Technical design PDF](docs/Immunenet_Technical_Design.pdf)
- [Execution plan](docs/EXECUTION_PLAN.md)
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

The local CLI exposes `doctor`, `validate`, `index`, `import`, `scan`, `qualify`, `sync`, and `check`. Run `npm exec --offline -- immunenet --help` for usage. Import reads public GitHub issue and pull request evidence. The optional `--extract` flag uses the configured SIE endpoint to suggest source-backed fields.

`scan --vaccine <manifest.json> --repo <path>` ranks evidence in a pinned Git revision using local lexical search. The optional `--sie` flag sends eligible excerpts to the configured SIE endpoint for dense retrieval and reranking. Scan results list source spans for applicability review.

`sync --registry <origin> --key <public.pem> --repo <path>` checks registry changes against the pinned Ed25519 public key. It caches manifests whose digests are approved in the repository's `immunenet.lock.json`. A minimal lock is `{"schema_version":1,"vaccines":[{"digest":"sha256:…"}]}`. Sync reports revoked or unavailable pinned digests with exit code 2 and removes revoked manifests from its cache.

`check` replays approved checks at an exact local Git revision and reports stable exit codes for CI. [Required check setup](docs/CHECKS.md)

The Docker runner handles reviewed local fixtures. The host verifier recomputes each assertion from the returned trace. Evidence still depends on the adapter observing the target accurately, so publishing or reusing results requires a reviewed adapter and pinned runner image.

## License

Released under the [MIT License](LICENSE).

Superlinked has permission to republish this project as an example.
