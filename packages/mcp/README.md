# ImmuneNet MCP

## Remember and reuse bug fixes

From the workspace, run `npm run pack:cli` and install the resulting tarball with `npm install -g ./dist/immunenet-cli-0.1.0.tgz`. Configure your MCP client to launch the installed `immunenet` executable over stdio with the argument `mcp`. Use the full executable path if your client doesn't inherit your shell's `PATH`.

For example, this server config uses a local SIE server with MiniLM deployed.

```json
{
  "command": "immunenet",
  "args": ["mcp"],
  "env": {
    "SIE_BASE_URL": "http://127.0.0.1:18080",
    "SIE_EMBED_MODEL": "sentence-transformers/all-MiniLM-L6-v2"
  }
}
```

Set `SIE_API_KEY` in the client environment when your SIE provider requires it. Fixes are saved to `~/.immunenet/fixes.sqlite3`. Set `IMMUNENET_FIX_DB` to an absolute local path to choose a separate library or let multiple sessions use the same one. Search sends the symptom and relevant context to SIE for embedding. The saved resolution and test report stay in the local database.

The MCP server sends debugging instructions to the client. For clients that need explicit workspace instructions, add this workflow to the agent's instructions.

> Before fixing an ordinary functional bug, call `search_fixes` with its symptom and context. Compare any candidate to the bug, adapt the resolution if applicable, and run the local regression test. When a new or materially different resolution passes, call `save_fix` with the symptom, context, resolution, and passing check. Use short summaries and omit secrets and raw logs.

`search_fixes` returns up to three candidates, `NO_MATCH`, or `SEARCH_UNAVAILABLE`. Similarity is evidence for review. The initial cutoff was calibrated with MiniLM and a small set of queries. `save_fix` expects `title`, `symptom`, `context`, `resolution`, and `verification` with `check` and `outcome: "passed"`. The server labels the verification as agent-reported. An exact retry returns the original fix ID.

## Optional regression checks

The same server can discover regression manifests and replay approved checks. It also runs directly from a configured workspace with `node packages/mcp/src/server.ts`.

| Environment variable | Purpose |
| --- | --- |
| `IMMUNENET_MCP_MANIFESTS` | JSON array of absolute local manifest paths available for discovery and inspection |
| `IMMUNENET_MCP_REPO` | Local repository for the approved check |
| `IMMUNENET_MCP_REVISION` | Exact Git commit for the approved check |
| `IMMUNENET_MCP_LOCK` | Trusted [check lock](../../docs/CHECKS.md) containing reviewed runtime artifacts |

Discovery uses local lexical matching and asks for applicability review. The server offers inspection, execution of the preconfigured lock, and the latest redacted evidence. The client supplies the task and catalog digest. It cannot select a repository path, revision, lock, or adapter to execute.

Start with the [queued-abort vaccine](../../fixtures/cases/p-queue-241-queued-abort/vaccine.json) in the catalog. Ask the client to look up checks for already-aborted queued work and inspect the highest-ranked result. To run approved checks, configure the other three variables and supply the pinned image referenced by the lock.
