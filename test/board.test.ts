import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBoardTools } from "../src/board/index.js";
import { boardPath, openBoard } from "../src/board/store.js";

type BoardTool = ReturnType<typeof createBoardTools>[number];

/**
 * The board tools never touch the context, so one stub stands in for all of
 * them. It is the only cast in this file: `execute` types the context, and the
 * real one is built by pi.
 */
const toolContext = {} as Parameters<BoardTool["execute"]>[4];

/** Find a board tool by name, failing loudly when the name is wrong. */
function boardTool(name: string): BoardTool {
  const tool = createBoardTools().find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`no board tool named "${name}"`);
  return tool;
}

/** Call a board tool the way the model would. */
function run(name: string, params: Record<string, unknown>) {
  return boardTool(name).execute("tc", params, undefined, undefined, toolContext);
}

/** Run `fn` against a fresh board, then close the handle and remove the directory. */
function withBoard<T>(fn: (board: ReturnType<typeof openBoard>, dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "board-"));
  const board = openBoard(dir, "test-board");
  try {
    return fn(board, dir);
  } finally {
    board.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("board store", () => {
  it("persists a post and reads it back", () => {
    withBoard((board) => {
      board.post("alpha", "first message");
      expect(board.read()).toHaveLength(1);
      expect(board.read()[0]?.body).toBe("first message");
    });
  });

  it("keeps both messages when two agents post", () => {
    withBoard((board) => {
      board.post("alpha", "one");
      board.post("beta", "two");
      expect(board.read().map((m) => m.body)).toEqual(["one", "two"]);
    });
  });

  it("keeps the newest messages and their posting order when a limit is given", () => {
    withBoard((board) => {
      for (const body of ["one", "two", "three", "four", "five"]) board.post("alpha", body);
      expect(board.read(undefined, 2).map((m) => m.body)).toEqual(["four", "five"]);
      // `since` and `limit` compose: ids above 3 are "four" and "five".
      expect(board.read(3, 1).map((m) => m.body)).toEqual(["five"]);
      expect(board.read(undefined, 99)).toHaveLength(5);
    });
  });

  it("counts every message, or only those newer than an id", () => {
    withBoard((board) => {
      for (const body of ["one", "two", "three"]) board.post("alpha", body);
      expect(board.count()).toBe(3);
      expect(board.count(1)).toBe(2);
      expect(board.count(99)).toBe(0);
    });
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

  it("pins the board_read parameters, including the limit bounds", () => {
    const read = boardTool("board_read");
    // A schema pin, because `execute` accepts `unknown` and would not notice a
    // widened or dropped parameter.
    expect(Value.Check(read.parameters, { board: "shared" })).toBe(true);
    expect(Value.Check(read.parameters, { board: "shared", since: 3, limit: 200 })).toBe(true);
    expect(Value.Check(read.parameters, { board: "shared", limit: 0 })).toBe(false);
    expect(Value.Check(read.parameters, { board: "shared", limit: 1001 })).toBe(false);
    expect(Value.Check(read.parameters, { board: "shared", limit: 1.5 })).toBe(false);
    expect(Value.Check(read.parameters, { since: 3 })).toBe(false);
  });

  it("posts through the tool into the shared board file", async () => {
    const result = await run("board_post", { board: "shared", agent: "alpha", body: "step one" });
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

  it("reports a missing board instead of creating an empty one", async () => {
    const result = await run("board_read", { board: "no-such-board" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Board "no-such-board" does not exist');
    expect(existsSync(join(agentDir, "boards", "no-such-board.db"))).toBe(false);
  });

  it("reads every message by default and reports the total", async () => {
    for (const body of ["one", "two", "three"]) {
      await run("board_post", { board: "shared", agent: "alpha", body });
    }
    const result = await run("board_read", { board: "shared" });
    expect(result.isError).toBe(false);
    expect(result.details).toMatchObject({ board: "shared", count: 3, total: 3, truncated: false });
    expect(JSON.parse(result.content[0].text).map((m: { body: string }) => m.body)).toEqual([
      "one",
      "two",
      "three",
    ]);
  });

  it("keeps the newest messages when the caller caps the read", async () => {
    for (const body of ["one", "two", "three", "four"]) {
      await run("board_post", { board: "shared", agent: "alpha", body });
    }
    const result = await run("board_read", { board: "shared", limit: 2 });
    expect(result.isError).toBe(false);
    expect(result.details).toMatchObject({ count: 2, total: 4, truncated: true });
    expect(JSON.parse(result.content[0].text).map((m: { body: string }) => m.body)).toEqual([
      "three",
      "four",
    ]);
    // The note is a second part, so the array in the first part stays parseable.
    expect(result.content[1]?.text).toContain("Showing the newest 2 of 4 messages");
  });

  it("closes a board, removes every database file, and tolerates a second close", async () => {
    await run("board_post", { board: "shared", agent: "alpha", body: "done" });
    const dbPath = join(agentDir, "boards", "shared.db");
    expect(existsSync(dbPath)).toBe(true);
    // SQLite removes its WAL side files on a clean close, so create them again
    // to prove that `board_close` deletes those files too.
    writeFileSync(`${dbPath}-wal`, "");
    writeFileSync(`${dbPath}-shm`, "");

    const closed = await run("board_close", { board: "shared" });
    expect(closed.isError).toBe(false);
    for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      expect(existsSync(file)).toBe(false);
    }

    // A second close finds nothing and must still succeed.
    const again = await run("board_close", { board: "shared" });
    expect(again.isError).toBe(false);
    expect(again.content[0].text).toContain('Closed board "shared"');
  });

  it("refuses a board name that could escape the boards directory", () => {
    const dir = join(agentDir, "boards");
    for (const name of ["../evil", "a/b"]) {
      expect(() => boardPath(dir, name)).toThrow(/Invalid board name/);
      expect(() => openBoard(dir, name)).toThrow(/Invalid board name/);
    }
    expect(existsSync(join(agentDir, "evil.db"))).toBe(false);
    expect(existsSync(join(agentDir, "a"))).toBe(false);
  });
});
