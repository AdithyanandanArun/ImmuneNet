#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkRepository, compileQueueBinding, matchVaccineToRepository, planProtection, planQueueBinding,
  qualifyManifest, RegistrySyncError } from "@immunenet/engine";
import { indexRepository } from "@immunenet/indexer";
import { createInferenceClient, inspectEnvironment, loadInferenceConfig, ProviderError } from "@immunenet/inference";
import { draftFromManifest, extractSourceClaims, importDraft, importSource, SourceUnavailableError } from "@immunenet/ingest";
import { startMcpServer } from "@immunenet/mcp";
import { digestJson, parseManifest } from "@immunenet/protocol";
import { initMcpOnboarding, parseMcpClient } from "./init-mcp.ts";
import { syncLocalRegistry } from "./registry.ts";
import { evolvePlan, initLock, replayEvidence, verifyRepairPlan } from "./workflows.ts";

const help = `Usage: immunenet <command> [options]

  mcp                                         Start the fix memory MCP server over stdio
  init [--repo <path>] [--force]              Create an empty immunenet.lock.json
  init --mcp [--repo <path>]                  Add fix memory MCP config and agent guidance
       [--client claude|codex|cursor|all]
  doctor [--json]                             Check local tools and SIE configuration
  validate <manifest.json> [--json]            Validate a vaccine and print its digest
  import <github-url> [--extract] [--draft]    Read public source evidence or propose a draft as JSON
  import <manifest.json> --draft              Import a local manifest as an unqualified draft
  index [--repo <path>] [--revision <ref>]      Inspect a pinned local Git snapshot
        [--base <ref>] [--json]
  scan --vaccine <manifest.json>               Rank evidence in a pinned local Git snapshot
       [--repo <path>] [--revision <ref>] [--sie] [--json [--binding]]
  qualify <manifest.json> --plan <plan.json>  Replay reviewed source and transfer stages as JSON
  sync --registry <origin> --key <pem>       Verify registry changes and cache approved manifests
       [--repo <path>]
  check --lock <immunenet.lock.json>         Run approved checks at the exact repository revision
        [--repo <path>] [--revision <ref>] [--changed --base <ref>] [--json]
  protect --task <text> --vaccine <path>    Suggest relevant checks from local manifests
  replay <evidence.json>                      Re-run one recorded sandbox run and compare its output
  repair --plan <plan.json>                   Verify a reviewed repair against its witness and checks
  evolve --plan <plan.json>                   Search reviewed mutations and print the JSON result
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
    case "mcp": {
      if (rest.length) throw new Error("Usage: immunenet mcp");
      await startMcpServer();
      return;
    }
    case "init": {
      const usage = "Usage: immunenet init [--repo <path>] [--force] or immunenet init --mcp [--repo <path>] [--client claude|codex|cursor|all]";
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          repo: { type: "string", default: "." },
          force: { type: "boolean" },
          mcp: { type: "boolean" },
          client: { type: "string" },
        },
      });
      if (positionals.length !== 0) throw new Error(usage);
      if (values.mcp) {
        if (values.force) throw new Error(usage);
        const outcome = await initMcpOnboarding(values.repo, parseMcpClient(values.client));
        console.log(JSON.stringify(outcome.output));
        const conflicts = outcome.output.files.filter((file) => file.status === "conflict").length;
        if (conflicts) console.error(`${conflicts} existing ImmuneNet setting(s) conflict and were left unchanged; review the reported files`);
        process.exitCode = outcome.exitCode;
        return;
      }
      if (values.client !== undefined) throw new Error(usage);
      console.log(JSON.stringify(await initLock(values.repo, Boolean(values.force))));
      return;
    }
    case "replay": {
      const { positionals } = parseArgs({ args: rest, allowPositionals: true });
      const [evidencePath] = positionals;
      if (!evidencePath || positionals.length !== 1) throw new Error("Usage: immunenet replay <evidence.json>");
      const outcome = await replayEvidence(evidencePath);
      console.log(JSON.stringify(outcome.output));
      process.exitCode = outcome.exitCode;
      return;
    }
    case "repair": {
      const { values, positionals } = parseArgs({ args: rest, options: { plan: { type: "string" } } });
      if (!values.plan || positionals.length !== 0) throw new Error("Usage: immunenet repair --plan <plan.json>");
      const outcome = await verifyRepairPlan(values.plan);
      console.log(JSON.stringify(outcome.output));
      process.exitCode = outcome.exitCode;
      return;
    }
    case "evolve": {
      const { values, positionals } = parseArgs({ args: rest, options: { plan: { type: "string" } } });
      if (!values.plan || positionals.length !== 0) throw new Error("Usage: immunenet evolve --plan <plan.json>");
      const outcome = await evolvePlan(values.plan);
      console.log(JSON.stringify(outcome.output));
      process.exitCode = outcome.exitCode;
      return;
    }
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
        args: rest, allowPositionals: true, options: {
          extract: { type: "boolean" }, draft: { type: "boolean" },
        },
      });
      const [reference] = positionals;
      const usage = "Usage: immunenet import <github-url> [--extract] [--draft] or import <manifest.json> --draft";
      if (!reference || positionals.length !== 1) throw new Error(usage);
      if (values.draft && !/^https?:\/\//i.test(reference)) {
        if (values.extract) throw new Error(usage);
        console.log(JSON.stringify(draftFromManifest(JSON.parse(await readFile(reference, "utf8")))));
        return;
      }
      const source = values.draft ? undefined : await importSource(reference);
      const inference = values.extract ? await createInferenceClient({ config: loadInferenceConfig() }) : undefined;
      try {
        if (source) {
          console.log(JSON.stringify(inference ? { source, extracted: await extractSourceClaims(source, inference) } : source));
        } else {
          console.log(JSON.stringify(await importDraft(reference, { inference })));
        }
      } finally {
        await inference?.close();
      }
      return;
    }
    case "qualify": {
      const { values, positionals } = parseArgs({
        args: rest, allowPositionals: true, options: { plan: { type: "string" } },
      });
      if (!values.plan || positionals.length !== 1) {
        throw new Error("Usage: immunenet qualify <manifest.json> --plan <plan.json>");
      }
      const planPath = resolve(values.plan);
      const manifest = JSON.parse(await readFile(positionals[0]!, "utf8"));
      const reviewedPlan = JSON.parse(await readFile(planPath, "utf8"));
      const qualification = await qualifyManifest(manifest, reviewedPlan, dirname(planPath));
      console.log(JSON.stringify(qualification));
      if (qualification.failure) process.exitCode = 2;
      return;
    }
    case "sync": {
      const { values } = parseArgs({
        args: rest,
        options: {
          registry: { type: "string" },
          key: { type: "string" },
          repo: { type: "string", default: "." },
        },
      });
      if (!values.registry || !values.key) throw new Error("Usage: immunenet sync --registry <origin> --key <pem>");
      const result = await syncLocalRegistry(values.repo, values.registry, values.key);
      console.log(JSON.stringify(result));
      if (result.revoked.length || result.unavailable.length) process.exitCode = 2;
      return;
    }
    case "check": {
      const { values } = parseArgs({
        args: rest,
        options: {
          lock: { type: "string" },
          repo: { type: "string", default: "." },
          revision: { type: "string", default: "HEAD" },
          base: { type: "string" },
          changed: { type: "boolean" },
          json: { type: "boolean" },
        },
      });
      if (!values.lock || Boolean(values.changed) !== Boolean(values.base)) {
        throw new Error("Usage: immunenet check --lock <path> [--changed --base <ref>]");
      }
      try {
        const lockFile = resolve(values.lock);
        const lock = JSON.parse(await readFile(lockFile, "utf8"));
        const result = await checkRepository({
          repoPath: values.repo, revision: values.revision, baseRevision: values.base, lock, lockDirectory: dirname(lockFile),
        });
        if (values.json) console.log(JSON.stringify(result));
        else for (const entry of result.results) console.log(`${entry.status} ${entry.digest}${entry.reason ? ` ${entry.reason}` : ""}`);
        process.exitCode = result.exitCode;
      } catch (error) {
        if (!values.json) throw error;
        console.log(JSON.stringify({ exitCode: 3, reason: "INVALID_CHECK_INPUT", results: [] }));
        process.exitCode = 3;
      }
      return;
    }
    case "protect": {
      const { values } = parseArgs({
        args: rest, options: {
          task: { type: "string" },
          vaccine: { type: "string", multiple: true },
        },
      });
      if (!values.task?.trim() || values.task.length > 2048 || !values.vaccine?.length || values.vaccine.length > 25) {
        throw new Error("Usage: immunenet protect --task <text> --vaccine <path>");
      }
      const manifests = await Promise.all(values.vaccine.map(async (path) =>
        parseManifest(JSON.parse(await readFile(path, "utf8")))));
      console.log(JSON.stringify(await planProtection(values.task, manifests)));
      return;
    }
    case "scan": {
      const { values } = parseArgs({
        args: rest,
        options: {
          vaccine: { type: "string" },
          repo: { type: "string", default: "." },
          revision: { type: "string", default: "HEAD" },
          sie: { type: "boolean" },
          json: { type: "boolean" },
          binding: { type: "boolean" },
        },
      });
      if (!values.vaccine) throw new Error("Usage: immunenet scan --vaccine <manifest.json>");
      if (values.binding && !values.json) throw new Error("Use --binding with --json to include the binding artifact");
      const manifest = parseManifest(JSON.parse(await readFile(values.vaccine, "utf8")));
      const snapshot = indexRepository({ repoPath: values.repo, revision: values.revision });
      const config = values.sie ? loadInferenceConfig() : undefined;
      const inference = config && await createInferenceClient({ config });
      try {
        const match = await matchVaccineToRepository({ manifest, snapshot, inference });
        const assessment = values.binding ? compileQueueBinding(manifest, snapshot) : planQueueBinding(manifest, snapshot);
        const { applicability } = assessment;
        const output = {
          commit: snapshot.commit,
          vaccineDigest: digestJson(manifest),
          mode: config ? "hybrid" : "lexical",
          ...(config ? { models: { embed: config.models.embed, rerank: config.models.rerank } } : {}),
          coverage: snapshot.coverage,
          applicability,
          applicabilityCitations: assessment.citations,
          ...(values.binding && "binding" in assessment ? { binding: assessment.binding } : {}),
          candidates: match.shortlist.map((candidate) => ({
            id: candidate.id,
            path: candidate.chunk!.path,
            startLine: candidate.chunk!.startLine,
            endLine: candidate.chunk!.endLine,
            contentHash: candidate.chunk!.contentHash,
            rank: candidate.rank,
            lexicalRank: candidate.lexicalRank,
            denseRank: candidate.denseRank,
            rerankRank: candidate.rerankRank,
          })),
        };
        if (values.json) console.log(JSON.stringify(output));
        else {
          console.log(`${output.commit}  ${output.mode}  applicability ${applicability.decision}`);
          for (const candidate of output.candidates) {
            console.log(`${candidate.rank}  ${candidate.path}:${candidate.startLine}-${candidate.endLine}`);
          }
        }
      } finally {
        await inference?.close();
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
  process.exitCode = error instanceof SourceUnavailableError || error instanceof ProviderError ||
    error instanceof RegistrySyncError ? 2 : 3;
}
