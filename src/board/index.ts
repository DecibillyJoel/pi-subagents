/**
 * board/index.ts — barrel for the agent board.
 */

export { type Board, boardPath, type Message, openBoard } from "./store.js";
export { createBoardTools, registerBoardTools } from "./tools.js";
