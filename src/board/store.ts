/**
 * board/store.ts — SQLite-backed message board for parallel subagents.
 *
 * One database file per board, so a board outlives the session that created it
 * and agents in different sessions read the same messages. Nothing here needs
 * the pi runtime: `tools.ts` supplies the directory, and a test can call
 * `openBoard` with a temporary one.
 */

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** One posted message, as `read()` returns it. */
export interface Message {
  id: number;
  agent: string;
  body: string;
  at: string;
}

export interface Board {
  /** Path of the database file. */
  readonly path: string;
  /** Append a message. Returns the new message id. */
  post(agent: string, body: string): number;
  /**
   * Messages in posting order, or only those newer than `since`. With `limit`,
   * only the newest `limit` of those, still in posting order.
   */
  read(since?: number, limit?: number): Message[];
  /** How many messages the board holds, or how many are newer than `since`. */
  count(since?: number): number;
  /** Close the database handle. The file stays on disk. */
  close(): void;
}

/**
 * Busy timeout in milliseconds. Two agents posting at the same second is the
 * case the board exists for, so the second writer waits for the first to commit
 * instead of failing at once with "database is locked".
 */
export const BUSY_TIMEOUT_MS = 5000;

const BOARD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Path of board `name` in `dir`. Throws on a name that could escape `dir`: the
 * name reaches here from a model tool call, so it is not trusted as a filename.
 */
export function boardPath(dir: string, name: string): string {
  if (!BOARD_NAME.test(name)) {
    throw new Error(`Invalid board name "${name}": use letters, digits, dot, dash, or underscore.`);
  }
  return join(dir, `${name}.db`);
}

const SCHEMA =
  "CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL)";

export interface OpenBoardOptions {
  /** When false, a missing database throws instead of being created. */
  create?: boolean;
}

/** Open the board `name` in `dir`, creating the directory, file, and table as needed. */
export function openBoard(dir: string, name: string, options: OpenBoardOptions = {}): Board {
  const path = boardPath(dir, name);
  // A read must not turn a misspelled name into an empty board, so it opens
  // with `create: false` and gets an error instead of a new file.
  if (options.create === false && !existsSync(path)) {
    throw new Error(`Board "${name}" does not exist.`);
  }
  mkdirSync(dir, { recursive: true });
  // `timeout` is the busy timeout, and it is what makes parallel posting work:
  // WAL lets a reader run beside a writer, but two writers still serialize, and
  // the default timeout of 0 turns the second one into an immediate
  // "database is locked". Two agents posting in the same second is the case the
  // board exists for, so the second writer waits for the first to commit.
  const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
  // WAL so a reader is never blocked by a writer: agents post and read the same
  // board at the same time.
  db.exec("PRAGMA journal_mode=WAL");
  db.exec(SCHEMA);
  const insert = db.prepare("INSERT INTO messages(agent, body, at) VALUES (?, ?, ?)");
  const selectAll = db.prepare("SELECT id, agent, body, at FROM messages ORDER BY id");
  const selectSince = db.prepare("SELECT id, agent, body, at FROM messages WHERE id > ? ORDER BY id");
  // Newest first, so the cap keeps the recent messages and drops the old ones.
  const selectNewest = db.prepare("SELECT id, agent, body, at FROM messages ORDER BY id DESC LIMIT ?");
  const selectNewestSince = db.prepare(
    "SELECT id, agent, body, at FROM messages WHERE id > ? ORDER BY id DESC LIMIT ?",
  );
  const countAll = db.prepare("SELECT COUNT(*) AS n FROM messages");
  const countSince = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE id > ?");
  const toMessage = (row: Record<string, unknown>): Message => ({
    id: Number(row.id),
    agent: String(row.agent),
    body: String(row.body),
    at: String(row.at),
  });
  return {
    path,
    post(agent: string, body: string): number {
      const result = insert.run(agent, body, new Date().toISOString());
      return Number(result.lastInsertRowid);
    },
    read(since?: number, limit?: number): Message[] {
      if (limit === undefined) {
        const rows = since === undefined ? selectAll.all() : selectSince.all(since);
        return rows.map(row => toMessage(row as Record<string, unknown>));
      }
      const rows =
        since === undefined ? selectNewest.all(limit) : selectNewestSince.all(since, limit);
      // The query walks backwards so `LIMIT` keeps the newest rows, and the
      // caller gets posting order back.
      return rows.map(row => toMessage(row as Record<string, unknown>)).reverse();
    },
    count(since?: number): number {
      const row = since === undefined ? countAll.get() : countSince.get(since);
      return Number((row as { n?: number } | undefined)?.n ?? 0);
    },
    close(): void {
      db.close();
    },
  };
}
