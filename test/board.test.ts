import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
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

  it("waits for a concurrent writer instead of losing the post", async () => {
    const dir = mkdtempSync(join(tmpdir(), "board-"));
    const board = openBoard(dir, "test-board");
    // A second connection on the same file holds a write transaction while the
    // board posts. It runs in a worker because `DatabaseSync` blocks its whole
    // thread while it waits for the lock, so an in-process timer could never
    // commit. Without a busy timeout the post fails at once with
    // "database is locked", which is the message a parallel agent would lose.
    const script = join(dir, "holder.mjs");
    writeFileSync(
      script,
      `import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
const db = new DatabaseSync(workerData.path);
db.exec("BEGIN IMMEDIATE");
db.prepare("INSERT INTO messages(agent, body, at) VALUES (?, ?, ?)").run("alpha", "one", new Date().toISOString());
parentPort.postMessage("locked");
setTimeout(() => {
  db.exec("COMMIT");
  db.close();
  parentPort.postMessage("committed");
}, 150);
`,
    );
    const worker = new Worker(pathToFileURL(script), { workerData: { path: board.path } });
    try {
      await new Promise((resolve) => worker.once("message", resolve));
      expect(board.post("beta", "two")).toBe(2);
      expect(board.read().map((m) => m.body)).toEqual(["one", "two"]);
    } finally {
      await worker.terminate();
      board.close();
      rmSync(dir, { recursive: true, force: true });
    }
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
