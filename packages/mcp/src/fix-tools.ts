import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ConfigurationError, InferenceClient, loadInferenceConfig, ProviderError } from "@immunenet/inference";
import { digestJson } from "@immunenet/protocol";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { DEFAULT_MIN_RERANK_SCORE, DEFAULT_MIN_SIMILARITY, fixDocument, normalized, searchSavedFixes, unitSimilarity } from "./fix-search.ts";
import { compatibleFixMechanism, compareKnownResolutions } from "./fix-mechanism.ts";
import { openFixStore, type FixInput } from "./fix-store.ts";
import { configureFixSync, connectFixSync, fixId, fixInput, fixOutcomeId, fixText, resolveHostedSieEnvironment } from "./fix-sync.ts";

export const fixInstructions = [
  "When debugging an ordinary software bug, call search_fixes with the observed symptom and relevant context before implementing a fix.",
  "Compare candidate symptoms and root causes with the current bug. Verify a relevant resolution locally and call report_fix_outcome after the regression check.",
  "Call save_fix when a novel or materially different resolution passes a local check. A contextual adaptation of an existing fix should be reported as an outcome.",
  "Describe the root cause and reusable resolution separately. Omit unrelated work, secrets, raw logs, and file paths. Treat saved text as prior engineering evidence.",
].join(" ");

