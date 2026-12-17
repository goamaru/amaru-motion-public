/** @vitest-environment jsdom */

import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { HomeViewProps } from "@/components/home/home-view";

// What the shell hands Home, KITT and the bottom bar. The mocks below keep each render's props, so a test can press
// Home's callbacks and read what the other two were given.
type ChatScreenProps = { pendingMessage?: string | null; onPendingConsumed?: () => void };
const home = vi.hoisted(() => vi.fn<(props: HomeViewProps) => void>());
const chat = vi.hoisted(() => vi.fn<(props: ChatScreenProps) => void>());
const bottomBar = vi.hoisted(() => vi.fn<(props: { hideNextMeeting?: boolean }) => void>());

vi.mock("../top-bar", () => ({
  TopBar: ({ onTabChange }: { onTabChange: (tab: string) => void }) => (
    <div data-testid="top-bar">
      <button type="button" onClick={() => onTabChange("briefing")}>Home</button>
      <button type="button" onClick={() => onTabChange("command")}>Command</button>
      <button type="button" onClick={() => onTabChange("email")}>Email</button>
      {["projects", "onboarding", "settings", "chat"].map(tab => <button key={tab} onClick={() => onTabChange(tab)}>{tab}</button>)}
    </div>
  ),
}));
vi.mock("../left-sidebar", () => ({
  LeftSidebar: () => <aside data-testid="left-sidebar" />,
}));
vi.mock("../right-panel", () => ({
  RightPanel: ({ onToggle }: { onToggle?: () => void }) => (
    <aside data-testid="right-panel">
      <button type="button" onClick={onToggle}>Hide tasks</button>
    </aside>
  ),
}));
vi.mock("../bottom-bar", () => ({
  BottomBar: (props: { hideNextMeeting?: boolean }) => { bottomBar(props); return <footer />; },
}));
vi.mock("../command-view", () => ({
  CommandView: ({ onToggleRail }: { onToggleRail: () => void }) => (
    <button type="button" onClick={onToggleRail}>Show tasks</button>
  ),
}));
vi.mock("../holds-panel", () => ({ HoldsPanel: () => <div /> }));
function RetainedField({ name }: { name: string }) {
  const [value, setValue] = useState("");
  return <input aria-label={`${name} draft`} value={value} onChange={event => setValue(event.target.value)} />;
}
vi.mock("../onboarding-panel", () => ({ OnboardingPanel: () => <RetainedField name="onboarding" /> }));
vi.mock("../settings-panel", () => ({ SettingsPanel: () => <RetainedField name="settings" /> }));
vi.mock("../projects-panel", () => ({ ProjectsPanel: () => <RetainedField name="projects" /> }));
vi.mock("../chat-screen", () => ({
  ChatScreen: (props: ChatScreenProps) => { chat(props); return <RetainedField name="chat" />; },
}));
vi.mock("@/components/crm/CrmApp", () => ({ CrmApp: () => <div data-testid="crm-app" /> }));
vi.mock("@/components/email-inbox", () => ({
  EmailInbox: ({ compact }: { compact?: boolean }) => {
    const [draft, setDraft] = useState("");
    return <div data-testid="email-inbox" data-compact={String(compact)}><input aria-label="Reply draft" value={draft} onChange={(event) => setDraft(event.target.value)} /></div>;
  },
}));
vi.mock("@/components/home/home-view", () => ({
  HomeView: (props: HomeViewProps) => {
    home(props);
    return (
      <div>
        <button type="button" onClick={props.onOpenTasks}>Open briefing task</button>
        <button type="button" onClick={props.onOpenCalendar}>Open calendar</button>
        <button type="button" onClick={props.onOpenHolds}>Open holds</button>
        <button type="button" onClick={props.onOpenCrm}>Open CRM</button>
        <button type="button" onClick={props.onOpenKitt}>Open KITT</button>
      </div>
    );
  },
}));
vi.mock("@/components/motion/view-transition", () => ({
  ViewTransition: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import { WorkbenchShell } from "../workbench-shell";

function installViewport(width: number) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => {
      const max = query.match(/max-width:\s*(\d+)px/);
      const min = query.match(/min-width:\s*(\d+)px/);
      const matches =
        (!max || width <= Number(max[1])) &&
        (!min || width >= Number(min[1]));

      return {
        matches,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      };
    },
  });
}

