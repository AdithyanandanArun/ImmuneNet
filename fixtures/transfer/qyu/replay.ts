import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { adapterDigest, runIsolated } from "../../../packages/runner/src/sandbox.ts";
import { digestJson, parseManifest } from "../../../packages/protocol/src/index.ts";

const image = process.argv[2] ?? "immunenet-qyu-transfer:bb808810";
const revision = "bb808810baa516a3b89bc62844d7611f0dc2c98e";
const inspect = (format: string, target: string) =>
  execFileSync("docker", ["image", "inspect", "-f", format, target], { encoding: "utf8" }).trim();
const imageId = inspect("{{.Id}}", image);
assert.equal(inspect('{{ index .Config.Labels "org.immunenet.source.revision" }}', imageId), revision);
const manifest = JSON.parse(await readFile(new URL("../../cases/p-queue-241-queued-abort/vaccine.json", import.meta.url), "utf8"));
const source = await readFile(new URL("./adapter.mjs", import.meta.url), "utf8");
const result = await runIsolated({
  manifest,
  reviewedAdapter: { source, digest: adapterDigest(source) },
  applicability: {
    decision: "YES",
    evidence: ["Qyu 2.1.3 at bb808810baa516a3b89bc62844d7611f0dc2c98e documents per-job AbortSignal and rejects the job promise when the signal is already aborted."],
  },
  imageId,
});
const expectedManifestDigest = digestJson(parseManifest(manifest));
assert.equal(result.result.manifestDigest, expectedManifestDigest);
assert.equal(result.result.status, "PASS");
assert.equal(result.result.controls[0]?.assertion?.actual, "control-queued-value");
assert.equal(result.result.experiment?.assertion?.actual, "AbortError");
const lock = await readFile(new URL("./package-lock.json", import.meta.url));
console.log(JSON.stringify({
  qyuCommit: revision,
  packageLockDigest: `sha256:${createHash("sha256").update(lock).digest("hex")}`,
  imageId: result.imageId,
  adapterDigest: result.adapterDigest,
  manifestDigest: result.result.manifestDigest,
  expectedManifestDigest,
  outputDigest: result.outputDigest,
  result: result.result,
}, null, 2));
