# ImmuneNet MCP

Connect your MCP client to `node /absolute/path/to/ImmuneNet/packages/mcp/src/server.ts` over stdio. Install the workspace dependencies first.

| Environment variable | Purpose |
| --- | --- |
| `IMMUNENET_MCP_MANIFESTS` | JSON array of absolute local manifest paths available for discovery and inspection |
| `IMMUNENET_MCP_REPO` | Local repository for the approved check |
| `IMMUNENET_MCP_REVISION` | Exact Git commit for the approved check |
| `IMMUNENET_MCP_LOCK` | Trusted [check lock](../../docs/CHECKS.md) containing reviewed runtime artifacts |

Discovery uses local lexical matching and asks for applicability review. The server offers inspection, execution of the preconfigured lock, and the latest redacted evidence. The client supplies the task and catalog digest. It cannot select a repository path, revision, lock, or adapter to execute.

Start with the [queued-abort vaccine](../../fixtures/cases/p-queue-241-queued-abort/vaccine.json) in the catalog. Ask the client to look up checks for already-aborted queued work and inspect the highest-ranked result. To run approved checks, configure the other three variables and supply the pinned image referenced by the lock.
