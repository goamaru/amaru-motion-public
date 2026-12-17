/** @vitest-environment jsdom */
import { Activity, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailWritingTools } from "../email-writing-tools";
import type { DraftContext } from "@/lib/draft-prompt";
import type { DraftResponseHold } from "@/lib/ai-draft-http";

const original = '<p>thank Maya, ask for budget</p><div data-motion-hold="h1">Tuesday at 10</div><div data-motion-signature="">Arturo</div>';
const replyingTo = { id: "recent", threadId: "thread", from: "Maya <maya@example.test>", to: "arturo@example.test",
  subject: "Budget", snippet: "", date: "2026-10-07", body: "Would you send me your budget?", isRead: true, attachments: [] };
const context = async (): Promise<DraftContext> => ({ mode: "reply", recipientHeader: "maya@example.test", replyingTo, thread: [replyingTo] });
function Harness({ initial = original, loadContext = context, allowThreadDraft = true }: {
  initial?: string; loadContext?: () => Promise<DraftContext>; allowThreadDraft?: boolean;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  return <><textarea aria-label="Email" value={value} onChange={e => setValue(e.target.value)} />
    <EmailWritingTools value={value} onChange={setValue} loadContext={loadContext} allowThreadDraft={allowThreadDraft} onBusyChange={setBusy} />
    <button disabled={busy}>Send</button></>;
}
const value = () => (screen.getByRole("textbox", { name: "Email" }) as HTMLTextAreaElement).value;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("inline email writing", () => {
  it("sends the earlier conversation with the user's check-in and uses a writing-only preview", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ draft: "Hola! How are you feeling?" }));
    vi.stubGlobal("fetch", fetcher);
    const earlier = { id: "earlier", threadId: "thread", from: "Maya <maya@example.test>", to: "arturo@example.test",
      subject: "Catch up", snippet: "", date: "2026-09-14", body: "I'm unwell. Can we reschedule?", isRead: true, attachments: [] };
    const recent = { ...earlier, id: "recent", from: "Arturo <arturo@example.test>", to: earlier.from,
      date: "2026-09-15", body: "I hope you feel better. I'll check in next week." };
    const thread = [earlier, recent];
    const loadContext = vi.fn().mockResolvedValue({ mode: "reply", replyingTo: earlier, thread });
    const onChange = vi.fn();
    render(<EmailWritingTools value="<p>Hola - how are you feeling? Are you free next week?</p>"
      onChange={onChange} loadContext={loadContext} onBusyChange={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());

    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
      message: "Hola - how are you feeling? Are you free next week?",
      context: { mode: "reply", replyingTo: earlier, thread,
        instructionMode: "notes", tone: "warm-executive", schedulingMode: "manual" },
    });
  });

  it("does not generate without the conversation when loading context fails", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const onChange = vi.fn();
    render(<EmailWritingTools value={original} onChange={onChange}
      loadContext={async () => { throw new Error("Could not load conversation. Try again."); }} onBusyChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load conversation");
    expect(fetcher).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("writes from notes in place, preserves offers/signatures and supports Undo", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ draft: "Hi Maya, please send the budget." }));
    vi.stubGlobal("fetch", fetcher);
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    await screen.findByRole("button", { name: "Undo rewrite" });
    expect(value()).toContain("Hi Maya");
    expect(value()).toContain('data-motion-hold="h1"');
    expect(value()).toContain("Arturo");
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({
      message: "thank Maya, ask for budget", context: { instructionMode: "notes", schedulingMode: "manual", mode: "reply" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo rewrite" }));
    expect(value()).toBe(original);
  });
  it.each(["", "<p><br></p>", '<div data-motion-hold="h1">Tuesday at 10</div><div data-motion-signature="">Arturo</div>'])(
    "drafts an empty reply from the conversation and can restore %j", async (initial) => {
      const fetcher = vi.fn().mockResolvedValue(new Response("Hi Maya,\n\nOur budget is [your budget]."));
      vi.stubGlobal("fetch", fetcher);
      render(<Harness initial={initial} />);
      expect(screen.getByText(/AI can draft from this conversation/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
      await screen.findByRole("button", { name: "Undo rewrite" });
      expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
        message: "", context: { ...await context(), ...(initial.includes("data-motion-hold") ? { holdsInPlace: true } : {}), instructionMode: "thread", tone: "warm-executive", schedulingMode: "manual" },
      });
      expect(value()).toContain("Our budget is [your budget].");
      expect(screen.getByRole("status").textContent).toContain("Fill in any bracketed details");
      if (initial.includes("data-motion-hold")) {
        expect(value()).toContain('data-motion-hold="h1"');
        expect(value()).toContain('data-motion-signature=""');
      }
      fireEvent.click(screen.getByRole("button", { name: "Undo rewrite" }));
      expect(value()).toBe(initial);
    }
  );
  it("still asks for a purpose for a new email without notes", () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    render(<Harness initial='<div data-motion-signature="">Arturo</div>' allowThreadDraft={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    expect(screen.getByRole("status").textContent).toContain("what this email should say");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([
    { mode: "reply" as const },
    { mode: "reply" as const, replyingTo: { ...replyingTo, body: "<p>&nbsp;</p>" } },
    { mode: "reply" as const, replyingTo: { ...replyingTo, labels: ["DRAFT"] } },
    { mode: "new" as const, replyingTo },
    { mode: "forward" as const, replyingTo },
  ])("does not invent a reply without readable reply context: %j", async (draftContext) => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    render(<Harness initial="" loadContext={async () => draftContext} />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not read the email");
    expect(fetcher).not.toHaveBeenCalled();
    expect(value()).toBe("");
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false);
  });
  it("keeps the original intact on an error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "Try again later" }, { status: 503 })));
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Try again later");
    expect(value()).toBe(original);
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false);
  });
  it("blocks sending while writing and ignores a response after Stop", async () => {
    let finish!: (res: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: /Writing.*Stop/ }));
    finish(Response.json({ draft: "Late response" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false));
    expect(value()).toBe(original);
  });
  it("does not overwrite edits made while context was loading", async () => {
    let finish!: (res: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: "My new edits" } });
    finish(Response.json({ draft: "Late response" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Your edits have been kept"));
    expect(value()).toBe("My new edits");
  });
  it("disables Undo after a manual edit so it cannot discard later work", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ draft: "A draft" })));
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    await screen.findByRole("button", { name: "Undo rewrite" });
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: "My revision" } });
    expect(screen.queryByRole("button", { name: "Undo rewrite" })).toBeNull();
  });
  // The screenshot: the reply had gone, and the box still said to review it.
  it("drops its note about the draft once the draft leaves the box", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ draft: "Hi Maya, please send the budget." })));
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    await screen.findByText("Draft updated. Review it before sending.");

    // Sending empties the box.
    fireEvent.change(screen.getByRole("textbox", { name: "Email" }), { target: { value: "" } });

    expect(screen.queryByText("Draft updated. Review it before sending.")).toBeNull();
  });
  it("keeps a note that isn't about a written draft when the box is empty", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Hi Maya,\n\nOur budget is [your budget].")));
    render(<Harness initial="" />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo rewrite" }));

    expect(value()).toBe("");
    expect(screen.getByRole("status").textContent).toBe("Original text restored.");
  });
  it("cancels work when the composer is removed", async () => {
    let signal: AbortSignal | undefined;
    const onChange = vi.fn();
    vi.stubGlobal("fetch", vi.fn((_url, init) => { signal = init.signal; return new Promise(() => {}); }));
    const { unmount } = render(<EmailWritingTools value={original} onChange={onChange} loadContext={context} onBusyChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    expect(signal!.aborted).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("says it stopped when Email goes out of view mid-draft, instead of hanging on Writing…", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const onBusyChange = vi.fn();
    const tools = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <EmailWritingTools value="<p>thanks, Thursday works</p>" onChange={vi.fn()} loadContext={context} onBusyChange={onBusyChange} />
      </Activity>
    );
    const { rerender } = render(tools("visible"));
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    await screen.findByRole("button", { name: /Writing/ });
    rerender(tools("hidden"));
    rerender(tools("visible"));
    await screen.findByText("Stopped. Your original text is unchanged.");
    expect(screen.queryByRole("button", { name: /Writing/ })).toBeNull();
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it("runs a request from outside the editor once, with his guidance as the notes", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("Hi Maya, Thursday works.", { headers: { "Content-Type": "text/plain" } }));
    vi.stubGlobal("fetch", fetcher);
    const taken = vi.fn();
    const request = { id: "ask-1", notes: "Thursday works" };
    const { rerender } = render(<EmailWritingTools value="" onChange={vi.fn()} loadContext={context} allowThreadDraft onBusyChange={vi.fn()} startRequest={request} onStartRequestTaken={taken} />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toMatchObject({ message: "Thursday works", context: { instructionMode: "notes" } });
    expect(taken).toHaveBeenCalledWith("ask-1");
    rerender(<EmailWritingTools value="" onChange={vi.fn()} loadContext={context} allowThreadDraft onBusyChange={vi.fn()} startRequest={null} onStartRequestTaken={taken} />);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

/* Notes that may ask for times in their own words: the server's AI decides, and the box takes either answer. Cheryl
   asked for "a couple of options in November"; the CRM's box used to ask her for her dates instead. */
describe("notes that may ask for times", () => {
  const notes = "<p>Propose a few dates for an in-person lunch in November</p>";
  function Box({ initial = notes, onHoldCreated }: { initial?: string; onHoldCreated?: (hold: DraftResponseHold) => void }) {
    const [html, setHtml] = useState(initial);
    return <><textarea aria-label="Email" value={html} onChange={(event) => setHtml(event.target.value)} />
      <EmailWritingTools value={html} onChange={setHtml} loadContext={context} onBusyChange={() => {}} onHoldCreated={onHoldCreated} /></>;
  }
  const asked = (fetcher: ReturnType<typeof vi.fn>) => JSON.parse(String(fetcher.mock.calls[0][1].body)).context.schedulingMode;
  const write = () => fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));

  it("lets the server's AI decide, and takes the held times it sends back", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({
      draft: "Hi Maya,\n\nLunch would be lovely.\n\nTue, Nov 3 · 11:30 AM",
      emailIntro: "Hi Maya,\n\nLunch would be lovely.",
      emailOffer: "Tue, Nov 3 · 11:30 AM",
      hold: { id: "h2", proposedTimes: [{}, {}, {}] },
      meetingType: { name: "In person", durationMinutes: 60 },
    }));
    vi.stubGlobal("fetch", fetcher);
    const onHoldCreated = vi.fn();
    render(<Box onHoldCreated={onHoldCreated} />);
    write();
    await waitFor(() => expect(onHoldCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "h2", proposedCount: 3 })));
    expect(asked(fetcher)).toBe("offer");
    expect(value()).toContain('data-motion-hold="h2"');
    expect(value()).toContain("Lunch would be lovely.");
    expect(screen.getByText(/3 calendar holds created and meeting times added/)).toBeTruthy();
  });

  it("asks the server about times for any notes when the box can keep holds", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("Hi Maya, glad it helped.", { headers: { "Content-Type": "text/plain" } }));
    vi.stubGlobal("fetch", fetcher);
    render(<Box initial="<p>Thanks for the deck</p>" onHoldCreated={vi.fn()} />);
    write();
    await waitFor(() => expect(value()).toContain("glad it helped"));
    expect(asked(fetcher)).toBe("offer");
  });

  it("places the outro after the offer and counts one hold in the singular", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      draft: "x", emailIntro: "Hi Maya,", emailOffer: "Tue, Nov 3 at 11:30 AM EST", emailOutro: "Talk soon.",
      hold: { id: "h3", proposedTimes: [{}] }, meetingType: { name: "In person", durationMinutes: 60 },
    })));
    render(<Box onHoldCreated={vi.fn()} />);
    write();
    await waitFor(() => expect(value()).toContain('data-motion-hold="h3"'));
    expect(value()).toBe('<p>Hi Maya,</p><div data-motion-hold="h3"><p>Tue, Nov 3 at 11:30 AM EST</p></div><p>Talk soon.</p>');
    expect(screen.getByText("1 calendar hold created and the meeting time added. Review before sending.")).toBeTruthy();
  });

  it("with today's server (no emailOutro) gives the intro, then the offer div, then nothing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      draft: "x", emailIntro: "Hi Maya,", emailOffer: "Tue, Nov 3 at 11:30 AM EST",
      hold: { id: "h4", proposedTimes: [{}, {}] }, meetingType: { name: "In person", durationMinutes: 60 },
    })));
    render(<Box onHoldCreated={vi.fn()} />);
    write();
    await waitFor(() => expect(value()).toContain('data-motion-hold="h4"'));
    expect(value()).toBe('<p>Hi Maya,</p><div data-motion-hold="h4"><p>Tue, Nov 3 at 11:30 AM EST</p></div>');
    expect(screen.getByText("2 calendar holds created and meeting times added. Review before sending.")).toBeTruthy();
  });

  it("writes the reply, and holds nothing, when the AI reads them as not asking", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("Hi Maya, lunch in November would be lovely.", { headers: { "Content-Type": "text/plain" } }));
    vi.stubGlobal("fetch", fetcher);
    const onHoldCreated = vi.fn();
    render(<Box onHoldCreated={onHoldCreated} />);
    write();
    await waitFor(() => expect(value()).toContain("lunch in November would be lovely"));
    expect(asked(fetcher)).toBe("offer");
    expect(onHoldCreated).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["with nowhere to keep new holds", notes, undefined],
    ["when the reply already offers held times", `${notes}<div data-motion-hold="h1">Tuesday at 10</div>`, vi.fn()],
  ])("only writes %s", async (_, initial, onHoldCreated) => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ draft: "Hi Maya" }));
    vi.stubGlobal("fetch", fetcher);
    render(<Box initial={initial} onHoldCreated={onHoldCreated} />);
    write();
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    expect(asked(fetcher)).toBe("manual");
  });

  /* Arturo, Nov 19 2026: Write with AI on an empty reply to "Could you suggest some times after Thanksgiving…?"
     wrote "[your available times]". The empty box now asks the server's AI whether the email asks him for times. */
  describe("on an empty reply", () => {
    function EmptyBox({ initial = "", onHoldCreated }: { initial?: string; onHoldCreated?: (hold: DraftResponseHold) => void }) {
      const [html, setHtml] = useState(initial);
      return <><textarea aria-label="Email" value={html} onChange={(event) => setHtml(event.target.value)} />
        <EmailWritingTools value={html} onChange={setHtml} loadContext={context} allowThreadDraft onBusyChange={() => {}} onHoldCreated={onHoldCreated} /></>;
    }
    const sent = (fetcher: ReturnType<typeof vi.fn>) => JSON.parse(String(fetcher.mock.calls[0][1].body));

    it("lets the server check the email, and takes the held times it sends back", async () => {
      const fetcher = vi.fn().mockResolvedValue(Response.json({
        draft: "Hi Maya,\n\nGlad to find a time.\n\nMon, Nov 30 · 10:00 AM",
        emailIntro: "Hi Maya,\n\nGlad to find a time.",
        emailOffer: "Mon, Nov 30 · 10:00 AM",
        hold: { id: "h2", proposedTimes: [{}, {}, {}] },
        meetingType: { name: "Strategy meeting", durationMinutes: 60 },
      }));
      vi.stubGlobal("fetch", fetcher);
      const onHoldCreated = vi.fn();
      render(<EmptyBox onHoldCreated={onHoldCreated} />);
      write();

      await waitFor(() => expect(onHoldCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "h2", proposedCount: 3 })));
      expect(sent(fetcher)).toMatchObject({ message: "", context: { instructionMode: "thread", schedulingMode: "offer" } });
      expect(value()).toContain('data-motion-hold="h2"');
      expect(value()).toContain("Glad to find a time.");
      expect(screen.getByText(/3 calendar holds created and meeting times added/)).toBeTruthy();
    });

    it.each([
      ["with nowhere to keep new holds", "", undefined],
      ["when the reply already offers held times", '<div data-motion-hold="h1">Tuesday at 10</div>', vi.fn()],
    ])("only writes %s", async (_, initial, onHoldCreated) => {
      const fetcher = vi.fn().mockResolvedValue(new Response("Hi Maya,"));
      vi.stubGlobal("fetch", fetcher);
      render(<EmptyBox initial={initial} onHoldCreated={onHoldCreated} />);
      write();
      await waitFor(() => expect(fetcher).toHaveBeenCalled());
      expect(sent(fetcher).context).toMatchObject({ instructionMode: "thread", schedulingMode: "manual" });
    });
  });

  it("sends 'put holds' as an outright request, not one for the AI to judge", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ draft: "Hi Maya" }));
    vi.stubGlobal("fetch", fetcher);
    render(<Box initial="<p>Offer lunch dates in November and put holds</p>" onHoldCreated={vi.fn()} />);
    write();
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    expect(asked(fetcher)).toBe("requested");
  });
});
