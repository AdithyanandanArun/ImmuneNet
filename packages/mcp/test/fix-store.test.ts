import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { digestJson } from "@immunenet/protocol";
import { openFixStore, type FixInput } from "../src/fix-store.ts";

const fix: FixInput = {
  title: "Retry lost the saved result",
  symptom: "A repeated request created another memory entry.",
  context: "The client retried after its connection closed.",
  resolution: "Use a digest of canonical fix content as the primary key.",
  verification: { check: "node --test packages/mcp/test/fix-store.test.ts", outcome: "passed" },
};

test("fix store persists records and deduplicates identical content", () => {
  const directory = mkdtempSync(join(tmpdir(), "immunenet-fix-store-"));
  const path = join(directory, "fixes.sqlite");
  try {
    const first = openFixStore(path);
    const saved = first.save(fix);
    assert.deepEqual(saved, { id: digestJson(fix), alreadySaved: false });
    first.close();

    const second = openFixStore(path);
    assert.deepEqual(second.save(fix), { id: saved.id, alreadySaved: true });
    const rows = second.list();
    assert.equal(rows.length, 1);
    assert.deepEqual({ title: rows[0]?.title, symptom: rows[0]?.symptom, context: rows[0]?.context,
      resolution: rows[0]?.resolution, verification: rows[0]?.verification }, fix);
    assert.equal(rows[0]?.id, saved.id);
    assert.ok(Number.isFinite(Date.parse(rows[0]?.createdAt ?? "")));
    second.close();

    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.ok(readFileSync(path).length > 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
