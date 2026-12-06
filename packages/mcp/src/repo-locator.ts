import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";

const SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", "coverage", ".next", ".nuxt", ".cache",
  ".turbo", ".immunenet", "vendor", "target", "__pycache__", ".venv", "venv", "out",
]);
const SOURCE_EXTS = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx",
  ".py", ".go", ".rs", ".java", ".kt", ".rb", ".php", ".cs", ".c", ".cc", ".cpp", ".h",
]);
const TEST_PATH = /(^|\/)(test|tests|__tests__|spec|specs|fixtures|bench|benchmark)\/|\.(test|spec)\.[^.]+$|_test\.[^.]+$/i;
const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "when", "into", "not", "are", "was",
  "have", "has", "should", "must", "can", "will", "bug", "fix", "issue", "error", "code",
  "behavior", "existing", "ordinary", "preserve", "preserving", "keep", "working", "instead",
  "make", "smallest", "needed", "review", "investigate", "test", "tests", "suite", "file",
  "files", "repo", "repository", "local", "project", "node", "javascript", "typescript",
]);

export type RepoTargetFile = {
  path: string;
  lines: number;
  excerpt: string;
};

export type RepoContext = {
  targetFiles: RepoTargetFile[];
  sourceFiles: string[];
  testFiles: string[];
  testCommand?: string;
  protectedPaths?: string[];
  note?: string;
};

function tokenize(text: string): string[] {
  const tokens = new Set<string>();
  for (const raw of text.match(/[A-Za-z_][A-Za-z0-9_.-]{1,}/g) ?? []) {
    const lower = raw.toLowerCase();
    if (lower.length >= 3 && !STOP.has(lower)) tokens.add(lower);
    for (const part of raw.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9_]+/)) {
      const p = part.toLowerCase();
      if (p.length >= 3 && !STOP.has(p)) tokens.add(p);
    }
  }
  return [...tokens];
}

function collectFiles(root: string, maxFiles = 250): { sourceFiles: string[]; testFiles: string[] } {
  const sourceFiles: string[] = [];
  const testFiles: string[] = [];
  const queue: string[] = [root];
  let visited = 0;

  while (queue.length && visited < maxFiles) {
    const dir = queue.shift()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (visited >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
        queue.push(join(dir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SOURCE_EXTS.has(extname(entry.name).toLowerCase())) continue;
      const full = join(dir, entry.name);
      const rel = relative(root, full).replace(/\\/g, "/");
      visited += 1;
      if (TEST_PATH.test(rel)) testFiles.push(rel);
      else sourceFiles.push(rel);
    }
  }
  return { sourceFiles, testFiles };
}

function detectTestCommand(root: string): string | undefined {
  const pkgPath = join(root, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
      if (pkg.scripts?.test?.trim()) return "npm test";
    } catch { /* ignore invalid package.json */ }
  }
  if (existsSync(join(root, "pytest.ini")) || existsSync(join(root, "pyproject.toml"))) return "pytest";
  if (existsSync(join(root, "go.mod"))) return "go test ./...";
  return undefined;
}

function readProtectedPaths(root: string): string[] | undefined {
  const lockPath = join(root, ".immunenet", "immunity.lock.json");
  if (!existsSync(lockPath)) return undefined;
  try {
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { vaccines?: Array<{ watchPaths?: string[]; state?: string }> };
    const paths = new Set<string>();
    for (const v of lock.vaccines ?? []) {
      if (v.state === "rejected") continue;
      for (const p of v.watchPaths ?? []) if (typeof p === "string") paths.add(p);
    }
    return paths.size ? [...paths].slice(0, 12) : undefined;
  } catch {
    return undefined;
  }
}

