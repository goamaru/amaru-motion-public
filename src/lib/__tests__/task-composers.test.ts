import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const globalStyles = readFileSync(
  new URL("../../app/globals.css", import.meta.url),
  "utf8"
);
const tasksPopoverSource = readFileSync(
  new URL("../../components/email/tasks-popover.tsx", import.meta.url),
  "utf8"
);
const rightPanelSource = readFileSync(
  new URL("../../components/workbench/right-panel.tsx", import.meta.url),
  "utf8"
);

// Both composers used to refuse work without saying so: the email popover grew
// past the viewport until "Add a task" sat below the fold with nothing to
// scroll, and Command's rail served a `pointer-events: none` button that ate
// the click whenever the title was blank.
describe("email tasks popover stays reachable", () => {
  it("bounds every toolbar popover to the viewport so nothing lands past the fold", () => {
    // Applies to HubSpot too — it has no pinned footer, so plain scrolling is
    // the right fallback for it.
    const rule = globalStyles.match(/^\.email-pop \{[^}]*\}/m)?.[0] ?? "";
    // The window cap alone isn't enough: the toolbar sits well down the page, so
    // the measured room below it (use-popover-room.ts) has to cap it as well.
    expect(rule).toMatch(/max-height: min\(calc\(100dvh - [^)]*\), var\(--pop-room/);
    expect(rule).toMatch(/overflow-y: auto/);
  });

  it("lays the tasks popover out as a column so its footer can be pinned", () => {
    const rule = globalStyles.match(/^\.email-pop\.tasks-pop \{[^}]*\}/m)?.[0] ?? "";
    expect(rule).toMatch(/display: flex/);
    expect(rule).toMatch(/flex-direction: column/);
    // A very short window can't fit everything; the panel itself must still scroll.
    expect(rule).not.toMatch(/overflow: hidden/);
  });

  it("scrolls the task list instead of the whole popover", () => {
    const rule = globalStyles.match(/^\.tasks-pop-list \{[^}]*\}/m)?.[0] ?? "";
    expect(rule).toMatch(/overflow-y: auto/);
    // Without an explicit min-height a flex child refuses to shrink below its
    // content, so the list would push the composer back off-screen. It stays
    // above zero so a short window still shows some tasks.
    expect(rule).toMatch(/min-height: [1-9]\d*px/);
  });

  it("keeps both task-creation paths out of the scrolling region", () => {
    // The rows scroll inside the wrapper; the composer is a sibling of it, so it
    // stays pinned to the bottom of the popover no matter how many tasks load.
    expect(tasksPopoverSource).toContain('<div className="tasks-pop-list">');
    const listStart = tasksPopoverSource.indexOf('<div className="tasks-pop-list">');
    const addInput = tasksPopoverSource.indexOf('className="tasks-pop-add"');
    const listEnd = tasksPopoverSource.indexOf("</div>", tasksPopoverSource.indexOf("tasks-pop-row"));
    expect(listStart).toBeGreaterThan(-1);
    expect(addInput).toBeGreaterThan(listEnd);
  });

  it("never pins the independent-task composer behind a taller-than-viewport task list", () => {
    const rule = globalStyles.match(/^\.tasks-pop-create \{[^}]*\}/m)?.[0] ?? "";
    expect(rule).toMatch(/flex-shrink: 0/);
  });

  it("makes independent and email-derived task creation two explicit actions", () => {
    expect(tasksPopoverSource).toContain('aria-label="Create an independent task"');
    expect(tasksPopoverSource).toContain('aria-label="Independent task title"');
    expect(tasksPopoverSource).toContain('type="submit"');
    expect(tasksPopoverSource).toContain('"Add task"');
    expect(tasksPopoverSource).toContain('"Create task from selected email"');
    expect(tasksPopoverSource).toContain("Creates a standalone task, not a copy of this email.");
  });

  it("labels tasks that were created from an email", () => {
    expect(tasksPopoverSource).toContain('t.source === "email"');
    expect(tasksPopoverSource).toContain('className="email-source"');
  });

  it("explains an empty independent-task submission instead of silently refusing it", () => {
    expect(tasksPopoverSource).toContain("Enter a title for the independent task.");
    expect(tasksPopoverSource).toContain("titleInputRef.current?.focus()");
  });
});

describe("command rail add-task composer explains itself", () => {
  it("keeps the submit button clickable so the refusal can be reported", () => {
    // `pointer-events: none` routed the click past the button entirely — the
    // user got no cursor change, no tooltip and no message.
    const rule = globalStyles.match(/^\.cmd-composer-add\[aria-disabled="true"\] \{[^}]*\}/m)?.[0] ?? "";
    expect(rule).toMatch(/opacity/);
    expect(rule).not.toMatch(/pointer-events: none/);
  });

  it("marks the button aria-disabled rather than hard-disabling it", () => {
    expect(rightPanelSource).toContain('aria-disabled={!newTaskTitle.trim()}');
    expect(rightPanelSource).toContain('aria-disabled={!subtaskTitle.trim()}');
  });

  it("tells the user a title is required and moves focus to that field", () => {
    expect(rightPanelSource).toContain("setComposerHint");
    expect(rightPanelSource).toContain("titleInputRef");
    expect(rightPanelSource).toMatch(/cmd-composer-hint/);
    expect(rightPanelSource).toMatch(/role="alert"/);
  });
});
