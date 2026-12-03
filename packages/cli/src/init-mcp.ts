import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

export const MCP_CLIENTS = ["claude", "codex", "cursor", "all"] as const;
export type McpClient = (typeof MCP_CLIENTS)[number];
type AgentClient = Exclude<McpClient, "all">;
type FileStatus = "created" | "updated" | "unchanged" | "conflict";

export interface OnboardingFile {
  path: string;
  client: AgentClient;
  status: FileStatus;
  reason?: string;
}

export interface OnboardingOutcome {
  output: { repo: string; client: McpClient; files: OnboardingFile[] };
  exitCode: 0 | 2;
}

const SERVER = "immunenet";
const SERVER_ENTRY = { command: "immunenet", args: ["mcp"] };

const TOML_HEADER = `[mcp_servers.${SERVER}]`;
const TOML_BODY = [`command = "immunenet"`, `args = ["mcp"]`];
const TOML_SECTION = `${[TOML_HEADER, ...TOML_BODY].join("\n")}\n`;
// Matches any line that names the ImmuneNet server entry in TOML, whether as a table, subtable, or key.
const TOML_REFERENCE = /^\s*(\[\s*mcp_servers\s*\.\s*"?immunenet"?\s*[.\]]|mcp_servers\s*\.\s*"?immunenet"?\s*[.=]|"?immunenet"?\s*=)/;

const BEGIN = "<!-- immunenet:fix-memory:begin -->";
const END = "<!-- immunenet:fix-memory:end -->";
const GUIDANCE = [
  "## ImmuneNet fix memory",
  "",
  "For an ordinary functional bug, call `search_fixes` from the `immunenet` MCP server with the observed symptom and relevant context before implementing a fix. Compare each candidate with the current bug, and treat similarity as evidence for review rather than proof.",
  "If a candidate applies, adapt it, run the local regression check, and call `report_fix_outcome` with `helped` or `failed` after the check. An adaptation of an existing fix needs feedback only.",
  "After a new or materially different resolution passes a local check, call `save_fix` with a concise title, symptom, context, root cause, resolution, and `verification: { check, outcome: \"passed\" }`.",
  "Omit secrets, credentials, raw logs, and unrelated work. If search is unavailable, continue normally and say so.",
].join("\n");
const MARKDOWN_BLOCK = [BEGIN, GUIDANCE, END].join("\n");
const CURSOR_RULE = [
  "---",
  "description: ImmuneNet fix memory for ordinary functional bugs",
  "alwaysApply: true",
  "---",
  "",
  GUIDANCE,
  "",
].join("\n");

type Plan = { kind: "unchanged" } | { kind: "write"; next: string } | { kind: "conflict"; reason: string };
type Planner = (current: string | undefined) => Plan;

interface Target {
  client: AgentClient;
  path: string;
  plan: Planner;
}

const unchanged: Plan = { kind: "unchanged" };
const write = (next: string): Plan => ({ kind: "write", next });
const conflict = (reason: string): Plan => ({ kind: "conflict", reason });
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function planJsonServer(current: string | undefined): Plan {
  let document: unknown = {};
  if (current !== undefined && current.trim() !== "") {
    try {
      document = JSON.parse(current);
    } catch {
      return conflict("existing file is not valid JSON");
    }
  }
  if (!isObject(document)) return conflict("existing file is not a JSON object");
  const servers: unknown = "mcpServers" in document ? document.mcpServers : {};
  if (!isObject(servers)) return conflict("mcpServers is not an object");
  if (Object.hasOwn(servers, SERVER)) {
    return isDeepStrictEqual(servers[SERVER], SERVER_ENTRY)
      ? unchanged
      : conflict(`mcpServers.${SERVER} already exists with different settings`);
  }
  return write(`${JSON.stringify({ ...document, mcpServers: { ...servers, [SERVER]: SERVER_ENTRY } }, null, 2)}\n`);
}

function appendBlock(text: string, block: string): string {
  if (text.trim() === "") return block;
  const separator = text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return `${text}${separator}${block}`;
}

