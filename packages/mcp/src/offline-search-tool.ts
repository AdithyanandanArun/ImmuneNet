import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { searchSavedFixesOffline } from "./fix-search.ts";
import { openFixStore } from "./fix-store.ts";
import { locateRepoContext } from "./repo-locator.ts";

let store: ReturnType<typeof openFixStore> | undefined;
function getStore() {
  if (store) return store;
  const database = resolve(process.env.IMMUNENET_FIX_DB?.trim() || join(homedir(), ".immunenet", "fixes.sqlite3"));
  mkdirSync(dirname(database), { recursive: true, mode: 0o700 });
  store = openFixStore(database);
  if (process.env.IMMUNENET_BUNDLED_COMMUNITY !== "0") {
    const bundled = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../data/community-fixes.json"), "utf8"));
    store.seedCommunity(bundled.items);
  }
  return store;
}

export async function searchOffline(query: { symptom?: string; rawError?: string; context?: string; rootCause?: string; repoPath?: string }) {
  const symptom = query.symptom ?? query.rawError?.split(/\r?\n/, 1)[0] ?? "";
  if (!symptom.trim()) return { isError: true, structuredContent: { status: "INVALID_QUERY", code: "SYMPTOM_OR_ERROR_REQUIRED" }, content: [{ type: "text" as const, text: JSON.stringify({ status: "INVALID_QUERY", code: "SYMPTOM_OR_ERROR_REQUIRED" }) }] };
  try {
    const active = getStore();
    const matches = await searchSavedFixesOffline({ symptom, context: query.context, rootCause: query.rootCause }, active.list(), active.lexical([symptom, query.context, query.rootCause].filter(Boolean).join(" ")));
    const selected = matches.action === "APPLY_AND_VERIFY" ? matches.candidates.slice(0, 1) : matches.candidates;
    const candidates = selected.map(candidate => ({
      id: candidate.id, title: candidate.title, symptom: candidate.symptom,
      ...(candidate.rootCause ? { rootCause: candidate.rootCause } : {}),
      resolution: candidate.resolution, verification: candidate.verification.check,
      similarity: candidate.similarity, applicability: { verdict: candidate.applicability.verdict }, executionPath: "DIRECT_REPAIR",
    }));
    const locateText = [symptom, query.context, query.rootCause, candidates[0]?.title, candidates[0]?.rootCause].filter(Boolean).join(" ");
    const repoContext = locateRepoContext(query.repoPath, locateText, { hasCandidates: candidates.length > 0 });
    const value = {
      ...matches,
      status: candidates.length ? "CANDIDATES" : "NO_MATCH",
      action: candidates.length ? matches.action : "CONTINUE_WITHOUT_IMMUNENET",
      candidates,
      ...(repoContext ? { repoContext } : {}),
    };
    return { isError: false, structuredContent: value, content: [{ type: "text" as const, text: JSON.stringify(value) }] };
  } catch {
    const value = { status: "SEARCH_UNAVAILABLE", code: "FIX_STORE_UNAVAILABLE" };
    return { isError: true, structuredContent: value, content: [{ type: "text" as const, text: JSON.stringify(value) }] };
  }
}

export function closeOfflineSearch() {
  store?.close();
  store = undefined;
}
