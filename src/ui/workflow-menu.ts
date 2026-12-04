/**
 * workflow-menu.ts — `/agents → Workflows`, and the run inspector behind it.
 *
 * The same shape `schedule-menu.ts` has for `/agents → Scheduled jobs`: the
 * submenu and the overlay it opens live here, and everything they need arrives
 * as {@link WorkflowMenuDeps} rather than through a closure. The inspector is
 * reached from two places — this menu and a `workflow` row in the fleet list —
 * and both go through `showWorkflowDialog`, so the two entry points cannot
 * drift apart on what the keys do.
 *
 * Lives in the agents menu rather than as a top-level `/workflows` command: it
 * is one more view of the same fleet, and a second command name would only add
 * a collision surface (pi renames duplicate commands to `/workflows:1` and
 * `/workflows:2`, which breaks the bare name for both).
 */

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AgentRecord } from "../types.js";
import { type AgentDetail, agentDetailFromMessages, displayText } from "../workflow/agent-detail.js";
import { collapse, stats } from "../workflow/progress.js";
import { pauseWorkflowTask, resumeWorkflowTask, type WorkflowTask } from "../workflow/task.js";
import { isWebUi } from "./surface.js";
import { createViewerKeys } from "./viewer-keys.js";
import { WORKFLOW_DIALOG_HEIGHT_PCT, WorkflowDialog } from "./workflow-dialog.js";

/**
 * The run controls a surface without overlays can offer, as labels.
 *
 * `select` returns the label, so these are compared by value rather than by
 * index — a reordered list must not silently turn "leave it running" into
 * "kill the run".
 */
const WEB_UI_LEAVE = "Leave it running";
const WEB_UI_PAUSE = "Pause the run";
const WEB_UI_RESUME = "Resume the run";
const WEB_UI_KILL = "Kill the run";

/** Rows listed under the summary before the rest are folded into a count. */
const WEB_UI_AGENT_MAX = 12;

/** Everything the menu and the inspector need from the extension around them. */
export interface WorkflowMenuDeps {
  /**
   * Live runs by id, read on every use rather than snapshotted: a run that
   * settled and was swept between render and keypress must be a no-op, not a
   * crash.
   */
  tasks: ReadonlyMap<string, WorkflowTask>;
  /** The record behind an agent id, or undefined once it has been swept. */
  getRecord(id: string): AgentRecord | undefined;
  /** The conversation overlay `c` opens on an agent row. */
  viewAgentConversation(ctx: ExtensionCommandContext, record: AgentRecord): Promise<void>;
  /**
   * The session context, for the fleet-list entry point — that one is a
   * keypress in a list that holds no `ctx` of its own. Undefined between
   * sessions, which is a no-op rather than an error.
   */
  getCtx(): ExtensionCommandContext | undefined;
  /** A run's status changed from here (pause, resume), so its inline card is stale. */
  onTaskChange(task: WorkflowTask): void;
}

/**
 * What the child answered, as the script received it: the structured JSON
 * (pretty-printed, so the Outcome reads as an object rather than one long
 * line) or the final text.
 */
function recordOutcome(record: AgentRecord): string | undefined {
  if (record.structuredJson !== undefined) {
    try {
      return JSON.stringify(JSON.parse(record.structuredJson), null, 2);
    } catch {
      return displayText(record.structuredJson);
    }
  }
  return record.result === undefined ? undefined : displayText(record.result);
}

/**
 * A `detail` lookup over the manager's records. The transcript fold is
 * memoised per record on its message count and status — the dialog re-reads
 * its source on every 80ms spinner frame, and re-folding a long transcript
 * that often would be waste. The outcome is read every time: the manager
 * appends a worktree's merge note to `result` after both have settled.
 */
export function createAgentDetailSource(getRecord: (id: string) => AgentRecord | undefined): (id: string) => AgentDetail | undefined {
  const cache = new Map<string, { key: string; folded: AgentDetail; detail: AgentDetail }>();
  return id => {
    const record = getRecord(id);
    const messages = record?.session?.messages;
    if (record === undefined || messages === undefined) return undefined;
    const key = `${messages.length}:${record.status}`;
    const hit = cache.get(id);
    const folded = hit?.key === key ? hit.folded : agentDetailFromMessages(messages);
    const outcome = recordOutcome(record) ?? folded.outcome;
    if (hit?.folded === folded && hit.detail.outcome === outcome) return hit.detail;
    const detail: AgentDetail = { ...folded, ...(outcome !== undefined ? { outcome } : {}) };
    cache.set(id, { key, folded, detail });
    return detail;
  };
}

