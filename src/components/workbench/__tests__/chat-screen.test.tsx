/** @vitest-environment jsdom */
import { Activity } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  messages: [{ id: "first", role: "assistant" as const, content: "Earlier message" }],
  input: "First thought\nSecond thought", setInput: vi.fn(), streaming: false,
  sessions: [{id:"s1",title:"Earlier",created_at:"2026-10-07T00:00:00Z"}], sessionId:"s1", newSession:vi.fn(), selectSession:vi.fn(), hasMoreSessions:false, switchingSession:false, loadMoreSessions:vi.fn(),
  error: null, loadingHistory: false, historyError: null, reloadHistory: vi.fn(), sendMessage: vi.fn(),
}));
const useKittChat = vi.hoisted(() => vi.fn());
vi.mock("@/lib/use-kitt-chat", () => ({ useKittChat }));
vi.mock("../kitt-voice-provider", () => ({
  useKittVoice: () => ({ enabled: true, paused: false, available: false, state: "idle", setEnabled: vi.fn(), speak: vi.fn() }),
  voiceStatus: () => "Voice unavailable",
}));
vi.mock("../kitt-orb", () => ({ KittOrb: () => <span /> }));
import { ChatScreen } from "../chat-screen";
const scrollTo = vi.fn();
beforeEach(() => {
  state.messages = [{ id: "first", role: "assistant", content: "Earlier message" }];
  useKittChat.mockReset();
  useKittChat.mockImplementation(() => state);
  state.sendMessage.mockClear();
  scrollTo.mockClear();
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollTo });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ available: false })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("KITT composer", () => {
  it("offers a fresh session and previous-session selection", () => {
    render(<ChatScreen/>);
    fireEvent.click(screen.getByRole("button",{name:"New session"}));
    expect(state.newSession).toHaveBeenCalled();
    expect(screen.getByRole("combobox",{name:"KITT session"})).toBeTruthy();
  });
  it("supports multiline and composition input without prematurely sending", () => {
    render(<ChatScreen />);
    const composer = screen.getByRole("textbox", { name: "Message KITT" });
    expect(composer.tagName).toBe("TEXTAREA");
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(composer, { key: "Enter", isComposing: true });
    fireEvent.keyDown(composer, { key: "Enter", keyCode: 229 });
    expect(state.sendMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(state.sendMessage).toHaveBeenCalledWith("First thought\nSecond thought");
  });

  it("sends an email handed over from Email only with his message, and lets him drop it", async () => {
    const handoff = { id: "h1", label: "Workshop dates · Dana", text: "> **About this email**\n> Subject: Workshop dates" };
    state.sendMessage.mockResolvedValueOnce(true);
    const { rerender } = render(<ChatScreen handoff={handoff} />);
    expect(screen.getByRole("group", { name: "Shared with KITT when you send" }).textContent).toContain("Workshop dates · Dana");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message KITT" }), { key: "Enter" });
    expect(state.sendMessage).toHaveBeenLastCalledWith("First thought\nSecond thought", handoff.text);
    await vi.waitFor(() => expect(screen.queryByRole("group", { name: "Shared with KITT when you send" })).toBeNull());

    rerender(<ChatScreen handoff={{ ...handoff, id: "h2" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Don't share Workshop dates · Dana with KITT" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message KITT" }), { key: "Enter" });
    expect(state.sendMessage).toHaveBeenLastCalledWith("First thought\nSecond thought");
  });

  it("on a phone, puts the cursor in the box for a new hand-off only, not each time KITT comes back", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: /max-width:\s*600px/.test(query), media: query, addEventListener() {}, removeEventListener() {} }));
    const handoff = { id: "h1", label: "Workshop dates · Dana", text: "> **About this email**" };
    const screenAt = (mode: "visible" | "hidden") => <Activity mode={mode}><ChatScreen handoff={handoff} /></Activity>;
    const { rerender } = render(screenAt("visible"));
    const box = screen.getByRole("textbox", { name: "Message KITT" });
    expect(document.activeElement).toBe(box);
    box.blur();
    rerender(screenAt("hidden"));
    rerender(screenAt("visible"));
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Message KITT" }));
  });

  it("hands Home's text to the conversation", () => {
    const done = vi.fn();
    render(<ChatScreen pendingMessage="Follow up with Dana" onPendingConsumed={done} />);
    expect(useKittChat).toHaveBeenCalledWith(expect.objectContaining({ pendingMessage: "Follow up with Dana", onMessageConsumed: done }));
  });

  it("lets a reader stay on earlier messages while a reply arrives", () => {
    const { container, rerender } = render(<ChatScreen />);
    const scroll = container.querySelector(".chat-scroll") as HTMLElement;
    Object.defineProperties(scroll, { scrollHeight: { value: 2000 }, clientHeight: { value: 300 }, scrollTop: { value: 200, writable: true } });
    fireEvent.scroll(scroll);
    scrollTo.mockClear();
    state.messages = [...state.messages, { id: "next", role: "assistant", content: "An arriving reply" }];
    rerender(<ChatScreen />);
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Latest message" }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 2000 });
  });
});