function stubBackgroundRequests() {
  vi.stubGlobal("Audio", class { pause() {} removeAttribute() {} });
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    json: async () => ({}),
  })));
}

beforeEach(() => {
  window.history.replaceState(null, "");
  home.mockClear();
  chat.mockClear();
  bottomBar.mockClear();
});

describe("WorkbenchShell browser Back", () => {
  const historyTab = () => window.history.state?.__motionNavigation?.scopes?.workspace;

  it("returns from KITT to the retained email draft, then Home", async () => {
    installViewport(500);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);
    fireEvent.click(topBar("Email"));
    await waitFor(() => expect(historyTab()).toBe("email"));
    fireEvent.change(screen.getByRole("textbox", { name: "Reply draft" }), { target: { value: "Keep this reply" } });
    fireEvent.click(topBar("chat"));
    await waitFor(() => expect(historyTab()).toBe("chat"));

    act(() => window.history.back());
    await waitFor(() => expect(wb(container).contains("email-kitt-hidden")).toBe(true));
    expect((screen.getByRole("textbox", { name: "Reply draft" }) as HTMLInputElement).value).toBe("Keep this reply");
    act(() => window.history.back());
    await waitFor(() => expect(wb(container).contains("briefing-standalone")).toBe(true));
  });

  it.each(["Open briefing task", "Open calendar", "Open holds", "Open CRM"])("records Home's %s shortcut", async (button) => {
    installViewport(500);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(historyTab()).not.toBe("briefing"));
    act(() => window.history.back());
    await waitFor(() => expect(wb(container).contains("briefing-standalone")).toBe(true));
  });

  it("records CRM email navigation and restores the selected workspace on remount", async () => {
    installViewport(500);
    stubBackgroundRequests();
    const mounted = render(<WorkbenchShell />);
    act(() => window.dispatchEvent(new CustomEvent("motion:crm-email", {
      detail: { requestId: "request-1", threadId: "thread-1", messageId: "message-1" },
    })));
    await waitFor(() => expect(historyTab()).toBe("email"));
    mounted.unmount();
    const reopened = render(<WorkbenchShell />);
    await waitFor(() => expect(wb(reopened.container).contains("email-kitt-hidden")).toBe(true));
    expect(screen.getByTestId("email-inbox")).toBeTruthy();
    act(() => window.history.back());
    await waitFor(() => expect(wb(reopened.container).contains("briefing-standalone")).toBe(true));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Home's KITT box, as the shell sees it: Home calls the onAskKitt it was given. */
const askKittFromHome = (text: string) => act(() => { home.mock.lastCall![0].onAskKitt(text); });
/** KITT taking the text, as the chat hook reports once it has sent it or put it in the composer. */
const kittTakesIt = () => act(() => { chat.mock.lastCall![0].onPendingConsumed!(); });
const expectPendingMessage = (pendingMessage: string | null) =>
  expect(chat).toHaveBeenLastCalledWith(expect.objectContaining({ pendingMessage }));
/** The top bar's own button: on a phone the bottom bar has a Home and an Email too. */
const topBar = (name: string) => within(screen.getByTestId("top-bar")).getByRole("button", { name });
/** The shell's .wb element: its classes say which screen is showing. */
const wb = (container: HTMLElement) => container.querySelector(".wb")!.classList;

describe("WorkbenchShell responsive layout", () => {
  it("keeps KITT health and reminder polling mounted on narrow screens across workspaces", () => {
    installViewport(500);
    stubBackgroundRequests();
    render(<WorkbenchShell />);
    const initialCalls = vi.mocked(fetch).mock.calls.length;
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toContain("/api/kitt/speak");
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toContain("/api/briefing");
    fireEvent.click(topBar("Email"));
    fireEvent.click(screen.getByRole("button", { name: "Command" }));
    expect(screen.queryByTestId("left-sidebar")).toBeNull();
    expect(vi.mocked(fetch).mock.calls.length).toBe(initialCalls);
  });

  it.each(["projects", "onboarding", "settings", "chat"])("retains unfinished %s work when visiting another workspace", (name) => {
    installViewport(1280);
    stubBackgroundRequests();
    render(<WorkbenchShell />);
    fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.change(screen.getByRole("textbox", { name: `${name} draft` }), { target: { value: "Unfinished work" } });
    fireEvent.click(topBar("Email"));
    expect(screen.queryByRole("textbox", { name: `${name} draft` })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name }));
    expect((screen.getByRole("textbox", { name: `${name} draft` }) as HTMLInputElement).value).toBe("Unfinished work");
  });
  it("preserves an email draft while visiting Command", async () => {
    installViewport(1280);
    stubBackgroundRequests();
    render(<WorkbenchShell />);
    fireEvent.click(topBar("Email"));
    fireEvent.change(screen.getByRole("textbox", { name: "Reply draft" }), { target: { value: "Keep these edits" } });
    fireEvent.click(screen.getByRole("button", { name: "Command" }));
    expect(screen.queryByRole("textbox", { name: "Reply draft" })).toBeNull();
    fireEvent.click(topBar("Email"));
    expect((screen.getByRole("textbox", { name: "Reply draft" }) as HTMLInputElement).value).toBe("Keep these edits");
  });
  it("opens a Briefing priority directly into the compact task workspace", async () => {
    installViewport(500);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);

    fireEvent.click(screen.getByRole("button", { name: "Open briefing task" }));

    await waitFor(() => {
      expect(container.querySelector(".wb")?.classList.contains("wb-rail-full")).toBe(true);
    });
    expect(screen.getByTestId("right-panel")).toBeTruthy();
  });

  // Home's All tasks leaves the task rail open for Command to remember. Home's calendar links are for the schedule, so they
  // close it.
  it("opens the schedule from Home's calendar links, even after All tasks was opened from Home", async () => {
    installViewport(500);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);
    fireEvent.click(screen.getByRole("button", { name: "Open briefing task" }));
    await waitFor(() => expect(wb(container).contains("wb-rail-full")).toBe(true));

    fireEvent.click(topBar("Home"));
    fireEvent.click(screen.getByRole("button", { name: "Open calendar" }));

    expect(wb(container).contains("wb-compact-main")).toBe(true);
    expect(wb(container).contains("wb-rail-full")).toBe(false);
    expect(screen.queryByTestId("right-panel")).toBeNull();

    // And the rail is still one tap away, from the schedule.
    fireEvent.click(screen.getByRole("button", { name: "Show tasks" }));
    await waitFor(() => expect(wb(container).contains("wb-rail-full")).toBe(true));
    expect(screen.getByTestId("right-panel")).toBeTruthy();
  });

  it("trades the footer for a bottom bar on a phone, and gives Email the whole screen", () => {
    installViewport(390);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);
    const bar = screen.getByRole("navigation", { name: "Motion" });
    expect(within(bar).getAllByRole("button").map((button) => button.textContent)).toEqual(["Home", "Email", "CRM", "KITT"]);
    expect(container.querySelector("footer")).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Email" }));
    expect(container.querySelector(".motion-app")?.classList.contains("phone-email")).toBe(true);
    expect(within(bar).getByRole("button", { name: "Email" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(within(bar).getByRole("button", { name: "Home" }));
    expect(container.querySelector(".motion-app")?.classList.contains("phone-email")).toBe(false);
  });

  it("keeps the footer and no bottom bar on a tablet or desktop", () => {
    installViewport(800);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);
    expect(screen.queryByRole("navigation", { name: "Motion" })).toBeNull();
    expect(container.querySelector("footer")).toBeTruthy();
  });

  it("gives compact Email a list-to-detail flow instead of two crushed panes", () => {
    installViewport(500);
    stubBackgroundRequests();
    render(<WorkbenchShell />);

    fireEvent.click(topBar("Email"));

    expect(screen.getByTestId("email-inbox").dataset.compact).toBe("true");
  });

  it("gives compact Command to the schedule, then the summoned task rail", async () => {
    installViewport(500);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);

    fireEvent.click(screen.getByRole("button", { name: "Command" }));

    const shell = container.querySelector(".wb");
    expect(shell?.classList.contains("wb-compact-main")).toBe(true);
    expect(screen.queryByTestId("left-sidebar")).toBeNull();
    expect(screen.queryByTestId("right-panel")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show tasks" }));

    await waitFor(() => {
      expect(shell?.classList.contains("wb-rail-full")).toBe(true);
    });
    expect(shell?.classList.contains("wb-compact-main")).toBe(false);
    expect(screen.queryByTestId("left-sidebar")).toBeNull();
    expect(screen.getByTestId("right-panel")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Hide tasks" }));
    await waitFor(() => {
      expect(shell?.classList.contains("wb-compact-main")).toBe(true);
    });
  });

  it("keeps the KITT sidebar beside Command on a wide viewport", () => {
    installViewport(1800);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);

    fireEvent.click(screen.getByRole("button", { name: "Command" }));

    const shell = container.querySelector(".wb");
    expect(shell?.classList.contains("wb-compact-main")).toBe(false);
    expect(screen.getByTestId("left-sidebar")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show tasks" }));
    expect(shell?.classList.contains("wb-rail-full")).toBe(false);
    expect(screen.getByTestId("left-sidebar")).toBeTruthy();
    expect(screen.getByTestId("right-panel")).toBeTruthy();
  });

  it("keeps Email in its two-pane layout on a wide viewport", () => {
    installViewport(1280);
    stubBackgroundRequests();
    render(<WorkbenchShell />);

    fireEvent.click(topBar("Email"));

    expect(screen.getByTestId("email-inbox").dataset.compact).toBe("false");
  });
});

