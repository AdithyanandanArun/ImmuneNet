import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

test("client discovers and inspects the queued cancellation vaccine through stdio", async () => {
  const manifest = fileURLToPath(new URL("../../../fixtures/cases/p-queue-241-queued-abort/vaccine.json", import.meta.url));
  const executable = fileURLToPath(new URL("../src/server.ts", import.meta.url));
  const client = new Client({ name: "immunenet-stdio-test", version: "1.0.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [executable],
    env: { IMMUNENET_MCP_MANIFESTS: JSON.stringify([manifest]) },
  }));
  try {
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 4);
    const discovery = await client.callTool({ name: "discover_vaccines", arguments: { task: "Queue rejects aborted tasks" } });
    const { suggestions } = discovery.structuredContent as { suggestions: { digest: string; review: string }[] };
    assert.equal(suggestions.length, 1);
    assert.equal(suggestions[0]?.review, "APPLICABILITY_REQUIRED");
    const inspected = await client.callTool({ name: "inspect_vaccine", arguments: { digest: suggestions[0]!.digest } });
    assert.equal((inspected.structuredContent as { digest: string }).digest, suggestions[0]!.digest);
    const blocked = await client.callTool({ name: "run_approved_checks", arguments: {} });
    assert.equal(blocked.isError, true);
    assert.equal((blocked.structuredContent as { code: string }).code, "APPROVED_CHECK_NOT_CONFIGURED");
  } finally {
    await client.close();
  }
});
