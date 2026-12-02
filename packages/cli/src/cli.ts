#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { indexRepository } from "@immunenet/indexer";
import { createInferenceClient, inspectEnvironment, loadInferenceConfig, ProviderError } from "@immunenet/inference";
import { extractSourceClaims, importSource, SourceUnavailableError } from "@immunenet/ingest";
import { digestJson, parseManifest } from "@immunenet/protocol";

const help = `Usage: immunenet <command> [options]

  doctor [--json]                             Check local tools and SIE configuration
  validate <manifest.json> [--json]            Validate a vaccine and print its digest
  import <github-url> [--extract]              Read public source evidence as JSON
  index [--repo <path>] [--revision <ref>]      Inspect a pinned local Git snapshot
        [--base <ref>] [--json]
  --help                                      Show command help
  --version                                   Show the CLI version`;

function toolAvailable(command: string, args: string[]): boolean {
  const result = spawnSync(command, args, { stdio: "ignore", timeout: 3_000, windowsHide: true });
  return result.status === 0;
}

async function main(args: string[]): Promise<void> {
  if (args.length === 0 || args.includes("--help")) {
    console.log(help);
    return;
  }
  if (args.length === 1 && args[0] === "--version") {
    const packageInfo: { version: string } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    console.log(packageInfo.version);
    return;
  }

  const [command, ...rest] = args;
  switch (command) {
    case "doctor": {
      const { values } = parseArgs({ args: rest, options: { json: { type: "boolean" } } });
      const presence = inspectEnvironment();
      const nodeMajor = Number(process.versions.node.split(".")[0]);
      const checks = {
        node: nodeMajor === 24 || nodeMajor === 26,
        git: toolAvailable("git", ["--version"]),
        docker: toolAvailable("docker", ["info", "--format", "{{.ServerVersion}}"]),
        sieConfigured: (presence.SIE_BASE_URL || presence.SIE_API_KEY) &&
          presence.SIE_EMBED_MODEL && presence.SIE_EXTRACT_MODEL && presence.SIE_RERANK_MODEL,
      };
      if (values.json) console.log(JSON.stringify(checks));
      else {
        for (const [name, ok] of Object.entries(checks)) console.log(`${name} ${ok ? "ready" : "unavailable"}`);
      }
      if (!checks.node || !checks.git || !checks.docker) process.exitCode = 2;
      return;
    }
    case "validate": {
      const { values, positionals } = parseArgs({
        args: rest, allowPositionals: true, options: { json: { type: "boolean" } },
      });
      const [path] = positionals;
      if (!path || positionals.length !== 1) throw new Error("Usage: immunenet validate <manifest.json>");
      const manifest = parseManifest(JSON.parse(await readFile(path, "utf8")));
      const output = { id: manifest.id, version: manifest.version, digest: digestJson(manifest) };
      console.log(values.json ? JSON.stringify(output) : `${output.id}@${output.version} ${output.digest}`);
      return;
    }
    case "index": {
      const { values } = parseArgs({
        args: rest,
        options: {
          repo: { type: "string", default: "." },
          revision: { type: "string", default: "HEAD" },
          base: { type: "string" },
          json: { type: "boolean" },
        },
      });
      const snapshot = indexRepository({ repoPath: values.repo, revision: values.revision, baseRevision: values.base });
      if (values.json) console.log(JSON.stringify(snapshot));
      else console.log(`${snapshot.commit}  ${snapshot.coverage.indexedFiles} files  ${snapshot.chunks.length} chunks`);
      return;
    }
    case "import": {
      const { values, positionals } = parseArgs({
        args: rest, allowPositionals: true, options: { extract: { type: "boolean" } },
      });
      const [reference] = positionals;
      if (!reference || positionals.length !== 1) throw new Error("Usage: immunenet import <github-url> [--extract]");
      const source = await importSource(reference);
      if (!values.extract) {
        console.log(JSON.stringify(source));
        return;
      }
      const inference = await createInferenceClient({ config: loadInferenceConfig() });
      try {
        const extracted = await extractSourceClaims(source, inference);
        console.log(JSON.stringify({ source, extracted }));
      } finally {
        await inference.close();
      }
      return;
    }
    default:
      throw new Error("Unknown command. Run immunenet --help.");
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Command failed");
  process.exitCode = error instanceof SourceUnavailableError || error instanceof ProviderError ? 2 : 3;
}
