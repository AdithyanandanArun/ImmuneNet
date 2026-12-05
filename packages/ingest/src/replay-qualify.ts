import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * LIB-03: qualify an imported fix by replaying its upstream regression test against the buggy (parent)
 * and corrected revisions. The fix commit's test files are overlaid onto the buggy revision; the fix is
 * qualified only when every repetition fails before the fix and passes after it.
 *
 * Third-party code never runs on the host by default: dependencies install with lifecycle scripts
 * disabled, and tests execute in a network-less, capability-dropped container. `sandbox: "local-unsafe"`
 * exists for trusted fixtures and requires an explicit opt-in.
 */

export type ReplaySandbox = "docker" | "local-unsafe";
export type ReplayStatus = "QUALIFIED" | "NOT_REPRODUCED" | "FIXED_FAILS" | "INCONCLUSIVE";
export type ReplayRun = { revision: "buggy" | "fixed"; sha: string; exitCode: number | null; durationMs: number; outputDigest: string; outputTail?: string };
export type ReplayQualification = {
  fixId?: string;
  status: ReplayStatus;
  reason?: string;
  repository: string;
  buggySha?: string;
  fixedSha: string;
  testFiles: string[];
  command?: string[];
  sandbox: ReplaySandbox;
  runs: ReplayRun[];
  evidenceLevel: "agent-reported" | "reproduced";
  qualifiedAt: string;
};

export type ReplayOptions = {
  /** Git URL or local repository path. */
  repository: string;
  fixedSha: string;
  buggySha?: string;
  fixId?: string;
  testFiles?: string[];
  command?: string[];
  sandbox?: ReplaySandbox;
  image?: string;
  repeats?: number;
  cacheDir?: string;
  installTimeoutMs?: number;
  testTimeoutMs?: number;
  now?: () => Date;
};

const TEST_FILE = /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$/;
const SHA = /^[0-9a-f]{40}$/i;

type Exec = { exitCode: number | null; stdout: string; stderr: string; durationMs: number; timedOut: boolean };

function exec(file: string, args: string[], options: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<Exec> {
  const started = Date.now();
  return new Promise(resolvePromise => {
    execFile(file, args, {
      cwd: options.cwd, timeout: options.timeoutMs ?? 120_000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8", killSignal: "SIGKILL",
      env: options.env ?? safeEnv(),
    }, (error, stdout, stderr) => {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      resolvePromise({
        exitCode: typeof code === "number" ? code : error ? null : 0, stdout: String(stdout), stderr: String(stderr),
        durationMs: Date.now() - started, timedOut: Boolean(error && (error as { killed?: boolean }).killed),
      });
    });
  });
}

function safeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || /^AWS_/i.test(key) || /(?:^|_)(?:TOKEN|KEY|SECRET|PASSWORD|CREDENTIALS?)$/i.test(key)) continue;
    if (key === "NODE_TEST_CONTEXT" || key === "NODE_OPTIONS") continue;
    env[key] = value;
  }
  return { ...env, CI: "1", npm_config_audit: "false", npm_config_fund: "false" };
}

/** Strips timestamps, hashes, durations and ANSI colors so infrastructure errors compare equal. */
const normalizeOutput = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/[0-9a-f]{6,}/gi, "H").replace(/\d+/g, "N").trim();

const digest = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

