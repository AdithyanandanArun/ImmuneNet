import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adapterDigest, runIsolated } from "../../../packages/runner/src/sandbox.ts";
import { digestJson, parseManifest } from "../../../packages/protocol/src/index.ts";

const upstream = process.argv[2];
assert.ok(upstream, "Usage: node fixtures/cases/p-queue-241-queued-abort/qualify.ts <local p-queue clone>");
const caseDir = import.meta.dirname;
const manifest = parseManifest(JSON.parse(await readFile(join(caseDir, "vaccine.json"), "utf8")));
const source = await readFile(join(caseDir, "adapter.mjs"), "utf8");
const lock = await readFile(join(caseDir, "subject", "package-lock.json"), "utf8");
const adapter = { source, digest: adapterDigest(source) };
const fixed = manifest.provenance.fixed_sha;
assert.ok(fixed);

for (const [revision, expected] of [[manifest.provenance.buggy_sha, "FAIL"], [fixed, "PASS"]] as const) {
  const dir = await mkdtemp(join(tmpdir(), "immunenet-p-queue-"));
  await cp(join(caseDir, "subject"), dir, { recursive: true });
  try {
    const archive = execFileSync("git", ["-C", upstream, "archive", "--format=tar", revision, "source"]);
    execFileSync("tar", ["-x", "-C", dir], { input: archive });
    const image = `immunenet-p-queue:${revision}`;
    execFileSync("docker", ["build", "--build-arg", `TARGET_SHA=${revision}`, "--tag", image, dir], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    const imageId = execFileSync("docker", ["image", "inspect", "-f", "{{.Id}}", image], { encoding: "utf8" }).trim();
    const lockDigest = digestJson(JSON.parse(lock));
    for (let attempt = 1; attempt <= 3; attempt++) {
      const evidence = await runIsolated({
        manifest,
        reviewedAdapter: adapter,
        applicability: { decision: "YES", evidence: [manifest.provenance.source_url] },
        imageId,
      });
      assert.ok(evidence.result.controls.every((entry) => entry.assertion?.holds));
      assert.equal(evidence.result.status, expected);
      assert.equal(evidence.result.experiment?.assertion?.actual, expected === "FAIL" ? "pending" : "AbortError");
      console.log(JSON.stringify({ revision, attempt, lockDigest, ...evidence }));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
console.log("Historical fail/pass qualification verified");