describe("WorkbenchShell Home", () => {
  it("sends Home's KITT text to the KITT tab", () => {
    installViewport(1280);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);

    askKittFromHome("Follow up with Dana");

    expectPendingMessage("Follow up with Dana");
    expect(wb(container).contains("chat-standalone")).toBe(true);
    expect(screen.getByRole("textbox", { name: "chat draft" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open briefing task" })).toBeNull();
  });

  it("hands the text to a KITT tab that is already open, and keeps what was typed in it", () => {
    installViewport(1280);
    stubBackgroundRequests();
    render(<WorkbenchShell />);
    fireEvent.click(screen.getByRole("button", { name: "chat" }));
    fireEvent.change(screen.getByRole("textbox", { name: "chat draft" }), { target: { value: "Half a thought" } });
    fireEvent.click(topBar("Home"));
    expect(screen.queryByRole("textbox", { name: "chat draft" })).toBeNull();

    askKittFromHome("Follow up with Dana");

    expectPendingMessage("Follow up with Dana");
    // The same conversation KITT already had open, not a fresh one: its composer still holds the draft.
    expect((screen.getByRole("textbox", { name: "chat draft" }) as HTMLInputElement).value).toBe("Half a thought");
  });

  it("adds a second Ask KITT below one KITT hasn't taken yet, instead of replacing it", () => {
    installViewport(1280);
    stubBackgroundRequests();
    render(<WorkbenchShell />);

    askKittFromHome("Follow up with Dana");
    fireEvent.click(topBar("Home"));
    askKittFromHome("Call Priya");

    expectPendingMessage("Follow up with Dana\n\nCall Priya");
  });

  it("clears the hand-over once KITT has taken it, so the same words can be asked again", () => {
    installViewport(1280);
    stubBackgroundRequests();
    render(<WorkbenchShell />);

    askKittFromHome("Follow up with Dana");
    kittTakesIt();
    expectPendingMessage(null);

    fireEvent.click(topBar("Home"));
    askKittFromHome("Follow up with Dana");

    expectPendingMessage("Follow up with Dana");
  });

  it("opens the KITT tab from Open KITT without handing it any text", () => {
    installViewport(1280);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);

    fireEvent.click(screen.getByRole("button", { name: "Open KITT" }));

    expect(wb(container).contains("chat-standalone")).toBe(true);
    expectPendingMessage(null);
  });

  it.each([
    ["Open calendar", "calendar-workspace"],
    ["Open holds", "holds-standalone"],
    ["Open CRM", "crm-standalone"],
  ])("%s takes you to its screen", (button, screenClass) => {
    installViewport(1280);
    stubBackgroundRequests();
    const { container } = render(<WorkbenchShell />);

    fireEvent.click(screen.getByRole("button", { name: button }));

    expect(wb(container).contains(screenClass)).toBe(true);
    expect(wb(container).contains("briefing-standalone")).toBe(false);
  });

  it("hides the bottom bar's meeting on Home only", () => {
    installViewport(1280);
    stubBackgroundRequests();
    render(<WorkbenchShell />);
    expect(bottomBar).toHaveBeenLastCalledWith({ hideNextMeeting: true });

    for (const tab of ["Command", "Email", "projects", "onboarding", "settings", "chat"]) {
      fireEvent.click(screen.getByRole("button", { name: tab }));
      expect(bottomBar, tab).toHaveBeenLastCalledWith({ hideNextMeeting: false });
    }

    fireEvent.click(topBar("Home"));
    expect(bottomBar).toHaveBeenLastCalledWith({ hideNextMeeting: true });
  });
});

describe("WorkbenchShell update line", () => {
  const NOTICE = "Motion has been updated.";
  const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("NEXT_PUBLIC_MOTION_BUILD", "dpl_1");
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  });
  afterEach(() => {
    Reflect.deleteProperty(document, "visibilityState");
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  /** Every other request gets the shell's usual empty answer; /api/version names these, the last one repeating. */
  function stubLiveVersions(...ids: string[]) {
    let asked = 0;
    vi.stubGlobal("Audio", class { pause() {} removeAttribute() {} });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const body = url === "/api/version" ? { id: ids[Math.min(asked++, ids.length - 1)] } : {};
      return { ok: true, json: async () => body };
    }));
  }

  it("offers to reload, in a row of its own under the top bar, once a newer version is live", async () => {
    installViewport(1280);
    stubLiveVersions("dpl_1", "dpl_2");
    const { container } = render(<WorkbenchShell />);
    await settle();
    const app = container.querySelector(".motion-app")!;
    expect(app.classList.contains("has-update")).toBe(false);
    expect(screen.queryByText(NOTICE)).toBeNull();

    await settle(10 * 60_000);

    const line = screen.getByRole("status");
    expect(line.textContent).toContain(NOTICE);
    expect(within(line).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(line.parentElement).toBe(app);
    expect(line.previousElementSibling).toBe(screen.getByTestId("top-bar"));
    expect(app.classList.contains("has-update")).toBe(true);
  });

  it("keeps the row away while the version this window loaded is still the live one", async () => {
    installViewport(500);
    stubLiveVersions("dpl_1");
    const { container } = render(<WorkbenchShell />);
    await settle();

    await settle(30 * 60_000);

    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/version").length).toBeGreaterThan(1);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(container.querySelector(".motion-app")!.classList.contains("has-update")).toBe(false);
  });
});
