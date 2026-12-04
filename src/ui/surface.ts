/**
 * surface.ts — one place that answers "can this surface draw a custom
 * component?".
 *
 * `ctx.ui.custom` renders a TUI overlay. PI WEB and the other RPC surfaces
 * implement only `notify`, `select`, `confirm` and `input`, so a `custom` call
 * there returns nothing and the user sees no response at all. The convention
 * is already established in `agents-menu.ts`: take the rich path when
 * `ctx.mode === "tui"`, and fall back everywhere else.
 */

/** The part of an extension context this module reads. */
export interface ModeCarrier {
  mode?: string | undefined;
}

/**
 * True when the surface has no custom-component UI, so callers must use
 * `notify`, `select`, `confirm` or `input` instead of `ctx.ui.custom`.
 *
 * This covers PI WEB, which runs pi in `rpc` mode, and the non-interactive
 * modes (`json`, `print`). pi sets `mode` on every real extension context
 * (`dist/modes/rpc/rpc-mode.js` and the interactive mode), so an absent mode
 * only happens in a partial context built by hand. That case keeps the rich
 * path, because it is what every caller assumed before this guard existed.
 */
export function isWebUi(ctx: ModeCarrier): boolean {
  return ctx.mode !== undefined && ctx.mode !== "tui";
}