function planToml(current: string | undefined): Plan {
  const text = current ?? "";
  const lines = text.split(/\r?\n/);
  const references = lines.filter((line) => TOML_REFERENCE.test(line));
  if (references.length === 0) return write(appendBlock(text, TOML_SECTION));
  if (references.length !== 1 || references[0]!.trim() !== TOML_HEADER) {
    return conflict(`${TOML_HEADER} is defined in an unexpected form`);
  }
  const start = lines.findIndex((line) => line.trim() === TOML_HEADER);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) break;
    if (trimmed && !trimmed.startsWith("#")) body.push(trimmed);
  }
  return isDeepStrictEqual(body, TOML_BODY)
    ? unchanged
    : conflict(`${TOML_HEADER} already exists with different settings`);
}

const clean = (line: string) => line.replace(/\r$/, "").trim();

function planMarkdown(current: string | undefined): Plan {
  if (current === undefined) return write(`${MARKDOWN_BLOCK}\n`);
  const lines = current.split("\n");
  const begins = lines.flatMap((line, index) => (clean(line) === BEGIN ? [index] : []));
  const ends = lines.flatMap((line, index) => (clean(line) === END ? [index] : []));
  if (begins.length === 0 && ends.length === 0) return write(appendBlock(current, `${MARKDOWN_BLOCK}\n`));
  if (begins.length !== 1 || ends.length !== 1 || ends[0]! < begins[0]!) {
    return conflict("ImmuneNet guidance markers are incomplete or duplicated");
  }
  const start = begins[0]!;
  const end = ends[0]!;
  const existing = lines.slice(start, end + 1).map(clean);
  if (isDeepStrictEqual(existing, MARKDOWN_BLOCK.split("\n"))) return unchanged;
  return write([...lines.slice(0, start), ...MARKDOWN_BLOCK.split("\n"), ...lines.slice(end + 1)].join("\n"));
}

function planCursorRule(current: string | undefined): Plan {
  if (current === undefined) return write(CURSOR_RULE);
  return current === CURSOR_RULE ? unchanged : conflict("rule file exists with different content");
}

const TARGETS: Target[] = [
  { client: "claude", path: ".mcp.json", plan: planJsonServer },
  { client: "claude", path: "CLAUDE.md", plan: planMarkdown },
  { client: "codex", path: ".codex/config.toml", plan: planToml },
  { client: "codex", path: "AGENTS.md", plan: planMarkdown },
  { client: "cursor", path: ".cursor/mcp.json", plan: planJsonServer },
  { client: "cursor", path: ".cursor/rules/immunenet-fix-memory.mdc", plan: planCursorRule },
];

export function parseMcpClient(value: string | undefined): McpClient {
  const selected = value ?? "all";
  if ((MCP_CLIENTS as readonly string[]).includes(selected)) return selected as McpClient;
  throw new Error("--client must be one of claude, codex, cursor, or all");
}

async function applyTarget(root: string, target: Target): Promise<OnboardingFile> {
  const path = join(root, target.path);
  const file = { path, client: target.client };
  let current: string | undefined;
  try {
    current = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") return { ...file, status: "conflict", reason: `cannot read existing file (${code ?? "unknown"})` };
  }
  const plan = target.plan(current);
  if (plan.kind === "conflict") return { ...file, status: "conflict", reason: plan.reason };
  if (plan.kind === "unchanged") return { ...file, status: "unchanged" };
  await mkdir(dirname(path), { recursive: true });
  if (current === undefined) {
    await writeFile(path, plan.next, { flag: "wx" });
    return { ...file, status: "created" };
  }
  await writeFile(path, plan.next);
  return { ...file, status: "updated" };
}

/**
 * Adds ImmuneNet's fix-memory MCP server and agent guidance to a repository.
 * Existing files are merged or left untouched; any conflicting user setting is reported, never overwritten.
 */
export async function initMcpOnboarding(repo: string, client: McpClient): Promise<OnboardingOutcome> {
  const root = resolve(repo);
  const info = await stat(root).catch(() => undefined);
  if (!info?.isDirectory()) throw new Error("init --mcp requires an existing repository directory");
  const files: OnboardingFile[] = [];
  for (const target of TARGETS.filter((item) => client === "all" || item.client === client)) {
    files.push(await applyTarget(root, target));
  }
  const conflicts = files.filter((file) => file.status === "conflict").length;
  return { output: { repo: root, client, files }, exitCode: conflicts ? 2 : 0 };
}
