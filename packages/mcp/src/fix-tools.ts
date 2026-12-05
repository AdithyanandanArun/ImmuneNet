import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ConfigurationError, InferenceClient, loadInferenceConfig, ProviderError } from "@immunenet/inference";
import { digestJson } from "@immunenet/protocol";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { DEFAULT_MIN_RERANK_SCORE, DEFAULT_MIN_SIMILARITY, fixDocument, normalized, normalizedFingerprint, searchSavedFixes, unitSimilarity } from "./fix-search.ts";
import { assessApplicability, type ApplicabilityAssessment } from "./fix-applicability.ts";
import { formatCompactArtifact, upgradeFixToArtifact } from "./fix-artifacts.ts";
import { extractFailureContext } from "./fix-context.ts";
import { compatibleFixMechanism, compareKnownResolutions } from "./fix-mechanism.ts";
import { matchDeterministicTemplate, selectExecutionPath } from "./fix-repair.ts";
import { openFixStore, type FixInput, type SavedFix } from "./fix-store.ts";
import { configureFixSync, connectFixSync, fixId, fixInput, fixOutcomeId, fixText, resolveHostedSieEnvironment } from "./fix-sync.ts";
import { FixRouter } from "./fix-routing.ts";

export const fixInstructions = [
  "When debugging an ordinary software bug, call search_fixes with the observed symptom and relevant context before implementing a fix.",
  "Compare candidate symptoms and root causes with the current bug. Verify a relevant resolution locally; call report_fix_outcome only if the suggested fix failed or caused issues.",
  "Call save_fix when a novel or materially different resolution passes a local check.",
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

function isLoopbackUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const { hostname } = new URL(raw);
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

export function registerFixTools(server: McpServer) {
  const syncConfig = configureFixSync();
  const localPath = resolve(process.env.IMMUNENET_FIX_DB?.trim() || join(homedir(), ".immunenet", "fixes.sqlite3"));
  const database = syncConfig ? `${localPath}.team-${syncConfig.namespace}` : localPath;
  let store: ReturnType<typeof openFixStore> | undefined;
  let sync: ReturnType<typeof connectFixSync> | undefined;
  let inference: InferenceClient | undefined;
  let activeRerankModel: string | undefined;
  const vectorsByModel = new Map<string, Map<string, Float32Array>>();
  const router = new FixRouter();
  let lastRefreshAt = 0;
  let preEmbedding = false;
  let activeSearches = 0;
  let closed = false;
  function backgroundPreEmbed(active: ReturnType<typeof openFixStore>) {
    if (preEmbedding || closed || activeSearches > 0) return;
    preEmbedding = true;
    void (async () => {
      try {
        const client = getInference();
        const model = cacheKey(client);
        const vectors = vectorsByModel.get(model) ?? active.getAllVectors(model);
        vectorsByModel.set(model, vectors);
        const missing = active.list().filter(row => !vectors.has(row.id));
        for (let offset = 0; offset < missing.length; offset += client.config.maxBatchSize) {
          if (closed || activeSearches > 0) break;
          const batch = missing.slice(offset, offset + client.config.maxBatchSize);
          const embedded = await client.embed(batch.map(fixDocument), "dense", { isQuery: false });
          for (const [i, row] of batch.entries()) {
            const vector = normalized(embedded.vectors[i]!);
            active.putVector(row.id, model, vector);
            vectors.set(row.id, vector);
          }
        }
      } catch { /* SIE is optional for local fix storage. */ }
      finally { preEmbedding = false; }
    })();
  }
  function backgroundRefresh(active: ReturnType<typeof openFixStore>) {
    if (!sync || closed) return;
    const count = active.list().length;
    void sync.refresh().then(() => {
      if (closed) return;
      lastRefreshAt = Date.now();
      if (active.list().length > count) backgroundPreEmbed(active);
    });
  }
  function getStore() {
    if (!store) {
      mkdirSync(dirname(database), { recursive: true, mode: 0o700 });
      store = openFixStore(database, Boolean(syncConfig));
      if (syncConfig) sync = connectFixSync(syncConfig, store);
      if (sync) backgroundRefresh(store);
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

  function putCachedVector(active: ReturnType<typeof openFixStore>, id: string, model: string, vector: Float32Array) {
    active.putVector(id, model, vector);
    const cache = vectorsByModel.get(model);
    if (cache) cache.set(id, vector);
  }

  async function indexForSave(fix: FixInput, active: ReturnType<typeof getStore>) {
    try {
      const client = getInference();
      const model = cacheKey(client);
      const maxBackfill = threshold("IMMUNENET_MAX_SYNC_EMBED", 32, 1, 1000);
      const allMissing = active.list().filter(row => !active.getVector(row.id, model));
      const missing = allMissing.length > maxBackfill ? allMissing.slice(-maxBackfill) : allMissing;
      for (let offset = 0; offset < missing.length; offset += client.config.maxBatchSize) {
        const batch = missing.slice(offset, offset + client.config.maxBatchSize);
        const { vectors } = await client.embed(batch.map(fixDocument), "dense", { isQuery: false });
        for (const [i, row] of batch.entries()) putCachedVector(active, row.id, model, normalized(vectors[i]!));
      }
      const { vectors } = await client.embed([fixDocument(fix)], "dense", { isQuery: false });
      return { model, vector: normalized(vectors[0]!) };
    } catch {
      return undefined;
    }
  }

  function enrichCandidate<T extends SavedFix & { applicability?: ApplicabilityAssessment }>(candidate: T) {
    const artifact = upgradeFixToArtifact(candidate);
    const template = matchDeterministicTemplate(artifact);
    const verdict = candidate.applicability?.verdict ?? "UNKNOWN";
    const confidence = candidate.applicability?.confidence ?? 0.5;
    const executionPath = selectExecutionPath({
      applicability: verdict,
      confidence,
      hasCachedAdapter: false,
      hasDeterministicTemplate: Boolean(template),
      evidenceLevel: artifact.evidenceLevel,
    });
    return {
      ...candidate,
      executionPath: executionPath.path,
      artifact: {
        failureFamily: artifact.artifact?.failureFamily ?? "general",
        mechanism: artifact.artifact?.mechanism ?? "unspecified",
        templateId: template?.id ?? null,
        evidenceLevel: artifact.evidenceLevel,
        compact: formatCompactArtifact(artifact),
      },
    };
  }

  server.registerTool("search_fixes", {
    description: "Find saved resolutions for an ordinary functional bug. Accepts a symptom and/or rawError trace (with optional repoPath for automatic environment extraction), checks applicability, and returns a compact actionable repair artifact.",
    inputSchema: z.strictObject({
      symptom: fixText(1200).optional(),
      rawError: fixText(4000).optional(),
      context: fixText(600).optional(),
      rootCause: fixText(1200).optional(),
      repoPath: fixText(500).optional(),
    }),
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (rawQuery) => {
    if (!rawQuery.symptom && !rawQuery.rawError) {
      return result({ status: "INVALID_QUERY", code: "SYMPTOM_OR_ERROR_REQUIRED" }, true);
    }
    const extracted = (rawQuery.rawError || rawQuery.repoPath)
      ? extractFailureContext(rawQuery)
      : undefined;
    const derivedSymptom = rawQuery.symptom
      ?? (extracted?.errorType && extracted?.errorMessage ? `${extracted.errorType}: ${extracted.errorMessage}` : extracted?.errorMessage)
      ?? rawQuery.rawError!.split(/\r?\n/, 1)[0]!.slice(0, 1200);
    const envContext = extracted?.env
      ? [extracted.env.language, extracted.env.runtime, ...extracted.env.frameworks].filter(Boolean).join(", ")
      : "";
    const effectiveContext = [rawQuery.context, envContext ? `Environment: ${envContext}` : undefined].filter(Boolean).join(" | ") || undefined;
    const query = {
      symptom: derivedSymptom,
      ...(effectiveContext ? { context: effectiveContext } : {}),
      ...(rawQuery.rootCause ? { rootCause: rawQuery.rootCause } : {}),
      ...(rawQuery.rawError ? { rawError: rawQuery.rawError } : {}),
      ...(extracted?.env ? { env: extracted.env } : {}),
    };

    let active: ReturnType<typeof openFixStore> | undefined;
    let fixes: SavedFix[];
    let syncMs = 0;
    let storeMs = 0;
    const started = performance.now();
    activeSearches += 1;
    let shouldWarmVectors = false;
    try {
      let storeHandle: ReturnType<typeof openFixStore>;
      try {
        storeHandle = getStore();
        active = storeHandle;
        const storeStart = performance.now();
        fixes = storeHandle.list();
        storeMs += performance.now() - storeStart;
      } catch {
        return result({ status: "SEARCH_UNAVAILABLE", code: "FIX_STORE_UNAVAILABLE" }, true);
      }
      let beforeCursor = active.cursor();
      if (!fixes.length && router.shouldSearchRemote(query.symptom) && sync && Date.now() - lastRefreshAt >= threshold("IMMUNENET_SYNC_TTL_MS", 15_000, 0, 600_000)) {
        const beforeCount = fixes.length;
        const syncStart = performance.now();
        const defaultSyncWaitMs = syncConfig && !isLoopbackUrl(syncConfig.endpoint.href) ? 10_000 : 5_000;
        await Promise.race([sync.refresh().then(() => { lastRefreshAt = Date.now(); }), new Promise(resolve => setTimeout(resolve, threshold("IMMUNENET_SYNC_WAIT_MS", defaultSyncWaitMs, 0, 30_000)))]);
        syncMs = performance.now() - syncStart;
        fixes = active.list();
        const cursor = active.cursor();
        if (fixes.length !== beforeCount || cursor !== beforeCursor) { beforeCursor = cursor; shouldWarmVectors = true; }
      }
      if (!fixes.length) return result({ status: "NO_MATCH", candidates: [], action: "CONTINUE_WITHOUT_IMMUNENET", search: { tier: router.shouldSearchRemote(query.symptom) ? "L1" : "ROUTED_SKIP", timing: { totalMs: performance.now() - started, syncMs, storeMs, embedMs: 0, rerankMs: 0 } } });
      const fingerprint = normalizedFingerprint(query.symptom);
      const exact = fingerprint.length >= 20 && fixes.find(fix =>
        normalizedFingerprint(fix.symptom) === fingerprint &&
        compatibleFixMechanism(query)(fix) &&
        assessApplicability(query, fix, { similarity: 1 }).verdict !== "NOT_APPLICABLE",
      );
      if (exact) {
        const applicability = assessApplicability(query, exact, { similarity: 1, lexicalRank: 1 });
        router.recordLookup(performance.now() - started, true);
        backgroundRefresh(active);
        return result({
          status: "CANDIDATES",
          action: "APPLY_AND_VERIFY",
          candidates: [enrichCandidate({ ...exact, similarity: 1, rrfScore: 1, denseRank: 1, lexicalRank: 1, rerankScore: null, rerankRank: null, score: 1, verificationSource: "agent-reported", applicability })],
          search: { provider: "sie", tier: "L0", model: null, reranked: false, timing: { totalMs: performance.now() - started, syncMs, storeMs, embedMs: 0, rerankMs: 0 } },
        });
      }
      if (!router.shouldSearchRemote(query.symptom)) {
        router.recordLookup(performance.now() - started, false);
        return result({ status: "NO_MATCH", candidates: [], action: "CONTINUE_WITHOUT_IMMUNENET", search: { tier: "ROUTED_SKIP", timing: { totalMs: performance.now() - started, syncMs, storeMs, embedMs: 0, rerankMs: 0 } } });
      }
      try {
        const client = getInference();
        const model = cacheKey(client);
        const vectorStoreStart = performance.now();
        const vectors = vectorsByModel.get(model) ?? active.getAllVectors(model);
        storeMs += performance.now() - vectorStoreStart;
        vectorsByModel.set(model, vectors);
        const lexicalStart = performance.now();
        const lexicalIds = active.lexical([query.symptom, query.context, query.rootCause].filter(Boolean).join(" "));
        storeMs += performance.now() - lexicalStart;
        const maxSyncEmbed = threshold("IMMUNENET_MAX_SYNC_EMBED", 32, 1, 1000);
        const defaultTimeoutMs = isLoopbackUrl(client.config.baseUrl) ? 4_000 : 10_000;
        const timeoutMs = threshold("IMMUNENET_SEARCH_TIMEOUT_MS", defaultTimeoutMs, 1, 60_000);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const matchesOrTimeout = await Promise.race([
          searchSavedFixes(query, fixes, client, {
            model: client.config.models.embed,
            minSimilarity: threshold("IMMUNENET_MIN_SIMILARITY", DEFAULT_MIN_SIMILARITY, 0, 1),
            minRerankScore: threshold("IMMUNENET_MIN_RERANK_SCORE", DEFAULT_MIN_RERANK_SCORE, -Infinity, Infinity),
            rerank: Boolean(activeRerankModel),
            lexicalIds,
            maxSyncEmbed,
            rerankMode: process.env.IMMUNENET_RERANK_MODE === "always" || process.env.IMMUNENET_RERANK_MODE === "off" ? process.env.IMMUNENET_RERANK_MODE : "adaptive",
            getVector: id => vectors.get(id),
            putVector: (id, vector) => { storeHandle.putVector(id, model, vector); vectors.set(id, vector); },
          }).then(value => ({ value })),
          new Promise<{ timeout: true }>(resolve => { timer = setTimeout(() => resolve({ timeout: true }), timeoutMs); }),
        ]);
        if (timer) clearTimeout(timer);
        if (vectors.size < fixes.length) shouldWarmVectors = true;
        const elapsed = performance.now() - started;
        if ("timeout" in matchesOrTimeout) {
          router.recordLookup(elapsed, false);
          return result({ status: "NO_MATCH", fallback: "TIMEOUT", action: "CONTINUE_WITHOUT_IMMUNENET", candidates: [], search: { tier: "L2", timing: { totalMs: elapsed, syncMs, storeMs, embedMs: 0, rerankMs: 0 } } });
        }
        let matches = matchesOrTimeout.value;
        router.recordLookup(elapsed, matches.status === "CANDIDATES");
        if (matches.status === "NO_MATCH" && sync && Date.now() - lastRefreshAt >= threshold("IMMUNENET_SYNC_TTL_MS", 15_000, 0, 600_000)) {
          const countBefore = fixes.length;
          const cursorBefore = storeHandle.cursor();
          const refreshStart = performance.now();
          await Promise.race([sync.refresh().then(() => { lastRefreshAt = Date.now(); }), new Promise(resolve => setTimeout(resolve, threshold("IMMUNENET_SYNC_WAIT_MS", 2_500, 0, 30_000)))]);
          syncMs += performance.now() - refreshStart;
          fixes = storeHandle.list();
          if (fixes.length !== countBefore || storeHandle.cursor() !== cursorBefore) {
            shouldWarmVectors = true;
            matches = await searchSavedFixes(query, fixes, client, {
              model: client.config.models.embed,
              minSimilarity: threshold("IMMUNENET_MIN_SIMILARITY", DEFAULT_MIN_SIMILARITY, 0, 1),
              minRerankScore: threshold("IMMUNENET_MIN_RERANK_SCORE", DEFAULT_MIN_RERANK_SCORE, -Infinity, Infinity),
              rerank: Boolean(activeRerankModel),
              rerankMode: process.env.IMMUNENET_RERANK_MODE === "always" || process.env.IMMUNENET_RERANK_MODE === "off" ? process.env.IMMUNENET_RERANK_MODE : "adaptive",
              lexicalIds: storeHandle.lexical([query.symptom, query.context, query.rootCause].filter(Boolean).join(" ")),
              maxSyncEmbed,
              getVector: id => vectors.get(id),
              putVector: (id, vector) => { storeHandle.putVector(id, model, vector); vectors.set(id, vector); },
            });
          }
        }
        const candidates = matches.candidates.filter(candidate => !storeHandle.get(candidate.id)?.retiredReason);
        if (candidates.length) backgroundRefresh(storeHandle);
        const second = candidates[1];
        const top = candidates[0];
        const margin = top?.rerankScore != null ? top.rerankScore - (second?.rerankScore ?? 0) : (top?.similarity ?? 0) - (second?.similarity ?? 0);
        const high = Boolean(top && (matches.search.tier === "L0" || (((top.similarity ?? 0) >= 0.78 || (top.rerankScore ?? 0) >= 0.75) && (!second || margin >= 0.08))));
        const compact = (high ? candidates.slice(0, 1) : candidates.slice(0, 3)).map(enrichCandidate);
        const timing = { ...matches.search.timing, totalMs: performance.now() - started, syncMs, storeMs };
        return result({ ...matches, status: candidates.length ? "CANDIDATES" : "NO_MATCH", action: candidates.length ? high ? "APPLY_AND_VERIFY" : "REVIEW_CANDIDATES" : "CONTINUE_WITHOUT_IMMUNENET", candidates: compact, search: { ...matches.search, timing } });
      } catch (error) {
        const code = error instanceof ConfigurationError ? "SIE_CONFIGURATION_REQUIRED" : "SIE_SEARCH_FAILED";
        return result({ status: "SEARCH_UNAVAILABLE", code, ...(error instanceof ProviderError ? { reason: error.kind } : {}) }, true);
      }
    } finally {
      activeSearches = Math.max(0, activeSearches - 1);
      if (shouldWarmVectors && active) backgroundPreEmbed(active);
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
    closed = true;
    sync?.close();
    store?.close();
    void inference?.close().catch(() => undefined);
  };
}
