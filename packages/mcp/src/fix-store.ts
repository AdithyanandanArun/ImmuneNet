import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { digestJson } from "@immunenet/protocol";

export type FixInput = {
  title: string;
  symptom: string;
  context: string;
  resolution: string;
  verification: { check: string; outcome: "passed" };
};

export type SavedFix = FixInput & { id: string; createdAt: string };

export function openFixStore(path: string): {
  save(fix: FixInput): { id: string; alreadySaved: boolean };
  list(): SavedFix[];
  close(): void;
} {
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }

  const db = new DatabaseSync(path, { timeout: 5_000 });
  db.exec(`
    CREATE TABLE IF NOT EXISTS fixes (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      content TEXT NOT NULL
    )
  `);
  const insert = db.prepare("INSERT INTO fixes (id, created_at, content) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING");
  const all = db.prepare("SELECT id, created_at, content FROM fixes ORDER BY created_at, id");

  return {
    save(fix) {
      const id = digestJson(fix);
      const result = insert.run(id, new Date().toISOString(), JSON.stringify(fix));
      return { id, alreadySaved: result.changes === 0 };
    },
    list() {
      return all.all().map((row) => ({
        ...(JSON.parse(row.content as string) as FixInput),
        id: row.id as string,
        createdAt: row.created_at as string,
      }));
    },
    close() {
      db.close();
    },
  };
}
