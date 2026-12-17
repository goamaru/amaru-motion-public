"use client";

import { useEffect, useRef, useState } from "react";
import { EditTaskDialog } from "@/components/edit-task-dialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Task } from "@/lib/types";

/** What the box has found out. Only an open task has anything to edit: the task, and the list the edit box needs. */
type Found =
  | { state: "loading" | "failed" | "done" | "missing" }
  | { state: "open"; task: Task; tasks: Task[] };

/** The line the small box says in each state that has no task to edit. */
const SAY = {
  loading: "Getting the task…",
  failed: "Couldn't load this task.",
  done: "That task is already done.",
  missing: "That task isn't in your list any more.",
};

interface TaskBoxProps {
  taskId: string; onClose(): void; onChanged(): void; onOpenTasks(): void;
}

function Box({ taskId, onClose, onChanged, onOpenTasks }: TaskBoxProps) {
  const [found, setFound] = useState<Found>({ state: "loading" });
  const message = useRef<HTMLHeadingElement>(null);
  // Set when the small box is replaced by the edit box rather than closed. A ref, because it is read as the small
  // box unmounts, which is after its last render.
  const handedOver = useRef(false);
  // The small box itself. Focus inside it has not moved on.
  const popup = useRef<HTMLDivElement>(null);
  const loading = found.state === "loading";

  // The list is asked for when the box opens, not taken from the briefing: the task may have been done in
  // Calendar, or deleted, since Home loaded, and the box has to say so. A box that has its answer, or its
  // failure, is left as it is.
  useEffect(() => {
    if (!loading) return;
    const abort = new AbortController();
    const { signal } = abort;
    void (async () => {
      try {
        const res = await fetch("/api/tasks?flat=true", { signal });
        const body: unknown = res.ok ? await res.json() : null;
        if (!Array.isArray(body)) throw new Error("Tasks unavailable");
        // An answer to a request that was dropped (the box closed, or React ran this effect again) ends here.
        if (signal.aborted) return;
        const tasks = body as Task[];
        const task = tasks.find((candidate) => candidate.id === taskId);
        if (task && task.status !== "done") {
          handedOver.current = true;
          setFound({ state: "open", task, tasks });
        } else {
          setFound({ state: task ? "done" : "missing" });
        }
      } catch {
        // A dropped request is not a failure.
        if (!signal.aborted) setFound({ state: "failed" });
      }
    })();
    return () => abort.abort();
  }, [loading, taskId]);

  // Both boxes close the same way: the owner takes the box away when it is asked to close.
  function closeWhenAsked(open: boolean) {
    if (!open) onClose();
  }

  // Whether Base UI gives focus back, to what had it before the box opened, as the small box goes. It asks as the
  // box unmounts, when the box is already off the page: focus is on the body unless something outside has it.
  function givesFocusBack() {
    // Handing over to the edit box, which takes focus as it opens, just after this: giving focus back here would pull
    // it to the page behind.
    if (handedOver.current) return false;
    // Focus that has moved on since stands, such as the button Home focuses in onClose. Base UI applies this rule
    // itself only when finalFocus is left out or a plain true or false, not a function, so it is kept here.
    const focus = document.activeElement;
    const movedOn = focus !== null && focus !== document.body && !popup.current?.contains(focus);
    return !movedOn;
  }

  function retry() {
    setFound({ state: "loading" });
    // The button goes away with the message it sat beside; focus would fall to the page behind the box.
    message.current?.focus();
  }

  if (found.state === "open") {
    return (
      <EditTaskDialog
        task={found.task}
        open
        onOpenChange={closeWhenAsked}
        // The edit box closes itself after a save. The task rail reloads on the event; Home reloads through onChanged.
        onSaved={() => {
          onChanged();
          window.dispatchEvent(new Event("amaru:tasks-updated"));
        }}
        allTasks={found.tasks}
        // It takes over from the small box, whose dim is already up: fading its own in again would make the dim blink.
        // Important, so it beats the backdrop's own fade-in whatever order Tailwind writes the two rules in.
        overlayClassName="data-open:animate-none!"
      />
    );
  }

  // The one thing each state offers. While loading there is nothing to do: the task isn't known yet.
  const action = found.state === "loading" ? null
    : found.state === "failed" ? { label: "Try again", run: retry }
    : { label: "All tasks", run: onOpenTasks };

  return (
    <Dialog open onOpenChange={closeWhenAsked}>
      <DialogContent ref={popup} className="motion-home-box" initialFocus={message} finalFocus={givesFocusBack} aria-busy={loading}>
        {/* Live, so a screen reader hears the message change when the answer comes in; focus is on it, not on a button. */}
        <DialogHeader aria-live="polite">
          <DialogTitle ref={message} tabIndex={-1} className="outline-none">{SAY[found.state]}</DialogTitle>
        </DialogHeader>
        {action && (
          <DialogFooter className="box-actions">
            <button type="button" className="home-btn" onClick={() => action.run()}>{action.label}</button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The box Open task opens over Home: the task's own edit box, the one Calendar's task list opens, handed the
 * whole task list so it can pick blockers. When there is no task to edit, a small box says why instead: the
 * task is done, is not in the list any more, or the list wouldn't load. Closing either box calls `onClose`.
 * A save calls `onChanged` and tells the task rail to reload. "All tasks" calls `onOpenTasks`, and the owner
 * decides what that does to the box. Focus moves into whichever box shows. When the small box closes it gives
 * focus back to what had it before the box opened, unless `onClose` has already put focus somewhere else, which
 * stands; handing over to the edit box gives none back. Only the small box carries `motion-home-box`; the edit
 * box keeps its own look.
 */
export function TaskBox(props: TaskBoxProps) {
  // One box per task. Given another, it starts over with that task's own lookup and never shows the last one's.
  return <Box key={props.taskId} {...props} />;
}
