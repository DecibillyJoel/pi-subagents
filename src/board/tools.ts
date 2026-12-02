/**
 * board/tools.ts — the four board tools.
 *
 * The board is a plain SQLite file under the agent directory, so a subagent
 * that runs as a separate process still shares it with its parent. These tools
 * are `direct`: the subagent prompt names them, the model does not have to
 * discover them.
 *
 * `createBoardTools()` builds them without an `ExtensionAPI`, because a
 * subagent session never re-enters this extension (see the early return in
 * `index.ts`). `agent-runner.ts` injects the result as `customTools` instead.
 * `registerBoardTools()` is the parent's own registration path.
 */

import { rmSync } from "node:fs";
import { join } from "node:path";
import { defineTool, type ExtensionAPI, getAgentDir, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { textResult, textResultParts } from "../tool-result.js";
import { boardPath, type OpenBoardOptions, openBoard } from "./store.js";

/** Messages returned by `board_read` when the caller gives no `limit`. */
const DEFAULT_READ_LIMIT = 200;

/** Largest `limit` `board_read` accepts. */
const MAX_READ_LIMIT = 1000;

/** Directory that holds every board database. */
function boardsDir(): string {
  return join(getAgentDir(), "boards");
}

/** Open a board, run `fn`, and always close the handle. */
function withBoard<T>(
  name: string,
  fn: (board: ReturnType<typeof openBoard>) => T,
  options: OpenBoardOptions = {},
): T {
  const board = openBoard(boardsDir(), name, options);
  try {
    return fn(board);
  } finally {
    board.close();
  }
}

/** Remove the database file and the WAL side files SQLite leaves next to it. */
function removeBoardFiles(name: string): void {
  const path = boardPath(boardsDir(), name);
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    rmSync(file, { force: true });
  }
}

/** Build the four board tools. No `ExtensionAPI`, so a child session can be handed them. */
export function createBoardTools(): ToolDefinition[] {
  return [
    defineTool({
      name: "board_create",
      label: "Board Create",
      description:
        "Create an empty message board for parallel subagents. The board is a SQLite file, so every agent that knows its name can post to it. Returns the database path. Posting to a board also creates it, so a separate create call is only needed to reserve the name up front.",
      exposure: "direct",
      parameters: Type.Object({
        board: Type.String({ description: "Board name: letters, digits, dot, dash, underscore." }),
      }),
      execute: async (_toolCallId, params) => {
        try {
          const path = withBoard(params.board, board => board.path);
          return textResult(`Board "${params.board}" ready at ${path}`, false, { board: params.board, path });
        } catch (error) {
          return textResult(`Cannot create board "${params.board}": ${(error as Error).message}`, true, {});
        }
      },
    }),

    defineTool({
      name: "board_post",
      label: "Board Post",
      description:
        "Append a message to a board. Post a short status or result so the other agents on the board can read it. Returns the new message id.",
      exposure: "direct",
      parameters: Type.Object({
        board: Type.String({ description: "Board name." }),
        agent: Type.String({ description: "Your agent name. Readers use it to tell who wrote what." }),
        body: Type.String({ description: "Message text." }),
      }),
      execute: async (_toolCallId, params) => {
        try {
          const id = withBoard(params.board, board => board.post(params.agent, params.body));
          return textResult(`Posted message ${id} to board "${params.board}".`, false, {
            board: params.board,
            messageId: id,
          });
        } catch (error) {
          return textResult(`Cannot post to board "${params.board}": ${(error as Error).message}`, true, {});
        }
      },
    }),

    defineTool({
      name: "board_read",
      label: "Board Read",
      description:
        "Read a board in posting order. Pass `since` with the last id you saw to get only the newer messages. Pass `limit` to cap how many come back: the newest are kept and older ones are dropped, default 200, maximum 1000. Returns a JSON array of {id, agent, body, at}. A board that does not exist is an error, not an empty list.",
      exposure: "direct",
      parameters: Type.Object({
        board: Type.String({ description: "Board name." }),
        since: Type.Optional(Type.Number({ description: "Return only messages with an id greater than this." })),
        limit: Type.Optional(
          Type.Integer({
            minimum: 1,
            maximum: MAX_READ_LIMIT,
            description: `Keep only the newest this many messages. Default ${DEFAULT_READ_LIMIT}, maximum ${MAX_READ_LIMIT}.`,
          }),
        ),
      }),
      execute: async (_toolCallId, params) => {
        try {
          const limit = params.limit ?? DEFAULT_READ_LIMIT;
          const { messages, total } = withBoard(
            params.board,
            board => ({ messages: board.read(params.since, limit), total: board.count(params.since) }),
            { create: false },
          );
          const truncated = total > messages.length;
          const body = JSON.stringify(messages, null, 2);
          // The array is the contract, so the note goes in its own part and the
          // first part stays parseable.
          return truncated
            ? textResultParts(
                [body, `Showing the newest ${messages.length} of ${total} messages. Older messages are not shown.`],
                { board: params.board, count: messages.length, total, truncated },
              )
            : textResult(body, false, { board: params.board, count: messages.length, total, truncated });
        } catch (error) {
          return textResult(`Cannot read board "${params.board}": ${(error as Error).message}`, true, {});
        }
      },
    }),

    defineTool({
      name: "board_close",
      label: "Board Close",
      description: "Delete a board and its messages. Use it when the parallel work is finished.",
      exposure: "direct",
      parameters: Type.Object({
        board: Type.String({ description: "Board name." }),
      }),
      execute: async (_toolCallId, params) => {
        try {
          removeBoardFiles(params.board);
          return textResult(`Closed board "${params.board}".`, false, { board: params.board });
        } catch (error) {
          return textResult(`Cannot close board "${params.board}": ${(error as Error).message}`, true, {});
        }
      },
    }),
  ];
}

export function registerBoardTools(pi: ExtensionAPI): void {
  for (const tool of createBoardTools()) {
    pi.registerTool(tool);
  }
}
