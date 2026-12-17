/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AiWritingDialog } from "../ai-writing-dialog";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const props = () => ({ initialText: "Thank Maya, ask for a revised budget.", recipient: "Maya", loadContext: vi.fn().mockResolvedValue({ mode: "reply" }), onApply: vi.fn(), onClose: vi.fn() });

describe("AI writing review", () => {
  it("streams into preview only and applies an edited result explicitly", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("Thanks, Maya. Please send the revised budget."));
    vi.stubGlobal("fetch", fetchMock);
    const p = props(); render(<AiWritingDialog {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Generate draft" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Use draft" })).toHaveProperty("disabled", false));
    expect(p.onApply).not.toHaveBeenCalled();
    const request = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(request.context.schedulingMode).toBe("manual");
    fireEvent.change(screen.getByLabelText("Suggested email"), { target: { value: "Maya, please send the updated budget by Friday." } });
    fireEvent.click(screen.getByRole("button", { name: "Use draft" }));
    expect(p.onApply).toHaveBeenCalledWith("Maya, please send the updated budget by Friday.");
  });
  it("retains instructions after failure and never applies a partial result", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "Writing is unavailable. Try again." }), { status: 503 })));
    const p = props(); render(<AiWritingDialog {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Generate draft" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("Your key points")).toHaveProperty("value", p.initialText);
    expect(p.onApply).not.toHaveBeenCalled();
  });
  it("ignores a late response after stopping and allows another attempt", async () => {
    let resolve!: (res: Response) => void;
    const fetchMock = vi.fn().mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; })).mockResolvedValue(new Response("New draft"));
    vi.stubGlobal("fetch", fetchMock);
    const p = props(); render(<AiWritingDialog {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Generate draft" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Stop writing" }));
    fireEvent.click(screen.getByRole("button", { name: "Generate draft" }));
    await waitFor(() => expect(screen.getByLabelText("Suggested email")).toHaveProperty("value", "New draft"));
    await act(async () => resolve(new Response("Old draft")));
    expect(screen.getByLabelText("Suggested email")).toHaveProperty("value", "New draft");
    expect(p.onApply).not.toHaveBeenCalled();
  });
  it("does not request writing without the user's points", () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    render(<AiWritingDialog {...props()} initialText="" />);
    expect(screen.getByRole("button", { name: "Generate draft" })).toHaveProperty("disabled", true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
