/**
 * board-timeout.test.ts — proves the busy timeout reaches SQLite.
 *
 * The board exists so two agents can post at the same second. WAL lets a reader
 * run beside a writer, but two writers still serialize, and SQLite's default
 * timeout of 0 turns the second one into an immediate "database is locked".
 * The timeout is therefore a correctness requirement, not a tuning knob.
 *
 * A sleep-based test could only show that some wait happened. This one records
 * the options passed to the `DatabaseSync` constructor, so a removed or
 * misspelled option fails the test.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { constructedOptions, executedSql } = vi.hoisted(() => ({
  constructedOptions: [] as unknown[],
  executedSql: [] as string[],
}));

vi.mock("node:sqlite", () => {
  class DatabaseSync {
    constructor(_path: string, options?: unknown) {
      constructedOptions.push(options);
    }
    exec(sql: string): void {
      executedSql.push(sql);
    }
    prepare(sql: string) {
      executedSql.push(sql);
      return {
        run: () => ({ lastInsertRowid: 1 }),
        all: () => [],
        get: () => ({ n: 0 }),
      };
    }
    close(): void {}
  }
  return { DatabaseSync };
});

const { BUSY_TIMEOUT_MS, openBoard } = await import("../src/board/store.js");

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "board-timeout-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  constructedOptions.length = 0;
  executedSql.length = 0;
});

describe("board busy timeout", () => {
  it("opens the database with the busy timeout", () => {
    const board = openBoard(tempDir(), "timeout-board");
    board.close();

    expect(constructedOptions).toHaveLength(1);
    expect(constructedOptions[0]).toEqual({ timeout: BUSY_TIMEOUT_MS });
    expect(BUSY_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it("turns on WAL so a reader is not blocked by a writer", () => {
    const board = openBoard(tempDir(), "wal-board");
    board.close();

    expect(executedSql[0]).toBe("PRAGMA journal_mode=WAL");
  });

  it("does not open a database for a missing board on read", () => {
    expect(() => openBoard(tempDir(), "absent-board", { create: false })).toThrow(
      'Board "absent-board" does not exist.',
    );
    expect(constructedOptions).toHaveLength(0);
  });
});