/**
 * Open the inspector for a workflow run.
 *
 * All six controls are wired: `onKill` aborts the run's controller, while
 * pause/resume and per-agent skip/retry go through `task.control`, the handle
 * `runWorkflow` hands back. `onOpenAgent` is the odd one out — it opens the
 * child's conversation rather than changing the run. The dialog derives its key
 * hints from the actions it is handed, so the footer advertises exactly what
 * works — see `WorkflowDialogActions`.
 */
/**
 * The run inspector on a surface with no overlays.
 *
 * PI WEB and the other RPC surfaces implement `notify`, `select`, `confirm` and
 * `input` only, so the dialog's keys have nowhere to land. The run is reported
 * as one message instead, and its controls become a `select`: pause, resume or
 * kill. Opening the inspector is a read, so nothing acts unless the reader picks
 * it — the first option leaves the run alone.
 */
async function showWorkflowDialogOnWebUi(
  ctx: ExtensionCommandContext,
  task: WorkflowTask,
  deps: WorkflowMenuDeps,
): Promise<void> {
  const name = task.meta?.name ?? task.id;
  const folded = collapse(task.workflowProgress);
  const counts = stats(task.workflowProgress, task.agentCount);

  const failed = counts.failedCount > 0 ? `, ${counts.failedCount} failed` : "";
  const lines = [`Workflow ${name} — ${task.status}`, `${counts.done}/${counts.total} done${failed}`];
  // A 40-agent run would otherwise fill a phone screen with rows.
  const rows = folded.agents;
  const shownRows = rows.slice(0, WEB_UI_AGENT_MAX);
  for (const agent of shownRows) {
    // The row carries the state; the error rides along because a failed agent
    // is the only row a reader acts on.
    const reason = agent.error === undefined ? "" : ` (${agent.error.replace(/\s+/g, " ").slice(0, 120)})`;
    lines.push(`  ${agent.index + 1}. ${agent.label} — ${agent.state}${reason}`);
  }
  if (shownRows.length < rows.length) lines.push(`  +${rows.length - shownRows.length} more agents`);
  ctx.ui.notify(lines.join("\n"), "info");

  // Opening the inspector is a read, so no action may be implied by it. The
  // reader picks one, and the first option leaves the run untouched.
  if (task.status !== "running" && task.status !== "paused") return;
  if (task.abortController.signal.aborted) return;

  const running = task.status === "running";
  const pauseOrResume = running ? WEB_UI_PAUSE : WEB_UI_RESUME;
  const pick = await ctx.ui.select(`Workflow "${name}"`, [WEB_UI_LEAVE, pauseOrResume, WEB_UI_KILL]);
  if (pick === WEB_UI_KILL) {
    task.abortController.abort();
    ctx.ui.notify(`Stopped workflow "${name}".`, "info");
    return;
  }
  if (pick === WEB_UI_PAUSE) {
    if (pauseWorkflowTask(task)) {
      // The TUI handlers announce the change, so the card follows. Match it.
      deps.onTaskChange(task);
      ctx.ui.notify(`Paused workflow "${name}".`, "info");
    }
    return;
  }
  if (pick === WEB_UI_RESUME) {
    if (resumeWorkflowTask(task)) {
      deps.onTaskChange(task);
      ctx.ui.notify(`Resumed workflow "${name}".`, "info");
    }
  }
}

