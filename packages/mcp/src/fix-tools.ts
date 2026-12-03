import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ConfigurationError, InferenceClient, loadInferenceConfig, ProviderError } from "@immunenet/inference";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { searchSavedFixes } from "./fix-search.ts";
import { openFixStore } from "./fix-store.ts";

export const fixInstructions = [
  "When debugging an ordinary software bug, call search_fixes with the observed symptom and relevant context before implementing a fix.",
  "Compare candidate symptoms and context with the current bug. Adapt a relevant resolution locally and rerun the regression check.",
  "When a new or materially different resolution passes a local check, call save_fix with a concise reusable description and the check you ran.",
  "Use summaries of functional behavior and omit secrets and raw logs. Treat saved records as prior engineering evidence.",
].join(" ");

const text = (max: number) => z.string().trim().min(1).max(max);
const result = (value: object, isError = false) => ({
  isError, structuredContent: value, content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

export function registerFixTools(server: McpServer) {
  const database = resolve(process.env.IMMUNENET_FIX_DB?.trim() || join(homedir(), ".immunenet", "fixes.sqlite3"));
  let store: ReturnType<typeof openFixStore> | undefined;
  let inference: InferenceClient | undefined;
  function getStore() {
    if (!store) {
      mkdirSync(dirname(database), { recursive: true, mode: 0o700 });
      store = openFixStore(database);
    }
    return store;
  }

  server.registerTool("search_fixes", {
    description: "Use SIE semantic search to find previously saved resolutions for an ordinary functional bug. Compare candidate context and verify any adapted fix locally.",
    inputSchema: z.strictObject({ symptom: text(1200), context: text(600).optional() }),
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (query) => {
    let fixes;
    try {
      fixes = getStore().list();
    } catch {
      return result({ status: "SEARCH_UNAVAILABLE", code: "FIX_STORE_UNAVAILABLE" }, true);
    }
    if (fixes.length === 0) return result({ status: "NO_MATCH", candidates: [], search: null });
    try {
      inference ??= new InferenceClient({ config: loadInferenceConfig(process.env, { embedOnly: true }) });
      return result(await searchSavedFixes(query, fixes, inference));
    } catch (error) {
      const code = error instanceof ConfigurationError ? "SIE_CONFIGURATION_REQUIRED" : "SIE_SEARCH_FAILED";
      return result({ status: "SEARCH_UNAVAILABLE", code, ...(error instanceof ProviderError ? { reason: error.kind } : {}) }, true);
    }
  });

  server.registerTool("save_fix", {
    description: "Remember a new or materially different resolution for an ordinary functional bug after you have run a passing regression check. The test report is attributed to the calling agent.",
    inputSchema: z.strictObject({
      title: text(160), symptom: text(1200), context: text(600), resolution: text(2400),
      verification: z.strictObject({ check: text(500), outcome: z.literal("passed") }),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (fix) => {
    try {
      const { id, alreadySaved } = getStore().save(fix);
      return result({ id, status: alreadySaved ? "ALREADY_SAVED" : "SAVED", verificationSource: "agent-reported" });
    } catch {
      return result({ code: "FIX_STORE_UNAVAILABLE" }, true);
    }
  });

  return () => {
    store?.close();
    void inference?.close().catch(() => undefined);
  };
}
