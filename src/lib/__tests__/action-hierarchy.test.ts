import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const attentionSource = readFileSync(
  new URL("../../components/home/attention-list.tsx", import.meta.url),
  "utf8"
);
const emailListSource = readFileSync(
  new URL("../../components/email/email-workspace-header.tsx", import.meta.url),
  "utf8"
);
const commandSource = readFileSync(
  new URL("../../components/workbench/command-view.tsx", import.meta.url),
  "utf8"
);
const projectHeaderSource = readFileSync(
  new URL("../../components/project-header.tsx", import.meta.url),
  "utf8"
);
const projectTimelineSource = readFileSync(
  new URL("../../components/project-timeline.tsx", import.meta.url),
  "utf8"
);

describe("core action hierarchy", () => {
  it("makes Home attention cards actionable without advertising unavailable actions", () => {
    expect(attentionSource).toContain("Open email");
    expect(attentionSource).toContain("Review hold");
    expect(attentionSource).toContain("Open task");
    expect(attentionSource).not.toContain("Draft with AI");
    expect(attentionSource).not.toContain("Open thread");
  });

  it("labels primary Email and Command actions", () => {
    expect(emailListSource).toContain("<span>Compose</span>");
    expect(commandSource).toContain("<span>Tasks</span>");
  });

  it("promotes project task creation and keeps destructive actions secondary", () => {
    expect(projectHeaderSource).toContain("Add task");
    expect(projectHeaderSource).toContain('aria-label="More project actions"');
    expect(projectHeaderSource).toContain("Archive project");
    expect(projectHeaderSource).toContain("Delete project");
    expect(projectTimelineSource).toContain("addTaskRequest");
    expect(projectTimelineSource).toContain("scrollIntoView");
  });
});
