import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

export const fixInstructions = "For bugs, call search_fixes once with symptom and repoPath. Use returned repoContext.targetFiles (ignore upstream paths from other repos): on APPLY_AND_VERIFY, edit targetFiles directly and run tests without calling save_fix; on NO_MATCH, solve normally and call save_fix only for novel reusable root causes.";

type ToolHandler = (input: Record<string, unknown>) => any;
type ToolDefinition = { inputSchema: z.ZodType; handler: ToolHandler };
const result = (value: object, isError = false) => ({
  isError, structuredContent: value, content: [{ type: "text" as const, text: JSON.stringify(value) }],
});
const text = z.string();
const inputText = (max: number) => z.string().trim().superRefine((value, context) => {
  if (!value.length || value.length > max || !value.isWellFormed() || value.includes("\u0000")) context.addIssue({ code: "custom", message: "Invalid text input" });
});
const id = text;
const path = inputText(500);
const command = z.array(text);
const tools: Record<string, z.ZodType> = {
  search_fixes: z.strictObject({ symptom: inputText(1200).optional(), rawError: inputText(4000).optional(), context: inputText(600).optional(), rootCause: inputText(1200).optional(), repoPath: path.optional() }),
  save_fix: z.strictObject({ title: text, symptom: text, context: text, rootCause: text.optional(), resolution: text, verification: z.strictObject({ check: text, outcome: z.literal("passed") }), supersedesId: id.optional() }),
  list_fixes: z.strictObject({ includeRetired: z.boolean().optional(), limit: z.number().optional() }),
  report_fix_outcome: z.strictObject({ id, outcome: z.enum(["helped", "failed", "not_applicable"]), reason: z.enum(["missing_prerequisite", "architectural_exception", "adapter_weakness", "environment_mismatch"]).optional(), outcomeId: text.optional() }),
  retire_fix: z.strictObject({ id, reason: text, repoPath: path.optional() }),
  prepare_repair: z.strictObject({
    fixId: id, repoPath: path, targetFiles: z.array(path), symbol: text.optional(),
    reproduce: z.strictObject({ command, testPaths: z.array(path), timeoutMs: z.number().optional() }).optional(),
  }),
  verify_repair: z.strictObject({
    repoPath: path, command, testPaths: z.array(path), repairId: text.optional(), fixId: id.optional(), title: text.optional(),
    watchPaths: z.array(path).optional(), timeoutMs: z.number().optional(), rollbackOnFail: z.boolean().optional(), protect: z.boolean().optional(),
  }),
  rollback_repair: z.strictObject({ repoPath: path, repairId: text }),
  preflight_change: z.strictObject({ request: text, repoPath: path.optional(), maxConstraints: z.number().optional() }),
  check_protected_changes: z.strictObject({ repoPath: path, base: text.optional(), changedPaths: z.array(path).optional(), run: z.boolean().optional() }),
};
if (process.env.IMMUNENET_MCP_ALL_TOOLS === "1") {
  tools.immunity_graph = z.strictObject({ repoPath: path.optional(), family: text.optional() });
  tools.discover_failures = z.strictObject({ repoPath: path, scenario: path, seed: z.number().optional(), maxRuns: z.number().optional(), budgetMs: z.number().optional(), correctedRepoPath: path.optional(), emitDir: path.optional() });
}
export function registerFixTools(server: McpServer) {
  let implementations: Promise<{ definitions: Map<string, ToolDefinition>; close: () => void }> | undefined;
  function loadImplementations() {
    implementations ??= import("./fix-tools-impl.ts").then(({ registerFixTools }) => {
      const definitions = new Map<string, ToolDefinition>();
      const proxy = {
        registerTool(name: string, options: { inputSchema: z.ZodType }, handler: ToolHandler) {
          definitions.set(name, { inputSchema: options.inputSchema, handler });
        },
      };
      return { definitions, close: registerFixTools(proxy as unknown as McpServer) };
    });
    return implementations;
  }
  let closed = false;
  for (const [name, inputSchema] of Object.entries(tools)) {
    server.registerTool(name, {
      description: name === "search_fixes" ? "Find saved fixes and local target files for a bug."
        : name === "save_fix" ? "Save a novel verified reusable fix."
        : name === "list_fixes" ? "List saved fixes for review."
        : name === "report_fix_outcome" ? "Report outcomes for a saved fix."
        : name === "retire_fix" ? "Retire incorrect fixes and revoke protection."
        : name === "prepare_repair" ? "Prepare repair with rollback snapshot."
        : name === "verify_repair" ? "Verify repair and protect behavior."
        : name === "rollback_repair" ? "Restore repair snapshot from repository."
        : name === "preflight_change" ? "Find relevant saved behavior constraints."
        : name === "check_protected_changes" ? "Check protected files for regressions."
        : name === "immunity_graph" ? "Summarize linked failure families and protections."
        : "Explore a scenario for failure variants.",
      inputSchema,
    }, async (input) => {
      if (closed) return result({ code: "SERVER_CLOSED" }, true);
      if (name === "search_fixes" && !process.env.IMMUNENET_FIX_DB && !process.env.IMMUNENET_API_URL && !process.env.IMMUNENET_API_TOKEN && !process.env.SIE_BASE_URL && !process.env.SIE_API_KEY && process.env.IMMUNENET_BUNDLED_COMMUNITY !== "0") {
        const { searchOffline } = await import("./offline-search-tool.ts");
        return searchOffline(input as { symptom?: string; rawError?: string; context?: string; rootCause?: string; repoPath?: string });
      }
      const { definitions } = await loadImplementations();
      const implementation = definitions.get(name);
      if (!implementation) return result({ code: "TOOL_UNAVAILABLE" }, true);
      const parsed = implementation.inputSchema.safeParse(input);
      if (!parsed.success) return result({ status: "INVALID_INPUT", code: "TOOL_ARGUMENT_VALIDATION_FAILED" }, true);
      return await implementation.handler(parsed.data as Record<string, unknown>);
    });
  }
  return () => {
    closed = true;
    void import("./offline-search-tool.ts").then(({ closeOfflineSearch }) => closeOfflineSearch());
    if (implementations) void implementations.then(({ close }) => close());
  };
}
