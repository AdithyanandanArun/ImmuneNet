import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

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
  image?: string;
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

export type PackageManagerKind = "npm" | "pnpm" | "yarn" | "none";
export type InstallCommand = { file: string; args: string[]; env?: Record<string, string> };
export type InstallPlan = { manager: PackageManagerKind; lockfile?: string; cacheKey: string; commands: InstallCommand[] };

const TEST_FILE = /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$/;
const SHA = /^[0-9a-f]{40}$/i;
const NODE_IMAGE_MAJORS = [20, 22, 24, 26] as const;
const NODE_IMAGE = (major: number) => (major === 26 ? "node:26-slim" : `node:${major}-bookworm-slim`);
const NODE_IMAGE_FALLBACKS = [...NODE_IMAGE_MAJORS].reverse().map(NODE_IMAGE);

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

function readText(path: string): string | undefined {
  try { return readFileSync(path, "utf8"); } catch { return undefined; }
}

function readJson<T>(path: string): T | undefined {
  const text = readText(path);
  if (text === undefined) return undefined;
  try { return JSON.parse(text) as T; } catch { return undefined; }
}

type Manifest = { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; engines?: { node?: string }; packageManager?: string; workspaces?: unknown };

function manifest(root: string): Manifest {
  return readJson<Manifest>(join(root, "package.json")) ?? {};
}

function dependencies(root: string): Record<string, string> {
  const pkg = manifest(root);
  return { ...pkg.dependencies, ...pkg.devDependencies };
}

/** Directories that own a test file: the repository root plus the nearest package.json ancestor. */
export function packageRoots(root: string, testFiles: readonly string[]): string[] {
  const roots = new Set<string>();
  if (existsSync(join(root, "package.json"))) roots.add(resolve(root));
  for (const file of testFiles) {
    let dir = dirname(resolve(root, file));
    const stop = resolve(root);
    while (dir.startsWith(stop) && dir !== dirname(dir)) {
      if (existsSync(join(dir, "package.json"))) { roots.add(dir); break; }
      if (dir === stop) break;
      dir = dirname(dir);
    }
  }
  return [...roots];
}

/** Detects the package manager from lockfiles, falling back to npm-without-lockfile. */
export function detectPackageManager(root: string): { manager: PackageManagerKind; lockfile?: string } {
  if (existsSync(join(root, "pnpm-lock.yaml"))) return { manager: "pnpm", lockfile: "pnpm-lock.yaml" };
  if (existsSync(join(root, "yarn.lock"))) return { manager: "yarn", lockfile: "yarn.lock" };
  if (existsSync(join(root, "package-lock.json"))) return { manager: "npm", lockfile: "package-lock.json" };
  if (existsSync(join(root, "npm-shrinkwrap.json"))) return { manager: "npm", lockfile: "npm-shrinkwrap.json" };
  if (existsSync(join(root, "package.json"))) return { manager: "npm" };
  return { manager: "none" };
}