export async function showWorkflowDialog(
  ctx: ExtensionCommandContext,
  task: WorkflowTask,
  deps: WorkflowMenuDeps,
): Promise<void> {
  if (isWebUi(ctx)) {
    await showWorkflowDialogOnWebUi(ctx, task, deps);
    return;
  }
  // Overlaid on the same terms as the conversation viewer, because they are
  // reached the same way: both are rows of the fleet list, and opening one
  // must not behave unlike opening the other. Inline, the frame would render
  // into the conversation and stay in the scrollback after it closed. Taller
  // than the viewer's share: the frame is drawn at a fixed height, and two
  // panes need the rows more than one transcript does.
  /**
   * This dialog's own overlay, so `c` can hide it while the conversation is
   * up. Overlays stack, so the viewer would render *over* it either way —
   * but the two frames size themselves to different content, and the taller
   * one's edges show around the shorter. Hidden, there is nothing to peek
   * out, and un-hiding puts the focus back on the dialog when the viewer
   * closes.
   */
  let overlay: { setHidden(hidden: boolean): void } | undefined;
  const detail = createAgentDetailSource(deps.getRecord);
  await ctx.ui.custom<undefined>(
    (tui, theme, keybindings, done) =>
      new WorkflowDialog(
        tui,
        // Re-read on every render: the run is in the background, so the
        // dialog has to follow it rather than snapshot it at open time.
        () => ({
          progress: task.workflowProgress,
          task: {
            status: task.status,
            workflowName: task.workflowName,
            startTime: task.startTime,
            endTime: task.endTime,
            totalPausedMs: task.totalPausedMs,
          },
          meta: task.meta,
          agentCount: task.agentCount,
          detail,
        }),
        theme,
        done,
        {
          onKill: () => {
            if (task.abortController.signal.aborted) return;
            task.abortController.abort();
            ctx.ui.notify(`Stopped workflow "${task.meta?.name ?? task.id}".`, "info");
          },
          onPause: () => {
            if (pauseWorkflowTask(task)) {
              deps.onTaskChange(task);
              // Named rather than implied: "paused" on a run whose agents are
              // still finishing reads as a stronger promise than it is.
              ctx.ui.notify("Paused — running agents finish, no new ones start.", "info");
            }
          },
          onResume: () => {
            if (resumeWorkflowTask(task)) {
              deps.onTaskChange(task);
              ctx.ui.notify("Resumed.", "info");
            }
          },
          onSkipAgent: index => {
            if (task.control?.skip(index) !== true) {
              ctx.ui.notify("Nothing to skip — that agent has already finished.", "info");
            }
          },
          onRetryAgent: index => {
            if (task.control?.retry(index) !== true) {
              // The window is exactly "while it is running": before that
              // there is nothing to stop, after it the script has its answer.
              ctx.ui.notify("Only a running agent can be retried.", "info");
            }
          },
          onOpenAgent: recordId => {
            const record = deps.getRecord(recordId);
            // A run's children are records like any other, so they are swept
            // ten minutes after they finish — the row outlives the
            // conversation it points at, and saying why beats an overlay that
            // opens empty.
            if (record === undefined) {
              ctx.ui.notify("No conversation left — agent records are dropped ten minutes after they finish.", "info");
              return;
            }
            overlay?.setHidden(true);
            // Caught before the `finally`, so a viewer that fails to open
            // still un-hides the dialog and cannot surface as an unhandled
            // rejection out of a detached promise.
            void deps.viewAgentConversation(ctx, record)
              .catch(err => ctx.ui.notify(
                `Could not open the conversation: ${err instanceof Error ? err.message : String(err)}`,
                "warning",
              ))
              .finally(() => overlay?.setHidden(false));
          },
        },
        undefined,
        // The conversation viewer's page and jump keys, so the two scroll alike.
        createViewerKeys(keybindings),
      ),
    {
      overlay: true,
      overlayOptions: { anchor: "center", width: "90%", maxHeight: `${WORKFLOW_DIALOG_HEIGHT_PCT}%` },
      onHandle: handle => { overlay = handle; },
    },
  );
}

/**
 * Open a run from the fleet list.
 *
 * The list hands back an id rather than a task, so a run that settled and was
 * swept between render and keypress is a no-op instead of a crash. `esc` in the
 * dialog closes it and control returns to the list — which is why the promise
 * is handed back: the list puts the cursor back on the run rather than dropping
 * the reader at `main`.
 */
export function openWorkflowFromFleet(id: string, deps: WorkflowMenuDeps): Promise<void> | void {
  const task = deps.tasks.get(id);
  const ctx = deps.getCtx();
  if (task === undefined || ctx === undefined) return;
  return showWorkflowDialog(ctx, task, deps);
}

/** `/agents → Workflows` — list this session's runs, open one. */
export async function showWorkflowsMenu(
  ctx: ExtensionCommandContext,
  deps: WorkflowMenuDeps,
): Promise<void> {
  const tasks = [...deps.tasks.values()].sort((a, b) => b.startTime - a.startTime);
  if (tasks.length === 0) {
    ctx.ui.notify("No workflows in this session.", "info");
    return;
  }
  if (tasks.length === 1) {
    await showWorkflowDialog(ctx, tasks[0], deps);
    return;
  }
  // More than one: pick first. Newest at the top, since that is almost
  // always the one being asked about. `select` deals in plain strings and
  // hands back the string, so the label has to be unique or `indexOf` maps
  // the second run of a workflow onto the first — the run id makes it so.
  const labels = tasks.map(
    task =>
      `${task.meta?.name ?? task.id} — ${task.status}, ${task.agentCount} agent${
        task.agentCount === 1 ? "" : "s"
      } · ${task.id}`,
  );
  const picked = await ctx.ui.select("Workflows", labels);
  const index = picked !== undefined ? labels.indexOf(picked) : -1;
  if (index >= 0) await showWorkflowDialog(ctx, tasks[index], deps);
}
