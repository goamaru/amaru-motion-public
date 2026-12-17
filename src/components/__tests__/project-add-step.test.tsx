/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ProjectAddStep } from "../project-add-step";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("preserves the entered step after a failed save and only refreshes on success", async () => {
  const onCreated = vi.fn();
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: "Temporarily unavailable" }), { status: 503 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: "new-step" }), { status: 201 }));
  vi.stubGlobal("fetch", fetch);
  render(<ProjectAddStep projectId="p1" phaseId="execution" phaseTitle="Execution" empty onCreated={onCreated} />);
  fireEvent.click(screen.getByRole("button", { name: "Add step" }));
  const form = screen.getByRole("form", { name: "Add step to Execution" });
  fireEvent.change(within(form).getByLabelText("What needs to happen?"), { target: { value: "Confirm materials" } });
  fireEvent.submit(form);
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Temporarily unavailable");
  expect(screen.getByDisplayValue("Confirm materials")).toBeTruthy();
  expect(onCreated).not.toHaveBeenCalled();
  fireEvent.submit(form);
  await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("form")).toBeNull();
});
