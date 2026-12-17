import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const projectsPanelSource = readFileSync(
  new URL("../../components/workbench/projects-panel.tsx", import.meta.url),
  "utf8"
);
const createProjectDialogSource = readFileSync(
  new URL("../../components/create-project-dialog.tsx", import.meta.url),
  "utf8"
);
const projectViewSource = readFileSync(
  new URL("../../components/project-view.tsx", import.meta.url),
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
const standaloneProjectPageSource = readFileSync(
  new URL("../../app/projects/[id]/page.tsx", import.meta.url),
  "utf8"
);
const globalStyles = readFileSync(
  new URL("../../app/globals.css", import.meta.url),
  "utf8"
);

describe("projects panel creation flow", () => {
  it("offers a visible New project action on the Projects screen", () => {
    expect(projectsPanelSource).toContain('triggerLabel="New project"');
    expect(projectsPanelSource).toContain('triggerClassName="proj-new"');
    expect(globalStyles).toContain(".proj-new {");
  });

  it("keeps a newly created project inside the Projects workspace", () => {
    expect(projectsPanelSource).toContain("onCreated={handleProjectChanged}");
    expect(projectsPanelSource).toContain("setSelectedProject(project);");
    expect(createProjectDialogSource).toContain("if (onCreated)");
    expect(createProjectDialogSource).toContain("onCreated(project);");
  });

  it("uses one full project view for both newly opened and standalone projects", () => {
    expect(projectsPanelSource).toContain("<ProjectView");
    expect(standaloneProjectPageSource).toContain("<ProjectView initialProject={project} />");
    expect(projectViewSource).toContain("<ProjectHeader");
    expect(projectViewSource).toContain("<ProjectWorkspace");
  });

  it("exposes confirmed deletion for projects and main tasks", () => {
    expect(projectHeaderSource).toContain('method: "DELETE"');
    expect(projectHeaderSource).toContain("onProjectRemoved");
    expect(projectTimelineSource).toContain("async function deleteMainTask");
    expect(projectTimelineSource).toContain('method: "DELETE"');
    expect(projectTimelineSource).toContain('title="Delete main task"');
    expect(projectTimelineSource).toContain("child task");
  });

  it("does not tell empty-state users to leave Projects for Command", () => {
    expect(projectsPanelSource).toContain(
      "No projects yet. Create one to start planning the work."
    );
    expect(projectsPanelSource).not.toContain("Start one from Command");
  });
});
