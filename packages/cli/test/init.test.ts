import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

const onboardingPaths = [
  ".mcp.json",
  "CLAUDE.md",
  ".codex/config.toml",
  "AGENTS.md",
  ".cursor/mcp.json",
  ".cursor/rules/immunenet-fix-memory.mdc",
];

async function snapshot(directory: string) {
  const entries = await Promise.all(onboardingPaths.map(async (path) =>
    [path, await readFile(join(directory, path), "utf8").catch(() => null)] as const));
  return Object.fromEntries(entries);
}

const serverEntry = { command: "immunenet", args: ["mcp"] };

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

test("init --mcp configures every client, leaves the lock alone, and is idempotent", async () => {
  await withRepository(async (directory) => {
    const lockPath = join(directory, "immunenet.lock.json");
    await writeFile(lockPath, JSON.stringify({ schema_version: 1, vaccines: [], note: "approved" }));

    const first = cli("init", "--mcp", "--repo", directory);
    assert.equal(first.status, 0, first.stderr);
    const output = JSON.parse(first.stdout);
    assert.equal(output.client, "all");
    assert.deepEqual(output.files.map((file: { status: string }) => file.status), Array(6).fill("created"));
    assert.equal(JSON.parse(await readFile(lockPath, "utf8")).note, "approved");

    assert.deepEqual(JSON.parse(await readFile(join(directory, ".mcp.json"), "utf8")), { mcpServers: { immunenet: serverEntry } });
    assert.deepEqual(JSON.parse(await readFile(join(directory, ".cursor/mcp.json"), "utf8")), { mcpServers: { immunenet: serverEntry } });
    assert.equal(await readFile(join(directory, ".codex/config.toml"), "utf8"),
      '[mcp_servers.immunenet]\ncommand = "immunenet"\nargs = ["mcp"]\n');
    for (const guidance of ["CLAUDE.md", "AGENTS.md"]) {
      const text = await readFile(join(directory, guidance), "utf8");
      assert.match(text, /<!-- immunenet:fix-memory:begin -->/);
      assert.match(text, /`search_fixes`/);
      assert.match(text, /`save_fix`/);
      assert.match(text, /<!-- immunenet:fix-memory:end -->\n$/);
    }
    const rule = await readFile(join(directory, ".cursor/rules/immunenet-fix-memory.mdc"), "utf8");
    assert.match(rule, /^---\n[\s\S]*alwaysApply: true\n---\n/);
    assert.equal(existsSync(join(directory, "immunenet.lock.json")), true);

    const before = await snapshot(directory);
    const second = cli("init", "--mcp", "--repo", directory);
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(JSON.parse(second.stdout).files.map((file: { status: string }) => file.status), Array(6).fill("unchanged"));
    assert.deepEqual(await snapshot(directory), before);
  });
});

test("init --mcp without a lock never creates immunenet.lock.json", async () => {
  await withRepository(async (directory) => {
    assert.equal(cli("init", "--mcp", "--repo", directory, "--client", "codex").status, 0);
    assert.equal(existsSync(join(directory, "immunenet.lock.json")), false);
  });
});

test("init --mcp --client limits the files it writes", async () => {
  await withRepository(async (directory) => {
    const result = cli("init", "--mcp", "--repo", directory, "--client", "codex");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).files.map((file: { client: string }) => file.client), ["codex", "codex"]);
    assert.equal(existsSync(join(directory, ".mcp.json")), false);
    assert.equal(existsSync(join(directory, ".cursor")), false);
    assert.equal(existsSync(join(directory, "CLAUDE.md")), false);
    assert.match(await readFile(join(directory, "AGENTS.md"), "utf8"), /immunenet:fix-memory:begin/);
  });
});