async function git(cwd: string, args: string[], timeoutMs = 120_000) {
  const result = await exec("git", args, { cwd, timeoutMs });
  if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim().split("\n").at(-1) ?? ""}`);
  return result.stdout.trim();
}

/** Picks a test command for the overlaid regression files from the project's own tooling. */
export function inferTestCommand(root: string, testFiles: readonly string[]): string[] | undefined {
  const files = [...testFiles];
  if (existsSync(join(root, "package.json"))) {
    let pkg: { devDependencies?: Record<string, string>; dependencies?: Record<string, string> } = {};
    try { pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")); } catch { /* invalid manifest */ }
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    // Projects often mix runners (undici: node:test plus a jest subtree), so the test file's own imports decide first.
    const sources = files.map(file => { try { return readFileSync(join(root, file), "utf8"); } catch { return ""; } }).join("\n");
    if (/from ["']node:test["']|require\(["']node:test["']\)|from ["']test["']/.test(sources)) return ["node", "--test", ...files];
    if (/from ["']vitest["']/.test(sources) && deps.vitest) return ["node_modules/.bin/vitest", "run", ...files];
    if (/from ["']@jest\/globals["']/.test(sources) && deps.jest) return ["node_modules/.bin/jest", "--ci", ...files];
    if (/require\(["'](?:tap|tape)["']\)|from ["'](?:tap|tape)["']/.test(sources)) return ["node", ...files];
    // Installed binaries run directly: the sandbox has no network, so nothing may be fetched on demand.
    if (deps.vitest) return ["node_modules/.bin/vitest", "run", ...files];
    if (deps.jest) return ["node_modules/.bin/jest", "--ci", ...files];
    if (deps.mocha) return ["node_modules/.bin/mocha", ...files];
    if (deps.ava) return ["node_modules/.bin/ava", ...files];
    return ["node", "--test", ...files];
  }
  if (files.every(file => file.endsWith(".py"))) return ["python", "-m", "pytest", "-q", ...files];
  if (files.every(file => file.endsWith(".go"))) return ["go", "test", ...[...new Set(files.map(file => `./${dirname(file)}`))]];
  return undefined;
}

async function install(root: string, timeoutMs: number): Promise<string | undefined> {
  if (!existsSync(join(root, "package.json"))) return undefined;
  let pkg: { dependencies?: object; devDependencies?: object } = {};
  try { pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")); } catch { return "INVALID_PACKAGE_JSON"; }
  const needsDeps = Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length > 0;
  if (!needsDeps) return undefined;
  if (!existsSync(join(root, "package-lock.json")) && !existsSync(join(root, "npm-shrinkwrap.json"))) return "UNSUPPORTED_PACKAGE_MANAGER";
  // Lifecycle scripts stay disabled: installing must never execute third-party code on the host.
  const result = await exec("npm", ["ci", "--ignore-scripts", "--include=dev", "--no-audit", "--no-fund"], { cwd: root, timeoutMs });
  return result.exitCode === 0 ? undefined : result.timedOut ? "INSTALL_TIMEOUT" : "INSTALL_FAILED";
}

async function dockerAvailable(image: string) {
  const result = await exec("docker", ["image", "inspect", image], { timeoutMs: 10_000 });
  return result.exitCode === 0;
}

async function runTests(root: string, command: string[], sandbox: ReplaySandbox, image: string, timeoutMs: number): Promise<Exec> {
  if (sandbox === "local-unsafe") {
    const [file, ...args] = command;
    return exec(file!, args, { cwd: root, timeoutMs });
  }
  // Rootless Docker maps container root to the invoking user, so that is the identity that can write the
  // bind-mounted worktree; rootful Docker runs as the host user's uid/gid instead of root.
  const rootless = (await exec("docker", ["info", "-f", "{{json .SecurityOptions}}"], { timeoutMs: 10_000 })).stdout.includes("rootless");
  const uid = rootless ? 0 : typeof process.getuid === "function" ? process.getuid() : 1000;
  const gid = rootless ? 0 : typeof process.getgid === "function" ? process.getgid() : 1000;
  return exec("docker", [
    "run", "--rm", "--pull", "never", "--network", "none", "--init", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--cpus", "2", "--memory", "2g", "--memory-swap", "2g", "--pids-limit", "512", "--user", `${uid}:${gid}`,
    "--tmpfs", "/tmp:rw,nosuid,nodev,size=256m", "-e", "CI=1", "-e", "HOME=/tmp",
    "--mount", `type=bind,source=${root},target=/work`, "-w", "/work", image, ...command,
  ], { timeoutMs: timeoutMs + 15_000 });
}

export async function qualifyByReplay(options: ReplayOptions): Promise<ReplayQualification> {
  const sandbox = options.sandbox ?? "docker";
  const image = options.image ?? "node:24-bookworm-slim";
  const repeats = Math.min(Math.max(options.repeats ?? 1, 1), 5);
  const now = options.now ?? (() => new Date());
  const base = {
    ...(options.fixId ? { fixId: options.fixId } : {}), repository: options.repository, fixedSha: options.fixedSha,
    sandbox, runs: [] as ReplayRun[], testFiles: options.testFiles ?? [], evidenceLevel: "agent-reported" as const,
  };
  const inconclusive = (reason: string, extra: Partial<ReplayQualification> = {}): ReplayQualification =>
    ({ ...base, ...extra, status: "INCONCLUSIVE", reason, qualifiedAt: now().toISOString() });
  if (!SHA.test(options.fixedSha) || (options.buggySha && !SHA.test(options.buggySha))) return inconclusive("INVALID_REVISION");
  if (sandbox === "docker" && !(await dockerAvailable(image))) return inconclusive("SANDBOX_UNAVAILABLE");

  const cacheRoot = resolve(options.cacheDir ?? join(tmpdir(), "immunenet-replay-cache"));
  mkdirSync(cacheRoot, { recursive: true });
  const local = existsSync(options.repository) ? resolve(options.repository) : undefined;
  const mirror = local ?? join(cacheRoot, digest(options.repository).slice(7, 23));
  const scratch = mkdtempSync(join(tmpdir(), "immunenet-replay-"));
  const worktrees: string[] = [];
  try {
    if (!local) {
      if (!existsSync(join(mirror, ".git"))) await git(cacheRoot, ["clone", "--quiet", "--filter=blob:none", "--no-checkout", options.repository, mirror], 300_000);
      await git(mirror, ["fetch", "--quiet", "--depth", "2", "origin", options.fixedSha], 300_000).catch(() => undefined);
    }
    const buggySha = options.buggySha ?? await git(mirror, ["rev-parse", `${options.fixedSha}^`]).catch(() => "");
    if (!SHA.test(buggySha)) return inconclusive("PARENT_REVISION_UNAVAILABLE");
    const changed = (await git(mirror, ["diff", "--name-only", buggySha, options.fixedSha])).split("\n").filter(Boolean);
    const testFiles = options.testFiles?.length ? options.testFiles : changed.filter(file => TEST_FILE.test(file));
    if (!testFiles.length) return inconclusive("NO_REGRESSION_TEST", { buggySha });

    const fixedDir = join(scratch, "fixed");
    const buggyDir = join(scratch, "buggy");
    await git(mirror, ["worktree", "add", "--quiet", "--detach", fixedDir, options.fixedSha], 300_000);
    worktrees.push(fixedDir);
    await git(mirror, ["worktree", "add", "--quiet", "--detach", buggyDir, buggySha], 300_000);
    worktrees.push(buggyDir);
    // The corrected revision's regression tests become the oracle for the buggy revision.
    for (const file of testFiles) {
      const content = await exec("git", ["show", `${options.fixedSha}:${file}`], { cwd: mirror });
      if (content.exitCode !== 0) return inconclusive("TEST_FILE_UNREADABLE", { buggySha, testFiles });
      mkdirSync(dirname(join(buggyDir, file)), { recursive: true });
      writeFileSync(join(buggyDir, file), content.stdout);
    }
    const command = options.command ?? inferTestCommand(fixedDir, testFiles);
    if (!command) return inconclusive("UNKNOWN_TEST_COMMAND", { buggySha, testFiles });
    for (const dir of [fixedDir, buggyDir]) {
      const problem = await install(dir, options.installTimeoutMs ?? 600_000);
      if (problem) return inconclusive(problem, { buggySha, testFiles, command });
    }
    if (command[0]?.startsWith("node_modules/") && !existsSync(join(fixedDir, command[0]))) {
      return inconclusive("TEST_RUNNER_NOT_INSTALLED", { buggySha, testFiles, command });
    }
    const runs: ReplayRun[] = [];
    for (let repeat = 0; repeat < repeats; repeat++) {
      for (const [revision, dir, sha] of [["buggy", buggyDir, buggySha], ["fixed", fixedDir, options.fixedSha]] as const) {
        const result = await runTests(dir, command, sandbox, image, options.testTimeoutMs ?? 300_000);
        const output = `${result.stdout}\n${result.stderr}`;
        runs.push({ revision, sha, exitCode: result.timedOut ? null : result.exitCode, durationMs: result.durationMs, outputDigest: digest(output),
          ...(result.exitCode !== 0 ? { outputTail: output.trim().slice(-400) } : {}) });
      }
    }
    const buggyRuns = runs.filter(run => run.revision === "buggy");
    const fixedRuns = runs.filter(run => run.revision === "fixed");
    // Identical failure output on both revisions is an environment problem, not evidence about the fix.
    const environmentFailure = fixedRuns.some(run => run.exitCode !== 0) &&
      buggyRuns.some(run => fixedRuns.some(fixed => fixed.exitCode !== 0 && fixed.outputTail && normalizeOutput(fixed.outputTail) === normalizeOutput(run.outputTail ?? "")));
    const status: ReplayStatus = runs.some(run => run.exitCode === null) || environmentFailure ? "INCONCLUSIVE"
      : fixedRuns.some(run => run.exitCode !== 0) ? "FIXED_FAILS"
      : buggyRuns.every(run => run.exitCode !== 0) ? "QUALIFIED"
      : "NOT_REPRODUCED";
    return {
      ...base, status, ...(status === "INCONCLUSIVE" ? { reason: environmentFailure ? "ENVIRONMENT_FAILURE" : "TEST_TIMEOUT" } : {}), buggySha, testFiles, command, runs,
      evidenceLevel: status === "QUALIFIED" ? "reproduced" : "agent-reported", qualifiedAt: now().toISOString(),
    };
  } catch (error) {
    return inconclusive(error instanceof Error ? error.message.slice(0, 200) : "REPLAY_FAILED");
  } finally {
    for (const dir of worktrees) await exec("git", ["worktree", "remove", "--force", dir], { cwd: mirror }).catch(() => undefined);
    rmSync(scratch, { recursive: true, force: true });
  }
}
