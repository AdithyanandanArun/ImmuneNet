import { createHash } from "node:crypto";
import { digestJson, fixEventIdPattern, maxFixSequence } from "@immunenet/protocol";
import * as z from "zod/v4";
import type { FixStore } from "./fix-store.ts";

export const fixText = (max: number) => z.string().trim().min(1).max(max).refine(value => value.isWellFormed() && !value.includes("\u0000"));
export const fixId = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const fixInput = z.strictObject({
  title: fixText(160),
  symptom: fixText(1200),
  context: fixText(600),
  rootCause: fixText(1200).optional(),
  resolution: fixText(2400),
  verification: z.strictObject({ check: fixText(500), outcome: z.literal("passed") }),
});

const wireEventId = z.string().regex(fixEventIdPattern);
export const fixOutcomeId = z.string().toLowerCase().pipe(wireEventId);
const eventBase = { eventId: wireEventId, id: fixId };
const eventSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...eventBase, type: z.literal("save"), createdAt: z.iso.datetime(), fix: fixInput }),
  z.strictObject({ ...eventBase, type: z.literal("outcome"), outcome: z.enum(["helped", "failed"]) }),
  z.strictObject({ ...eventBase, type: z.literal("retire"), reason: fixText(500) }),
]);
const cursorSchema = z.string().regex(/^(0|[1-9][0-9]{0,18})$/).pipe(z.string().refine(cursor => BigInt(cursor) <= maxFixSequence));
const ackSchema = z.strictObject({ eventId: wireEventId, sequence: cursorSchema, duplicate: z.boolean() });
const pageSchema = z.strictObject({
  items: z.array(eventSchema).max(100),
  nextCursor: cursorSchema,
  hasMore: z.boolean(),
});

async function terminalRejection(response: Response) {
  const codes = response.status === 422 ? ["INVALID_FIX_EVENT", "FIX_DIGEST_MISMATCH"]
    : response.status === 409 ? ["EVENT_CONFLICT"]
    : response.status === 404 ? ["FIX_NOT_FOUND"] : [];
  if (!codes.length) {
    await response.body?.cancel();
    return undefined;
  }
  const body: unknown = await response.json().catch(() => undefined);
  const code = (body as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && codes.includes(code) ? code : undefined;
}

export function configureFixSync(env: NodeJS.ProcessEnv = process.env) {
  const base = env.IMMUNENET_API_URL?.trim();
  const token = env.IMMUNENET_API_TOKEN?.trim();
  if (!base && !token) return undefined;
  if (!base || !token) throw new Error("Both IMMUNENET_API_URL and IMMUNENET_API_TOKEN are required");
  const endpoint = new URL("/api/v1/fixes", base);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  const suppliedUrl = new URL(base);
  if (suppliedUrl.username || suppliedUrl.password || (endpoint.protocol !== "https:" && !(loopback && endpoint.protocol === "http:"))) {
    throw new Error("Fix sync requires HTTPS or loopback HTTP, with the token supplied separately");
  }
  const namespace = createHash("sha256").update(endpoint.href).update("\0").update(token).digest("hex").slice(0, 32);
  return { endpoint, token, namespace };
}

export function connectFixSync(
  config: NonNullable<ReturnType<typeof configureFixSync>>,
  store: FixStore,
  options: { requestTimeoutMs?: number; exchangeTimeoutMs?: number } = {},
) {
  const closing = new AbortController();
  let queue = Promise.resolve(true);
  const requestTimeoutMs = options.requestTimeoutMs ?? 3000;
  const exchangeTimeoutMs = options.exchangeTimeoutMs ?? 30_000;

  async function exchange() {
    const exchangeSignal = AbortSignal.any([closing.signal, AbortSignal.timeout(exchangeTimeoutMs)]);
    const requestSignal = () => AbortSignal.any([exchangeSignal, AbortSignal.timeout(requestTimeoutMs)]);
    const headers = { authorization: `Bearer ${config.token}` };
    // shortcut: sync at interaction boundaries in bounded batches, add a background scheduler if large queues need faster convergence.
    let pushedAll = true;
    for (const event of store.pending()) {
      const response = await fetch(config.endpoint, {
        method: "POST", signal: requestSignal(), redirect: "error",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(event),
      });
      if (!response.ok) {
        const code = await terminalRejection(response);
        if (code) {
          store.reject(event.eventId, response.status, code);
          continue;
        }
        pushedAll = false;
        break;
      }
      const ack = ackSchema.parse(await response.json());
      if (ack.eventId !== event.eventId || ack.sequence === "0") return false;
      store.acknowledge(event.eventId);
    }

    let cursor = store.cursor();
    const url = new URL(config.endpoint);
    for (let i = 0; i < 10; i++) {
      url.searchParams.set("since", cursor);
      const response = await fetch(url, { headers, signal: requestSignal(), redirect: "error" });
      if (!response.ok) {
        await response.body?.cancel();
        return false;
      }
      const page = pageSchema.parse(await response.json());
      if (page.hasMore && !page.items.length) return false;
      if (BigInt(page.nextCursor) !== BigInt(cursor) + BigInt(page.items.length)) return false;
      if (page.items.some(event => event.type === "save" && digestJson(event.fix) !== event.id)) return false;
      // Another MCP process may already have applied a later page to this database.
      store.applyPage(page.items, page.nextCursor);
      cursor = store.cursor();
      if (!page.hasMore) return pushedAll && store.pending().length === 0;
    }
    return false;
  }

  return {
    refresh() {
      queue = queue.then(() => closing.signal.aborted ? false : exchange()).catch(() => false);
      return queue;
    },
    close() { closing.abort(); },
  };
}
