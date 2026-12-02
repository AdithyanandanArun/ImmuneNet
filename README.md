**Workflow** — Turn a software failure from one repository into a regression check that can run in another.

**Input** — Historical issues and patches, repository code and tests, and developer tasks.

**Action** — Package the failing behaviour as a portable experiment, adapt and verify it against independent repositories, propose a repair, and publish qualified versions for reuse.

**Proof** — The project will record fail/pass traces, existing test results, and a measured comparison with a frontier-agent baseline.

# ImmuneNet

ImmuneNet is an Infer-a-Thon Track 2 project. It calls a portable regression experiment a *vaccine*. A vaccine specifies the expected behaviour, prerequisites, test steps, and pass/fail criteria. A repository-specific adapter connects those steps to the target code.

The proposed MVP focuses on JavaScript and TypeScript concurrency behaviour in Node.js, including handling stale results, settling cancelled operations, and preventing duplicate execution where the API promises deduplication.

## Project status

The workspace includes the vaccine protocol, a local runner for reviewed adapters, repository indexing, and an SIE client. The first historical case replays a queued cancellation regression on two pinned p-queue revisions. Live SIE calls, transfer to independent repositories, and the release benchmark are pending.

- [Technical design PDF](docs/Immunenet_Technical_Design.pdf)
- [Execution plan](docs/EXECUTION_PLAN.md)
- [Replay the first historical case](fixtures/cases/p-queue-241-queued-abort/README.md)

Install the workspace and verify it from the repository root:

```sh
npm ci --include=dev --ignore-scripts
npm run verify
```

The current Docker runner is for reviewed local fixtures. The adapter executes in the same process as the oracle, so only reviewed adapters and runner images can supply trustworthy evidence. Keep it off public job endpoints until the verifier is independently isolated and runner inputs are authorized.

## License

Released under the [MIT License](LICENSE).

Superlinked has permission to republish this project as an example.