function pnpmVersion(root: string): string {
  const declared = manifest(root).packageManager;
  const match = declared?.match(/^pnpm@(\d+)(?:\.(\d+))?/);
  if (match?.[1]) return match[1];
  const lock = readText(join(root, "pnpm-lock.yaml")) ?? "";
  const version = lock.match(/^lockfileVersion:\s*['"]?(\d+)/m)?.[1];
  // pnpm 9 writes lockfile 9.0; pnpm 10 is backward compatible and widely available.
  return version === "6" ? "8" : version === "5" ? "7" : "10";
}

function yarnMajor(root: string): number {
  const declared = manifest(root).packageManager;
  const match = declared?.match(/^yarn@(\d+)/);
  if (match?.[1]) return Number(match[1]);
  return existsSync(join(root, ".yarnrc.yml")) ? 4 : 1;
}

const IGNORE_SCRIPTS = "--ignore-scripts";

function npmCommands(root: string, lockfile: string | undefined): InstallCommand[] {
  const base = ["--include=dev", "--no-audit", "--no-fund", IGNORE_SCRIPTS];
  if (lockfile) {
    return [
      { file: "npm", args: ["ci", ...base] },
      { file: "npm", args: ["ci", ...base, "--legacy-peer-deps"] },
      // A lockfile that drifted from package.json (common in monorepos) still pins as much as possible.
      { file: "npm", args: ["install", ...base, "--legacy-peer-deps"] },
    ];
  }
  return [
    { file: "npm", args: ["install", ...base, "--package-lock=false"] },
    { file: "npm", args: ["install", ...base, "--package-lock=false", "--legacy-peer-deps"] },
  ];
}

function pnpmCommands(root: string): InstallCommand[] {
  const version = pnpmVersion(root);
  const base = [IGNORE_SCRIPTS, "--reporter=append-only", "--config.confirmModulesPurge=false", "--config.package-manager-strict=false"];
  return [
    { file: "npx", args: ["--yes", `pnpm@${version}`, "install", "--frozen-lockfile", ...base] },
    { file: "npx", args: ["--yes", `pnpm@${version}`, "install", "--no-frozen-lockfile", ...base] },
  ];
}

function yarnCommands(root: string): InstallCommand[] {
  const major = yarnMajor(root);
  if (major >= 2) {
    return [
      { file: "npx", args: ["--yes", `@yarnpkg/cli-dist@${major}`, "install", "--immutable"], env: { YARN_ENABLE_SCRIPTS: "false" } },
      { file: "npx", args: ["--yes", `@yarnpkg/cli-dist@${major}`, "install"], env: { YARN_ENABLE_SCRIPTS: "false" } },
    ];
  }
  return [
    { file: "npx", args: ["--yes", "yarn@1", "install", "--frozen-lockfile", IGNORE_SCRIPTS, "--non-interactive"] },
    { file: "npx", args: ["--yes", "yarn@1", "install", IGNORE_SCRIPTS, "--non-interactive"] },
  ];
}

function installFingerprint(root: string, manager: PackageManagerKind, nodeMajor: number): string {
  const files = ["package.json", "pnpm-lock.yaml", "yarn.lock", "package-lock.json", "npm-shrinkwrap.json", "pnpm-workspace.yaml", ".npmrc", ".yarnrc.yml"];
  const hash = createHash("sha256").update(`${manager}:${nodeMajor}`);
  for (const file of files) {
    const text = readText(join(root, file));
    if (text !== undefined) hash.update(`\0${file}\0`).update(text);
  }
  return hash.digest("hex").slice(0, 32);
}

/** Pure install plan: every command keeps lifecycle scripts disabled and never fetches a test runner on demand. */
export function planInstall(root: string, nodeMajor = inferNodeMajor(root)): InstallPlan {
  const { manager, lockfile } = detectPackageManager(root);
  const cacheKey = installFingerprint(root, manager, nodeMajor);
  if (manager === "none") return { manager, cacheKey, commands: [] };
  if (manager === "pnpm") return { manager, ...(lockfile ? { lockfile } : {}), cacheKey, commands: pnpmCommands(root) };
  if (manager === "yarn") return { manager, ...(lockfile ? { lockfile } : {}), cacheKey, commands: yarnCommands(root) };
  return { manager, ...(lockfile ? { lockfile } : {}), cacheKey, commands: npmCommands(root, lockfile) };
}

function parseMajor(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = value.match(/(?:^|[^\d])(\d{1,3})(?:\.\d+)?/);
  return match?.[1] ? Number(match[1]) : undefined;
}

function chooseMajor(minimum: number): number {
  const available = NODE_IMAGE_MAJORS.find(major => major >= minimum);
  return available ?? NODE_IMAGE_MAJORS[NODE_IMAGE_MAJORS.length - 1]!;
}

/**
 * Picks a Node major from .nvmrc/.node-version, then old-toolchain heuristics, then engines.node.
 * Old mocha (and the axios-era suites that ship with it) predates Node 26 and crashes there, so it
 * pins Node 20 even when no engine range is declared.
 */
export function inferNodeMajor(root: string): number {
  const explicit = parseMajor(readText(join(root, ".nvmrc"))?.trim()) ?? parseMajor(readText(join(root, ".node-version"))?.trim());
  if (explicit && explicit >= 16) return chooseMajor(explicit);
  const pkg = manifest(root);
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const mocha = parseMajor(deps.mocha);
  const engine = parseMajor(pkg.engines?.node);
  if (mocha !== undefined && mocha < 9 && (engine === undefined || engine <= 20)) return 20;
  if (engine !== undefined) return chooseMajor(engine);
  const types = parseMajor(deps["@types/node"]);
  if (types !== undefined && types >= 20) return chooseMajor(types);
  return 24;
}

export function selectNodeImage(root: string, override?: string): { image: string; major: number } {
  if (override) {
    const major = parseMajor(override) ?? 24;
    return { image: override, major };
  }
  const major = inferNodeMajor(root);
  return { image: NODE_IMAGE(major), major };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Added test titles from the fixed revision's diff, used to focus slow suites on the regression. */
export function addedTestTitles(diff: string): string[] {
  const titles: string[] = [];
  for (const line of diff.split("\n")) {
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    const match = line.match(/\b(?:it|test|specify)\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/);
    if (match?.[2]) titles.push(match[2]);
  }
  return [...new Set(titles)];
}

function sourceText(root: string, files: readonly string[]): string {
  return files.map(file => readText(join(root, file)) ?? "").join("\n");
}

function runnerBinary(root: string, roots: readonly string[], name: string): string {
  for (const dir of [root, ...roots]) {
    const relativeBin = relative(root, join(dir, "node_modules", ".bin", name));
    if (existsSync(join(root, relativeBin))) return relativeBin;
  }
  return `node_modules/.bin/${name}`;
}

function mochaFlags(root: string): string[] {
  const pkg = readJson<{ scripts?: Record<string, string> }>(join(root, "package.json"));
  const script = pkg?.scripts?.test ?? "";
  const flags: string[] = [];
  const tokens = script.split(/\s+/);
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token === "--require" || token === "-r") {
      const value = tokens[index + 1];
      if (value && !value.startsWith("-")) { flags.push("--require", value); index++; }
    } else if (token === "--check-leaks") {
      flags.push("--check-leaks");
    }
  }
  return flags;
}

/**
 * Picks a test command for the overlaid regression files from the project's own tooling. Monorepo
 * subpackages contribute their own dependencies and config to the decision.
 */
export function inferTestCommand(root: string, testFiles: readonly string[], options: { nodeMajor?: number; grep?: readonly string[] } = {}): string[] | undefined {
  const files = [...testFiles];
  if (existsSync(join(root, "package.json"))) {
    const roots = packageRoots(root, files);
    const deps: Record<string, string> = {};
    for (const dir of roots) Object.assign(deps, dependencies(dir));
    const sources = sourceText(root, files);
    const typescript = files.some(file => /\.[cm]?tsx?$/.test(file));
    const tsx = deps.tsx !== undefined;
    const nodeMajor = options.nodeMajor ?? parseMajor(process.versions.node) ?? 24;
    const grep = options.grep?.length ? `(?:${options.grep.map(escapeRegExp).join("|")})` : undefined;
    // Projects often mix runners (undici: node:test plus a jest subtree), so the test file's own imports decide first.
    if (/from ["']node:test["']|require\(["']node:test["']\)|from ["']test["']/.test(sources)) {
      if (typescript && tsx) return ["node", "--import=tsx/esm", "--test", ...(grep ? ["--test-name-pattern", grep] : []), ...files];
      return ["node", "--test", ...(grep ? ["--test-name-pattern", grep] : []), ...files];
    }
    if (/from ["']vitest["']|require\(["']vitest["']\)/.test(sources) && deps.vitest) return [runnerBinary(root, roots, "vitest"), "run", ...(grep ? ["-t", grep] : []), ...files];
    if (/from ["']@jest\/globals["']|require\(["']@jest\/globals["']\)/.test(sources) && deps.jest) return [runnerBinary(root, roots, "jest"), "--ci", ...(grep ? ["-t", grep] : []), ...files];
    if (/require\(["'](?:tap|tape)["']\)|from ["'](?:tap|tape)["']/.test(sources)) return ["node", ...files];
    if (typescript && tsx && !deps.vitest && !deps.jest && !deps.mocha) return ["node", "--import=tsx/esm", "--test", ...files];
    // Installed binaries run directly: the sandbox has no network, so nothing may be fetched on demand.
    if (deps.vitest) return [runnerBinary(root, roots, "vitest"), "run", ...(grep ? ["-t", grep] : []), ...files];
    if (deps.jest) return [runnerBinary(root, roots, "jest"), "--ci", ...(grep ? ["-t", grep] : []), ...files];
    if (deps.mocha) return [runnerBinary(root, roots, "mocha"), ...mochaFlags(root), ...(grep ? ["--grep", grep] : []), ...files];
    if (deps.ava) return [runnerBinary(root, roots, "ava"), ...files];
    if (deps.borp) return ["node", "--test", ...(grep ? ["--test-name-pattern", grep] : []), ...files];
    if (typescript && nodeMajor < 22) return ["node", "--import=tsx/esm", "--test", ...(grep ? ["--test-name-pattern", grep] : []), ...files];
    return ["node", "--test", ...(grep ? ["--test-name-pattern", grep] : []), ...files];
  }
  if (files.every(file => file.endsWith(".py"))) return ["python", "-m", "pytest", "-q", ...files];
  if (files.every(file => file.endsWith(".go"))) return ["go", "test", ...[...new Set(files.map(file => `./${dirname(file)}`))]];
  return undefined;
}

async function copyModules(source: string, target: string): Promise<boolean> {
  rmSync(target, { recursive: true, force: true });
  const hardlink = await exec("cp", ["-al", source, target], { timeoutMs: 120_000 });
  if (hardlink.exitCode === 0) return true;
  const copy = await exec("cp", ["-a", source, target], { timeoutMs: 600_000 });
  return copy.exitCode === 0;
}

/** pnpm ignores the npm `workspaces` field, so bridge it to pnpm-workspace.yaml when the repo lacks one. */
function ensurePnpmWorkspace(root: string): void {
  if (existsSync(join(root, "pnpm-workspace.yaml"))) return;
  const workspaces = manifest(root).workspaces;
  if (!workspaces) return;
  const patterns = Array.isArray(workspaces) ? workspaces.filter((value): value is string => typeof value === "string") : Object.keys(workspaces);
  if (!patterns.length) return;
  writeFileSync(join(root, "pnpm-workspace.yaml"), `packages:\n${patterns.map(pattern => `  - ${JSON.stringify(pattern)}\n`).join("")}`);
}

async function install(root: string, timeoutMs: number, nodeMajor: number, modulesCache?: string): Promise<string | undefined> {
  if (!existsSync(join(root, "package.json"))) return undefined;
  const plan = planInstall(root, nodeMajor);
  if (plan.manager === "pnpm") ensurePnpmWorkspace(root);
  if (!plan.manager || plan.manager === "none" || !plan.commands.length) return undefined;
  const deps = dependencies(root);
  if (Object.keys(deps).length === 0) return undefined;
  if (modulesCache) {
    const cached = join(modulesCache, plan.cacheKey);
    if (existsSync(cached) && await copyModules(cached, join(root, "node_modules"))) return undefined;
  }
  let timedOut = false;
  for (const command of plan.commands) {
    const result = await exec(command.file, command.args, { cwd: root, timeoutMs, env: command.env ? { ...safeEnv(), ...command.env } : safeEnv() });
    if (result.exitCode === 0) {
      if (modulesCache) {
        const cached = join(modulesCache, plan.cacheKey);
        if (!existsSync(cached)) {
          mkdirSync(dirname(cached), { recursive: true });
          await exec("cp", ["-a", join(root, "node_modules"), cached], { timeoutMs: 600_000 });
        }
      }
      return undefined;
    }
    timedOut ||= result.timedOut;
  }
  return timedOut ? "INSTALL_TIMEOUT" : "INSTALL_FAILED";
}

async function dockerAvailable(image: string) {
  const result = await exec("docker", ["image", "inspect", image], { timeoutMs: 10_000 });
  return result.exitCode === 0;
}

/** Returns a usable image, pulling the preferred one when possible and otherwise falling back. */
async function ensureImage(preferred: string): Promise<string | undefined> {
  if (await dockerAvailable(preferred)) return preferred;
  const pull = await exec("docker", ["pull", preferred], { timeoutMs: 600_000 });
  if (pull.exitCode === 0 && await dockerAvailable(preferred)) return preferred;
  for (const fallback of [preferred, ...NODE_IMAGE_FALLBACKS]) {
    if (await dockerAvailable(fallback)) return fallback;
  }
  return undefined;
}

function resolveCommand(root: string, command: string[]): string[] {
  const [file, ...args] = command;
  if (!file?.startsWith("node_modules/")) return command;
  if (existsSync(join(root, file))) return command;
  const packagesDir = join(root, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir) as string[]) {
      const candidate = join("packages", entry, file);
      if (existsSync(join(root, candidate))) return [candidate, ...args];
    }
  }
  return command;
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

/** Test files that can actually exercise a runtime regression; type-only and helper files are skipped. */
function isRuntimeTest(file: string): boolean {
  if (/\.d\.ts$/.test(file) || /\.test-d\.ts$/.test(file)) return false;
  if (/(^|\/)test\/types\//.test(file)) return false;
  if (/(^|\/)__helpers\.[cm]?[jt]sx?$/.test(file)) return false;
  if (/(^|\/)test\/support\//.test(file)) return false;
  return true;
}

export async function qualifyByReplay(options: ReplayOptions): Promise<ReplayQualification> {
  const sandbox = options.sandbox ?? "docker";
  const repeats = Math.min(Math.max(options.repeats ?? 1, 1), 5);
  const now = options.now ?? (() => new Date());
  const base = {
    ...(options.fixId ? { fixId: options.fixId } : {}), repository: options.repository, fixedSha: options.fixedSha,
    sandbox, runs: [] as ReplayRun[], testFiles: options.testFiles ?? [], evidenceLevel: "agent-reported" as const,
  };
  const inconclusive = (reason: string, extra: Partial<ReplayQualification> = {}): ReplayQualification =>
    ({ ...base, ...extra, status: "INCONCLUSIVE", reason, qualifiedAt: now().toISOString() });
  if (!SHA.test(options.fixedSha) || (options.buggySha && !SHA.test(options.buggySha))) return inconclusive("INVALID_REVISION");
  if (sandbox === "docker" && options.image && !(await dockerAvailable(options.image))) return inconclusive("SANDBOX_UNAVAILABLE");

  const cacheRoot = resolve(options.cacheDir ?? join(tmpdir(), "immunenet-replay-cache"));
  mkdirSync(cacheRoot, { recursive: true });
  const local = existsSync(options.repository) ? resolve(options.repository) : undefined;
  const mirror = local ?? join(cacheRoot, digest(options.repository).slice(7, 23));
  // Scratch worktrees live beside the cache so node_modules can be hardlinked into them without a copy.
  const scratch = mkdtempSync(join(cacheRoot, "scratch-"));
  const worktrees: string[] = [];
  try {
    if (!local) {
      if (!existsSync(join(mirror, ".git"))) await git(cacheRoot, ["clone", "--quiet", "--filter=blob:none", "--no-checkout", options.repository, mirror], 300_000);
      await git(mirror, ["fetch", "--quiet", "--depth", "2", "origin", options.fixedSha], 300_000).catch(() => undefined);
    }
    const buggySha = options.buggySha ?? await git(mirror, ["rev-parse", `${options.fixedSha}^`]).catch(() => "");
    if (!SHA.test(buggySha)) return inconclusive("PARENT_REVISION_UNAVAILABLE");
    const changed = (await git(mirror, ["diff", "--name-only", buggySha, options.fixedSha])).split("\n").filter(Boolean);
    const testFiles = options.testFiles?.length ? options.testFiles : changed.filter(file => TEST_FILE.test(file) && isRuntimeTest(file));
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
    const selection = selectNodeImage(fixedDir, options.image);
    const nodeMajor = selection.major;
    let image = selection.image;
    if (sandbox === "docker") {
      const usable = await ensureImage(selection.image);
      if (!usable) return inconclusive("SANDBOX_UNAVAILABLE", { buggySha, testFiles });
      image = usable;
    }
    const diff = await exec("git", ["diff", buggySha, options.fixedSha, "--", ...testFiles], { cwd: mirror });
    const grep = addedTestTitles(diff.stdout);
    const baseCommand = resolveCommand(fixedDir, options.command ?? inferTestCommand(fixedDir, testFiles, { nodeMajor }) ?? []);
    if (!baseCommand.length) return inconclusive("UNKNOWN_TEST_COMMAND", { buggySha, testFiles });
    const focused = options.command ? baseCommand : resolveCommand(fixedDir, inferTestCommand(fixedDir, testFiles, { nodeMajor, grep }) ?? baseCommand);
    const focusedCommand = focused.length ? focused : baseCommand;
    const modulesCache = join(cacheRoot, "modules");
    for (const dir of [fixedDir, buggyDir]) {
      const problem = await install(dir, options.installTimeoutMs ?? 600_000, nodeMajor, modulesCache);
      if (problem) return inconclusive(problem, { buggySha, testFiles, command: focusedCommand, image });
    }
    if (focusedCommand[0]?.startsWith("node_modules/") && !existsSync(join(fixedDir, focusedCommand[0]))) {
      return inconclusive("TEST_RUNNER_NOT_INSTALLED", { buggySha, testFiles, command: focusedCommand, image });
    }
    const runSuite = async (command: string[]): Promise<ReplayRun[]> => {
      const collected: ReplayRun[] = [];
      for (let repeat = 0; repeat < repeats; repeat++) {
        for (const [revision, dir, sha] of [["buggy", buggyDir, buggySha], ["fixed", fixedDir, options.fixedSha]] as const) {
          const result = await runTests(dir, command, sandbox, image, options.testTimeoutMs ?? 300_000);
          const output = `${result.stdout}\n${result.stderr}`;
          collected.push({ revision, sha, exitCode: result.timedOut ? null : result.exitCode, durationMs: result.durationMs, outputDigest: digest(output),
            ...(result.exitCode !== 0 ? { outputTail: output.trim().slice(-400) } : {}) });
        }
      }
      return collected;
    };
    const grade = (runs: ReplayRun[]): { status: ReplayStatus; reason?: string } => {
      const buggyRuns = runs.filter(run => run.revision === "buggy");
      const fixedRuns = runs.filter(run => run.revision === "fixed");
      // Identical failure output on both revisions is an environment problem, not evidence about the fix.
      const environmentFailure = fixedRuns.some(run => run.exitCode !== 0) &&
        buggyRuns.some(run => fixedRuns.some(fixed => fixed.exitCode !== 0 && fixed.outputTail && normalizeOutput(fixed.outputTail) === normalizeOutput(run.outputTail ?? "")));
      const fixedTimedOut = fixedRuns.some(run => run.exitCode === null);
      // A buggy run that hangs is a genuine failure when the corrected revision passes: several upstream
      // fixes turn an infinite retry/await loop into a prompt rejection.
      const buggyFailed = buggyRuns.length > 0 && buggyRuns.every(run => run.exitCode === null || run.exitCode !== 0);
      const status: ReplayStatus = fixedTimedOut || environmentFailure ? "INCONCLUSIVE"
        : fixedRuns.some(run => run.exitCode !== 0) ? "FIXED_FAILS"
        : buggyFailed ? "QUALIFIED"
        : "NOT_REPRODUCED";
      return { status, ...(status === "INCONCLUSIVE" ? { reason: environmentFailure ? "ENVIRONMENT_FAILURE" : "TEST_TIMEOUT" } : {}) };
    };
    let command = focusedCommand;
    let runs = await runSuite(command);
    let graded = grade(runs);
    // Focused runs can miss the regression when a nested subtest needs its parent's sibling state. When the
    // focused run does not qualify, replay the whole test file before reporting it as not reproduced.
    if (grep.length && command !== baseCommand && (graded.status === "NOT_REPRODUCED" || graded.status === "FIXED_FAILS")) {
      const fullRuns = await runSuite(baseCommand);
      const fullGraded = grade(fullRuns);
      if (fullGraded.status === "QUALIFIED") { runs = fullRuns; graded = fullGraded; command = baseCommand; }
    }
    const { status, reason } = graded;
    return {
      ...base, status, ...(reason ? { reason } : {}), buggySha, testFiles, command, image, runs,
      evidenceLevel: status === "QUALIFIED" ? "reproduced" : "agent-reported", qualifiedAt: now().toISOString(),
    };
  } catch (error) {
    return inconclusive(error instanceof Error ? error.message.slice(0, 200) : "REPLAY_FAILED");
  } finally {
    for (const dir of worktrees) await exec("git", ["worktree", "remove", "--force", dir], { cwd: mirror }).catch(() => undefined);
    rmSync(scratch, { recursive: true, force: true });
  }
}
