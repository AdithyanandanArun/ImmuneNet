import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";
import { canonicalJson, digestJson } from "@immunenet/protocol";
import { FixSyncError, parseFixEvent, type FixContent } from "./fix-sync.ts";

export interface CommunityFixItem {
  eventId: string;
  id: string;
  createdAt: string;
  stack: string;
  difficulty: "common-ai-trap" | "niche";
  repo: string;
  license: string;
  prNumber: number;
  sourceUrl: string;
  commitSha: string;
  tags: string[];
  fix: FixContent;
}

const defaultFile = fileURLToPath(new URL("../../../data/community-fixes.json", import.meta.url));
let cachePath: string | undefined;
let cacheItems: CommunityFixItem[] = [];

export function communitySeedEnabled(): boolean {
  return process.env.IMMUNENET_SEED_COMMUNITY_FIXES === "1";
}

function readItems(): CommunityFixItem[] {
  const path = process.env.IMMUNENET_COMMUNITY_FIXES_FILE || defaultFile;
  if (cachePath === path) return cacheItems;
  cachePath = path;
  cacheItems = [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const entries = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object" && Array.isArray((parsed as { items?: unknown }).items) ? (parsed as { items: unknown[] }).items : []);
    cacheItems = entries.flatMap((entry): CommunityFixItem[] => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
      const item = entry as Record<string, unknown>;
      if (typeof item.eventId !== "string" || typeof item.id !== "string" || typeof item.createdAt !== "string" ||
          typeof item.stack !== "string" || !["common-ai-trap", "niche"].includes(String(item.difficulty)) ||
          typeof item.repo !== "string" || typeof item.license !== "string" || !Number.isSafeInteger(item.prNumber) ||
          typeof item.sourceUrl !== "string" || typeof item.commitSha !== "string" || !Array.isArray(item.tags) ||
          !item.tags.every((tag) => typeof tag === "string")) return [];
      try {
        const event = parseFixEvent({ eventId: item.eventId, type: "save", id: item.id, createdAt: item.createdAt, fix: item.fix });
        if (event.type !== "save") return [];
        return [{ eventId: event.eventId, id: event.id, createdAt: event.createdAt, stack: item.stack, difficulty: item.difficulty as CommunityFixItem["difficulty"], repo: item.repo, license: item.license, prNumber: item.prNumber as number, sourceUrl: item.sourceUrl, commitSha: item.commitSha, tags: item.tags as string[], fix: event.fix }];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
  return cacheItems;
}

export function listCommunityFixes(params: URLSearchParams): { total: number; filtered: number; stacks: string[]; difficulties: string[]; licenses: string[]; items: CommunityFixItem[] } {
  const items = readItems();
  const q = (params.get("q") ?? "").trim().toLocaleLowerCase();
  const stack = params.get("stack");
  const difficulty = params.get("difficulty");
  const license = params.get("license");
  const filtered = items.filter((item) => {
    const haystack = [item.fix.title, item.fix.symptom, item.fix.context, item.fix.rootCause, item.fix.resolution, item.repo, ...item.tags].join(" ").toLocaleLowerCase();
    return (!q || haystack.includes(q)) && (!stack || stack === item.stack) && (!difficulty || difficulty === item.difficulty) && (!license || license === item.license);
  });
  return { total: items.length, filtered: filtered.length, stacks: [...new Set(items.map((item) => item.stack))].sort(), difficulties: [...new Set(items.map((item) => item.difficulty))].sort(), licenses: [...new Set(items.map((item) => item.license))].sort(), items: filtered };
}

export async function seedCommunityFixesForOrg(db: Pool, orgId: string, userId: string): Promise<{ seeded: number; skipped: number; total: number }> {
  const items = readItems();
  if (!items.length) return { seeded: 0, skipped: 0, total: 0 };
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const member = await client.query("SELECT 1 FROM immunenet.memberships WHERE org_id=$1 AND user_id=$2", [orgId, userId]);
    if (!member.rowCount) throw new FixSyncError(403, "NOT_A_MEMBER", "The session user is not a current member of this organization");
    await client.query("INSERT INTO immunenet.fix_cursors(org_id) VALUES($1) ON CONFLICT (org_id) DO NOTHING", [orgId]);
    const { rows: [cursor] } = await client.query<{ last_sequence: string }>("SELECT last_sequence FROM immunenet.fix_cursors WHERE org_id=$1 FOR UPDATE", [orgId]);
    const existing = await client.query<{ event_id: string }>("SELECT event_id FROM immunenet.fix_events WHERE org_id=$1", [orgId]);
    const existingIds = new Set(existing.rows.map((row) => row.event_id));
    let sequence = BigInt(cursor?.last_sequence ?? "0");
    const sequences: string[] = [];
    const eventIds: string[] = [];
    const fixIds: string[] = [];
    const payloadDigests: string[] = [];
    const payloads: string[] = [];
    for (const item of items) {
      if (existingIds.has(item.eventId)) continue;
      const event = { eventId: item.eventId, type: "save" as const, id: item.id, createdAt: item.createdAt, fix: item.fix };
      const payloadDigest = digestJson(event);
      const payload = canonicalJson(event);
      sequence += 1n;
      sequences.push(sequence.toString());
      eventIds.push(event.eventId);
      fixIds.push(event.id);
      payloadDigests.push(payloadDigest);
      payloads.push(payload);
      existingIds.add(item.eventId);
    }
    const seeded = sequences.length;
    if (seeded) {
      await client.query(
        `INSERT INTO immunenet.fix_events(org_id,sequence,event_id,actor_id,event_type,fix_id,payload_digest,payload)
         SELECT $1::uuid, seq, eid, $2::uuid, 'save', fid, pdig, pay
         FROM unnest($3::bigint[], $4::uuid[], $5::text[], $6::text[], $7::jsonb[]) AS t(seq, eid, fid, pdig, pay)`,
        [orgId, userId, sequences, eventIds, fixIds, payloadDigests, payloads],
      );
      await client.query("UPDATE immunenet.fix_cursors SET last_sequence=$2 WHERE org_id=$1", [orgId, sequence.toString()]);
    }
    await client.query("COMMIT");
    return { seeded, skipped: items.length - seeded, total: items.length };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