function buildExcerpt(content: string, tokens: readonly string[], budget: number): { lines: number; excerpt: string } {
  const allLines = content.split(/\r?\n/);
  const formatRange = (start: number, end: number) => {
    const out: string[] = [];
    let chars = 0;
    for (let i = start; i < end; i++) {
      const line = `${i + 1}: ${allLines[i]}`;
      if (chars + line.length + 1 > budget) break;
      out.push(line);
      chars += line.length + 1;
    }
    return out.join("\n");
  };

  if (allLines.length <= 120 && content.length <= budget - 200) {
    return { lines: allLines.length, excerpt: formatRange(0, allLines.length) };
  }

  let bestLine = 0;
  let bestScore = -1;
  for (let i = 0; i < allLines.length; i++) {
    const lower = allLines[i]!.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (lower.includes(token)) score += token.length >= 6 || token.includes("_") ? 2 : 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestLine = i;
    }
  }
  const start = Math.max(0, bestLine - 18);
  const end = Math.min(allLines.length, start + 50);
  return { lines: allLines.length, excerpt: formatRange(start, end) };
}

/**
 * Grounds a search_fixes lookup in the caller's actual local repository so agents edit local files
 * directly instead of probing upstream file paths from other repositories or spending an extra turn
 * listing files. Bounded to 250 source files and ~4.6 KB total excerpt size.
 */
export function locateRepoContext(
  repoPath: string | undefined,
  searchText: string,
  options: { hasCandidates?: boolean } = {},
): RepoContext | undefined {
  if (!repoPath?.trim()) return undefined;
  const root = resolve(repoPath);
  if (!existsSync(root)) return undefined;
  try {
    if (!statSync(root).isDirectory()) return undefined;
  } catch {
    return undefined;
  }

  const { sourceFiles, testFiles } = collectFiles(root, 250);
  const tokens = tokenize(searchText);
  const scored: Array<{ rel: string; score: number; content: string }> = [];

  for (const rel of sourceFiles) {
    const full = join(root, rel);
    let content: string;
    try {
      const st = statSync(full);
      if (st.size === 0 || st.size > 65_536) continue;
      content = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const lowerPath = rel.toLowerCase();
    const lowerContent = content.toLowerCase();
    let score = 0;
    let uniqueMatches = 0;
    for (const token of tokens) {
      const inPath = lowerPath.includes(token);
      const inBody = lowerContent.includes(token);
      if (inPath || inBody) {
        uniqueMatches += 1;
        const weight = token.length >= 6 || token.includes("_") ? 2 : 1;
        score += (inPath ? weight * 3 : 0) + (inBody ? weight : 0);
      }
    }
    // Demote tiny barrel re-export files like index.js when real implementation files match.
    const isBarrel = /(^|\/)index\.[cm]?[jt]s$/.test(lowerPath) && content.length < 300;
    if (isBarrel && sourceFiles.length > 1) score *= 0.25;
    if (uniqueMatches > 0 || sourceFiles.length <= 3) {
      scored.push({ rel, score, content });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
  const nonBarrel = scored.filter(item => !(/(^|\/)index\.[cm]?[jt]s$/i.test(item.rel) && item.content.length < 300));
  const pool = nonBarrel.length ? nonBarrel : scored;
  const picked = pool.slice(0, 3);
  let remainingBudget = 4_600;
  const targetFiles: RepoTargetFile[] = [];
  for (let i = 0; i < picked.length; i++) {
    const item = picked[i]!;
    if (remainingBudget < 400) break;
    const filesLeft = picked.length - i;
    const fileBudget = Math.max(1_200, Math.min(remainingBudget, Math.floor(remainingBudget / filesLeft) + 400));
    const { lines, excerpt } = buildExcerpt(item.content, tokens, fileBudget);
    targetFiles.push({ path: item.rel, lines, excerpt });
    remainingBudget -= excerpt.length;
  }

  const testCommand = detectTestCommand(root);
  const protectedPaths = readProtectedPaths(root);
  if (!targetFiles.length && !sourceFiles.length && !testCommand) return undefined;

  return {
    targetFiles,
    sourceFiles: sourceFiles.slice(0, 12),
    testFiles: testFiles.slice(0, 6),
    ...(testCommand ? { testCommand } : {}),
    ...(protectedPaths ? { protectedPaths } : {}),
    ...(options.hasCandidates
      ? { note: "Apply the fix to local targetFiles above; ignore upstream file paths mentioned in the fix." }
      : {}),
  };
}
