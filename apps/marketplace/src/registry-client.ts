// Server-side client for the registry API. The organization token is read once from the environment,
// sent only in the Authorization header of server-to-server requests, and never rendered, logged or echoed.
const apiBase = process.env.IMMUNENET_API_URL ?? "http://127.0.0.1:4100";
const rawToken = (process.env.IMMUNENET_MARKETPLACE_API_TOKEN ?? "").trim();
if (rawToken && !/^\S{16,512}$/.test(rawToken)) {
  throw new Error("IMMUNENET_MARKETPLACE_API_TOKEN must be 16 to 512 characters without whitespace");
}
const apiToken: string | undefined = rawToken || undefined;

const baseUrl = new URL(apiBase);
if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") {
  throw new Error("IMMUNENET_API_URL must use HTTP or HTTPS");
}

export const digestPattern = /^sha256:[a-f0-9]{64}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string => typeof value === "string" && uuidPattern.test(value);
export const hasApiToken = (): boolean => apiToken !== undefined;

export class RegistryError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Registry request failed");
    this.name = "RegistryError";
    this.status = status;
  }
}

export type RegistryResult<T> = { status: number; data: T };

function apiUrl(path: string): URL {
  return new URL(path, baseUrl);
}

/**
 * GET a registry path. Only 2xx and 410 bodies are returned; every other status becomes a RegistryError
 * carrying just the numeric status, so no upstream body or message can reach a page.
 */
export async function registryGet<T>(path: string, options: { authenticated?: boolean } = {}): Promise<RegistryResult<T>> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.authenticated) {
    if (!apiToken) throw new Error("No organization API token is configured");
    headers.authorization = `Bearer ${apiToken}`;
  }
  const response = await fetch(apiUrl(path), { headers, redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!response.ok && response.status !== 410) {
    await response.body?.cancel();
    throw new RegistryError(response.status);
  }
  try {
    return { status: response.status, data: await response.json() as T };
  } catch {
    throw new RegistryError(502);
  }
}
