import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inferTestCommand, qualifyByReplay } from "../src/replay-qualify.ts";

const gitEnv = ["-c", "user.email=t@example.com", "-c", "user.name=t"];

function history(options: { testDetectsBug: boolean; includeTest?: boolean }) {
  const root = mkdtempSync(join(tmpdir(), "immunenet-replay-src-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(join(root, "src")); mkdirSync(join(root, "test"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", type: "module" }));
  writeFileSync(join(root, "src/clamp.js"), "export const clamp = (n, lo, hi) => Math.max(lo, n);\n");
  execFileSync("git", [...gitEnv, "add", "."], { cwd: root });
  execFileSync("git", [...gitEnv, "commit", "-qm", "buggy"], { cwd: root });
  const buggy = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  writeFileSync(join(root, "src/clamp.js"), "export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));\n");
  if (options.includeTest !== false) {
    writeFileSync(join(root, "test/clamp.test.js"), `import assert from "node:assert/strict";\nimport test from "node:test";\nimport { clamp } from "../src/clamp.js";\ntest("clamp", () => assert.equal(clamp(${options.testDetectsBug ? 9 : 1}, 0, 5), ${options.testDetectsBug ? 5 : 1}));\n`);
  }
  execFileSync("git", [...gitEnv, "add", "."], { cwd: root });
  execFileSync("git", [...gitEnv, "commit", "-qm", "fix upper bound"], { cwd: root });
  const fixed = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  return { root, buggy, fixed };
}

test("a regression test that fails before and passes after the fix qualifies the fix", { timeout: 60_000 }, async () => {
  const { root, buggy, fixed } = history({ testDetectsBug: true });
  try {
    const record = await qualifyByReplay({ repository: root, fixedSha: fixed, fixId: "sha256:x", sandbox: "local-unsafe", repeats: 2 });
    assert.equal(record.status, "QUALIFIED", JSON.stringify(record));
    assert.equal(record.buggySha, buggy, "the parent commit is the buggy revision");
    assert.deepEqual(record.testFiles, ["test/clamp.test.js"]);
    assert.deepEqual(record.command, ["node", "--test", "test/clamp.test.js"]);
    assert.equal(record.runs.length, 4);
    assert.equal(record.evidenceLevel, "reproduced");
    assert.equal(execFileSync("git", ["worktree", "list"], { cwd: root, encoding: "utf8" }).trim().split("\n").length, 1, "worktrees are cleaned up");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tests that do not detect the bug, missing tests, and bad revisions are reported honestly", { timeout: 60_000 }, async () => {
  const weak = history({ testDetectsBug: false });
  const untested = history({ testDetectsBug: true, includeTest: false });
  try {
    assert.equal((await qualifyByReplay({ repository: weak.root, fixedSha: weak.fixed, sandbox: "local-unsafe" })).status, "NOT_REPRODUCED");
    const missing = await qualifyByReplay({ repository: untested.root, fixedSha: untested.fixed, sandbox: "local-unsafe" });
    assert.deepEqual([missing.status, missing.reason], ["INCONCLUSIVE", "NO_REGRESSION_TEST"]);
    assert.equal((await qualifyByReplay({ repository: weak.root, fixedSha: "nope", sandbox: "local-unsafe" })).reason, "INVALID_REVISION");
  } finally {
    rmSync(weak.root, { recursive: true, force: true });
    rmSync(untested.root, { recursive: true, force: true });
  }
});

test("test commands follow the project's own runner", () => {
  const root = mkdtempSync(join(tmpdir(), "immunenet-replay-cmd-"));
  try {
    writeFileSync(join(root, "package.json"), JSON.stringify({ devDependencies: { vitest: "3" } }));
    assert.deepEqual(inferTestCommand(root, ["a.test.ts"]), ["npx", "--no-install", "vitest", "run", "a.test.ts"]);
    rmSync(join(root, "package.json"));
    assert.deepEqual(inferTestCommand(root, ["tests/test_x.py"]), ["python", "-m", "pytest", "-q", "tests/test_x.py"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
