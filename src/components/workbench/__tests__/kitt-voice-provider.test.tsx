/** @vitest-environment jsdom */
import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KittVoiceProvider, useKittVoice } from "../kitt-voice-provider";
import { KittVoiceControls } from "../kitt-voice-controls";

let voice: ReturnType<typeof useKittVoice>;
function Probe() { const current = useKittVoice(); useEffect(() => { voice = current; }, [current]); return <KittVoiceControls />; }
let audio: FakeAudio;
class FakeAudio {
  src = "";
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onplaying: (() => void) | null = null;
  pause = vi.fn();
  removeAttribute = vi.fn();
  play = vi.fn(async () => { this.onplaying?.(); });
  // eslint-disable-next-line @typescript-eslint/no-this-alias -- Observe the audio instance constructed by the provider.
  constructor() { audio = this; }
}
const fixture = {
  greeting: "Good morning", tasks: { items: [], total: 0 }, emails: { unread: 0 },
  holds: { pending: 0 }, calendar: { events: [] },
};
let fetcher: ReturnType<typeof vi.fn>;
const speechResponse = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "audio/wav" } });
const posts = () => fetcher.mock.calls.filter(([, options]) => options?.method === "POST");

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("Audio", FakeAudio);
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:test") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === "POST") return speechResponse();
    // No briefing for ordinary playback tests, so automatic coaching stays quiet.
    if (url === "/api/briefing") return new Response("{}", { status: 503 });
    return Response.json({ available: true });
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });
async function mount() {
  render(<KittVoiceProvider><Probe /></KittVoiceProvider>);
  await waitFor(() => expect(voice.available).toBe(true));
}

describe("shared KITT playback", () => {
  it("does not claim voice is tested from a health response alone", async () => {
    await mount();
    expect(screen.getByText("KITT · Voice not tested")).toBeTruthy();
    expect(audio.play).not.toHaveBeenCalled();
  });

  it("serializes replies and records actual playback", async () => {
    await mount();
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => { first = voice.speak("One"); second = voice.speak("Two"); });
    await waitFor(() => expect(voice.state).toBe("speaking"));
    expect(posts()).toHaveLength(1);
    expect(voice.lastPlayedAt).not.toBeNull();
    await act(async () => { audio.onended?.(); await first; });
    await waitFor(() => expect(posts()).toHaveLength(2));
    await act(async () => { audio.onended?.(); expect(await second).toBe(true); });
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it("shows blocked autoplay and replays the prepared clip directly on a click", async () => {
    await mount();
    audio.play.mockRejectedValueOnce(new DOMException("Blocked", "NotAllowedError"));
    let pending!: Promise<boolean>;
    act(() => { pending = voice.speak("A reply"); });
    await waitFor(() => expect(voice.state).toBe("blocked"));
    expect(voice.lastPlayedAt).toBeNull();
    fireEvent.click(screen.getByText("KITT · Audio blocked"));
    fireEvent.click(screen.getByRole("button", { name: "Play voice" }));
    await waitFor(() => expect(voice.state).toBe("speaking"));
    expect(posts()).toHaveLength(1);
    await act(async () => { audio.onended?.(); expect(await pending).toBe(true); });
  });

  it("aborts in-flight synthesis and queued speech when muted", async () => {
    await mount();
    let release!: (value: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => { first = voice.speak("One"); second = voice.speak("Two"); });
    await waitFor(() => expect(posts()).toHaveLength(1));
    act(() => voice.setEnabled(false));
    expect((posts()[0][1].signal as AbortSignal).aborted).toBe(true);
    await act(async () => { release(speechResponse()); expect(await first).toBe(false); expect(await second).toBe(false); });
    expect(posts()).toHaveLength(1);
    expect(audio.play).not.toHaveBeenCalled();
    expect(localStorage.getItem("amaru-motion-kitt-voice-enabled")).toBe("false");
  });

  it("stops playing audio and cancels queued speech on pause", async () => {
    await mount();
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => { first = voice.speak("One"); second = voice.speak("Two"); });
    await waitFor(() => expect(voice.state).toBe("speaking"));
    await act(async () => { voice.setPaused(true); expect(await first).toBe(false); expect(await second).toBe(false); });
    expect(audio.pause).toHaveBeenCalled();
    expect(posts()).toHaveLength(1);
    expect(screen.getByText("KITT · Paused")).toBeTruthy();
  });

  it("shows generation failures instead of silently returning to Voice on", async () => {
    await mount();
    fetcher.mockResolvedValueOnce(new Response("{}", { status: 502 }));
    await act(async () => { expect(await voice.speak("A reply")).toBe(false); });
    expect(voice.error).toContain("502");
    expect(screen.getByText("KITT · Voice failed")).toBeTruthy();
    expect(audio.play).not.toHaveBeenCalled();
    act(() => voice.testVoice());
    await waitFor(() => expect(voice.state).toBe("speaking"));
    expect(voice.error).toBeNull();
  });

  it("does not replay suppressed announcements, then retries after unmuting", async () => {
    localStorage.setItem("amaru-motion-kitt-voice-enabled", "false");
    const now = Date.now();
    const briefing = { ...fixture, calendar: { events: [{ id: "meeting", title: "Team check-in", time: "12:00 PM", startIso: new Date(now + 5 * 60_000).toISOString(), endIso: new Date(now + 35 * 60_000).toISOString() }] } };
    fetcher.mockImplementation(async (url: string, options?: RequestInit) => options?.method === "POST" ? speechResponse() : Response.json(url === "/api/briefing" ? briefing : { available: true }));
    await mount();
    expect(posts()).toHaveLength(0);
    act(() => voice.setEnabled(true));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][1].body).text).toContain("Team check-in, starts in 5 minutes");
    act(() => audio.onended?.());
  });
});
