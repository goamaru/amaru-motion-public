/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ThemeProvider } from "@/components/theme-provider";
import { TopBar } from "../top-bar";
import { WorkspaceNav } from "../workspace-nav";

vi.mock("next-auth/react", () => ({ useSession: () => ({ data: null }) }));
afterEach(() => { cleanup(); localStorage.clear(); });

describe("Career Hub style navigation", () => {
  it("keeps every workspace one menu away and announces the current one", async () => {
    const onTabChange = vi.fn();
    render(<WorkspaceNav activeTab="email" onTabChange={onTabChange} />);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Workspace: Email" }));
    expect(await screen.findAllByRole("menuitem")).toHaveLength(9);
    expect(screen.getByRole("menuitem", { name: "Email" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("menuitem", { name: "Calendar" }));
    expect(onTabChange).toHaveBeenCalledWith("command");
  });

  it("persists theme choices and keeps the home/account actions operable", () => {
    const onTabChange = vi.fn();
    render(<ThemeProvider><TopBar activeTab="email" onTabChange={onTabChange} /></ThemeProvider>);
    expect(document.documentElement.classList.contains("light")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("amaru-motion-theme")).toBe("dark");
    fireEvent.click(screen.getByRole("button", { name: "Open account settings" }));
    expect(onTabChange).toHaveBeenLastCalledWith("settings");
    fireEvent.click(screen.getByRole("button", { name: "Amaru Motion home" }));
    expect(onTabChange).toHaveBeenLastCalledWith("briefing");
  });
});

describe("CRM count in the workspace menu", () => {
  const counts = { your_move: 4, follow_up: 3, coming_up: 9, needs_review: 2, not_contacted: 5 };
  const pending = () => new Promise<Response>(() => {});
  const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "Workspace: Email" }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("builds nothing in the background", () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(pending);
    vi.stubGlobal("fetch", fetchMock);
    render(<WorkspaceNav activeTab="email" onTabChange={vi.fn()} />);
    act(() => {
      vi.advanceTimersByTime(3 * 60_000);
      window.dispatchEvent(new Event("motion:crm-changed"));
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for the count, and only the count, when the menu opens", async () => {
    const fetchMock = vi.fn<(url: RequestInfo | URL) => Promise<Response>>(async () =>
      new Response(JSON.stringify({ counts }), { headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    render(<WorkspaceNav activeTab="email" onTabChange={vi.fn()} />);
    expect(fetchMock).not.toHaveBeenCalled();
    openMenu();
    const crm = await screen.findByRole("menuitem", { name: /CRM/ });
    expect(await within(crm).findByText("7")).toBeTruthy();
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(["/api/crm/today?view=counts"]);
  });

  it("shows the counts the Today screen just loaded without waiting", async () => {
    vi.stubGlobal("fetch", vi.fn(pending));
    render(<WorkspaceNav activeTab="email" onTabChange={vi.fn()} />);
    act(() => {
      window.dispatchEvent(new CustomEvent("motion:crm-counts", { detail: { ...counts, your_move: 2, follow_up: 1 } }));
    });
    openMenu();
    const crm = await screen.findByRole("menuitem", { name: /CRM/ });
    expect(within(crm).getByText("3")).toBeTruthy();
  });
});
