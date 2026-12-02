import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const executable = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function cli(...args: string[]) {
  return spawnSync(process.execPath, [executable, ...args], { encoding: "utf8" });
}

async function withRepository(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "immunenet-init-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("init creates an empty lock in the repository and reports its path", async () => {
  await withRepository(async (directory) => {
    const result = cli("init", "--repo", directory);
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.created, join(directory, "immunenet.lock.json"));
    assert.deepEqual(JSON.parse(await readFile(output.created, "utf8")), { schema_version: 1, vaccines: [] });
  });
});

test("init refuses to replace an existing lock and leaves it unchanged", async () => {
  await withRepository(async (directory) => {
    assert.equal(cli("init", "--repo", directory).status, 0);
    const lockPath = join(directory, "immunenet.lock.json");
    await writeFile(lockPath, JSON.stringify({ schema_version: 1, vaccines: [], note: "approved" }));

    const second = cli("init", "--repo", directory);
    assert.equal(second.status, 3);
    assert.equal(second.stdout, "");
    assert.match(second.stderr, /--force/);
    assert.equal(JSON.parse(await readFile(lockPath, "utf8")).note, "approved");
  });
});

test("init --force replaces an existing lock", async () => {
  await withRepository(async (directory) => {
    const lockPath = join(directory, "immunenet.lock.json");
    await writeFile(lockPath, "stale");
    const result = cli("init", "--repo", directory, "--force");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(await readFile(lockPath, "utf8")), { schema_version: 1, vaccines: [] });
  });
});

test("init rejects a missing repository and unexpected positional arguments", async () => {
  await withRepository(async (directory) => {
    const missing = cli("init", "--repo", join(directory, "absent"));
    assert.equal(missing.status, 3);
    assert.equal(missing.stdout, "");

    const positional = cli("init", "extra", "--repo", directory);
    assert.equal(positional.status, 3);
    assert.equal(positional.stdout, "");
  });
});
