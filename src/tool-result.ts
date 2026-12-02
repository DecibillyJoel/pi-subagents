/**
 * tool-result.ts — the one builder for a text tool result.
 *
 * Every tool family in this package answers with the same shape: one or more
 * text parts, an optional failure flag, and a details record. The board tools,
 * the nested tools, and the top-level tools each used to keep a private copy of
 * that shape, so a change to it had to be made three times.
 *
 * `details` is generic because each family passes its own record type, and
 * `AgentDetails` is an interface, which is not assignable to
 * `Record<string, unknown>`. It is required because `AgentToolResult` requires
 * it, and it defaults to `{}` for the callers that carry no details.
 */

/** One text part of a tool result. */
export interface TextPart {
  type: "text";
  text: string;
}

export interface TextToolResult<TDetails = Record<string, unknown>> {
  content: TextPart[];
  isError?: boolean;
  details: TDetails;
}

/** Build the return value of a tool `execute` that answers with text. */
export function textResult<TDetails = Record<string, unknown>>(
  text: string,
  isError = false,
  details: TDetails = {} as TDetails,
): TextToolResult<TDetails> {
  return { content: [{ type: "text" as const, text }], isError, details };
}

/**
 * Same result, but with one part per string.
 *
 * Use this when a tool answers with data and a note about that data. Keeping
 * the note in its own part leaves the data part machine-readable: a caller can
 * parse `content[0].text` and read the note in `content[1].text`.
 */
export function textResultParts<TDetails = Record<string, unknown>>(
  parts: string[],
  details: TDetails = {} as TDetails,
): TextToolResult<TDetails> {
  return { content: parts.map(text => ({ type: "text" as const, text })), isError: false, details };
}
