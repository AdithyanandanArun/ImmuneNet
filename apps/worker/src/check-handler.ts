import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { checkRepository } from "@immunenet/engine";
import type { JobHandler } from "./jobs.ts";

const revisionPattern = /^[0-9a-f]{40}$/;

interface CheckInput {
  repoPath: string;
  revision: string;
  lockPath: string;
  base?: string;
}

function text(record: Record<string, unknown>, name: string, maximum: number, optional = false): string | undefined {
  const value = record[name];
  if (value === undefined && optional) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) {
    throw new Error(`check payload ${name} must be a non-empty string of at most ${maximum} characters`);
  }
  return value;
}

export function parseCheckInput(input: unknown): CheckInput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("check payload must be an object");
  }
  const record = input as Record<string, unknown>;
  const repoPath = text(record, "repoPath", 4_096);
  const revision = text(record, "revision", 40);
  const lockPath = text(record, "lockPath", 4_096);
  const base = text(record, "base", 4_096, true);
  if (!revisionPattern.test(revision ?? "")) throw new Error("check payload revision must be a 40-hex commit");
  return { repoPath: repoPath!, revision: revision!, lockPath: lockPath!, ...(base === undefined ? {} : { base }) };
}

export const checkHandler: JobHandler = async (input) => {
  const payload = parseCheckInput(input);
  const lockPath = resolve(payload.lockPath);
  const lock: unknown = JSON.parse(await readFile(lockPath, "utf8"));
  const result = await checkRepository({
    repoPath: payload.repoPath,
    revision: payload.revision,
    baseRevision: payload.base,
    lock,
    lockDirectory: dirname(lockPath),
  });
  const outcome = {
    revision: result.revision,
    baseRevision: result.baseRevision ?? null,
    exitCode: result.exitCode,
    results: result.results.map(({ digest, required, status, reason, outputDigest }) => ({
      digest,
      required,
      status,
      ...(reason === undefined ? {} : { reason }),
      ...(outputDigest === undefined ? {} : { outputDigest }),
    })),
  };
  return { state: result.exitCode === 0 ? "succeeded" : "failed", outcome };
};
