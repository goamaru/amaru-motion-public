/** @vitest-environment jsdom */
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProjectsPanel } from "../projects-panel";
import { fakeProjectsApi, marathonRows, type FakeApi } from "../../__tests__/project-fixtures";

/* Home asks Projects for a project. Projects stays mounted while another screen shows, and React
   runs its effects again each time it comes back: an ask must open its project once, not every time. */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

let api: FakeApi;
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  api = fakeProjectsApi(marathonRows());
  vi.stubGlobal("fetch", api.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Projects opened from Home", () => {
  const request = { requestId: "r1", projectId: "p1", phaseId: "outreach", focus: true };
  const panel = (mode: "visible" | "hidden") => (
    <Activity mode={mode}>
      <ProjectsPanel openRequest={request} />
    </Activity>
  );

  it("opens the asked-for project in Focus, once", async () => {
    const view = render(panel("visible"));
    expect(await screen.findByText("FOCUS · ONE STEP AT A TIME")).toBeTruthy();

    // Coming back to the screen doesn't scroll again: the open phase was brought into view once.
    await screen.findByRole("region", { name: "Outreach details" });
    const scrolls = vi.mocked(Element.prototype.scrollIntoView).mock.calls.length;
    view.rerender(panel("hidden"));
    view.rerender(panel("visible"));
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.calls.length).toBe(scrolls);

    // Back to the list, then away to another screen and back again.
    fireEvent.click(screen.getByRole("button", { name: "All projects" }));
    expect(await screen.findByRole("button", { name: "Open Spring Benefit Breakfast" })).toBeTruthy();
    view.rerender(panel("hidden"));
    view.rerender(panel("visible"));
    await screen.findByRole("button", { name: "Open Spring Benefit Breakfast" });
    expect(screen.queryByText("FOCUS · ONE STEP AT A TIME")).toBeNull();

    // Opened from the list, it starts afresh: not in Focus.
    fireEvent.click(screen.getByRole("button", { name: "Open Spring Benefit Breakfast" }));
    expect(await screen.findByText("YOUR PROJECT")).toBeTruthy();
    expect(api.requests.filter(({ url }) => url === "/api/projects/p1").length).toBeGreaterThanOrEqual(1);
  });
});
