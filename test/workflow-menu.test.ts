/**
 * workflow-menu.test.ts — the dialog's run controls, as the menu wires them.
 * The dialog's own keys and layout are covered in workflow-dialog.test.ts.
 */

import { describe, expect, it, vi } from "vitest";
import { showWorkflowDialog, type WorkflowMenuDeps } from "../src/ui/workflow-menu.js";
import { createWorkflowTask, pauseWorkflowTask } from "../src/workflow/task.js";

const plainTheme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };

/** Open the dialog on `task` and hand back the actions it was given. */
async function openDialog(task: ReturnType<typeof createWorkflowTask>) {
  let actions: any;
  const ctx = {
    ui: {
      notify: vi.fn(),
      custom: vi.fn(async (factory: any) => {
        const tui = { requestRender: vi.fn(), terminal: { columns: 100, rows: 40 } };
        const dialog = factory(tui, plainTheme, undefined, () => {});
        actions = dialog.actions;
        dialog.dispose();
      }),
    },
  };
  const onTaskChange = vi.fn();
  const deps: WorkflowMenuDeps = {
    tasks: new Map([[task.id, task]]),
    getRecord: () => undefined,
    viewAgentConversation: async () => {},
    getCtx: () => undefined,
    onTaskChange,
  };
  await showWorkflowDialog(ctx as any, task, deps);
  return { actions, onTaskChange };
}

describe("workflow dialog — pause and resume", () => {
  it("reports each status change, so the inline card redraws", async () => {
    const task = createWorkflowTask({ id: "wf_menu01", script: "" });
    task.control = { pause: vi.fn(), resume: vi.fn(), isPaused: () => false, skip: () => false, retry: () => false } as any;
    const { actions, onTaskChange } = await openDialog(task);

    actions.onPause();
    expect(task.status).toBe("paused");
    expect(onTaskChange).toHaveBeenCalledTimes(1);
    expect(onTaskChange).toHaveBeenLastCalledWith(task);

    actions.onResume();
    expect(task.status).toBe("running");
    expect(onTaskChange).toHaveBeenCalledTimes(2);
  });

  it("reports nothing when the run had nothing to pause", async () => {
    // A settled run has dropped its control handle: pause is a no-op.
    const task = createWorkflowTask({ id: "wf_menu02", script: "" });
    const { actions, onTaskChange } = await openDialog(task);

    actions.onPause();
    actions.onResume();
    expect(onTaskChange).not.toHaveBeenCalled();
  });
});

describe("workflow inspector on a surface with no overlays", () => {
  /**
   * An RPC context. `mode: "rpc"` is what `isWebUi` keys on, and `custom` is
   * spied on to prove the overlay is never built there.
   */
  function webCtx(pick: string | undefined) {
    const notify = vi.fn();
    const select = vi.fn(async () => pick);
    const custom = vi.fn();
    return { ctx: { mode: "rpc", ui: { notify, select, custom } }, notify, select, custom };
  }

  const deps: WorkflowMenuDeps = {
    tasks: new Map(),
    getRecord: () => undefined,
    viewAgentConversation: async () => {},
    getCtx: () => undefined,
    onTaskChange: vi.fn(),
  };

  /** A live run with a control handle, so pause and resume can actually work. */
  function runningTask(id: string) {
    const task = createWorkflowTask({ id, script: "" });
    task.control = {
      pause: vi.fn(),
      resume: vi.fn(),
      isPaused: () => false,
      skip: () => false,
      retry: () => false,
    } as any;
    return task;
  }

  it("only reports the run when the reader leaves it alone", async () => {
    const task = runningTask("wf_web01");
    const abort = vi.spyOn(task.abortController, "abort");
    const { ctx, notify, select, custom } = webCtx("Leave it running");

    await showWorkflowDialog(ctx as any, task, deps);

    expect(custom).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledTimes(1);
    expect(abort).not.toHaveBeenCalled();
    expect(task.status).toBe("running");
    // One message: the summary. Leaving the run alone is silent.
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("kills only on an explicit pick", async () => {
    const task = runningTask("wf_web02");
    const abort = vi.spyOn(task.abortController, "abort");
    const { ctx, notify } = webCtx("Kill the run");

    await showWorkflowDialog(ctx as any, task, deps);

    expect(abort).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith('Stopped workflow "wf_web02".', "info");
  });

  it("offers resume for a paused run and takes it", async () => {
    const task = runningTask("wf_web03");
    const { ctx, select, notify } = webCtx("Resume the run");
    // Paused through the same helper the TUI dialog uses, so the status is real.
    expect(pauseWorkflowTask(task, 1000)).toBe(true);

    await showWorkflowDialog(ctx as any, task, deps);

    expect(select).toHaveBeenCalledWith('Workflow "wf_web03"', [
      "Leave it running",
      "Resume the run",
      "Kill the run",
    ]);
    expect(task.status).toBe("running");
    expect(notify).toHaveBeenLastCalledWith('Resumed workflow "wf_web03".', "info");
    // The TUI handlers announce the change so the card follows. Match it.
    expect(deps.onTaskChange).toHaveBeenCalledWith(task);
  });

  it("folds a wide run instead of flooding the reader", async () => {
    const task = runningTask("wf_web05");
    task.status = "completed";
    task.agentCount = 20;
    task.workflowProgress = Array.from({ length: 20 }, (_, index) => ({
      type: "workflow_agent" as const,
      index,
      label: `agent${index}`,
      state: "done" as const,
    }));
    const { ctx, notify } = webCtx(undefined);

    await showWorkflowDialog(ctx as any, task, deps);

    const message = notify.mock.calls[0]?.[0] as string;
    // 12 rows, then the count of the rest.
    expect(message).toContain("+8 more agents");
    expect(message.split("\n")).toHaveLength(2 + 12 + 1);
  });

  it("offers no action once the run has settled", async () => {
    const task = runningTask("wf_web04");
    task.status = "completed";
    const { ctx, select } = webCtx(undefined);

    await showWorkflowDialog(ctx as any, task, deps);

    expect(select).not.toHaveBeenCalled();
  });
});
