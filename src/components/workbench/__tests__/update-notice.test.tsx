/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { UpdateNotice, useUpdateReady } from "../update-notice";

/* An open window keeps the code it loaded, whatever is deployed after. Its code carries its build's stamp; it asks
   /api/version which build is live, and once that is another one, a line offers to reload. */

const MINUTE = 60_000;
const NOTICE = "Motion has been updated.";
const live = (id: unknown, ok = true) => ({ ok, json: async () => ({ id }) }) as unknown as Response;
// Fake timers drive the checks; these let the fetch promises and React settle.
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

let visibility: DocumentVisibilityState;
const show = async (state: DocumentVisibilityState) => {
  visibility = state;
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });
};
const focus = () => act(async () => {
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(0);
});

/** The shell's wiring in small: the line shows once the hook says so. */
function Probe() {
  return useUpdateReady() ? <UpdateNotice /> : null;
}

let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
/** What the server answers, check after check; the last answer repeats. */
function serverAnswers(...answers: Array<Response | Error>) {
  let asked = 0;
  fetchMock.mockImplementation(async () => {
    const answer = answers[Math.min(asked++, answers.length - 1)];
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_MOTION_BUILD", "dpl_1");
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "visibilityState");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Update notice", () => {
  it("says nothing while the live version is the one this window loaded", async () => {
    serverAnswers(live("dpl_1"));
    render(<Probe />);
    await settle();
    await wait(30 * MINUTE);

    expect(fetchMock).toHaveBeenCalledWith("/api/version", { cache: "no-store" });
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("offers to reload once another version is live", async () => {
    serverAnswers(live("dpl_1"), live("dpl_2"));
    render(<Probe />);
    await settle();
    expect(screen.queryByText(NOTICE)).toBeNull();

    await wait(10 * MINUTE);

    expect(screen.getByRole("status").textContent).toContain(NOTICE);
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it("asks as soon as the window comes back, without waiting for the next ten minutes", async () => {
    serverAnswers(live("dpl_1"), live("dpl_2"));
    render(<Probe />);
    await settle();
    await show("hidden");
    await wait(2 * MINUTE);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await show("visible");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it("asks at most once a minute, however often the window is clicked back into", async () => {
    serverAnswers(live("dpl_1"));
    render(<Probe />);
    await settle();
    await wait(20_000);
    await focus();
    await focus();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await wait(45_000);
    await focus();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("leaves a window in the background alone", async () => {
    serverAnswers(live("dpl_1"), live("dpl_2"));
    render(<Probe />);
    await settle();
    await show("hidden");

    await wait(60 * MINUTE);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("offers to reload at once in a window that opened on an older copy", async () => {
    // A phone with no signal opens the page it saved last time; the answer comes once it is back online.
    serverAnswers(live("dpl_2"));
    render(<Probe />);

    await settle();

    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks again after a check that failed", async () => {
    serverAnswers(new Error("offline"), live("dpl_2"));
    render(<Probe />);
    await settle();
    expect(screen.queryByText(NOTICE)).toBeNull();

    await wait(10 * MINUTE);

    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it("asks nothing where builds carry no stamp, as on a laptop", async () => {
    vi.stubEnv("NEXT_PUBLIC_MOTION_BUILD", "");
    serverAnswers(live("dpl_2"));
    render(<Probe />);
    await settle();

    await wait(30 * MINUTE);
    await focus();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("makes nothing of an answer that names no version", async () => {
    serverAnswers(live("dpl_1"), live(null), live("dpl_2", false), live(undefined), new Error("offline"));
    render(<Probe />);
    await settle();

    await wait(60 * MINUTE);

    expect(fetchMock.mock.calls.length).toBeGreaterThan(4);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("stops asking once the line is up", async () => {
    serverAnswers(live("dpl_1"), live("dpl_2"));
    render(<Probe />);
    await settle();
    await wait(10 * MINUTE);
    expect(screen.getByText(NOTICE)).toBeTruthy();

    await wait(60 * MINUTE);
    await focus();
    await show("visible");

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops asking when the app closes", async () => {
    serverAnswers(live("dpl_1"));
    const { unmount } = render(<Probe />);
    await settle();
    unmount();

    await wait(30 * MINUTE);
    await focus();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("loads the page again on Reload", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    render(<UpdateNotice />);

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

    expect(reload).toHaveBeenCalledTimes(1);
  });
});
