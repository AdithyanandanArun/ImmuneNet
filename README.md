**Workflow** — Turn a software failure from one repository into a regression check that can run in another.

**Input** — Historical issues and patches, repository code and tests, and developer tasks.

**Action** — Package the failing behaviour as a portable experiment, adapt and verify it against independent repositories, propose a repair, and publish qualified versions for reuse.

**Proof** — The project will record fail/pass traces, existing test results, and a measured comparison with a frontier-agent baseline.

# ImmuneNet

ImmuneNet is an Infer-a-Thon Track 2 project. It calls a portable regression experiment a *vaccine*. A vaccine specifies the expected behaviour, prerequisites, test steps, and pass/fail criteria. A repository-specific adapter connects those steps to the target code.

The proposed MVP focuses on JavaScript and TypeScript concurrency behaviour in Node.js, including handling stale results, settling cancelled operations, and preventing duplicate execution where the API promises deduplication.

## Project status

This repository contains the proposed architecture and implementation plan. The software and benchmark results are pending. [Technical design PDF](docs/Immunenet_Technical_Design.pdf)

## License

Released under the [MIT License](LICENSE).

Superlinked has permission to republish this project as an example.