test("init --mcp preserves existing user configuration and guidance", async () => {
  await withRepository(async (directory) => {
    await mkdir(join(directory, ".codex"), { recursive: true });
    await writeFile(join(directory, ".mcp.json"), `${JSON.stringify({
      theme: "dark",
      mcpServers: { github: { command: "gh-mcp", args: ["serve"] } },
    }, null, 2)}\n`);
    await writeFile(join(directory, "CLAUDE.md"), "# Project rules\n\nUse npm test.\n");
    await writeFile(join(directory, "AGENTS.md"), "Keep commits small.");
    const codexConfig = 'model = "gpt-5"\n\n[profiles.review]\nmodel = "o4"\n';
    await writeFile(join(directory, ".codex/config.toml"), codexConfig);

    const result = cli("init", "--mcp", "--repo", directory);
    assert.equal(result.status, 0, result.stderr);
    const statuses = Object.fromEntries(JSON.parse(result.stdout).files.map((file: { path: string; status: string }) =>
      [file.path.slice(directory.length + 1), file.status]));
    assert.equal(statuses[".mcp.json"], "updated");
    assert.equal(statuses["CLAUDE.md"], "updated");
    assert.equal(statuses[".codex/config.toml"], "updated");
    assert.equal(statuses["AGENTS.md"], "updated");

    const merged = JSON.parse(await readFile(join(directory, ".mcp.json"), "utf8"));
    assert.deepEqual(merged, {
      theme: "dark",
      mcpServers: { github: { command: "gh-mcp", args: ["serve"] }, immunenet: serverEntry },
    });
    assert.match(await readFile(join(directory, "CLAUDE.md"), "utf8"),
      /^# Project rules\n\nUse npm test\.\n\n<!-- immunenet:fix-memory:begin -->/);
    assert.match(await readFile(join(directory, "AGENTS.md"), "utf8"), /^Keep commits small\.\n\n<!-- immunenet:fix-memory:begin -->/);
    assert.equal((await readFile(join(directory, ".codex/config.toml"), "utf8")).startsWith(`${codexConfig}\n[mcp_servers.immunenet]`), true);

    const before = await snapshot(directory);
    assert.equal(cli("init", "--mcp", "--repo", directory).status, 0);
    assert.deepEqual(await snapshot(directory), before);
  });
});

test("init --mcp reports conflicting settings and leaves them byte-for-byte unchanged", async () => {
  await withRepository(async (directory) => {
    const customMcp = `${JSON.stringify({
      mcpServers: { immunenet: { command: "/opt/bin/immunenet", args: ["mcp"], env: { SIE_BASE_URL: "http://127.0.0.1:18080" } } },
    }, null, 2)}\n`;
    const brokenCursor = '{"mcpServers": ';
    const codexCustom = '[mcp_servers.immunenet]\ncommand = "/usr/local/bin/immunenet"\nargs = ["mcp"]\n';
    const partialMarkers = "# Notes\n\n<!-- immunenet:fix-memory:begin -->\nno end marker\n";
    await writeFile(join(directory, ".mcp.json"), customMcp);
    await mkdir(join(directory, ".cursor"), { recursive: true });
    await writeFile(join(directory, ".cursor/mcp.json"), brokenCursor);
    await mkdir(join(directory, ".codex"), { recursive: true });
    await writeFile(join(directory, ".codex/config.toml"), codexCustom);
    await writeFile(join(directory, "CLAUDE.md"), partialMarkers);

    const before = await snapshot(directory);
    const result = cli("init", "--mcp", "--repo", directory);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /conflict/);
    const files = JSON.parse(result.stdout).files as { path: string; status: string }[];
    assert.equal(files.filter((file) => file.status === "conflict").length, 4);
    assert.equal(files.find((file) => file.path.endsWith("AGENTS.md"))?.status, "created");
    assert.equal(files.find((file) => file.path.endsWith(".mdc"))?.status, "created");

    // Conflicting files keep their exact bytes; the two non-conflicting files are created.
    const after = await snapshot(directory);
    for (const path of [".mcp.json", "CLAUDE.md", ".codex/config.toml", ".cursor/mcp.json"]) {
      assert.equal(after[path], before[path], path);
    }
    assert.match(after["AGENTS.md"] ?? "", /immunenet:fix-memory:begin/);
    assert.match(after[".cursor/rules/immunenet-fix-memory.mdc"] ?? "", /alwaysApply: true/);
  });
});

test("init --mcp leaves unrelated clients untouched when only they conflict", async () => {
  await withRepository(async (directory) => {
    const original = JSON.stringify({ mcpServers: { immunenet: { command: "other" } } });
    await writeFile(join(directory, ".mcp.json"), original);
    const result = cli("init", "--mcp", "--repo", directory, "--client", "codex");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(join(directory, ".mcp.json"), "utf8"), original);
  });
});

test("init --mcp rejects invalid combinations, clients, and missing repositories", async () => {
  await withRepository(async (directory) => {
    const invalidClient = cli("init", "--mcp", "--repo", directory, "--client", "vscode");
    assert.equal(invalidClient.status, 3);
    assert.equal(invalidClient.stdout, "");
    assert.equal(existsSync(join(directory, ".mcp.json")), false);

    const clientWithoutMcp = cli("init", "--repo", directory, "--client", "codex");
    assert.equal(clientWithoutMcp.status, 3);
    assert.equal(clientWithoutMcp.stdout, "");
    assert.equal(existsSync(join(directory, "immunenet.lock.json")), false);

    const forced = cli("init", "--mcp", "--repo", directory, "--force");
    assert.equal(forced.status, 3);
    assert.equal(forced.stdout, "");

    const missing = cli("init", "--mcp", "--repo", join(directory, "absent"));
    assert.equal(missing.status, 3);
    assert.equal(missing.stdout, "");
  });
});
