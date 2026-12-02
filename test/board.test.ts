import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openBoard } from "../src/board/store.js";

describe("board store", () => {
  it("persists a post and reads it back", () => {
    const dir = mkdtempSync(join(tmpdir(), "board-"));
    const board = openBoard(dir, "test-board");
    board.post("alpha", "first message");
    expect(board.read()).toHaveLength(1);
    expect(board.read()[0]?.body).toBe("first message");
  });

  it("keeps both messages when two agents post", () => {
    const dir = mkdtempSync(join(tmpdir(), "board-"));
    const board = openBoard(dir, "test-board");
    board.post("alpha", "one");
    board.post("beta", "two");
    expect(board.read().map((m) => m.body)).toEqual(["one", "two"]);
  });
});
