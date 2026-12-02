import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBoardTools } from "../src/board/index.js";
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

describe("board tools", () => {
  let agentDir: string;
  let previousAgentDir: string | undefined;

  beforeEach(() => {
    previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    agentDir = mkdtempSync(join(tmpdir(), "board-tools-"));
    process.env.PI_CODING_AGENT_DIR = agentDir;
  });

  afterEach(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    rmSync(agentDir, { recursive: true, force: true });
  });

  it("builds the four tools as direct", () => {
    const tools = createBoardTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      "board_create",
      "board_post",
      "board_read",
      "board_close",
    ]);
    for (const tool of tools) expect(tool.exposure).toBe("direct");
  });

  it("posts through the tool into the shared board file", async () => {
    const post = createBoardTools().find((tool) => tool.name === "board_post");
    expect(post).toBeDefined();
    const result = await (post as any).execute(
      "tc-post",
      { board: "shared", agent: "alpha", body: "step one" },
      undefined,
      undefined,
      undefined,
    );
    expect(result.isError).toBe(false);
    const board = openBoard(join(agentDir, "boards"), "shared");
    try {
      expect(board.read().map((m) => ({ agent: m.agent, body: m.body }))).toEqual([
        { agent: "alpha", body: "step one" },
      ]);
    } finally {
      board.close();
    }
  });
});
