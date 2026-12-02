const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WorkerConfig {
  databaseUrl: string;
  orgId: string;
  workerId: string;
  leaseSeconds: number;
  pollMs: number;
  maxConcurrency: number;
  port: number;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Set ${name}`);
  return value;
}

function uuid(env: NodeJS.ProcessEnv, name: string): string {
  const value = required(env, name);
  if (!uuidPattern.test(value)) throw new Error(`${name} must be a UUID`);
  return value;
}

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, minimum: number, maximum: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^[0-9]+$/.test(raw)) throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const databaseUrl = required(env, "DATABASE_URL");
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must use postgres:// or postgresql://");
  }
  return {
    databaseUrl,
    orgId: uuid(env, "IMMUNENET_ORG_ID"),
    workerId: uuid(env, "WORKER_ID"),
    leaseSeconds: integer(env, "LEASE_SECONDS", 60, 1, 600),
    pollMs: integer(env, "POLL_MS", 1_000, 10, 60_000),
    maxConcurrency: integer(env, "MAX_CONCURRENCY", 4, 1, 32),
    port: integer(env, "WORKER_PORT", 4_200, 1, 65_535),
  };
}
