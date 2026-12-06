import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { searchSavedFixesOffline } from "../src/fix-search.ts";
import { openFixStore } from "../src/fix-store.ts";

const community = JSON.parse(readFileSync(new URL("../../../data/community-fixes.json", import.meta.url), "utf8")) as {
  items: Array<{ id: string; createdAt: string; fix: { title: string; symptom: string; context: string; rootCause?: string; resolution: string; verification: { check: string; outcome: "passed" } } }>;
};
const indexDirectory = mkdtempSync(join(tmpdir(), "immunenet-offline-index-"));
const indexStore = openFixStore(join(indexDirectory, "fixes.sqlite"));
indexStore.seedCommunity(community.items);
const fixes = indexStore.list();
after(() => { indexStore.close(); rmSync(indexDirectory, { recursive: true, force: true }); });
function search(symptom: string) {
  return searchSavedFixesOffline({ symptom }, fixes, indexStore.lexical(symptom));
}

test("bundled seed inserts 270 fixes once in one quick transaction", () => {
  const directory = mkdtempSync(join(tmpdir(), "immunenet-offline-seed-"));
  const path = join(directory, "fixes.sqlite");
  try {
    const store = openFixStore(path);
    const started = performance.now();
    assert.equal(store.seedCommunity(community.items), 270);
    assert.ok(performance.now() - started < 200);
    assert.equal(store.list().length, 270);
    store.close();
    const reopened = openFixStore(path);
    assert.equal(reopened.seedCommunity(community.items), 0);
    assert.equal(reopened.list().length, 270);
    assert.equal(reopened.get(community.items[0]!.id)?.title, community.items[0]!.fix.title);
    reopened.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("offline lexical search finds four bundled fixes without upstream names", () => {
  const queries = [
    ["SSE retry field injection bug so CR or LF cannot inject extra SSE fields", "writeSSE did not reject"],
    ["Router options supplied as the string false behave as enabled instead of boolean false", "Router options passed as the string"],
    ["Node HTTP negative timeout crashes with ERR_OUT_OF_RANGE and unhandled timer error", "negative timeout crashed"],
    ["record key stringifying to __proto__ bypasses prototype guard", "__proto__ bypassed the guard"],
  ];
  for (const [symptom, expectedTitle] of queries) {
    const result = search(symptom!);
    assert.equal(result.status, "CANDIDATES", symptom);
    assert.match(result.candidates[0]!.title, new RegExp(expectedTitle!, "i"));
    assert.equal(result.action, "APPLY_AND_VERIFY");
  }
});

test("offline lexical search rejects diverse unrelated hard negatives", () => {
  const queries = [
    "JWT signature verification accepts a forged algorithm", "React stale closure in useEffect reads old state",
    "CSS grid layout places an item in the wrong column", "SQL pagination skips duplicate rows at page boundaries",
    "CSV quote escaping breaks fields with embedded quotes", "GraphQL batch loader returns data for the wrong key",
    "Rust mutex deadlock under concurrent writes", "Docker image cache uses a stale layer",
    "HTML button has the wrong color", "Java memory leak in an object cache", "Kubernetes pod restarts after readiness probe",
    "Python async function raises on empty input", "Go HTTP handler returns the wrong status code",
    "Redis connection pool leaks sockets", "Python date parser accepts an invalid leap day",
  ];
  search(queries[0]!); // Build the in-memory IDF index before measuring query latency.
  const started = performance.now();
  for (const symptom of queries) {
    assert.equal(search(symptom).status, "NO_MATCH", symptom);
  }
  assert.ok(performance.now() - started < queries.length * 15, `offline search averaged ${(performance.now() - started) / queries.length}ms per hard negative`);
});
