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
  /** Every message in posting order, or only those newer than `since`. */
  read(since?: number): Message[];
  /** Close the database handle. The file stays on disk. */
  close(): void;
}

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
  const db = new DatabaseSync(path, { timeout: 5000 });
  // WAL so a reader is never blocked by a writer: agents post and read the same
  // board at the same time.
  db.exec("PRAGMA journal_mode=WAL");
  db.exec(SCHEMA);
  const insert = db.prepare("INSERT INTO messages(agent, body, at) VALUES (?, ?, ?)");
  const selectAll = db.prepare("SELECT id, agent, body, at FROM messages ORDER BY id");
  const selectSince = db.prepare("SELECT id, agent, body, at FROM messages WHERE id > ? ORDER BY id");
  return {
    path,
    post(agent: string, body: string): number {
      const result = insert.run(agent, body, new Date().toISOString());
      return Number(result.lastInsertRowid);
    },
    read(since?: number): Message[] {
      const rows = since === undefined ? selectAll.all() : selectSince.all(since);
      return rows.map(row => ({
        id: Number(row.id),
        agent: String(row.agent),
        body: String(row.body),
        at: String(row.at),
      }));
    },
    close(): void {
      db.close();
    },
  };
}
