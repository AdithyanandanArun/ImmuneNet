import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { digestJson } from "@immunenet/protocol";

export type FixInput = {
  title: string;
  symptom: string;
  context: string;
  rootCause?: string;
  resolution: string;
  verification: { check: string; outcome: "passed" };
};

export type SavedFix = FixInput & {
  id: string;
  createdAt: string;
  helpedCount?: number;
  failedCount?: number;
  retiredReason?: string;
};

type FixChange =
  | { type: "save"; id: string; createdAt: string; fix: FixInput }
  | { type: "outcome"; id: string; outcome: "helped" | "failed" }
  | { type: "retire"; id: string; reason: string };
export type FixEvent = FixChange & { eventId: string };

export function openFixStore(path: string, sync = false) {
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }

  const db = new DatabaseSync(path, { timeout: 5_000 });
  function transaction<T>(run: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  try {
    transaction(() => db.exec(`
      CREATE TABLE IF NOT EXISTS fixes (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        content TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS fixes_fts USING fts5(title, symptom, root_cause, context, tokenize='unicode61');
      CREATE TABLE IF NOT EXISTS fix_vectors (
        fix_id TEXT NOT NULL REFERENCES fixes(id),
        model TEXT NOT NULL,
        vector BLOB NOT NULL,
        PRIMARY KEY (fix_id, model)
      );
      CREATE TABLE IF NOT EXISTS fix_state (
        fix_id TEXT PRIMARY KEY REFERENCES fixes(id),
        helped INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0,
        retired_reason TEXT
      );
      CREATE TABLE IF NOT EXISTS fix_events (
        event_id TEXT PRIMARY KEY,
        outbox TEXT
      );
      CREATE TABLE IF NOT EXISTS fix_sync_rejections (
        event_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        status INTEGER NOT NULL,
        code TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS fix_sync_cursor (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        cursor TEXT NOT NULL
      );
      INSERT INTO fixes_fts(rowid, title, symptom, root_cause, context)
        SELECT rowid, json_extract(content, '$.title'), json_extract(content, '$.symptom'),
          json_extract(content, '$.rootCause'), json_extract(content, '$.context')
        FROM fixes WHERE rowid NOT IN (SELECT rowid FROM fixes_fts);
    `));
  } catch (error) {
    db.close();
    throw error;
  }

  const insert = db.prepare("INSERT INTO fixes (id, created_at, content) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING");
  const index = db.prepare("INSERT INTO fixes_fts(rowid, title, symptom, root_cause, context) VALUES (?, ?, ?, ?, ?)");
  const columns = `f.id, f.created_at, f.content, s.helped, s.failed, s.retired_reason`;
  const from = "FROM fixes f LEFT JOIN fix_state s ON s.fix_id = f.id";
  const selectOne = db.prepare(`SELECT ${columns} ${from} WHERE f.id = ?`);
  const selectAll = db.prepare(`SELECT ${columns} ${from} WHERE (? OR s.retired_reason IS NULL) ORDER BY f.created_at, f.id`);
  const readVector = db.prepare("SELECT vector FROM fix_vectors WHERE fix_id = ? AND model = ?");
  const readAllVectors = db.prepare("SELECT fix_id, vector FROM fix_vectors WHERE model = ?");
  const writeVector = db.prepare("INSERT OR REPLACE INTO fix_vectors (fix_id, model, vector) VALUES (?, ?, ?)");
  const readEvent = db.prepare("SELECT event_id FROM fix_events WHERE event_id = ?");
  const addEvent = db.prepare("INSERT INTO fix_events(event_id, outbox) VALUES (?, ?)");
  const queuedEvent = db.prepare("SELECT outbox FROM fix_events WHERE event_id = ? AND outbox IS NOT NULL");
  const rejectedEvent = db.prepare("SELECT status, code FROM fix_sync_rejections WHERE event_id = ?");
  const clearOutbox = db.prepare("UPDATE fix_events SET outbox = NULL WHERE event_id = ?");

  function savedFix(row: NonNullable<ReturnType<typeof selectOne.get>>): SavedFix {
    return {
      ...(JSON.parse(row.content as string) as FixInput),
      id: row.id as string,
      createdAt: row.created_at as string,
      ...(row.helped ? { helpedCount: Number(row.helped) } : {}),
      ...(row.failed ? { failedCount: Number(row.failed) } : {}),
      ...(row.retired_reason ? { retiredReason: row.retired_reason as string } : {}),
    };
  }

  function putVector(id: string, model: string, vector: Float32Array) {
    writeVector.run(id, model, new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength));
  }

  function getAllVectors(model: string) {
    return new Map<string, Float32Array>(readAllVectors.all(model).flatMap(row => {
      const bytes = row.vector as Uint8Array;
      return bytes?.byteLength && bytes.byteLength % Float32Array.BYTES_PER_ELEMENT === 0
        ? [[row.fix_id as string, new Float32Array(Uint8Array.from(bytes).buffer)] as const] : [];
    }));
  }

  function apply(event: FixEvent, enqueue: boolean) {
    if (readEvent.get(event.eventId)) return false;
    if (event.type === "save") {
      const row = insert.run(event.id, event.createdAt, JSON.stringify(event.fix));
      if (row.changes) {
        const { title, symptom, rootCause, context } = event.fix;
        index.run(row.lastInsertRowid, title, symptom, rootCause ?? null, context);
      } else {
        db.prepare("UPDATE fixes SET created_at = ? WHERE id = ? AND created_at > ?")
          .run(event.createdAt, event.id, event.createdAt);
      }
    } else if (event.type === "outcome") {
      const helped = Number(event.outcome === "helped");
      const failed = Number(event.outcome === "failed");
      db.prepare(`INSERT INTO fix_state(fix_id, helped, failed) VALUES (?, ?, ?)
        ON CONFLICT(fix_id) DO UPDATE SET helped = helped + excluded.helped, failed = failed + excluded.failed`)
        .run(event.id, helped, failed);
    } else {
      db.prepare(`INSERT INTO fix_state(fix_id, retired_reason) VALUES (?, ?)
        ON CONFLICT(fix_id) DO UPDATE SET retired_reason = min(coalesce(retired_reason, excluded.retired_reason), excluded.retired_reason)`)
        .run(event.id, event.reason);
    }
    addEvent.run(event.eventId, enqueue ? JSON.stringify(event) : null);
    return true;
  }

  function rejectQueued(eventId: string, status: number, code: string) {
    const payload = queuedEvent.get(eventId)?.outbox as string | undefined;
    if (payload === undefined) return;
    const event = JSON.parse(payload) as FixEvent;
    // Feedback is provisional until delivery. Undo it so a corrected report counts once.
    if (event.type === "outcome") {
      db.prepare(`UPDATE fix_state SET helped = helped - ?, failed = failed - ? WHERE fix_id = ?`)
        .run(Number(event.outcome === "helped"), Number(event.outcome === "failed"), event.id);
    }
    db.prepare("INSERT INTO fix_sync_rejections VALUES (?, ?, ?, ?)").run(eventId, payload, status, code);
    db.prepare("DELETE FROM fix_events WHERE event_id = ?").run(eventId);
  }

  type SaveResult = { id: string; alreadySaved: boolean };
  type Embedding = { model: string; vector: Float32Array };
  function save(fix: FixInput, embedding?: Embedding): SaveResult;
  function save(fix: FixInput, embedding: Embedding | undefined, beforeInsert: () => boolean): SaveResult | undefined;
  function save(fix: FixInput, embedding?: Embedding, beforeInsert?: () => boolean) {
    return transaction(() => {
      const id = digestJson(fix);
      if (selectOne.get(id)) return { id, alreadySaved: true };
      if (beforeInsert && !beforeInsert()) return undefined;
      apply({ eventId: randomUUID(), type: "save", fix, id, createdAt: new Date().toISOString() }, sync);
      if (embedding) putVector(id, embedding.model, embedding.vector);
      return { id, alreadySaved: false };
    });
  }

  return {
    save,
    get(id: string) {
      const row = selectOne.get(id);
      return row && savedFix(row);
    },
    list(includeRetired = false) {
      return selectAll.all(Number(includeRetired)).map(savedFix);
    },
    lexical(query: string) {
      const tokens = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
      if (!tokens.length) return [];
      const terms = tokens.slice(0, 64).map(token => `"${token}"`).join(" OR ");
      return db.prepare(`SELECT f.id FROM fixes_fts JOIN fixes f ON f.rowid = fixes_fts.rowid
        LEFT JOIN fix_state s ON s.fix_id = f.id
        WHERE fixes_fts MATCH ? AND s.retired_reason IS NULL ORDER BY rank, f.id LIMIT 20`)
        .all(terms).map(row => row.id as string);
    },
    getVector(id: string, model: string) {
      const bytes = readVector.get(id, model)?.vector as Uint8Array | undefined;
      if (bytes?.byteLength && bytes.byteLength % Float32Array.BYTES_PER_ELEMENT === 0) {
        return new Float32Array(Uint8Array.from(bytes).buffer);
      }
    },
    getAllVectors,
    putVector,
    mutate(change: Exclude<FixChange, { type: "save" }>, eventId: string = randomUUID()) {
      return transaction(() => {
        const row = selectOne.get(change.id);
        if (!row) return "NOT_FOUND";
        if (rejectedEvent.get(eventId)) return "REJECTED_EVENT_ID";
        if (readEvent.get(eventId) || (change.type === "retire" && row.retired_reason)) return "ALREADY_RECORDED";
        apply({ ...change, eventId }, sync);
        return change.type === "retire" ? "RETIRED" : "RECORDED";
      });
    },
    cursor() {
      return db.prepare("SELECT cursor FROM fix_sync_cursor WHERE singleton = 1").get()?.cursor as string | undefined ?? "0";
    },
    applyPage(events: readonly FixEvent[], cursor: string) {
      transaction(() => {
        const current = db.prepare("SELECT cursor FROM fix_sync_cursor WHERE singleton = 1").get()?.cursor;
        if (BigInt(current as string | undefined ?? "0") >= BigInt(cursor)) return;
        for (const event of events) {
          const queued = queuedEvent.get(event.eventId)?.outbox as string | undefined;
          if (queued !== undefined) {
            if (digestJson(JSON.parse(queued)) === digestJson(event)) {
              clearOutbox.run(event.eventId);
            } else {
              rejectQueued(event.eventId, 409, "EVENT_CONFLICT");
            }
          }
          apply(event, false);
        }
        db.prepare(`INSERT INTO fix_sync_cursor VALUES (1, ?)
          ON CONFLICT(singleton) DO UPDATE SET cursor = excluded.cursor`).run(cursor);
      });
    },
    pending() {
      return db.prepare("SELECT outbox FROM fix_events WHERE outbox IS NOT NULL ORDER BY rowid LIMIT 100")
        .all().map(row => JSON.parse(row.outbox as string) as FixEvent);
    },
    acknowledge(eventId: string) {
      clearOutbox.run(eventId);
    },
    reject(eventId: string, status: number, code: string) {
      transaction(() => rejectQueued(eventId, status, code));
    },
    rejections() {
      const count = Number(db.prepare("SELECT count(*) AS count FROM fix_sync_rejections").get()?.count);
      const events = db.prepare("SELECT event_id, payload, status, code FROM fix_sync_rejections ORDER BY rowid DESC LIMIT 10")
        .all().map(row => {
          const event = JSON.parse(row.payload as string) as FixEvent;
          return { eventId: event.eventId, id: event.id, type: event.type, status: Number(row.status), code: String(row.code) };
        });
      return { count, events };
    },
    close() {
      db.close();
    },
  };
}

export type FixStore = ReturnType<typeof openFixStore>;
