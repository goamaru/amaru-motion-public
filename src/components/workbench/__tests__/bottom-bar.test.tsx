/** @vitest-environment jsdom */
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

vi.mock("../kitt-voice-controls", () => ({ KittVoiceControls: () => <div data-testid="kitt" /> }));

import { BottomBar } from "../bottom-bar";

const MINUTE = 60_000;
// What /api/calendar/today sends back; the bar only reads summary and start.
const meeting = (minutes: number, summary = "Planning meeting") => ({ summary, start: new Date(Date.now() + minutes * MINUTE).toISOString() });
const answer = (events: unknown[], ok = true) => ({ ok, json: async () => events }) as unknown as Response;
const pending = () => new Promise<Response>(() => {});
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((r) => { resolve = r; });
  return { promise, resolve };
}
// Fake timers drive the polling; these let the fetch promises and React settle.
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const slotOf = (container: HTMLElement) => container.querySelector(".next")!;

let fetchMock: Mock<(url: string) => Promise<Response>>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 9, 22, 9, 0));
  fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => answer([meeting(40)]));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Bottom bar next meeting", () => {
  it("stays quiet about meetings on Home", async () => {
    const { container } = render(<BottomBar hideNextMeeting />);
    await wait(3 * MINUTE);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText("NEXT")).toBeNull();
    expect(slotOf(container).childNodes.length).toBe(0);
  });

  it("keeps the empty slot on Home, so KITT stays on the right", () => {
    const { container } = render(<BottomBar hideNextMeeting />);
    const parts = Array.from(container.querySelector("footer.wb-bottom")!.children);
    expect(parts).toHaveLength(2);
    expect(parts[0].className).toBe("next");
    expect(parts[1]).toBe(screen.getByTestId("kitt"));
  });

  it("shows the next meeting elsewhere", async () => {
    render(<BottomBar />);
    await settle();
    expect(fetchMock).toHaveBeenCalledWith("/api/calendar/today");
    expect(screen.getByText("NEXT")).toBeTruthy();
    expect(screen.getByText("Planning meeting")).toBeTruthy();
    expect(screen.getByText("in 40 minutes")).toBeTruthy();
  });

  it("asks at once when Home is left, then every minute", async () => {
    const { rerender } = render(<BottomBar hideNextMeeting />);
    await wait(5 * MINUTE);
    expect(fetchMock).not.toHaveBeenCalled();
    rerender(<BottomBar hideNextMeeting={false} />);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await wait(MINUTE);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await wait(MINUTE);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops asking, and clears every timer, while Home is open", async () => {
    const { rerender } = render(<BottomBar />);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    rerender(<BottomBar hideNextMeeting />);
    await wait(5 * MINUTE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never flashes the old meeting on the way back from Home", async () => {
    const { rerender, container } = render(<BottomBar />);
    await settle();
    expect(screen.getByText("Planning meeting")).toBeTruthy();
    rerender(<BottomBar hideNextMeeting />);
    expect(screen.queryByText("Planning meeting")).toBeNull();
    const fresh = deferred();
    fetchMock.mockImplementationOnce(() => fresh.promise);
    rerender(<BottomBar />);
    await settle();
    expect(slotOf(container).textContent).toBe("");
    await act(async () => { fresh.resolve(answer([meeting(15, "Standup")])); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("Standup")).toBeTruthy();
    expect(screen.getByText("in 15 minutes")).toBeTruthy();
    expect(screen.queryByText("Planning meeting")).toBeNull();
  });

  it("ignores an answer that lands after Home opened", async () => {
    const late = deferred();
    fetchMock.mockImplementationOnce(() => late.promise);
    const { rerender, container } = render(<BottomBar />);
    rerender(<BottomBar hideNextMeeting />);
    await act(async () => { late.resolve(answer([meeting(40)])); await vi.advanceTimersByTimeAsync(0); });
    expect(slotOf(container).textContent).toBe("");
    fetchMock.mockImplementationOnce(pending);
    rerender(<BottomBar />);
    await settle();
    expect(screen.queryByText("NEXT")).toBeNull();
  });

  it("says nothing until the first answer, then says when no meeting is left", async () => {
    const first = deferred();
    fetchMock.mockImplementationOnce(() => first.promise);
    const { container } = render(<BottomBar />);
    await settle();
    expect(slotOf(container).textContent).toBe("");
    await act(async () => { first.resolve(answer([])); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("No upcoming meetings")).toBeTruthy();
  });

  it("never commits a false \"No upcoming meetings\" on the way to the first meeting", async () => {
    // Read the slot at every commit, so a one-render flash can't slip between the awaits.
    const seen: string[] = [];
    const bar = (hideNextMeeting: boolean) => (
      <Profiler id="bar" onRender={() => { seen.push(document.querySelector(".next")?.textContent ?? "(no slot)"); }}>
        <BottomBar hideNextMeeting={hideNextMeeting} />
      </Profiler>
    );
    const { rerender } = render(bar(false));
    await settle();
    rerender(bar(true));
    rerender(bar(false));
    await settle();
    expect(Array.from(new Set(seen))).toEqual(["", "NEXTPlanning meetingin 40 minutes"]);
  });

  it("stays blank when the calendar answers with an error", async () => {
    fetchMock.mockImplementation(async () => answer([], false));
    const { container } = render(<BottomBar />);
    await settle();
    expect(slotOf(container).textContent).toBe("");
  });

  it("stays blank when the request fails outright", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const { container } = render(<BottomBar />);
    await settle();
    expect(slotOf(container).textContent).toBe("");
  });

  const failures: [string, () => Promise<Response>][] = [
    ["answers with an error", async () => answer([], false)],
    ["can't be reached", () => Promise.reject(new Error("offline"))],
  ];
  it.each(failures)("shows the meeting once a poll gets through, after the calendar %s", async (_how, fail) => {
    fetchMock.mockImplementationOnce(fail);
    const { container } = render(<BottomBar />);
    await settle();
    expect(slotOf(container).textContent).toBe("");
    await wait(MINUTE);
    expect(screen.getByText("Planning meeting")).toBeTruthy();
    expect(screen.getByText("in 40 minutes")).toBeTruthy();
  });

  it("keeps the last good meeting when a later poll fails", async () => {
    render(<BottomBar />);
    await settle();
    expect(screen.getByText("Planning meeting")).toBeTruthy();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await wait(MINUTE);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Planning meeting")).toBeTruthy();
  });

  it("says there is no meeting once the next one has started", async () => {
    const soon = meeting(2);
    fetchMock.mockImplementation(async () => answer([soon]));
    render(<BottomBar />);
    await settle();
    expect(screen.getByText("in 2 minutes")).toBeTruthy();
    await wait(3 * MINUTE);
    expect(screen.queryByText("NEXT")).toBeNull();
    expect(screen.getByText("No upcoming meetings")).toBeTruthy();
  });
});