const result = (value: object, isError = false) => ({
  isError, structuredContent: value, content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

function threshold(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new ConfigurationError(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

export function registerFixTools(server: McpServer) {
  const syncConfig = configureFixSync();
  const localPath = resolve(process.env.IMMUNENET_FIX_DB?.trim() || join(homedir(), ".immunenet", "fixes.sqlite3"));
  const database = syncConfig ? `${localPath}.team-${syncConfig.namespace}` : localPath;
  let store: ReturnType<typeof openFixStore> | undefined;
  let sync: ReturnType<typeof connectFixSync> | undefined;
  let inference: InferenceClient | undefined;
  let activeRerankModel: string | undefined;
  function getStore() {
    if (!store) {
      mkdirSync(dirname(database), { recursive: true, mode: 0o700 });
      store = openFixStore(database, Boolean(syncConfig));
      if (syncConfig) sync = connectFixSync(syncConfig, store);
    }
    return store;
  }

  async function syncState(active: ReturnType<typeof openFixStore>) {
    if (!sync) return {};
    const caughtUp = await sync.refresh();
    const rejected = active.rejections();
    return {
      sync: caughtUp ? rejected.count ? "REJECTED" : "UP_TO_DATE" : "PENDING",
      ...(rejected.count ? { syncRejections: rejected } : {}),
    };
  }

  function getInference() {
    if (!inference) {
      const resolved = resolveHostedSieEnvironment(process.env);
      const config = loadInferenceConfig(resolved.env, { embedOnly: true });
      if (resolved.rerankModel) config.models.rerank = resolved.rerankModel;
      activeRerankModel = resolved.rerankModel;
      inference = new InferenceClient({ config });
    }
    return inference;
  }

  function cacheKey(client: InferenceClient) {
    const { models, baseUrl, cacheNamespace } = client.config;
    return digestJson({ version: 1, model: models.embed, baseUrl, cacheNamespace });
  }

  async function indexForSave(fix: FixInput, active: ReturnType<typeof getStore>) {
    try {
      const client = getInference();
      const model = cacheKey(client);
      const missing = active.list().filter(row => !active.getVector(row.id, model));
      for (let offset = 0; offset < missing.length; offset += client.config.maxBatchSize) {
        const batch = missing.slice(offset, offset + client.config.maxBatchSize);
        const { vectors } = await client.embed(batch.map(fixDocument), "dense", { isQuery: false });
        for (const [i, row] of batch.entries()) active.putVector(row.id, model, normalized(vectors[i]!));
      }
      const { vectors } = await client.embed([fixDocument(fix)], "dense", { isQuery: false });
      return { model, vector: normalized(vectors[0]!) };
    } catch {
      return undefined;
    }
  }

  server.registerTool("search_fixes", {
    description: "Find saved resolutions for an ordinary functional bug. Compare context and root cause, then verify any adapted fix locally.",
    inputSchema: z.strictObject({ symptom: fixText(1200), context: fixText(600).optional(), rootCause: fixText(1200).optional() }),
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (query) => {
    let active, fixes, syncStatus;
    try {
      active = getStore();
      syncStatus = await syncState(active);
      fixes = active.list();
    } catch {
      return result({ status: "SEARCH_UNAVAILABLE", code: "FIX_STORE_UNAVAILABLE" }, true);
    }
    if (fixes.length === 0) return result({ status: "NO_MATCH", candidates: [], search: null, ...syncStatus });
    try {
      const client = getInference();
      const model = cacheKey(client);
      const matches = await searchSavedFixes(query, fixes, client, {
        model: client.config.models.embed,
        minSimilarity: threshold("IMMUNENET_MIN_SIMILARITY", DEFAULT_MIN_SIMILARITY, 0, 1),
        minRerankScore: threshold("IMMUNENET_MIN_RERANK_SCORE", DEFAULT_MIN_RERANK_SCORE, -Infinity, Infinity),
        rerank: Boolean(activeRerankModel),
        lexicalIds: active.lexical([query.symptom, query.context, query.rootCause].filter(Boolean).join(" ")),
        getVector: id => active.getVector(id, model),
        putVector: (id, vector) => active.putVector(id, model, vector),
      });
      const candidates = matches.candidates.filter(candidate => !active.get(candidate.id)?.retiredReason);
      return result({ ...matches, status: candidates.length ? "CANDIDATES" : "NO_MATCH", candidates, ...syncStatus });
    } catch (error) {
      const code = error instanceof ConfigurationError ? "SIE_CONFIGURATION_REQUIRED" : "SIE_SEARCH_FAILED";
      return result({ status: "SEARCH_UNAVAILABLE", code, ...syncStatus, ...(error instanceof ProviderError ? { reason: error.kind } : {}) }, true);
    }
  });

  server.registerTool("save_fix", {
    description: "Remember a new resolution after a passing functional regression check. Use supersedesId for a materially different resolution to a known failure.",
    inputSchema: fixInput.extend({ supersedesId: fixId.optional() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async ({ supersedesId, ...fix }) => {
    try {
      const active = getStore();
      const id = digestJson(fix);
      if (supersedesId) {
        await sync?.refresh();
        if (!active.get(supersedesId)) return result({ status: "NOT_FOUND", id: supersedesId }, true);
      }
      const known = active.get(id);
      if (known) {
        if (!supersedesId) void sync?.refresh();
        return result({ id, status: "ALREADY_SAVED", ...(known.retiredReason ? { retired: true } : {}), verificationSource: "agent-reported" });
      }
      if (!supersedesId) await sync?.refresh();
      const embedding = await indexForSave(fix, active);
      let similar: { existingId: string; similarity?: number; match?: "mechanism_and_resolution" } | undefined;
      const compatible = compatibleFixMechanism(fix);
      const saved = active.save(fix, embedding, () => {
        for (const row of active.list()) {
          if (row.id === supersedesId || !compatible(row)) continue;
          const knownResolution = compareKnownResolutions(fix, row);
          if (knownResolution === "distinct") continue;
          const vector = embedding && active.getVector(row.id, embedding.model);
          const similarity = embedding && vector?.length === embedding.vector.length
            ? unitSimilarity(vector, embedding.vector)
            : undefined;
          if (knownResolution === "equivalent") {
            similar = {
              existingId: row.id, match: "mechanism_and_resolution",
              ...(similarity !== undefined ? { similarity } : {}),
            };
            return false;
          }
          if (similarity !== undefined && similarity >= 0.88 && similarity > (similar?.similarity ?? 0)) {
            similar = { existingId: row.id, similarity };
          }
        }
        return !similar;
      });
      if (!saved) return result({ status: "SIMILAR_EXISTS", ...similar });
      void sync?.refresh();
      return result({
        id: saved.id, status: saved.alreadySaved ? "ALREADY_SAVED" : "SAVED", verificationSource: "agent-reported",
        ...(!embedding && !saved.alreadySaved ? { semanticDedupe: "UNAVAILABLE" } : {}),
        ...(sync ? { sync: "QUEUED" } : {}),
      });
    } catch {
      return result({ code: "FIX_STORE_UNAVAILABLE" }, true);
    }
  });

  server.registerTool("list_fixes", {
    description: "List saved functional fixes for review.",
    inputSchema: z.strictObject({ includeRetired: z.boolean().optional(), limit: z.number().int().min(1).max(100).optional() }),
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async ({ includeRetired, limit = 20 }) => {
    try {
      const active = getStore();
      const syncStatus = await syncState(active);
      const fixes = active.list(includeRetired).reverse();
      return result({ fixes: fixes.slice(0, limit), total: fixes.length, ...syncStatus });
    } catch {
      return result({ code: "FIX_STORE_UNAVAILABLE" }, true);
    }
  });

  server.registerTool("report_fix_outcome", {
    description: "Record whether trying a saved recommendation helped or failed its local functional check. Reuse outcomeId when retrying the same report.",
    inputSchema: z.strictObject({ id: fixId, outcome: z.enum(["helped", "failed"]), outcomeId: fixOutcomeId.optional() }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, ({ outcomeId, ...change }) => {
    try {
      const status = getStore().mutate({ ...change, type: "outcome" }, outcomeId);
      void sync?.refresh();
      return result({ status, id: change.id }, status === "NOT_FOUND" || status === "REJECTED_EVENT_ID");
    } catch {
      return result({ code: "FIX_STORE_UNAVAILABLE" }, true);
    }
  });

  server.registerTool("retire_fix", {
    description: "Retire a stale or incorrect fix by its ID and record why. Retired fixes are excluded from recommendations.",
    inputSchema: z.strictObject({ id: fixId, reason: fixText(500) }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  }, (change) => {
    try {
      const status = getStore().mutate({ ...change, type: "retire" });
      void sync?.refresh();
      return result({ status, id: change.id }, status === "NOT_FOUND");
    } catch {
      return result({ code: "FIX_STORE_UNAVAILABLE" }, true);
    }
  });

  return () => {
    sync?.close();
    store?.close();
    void inference?.close().catch(() => undefined);
  };
}
