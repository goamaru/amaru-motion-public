/** @vitest-environment jsdom */

import { Activity, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FullMessage } from "@/lib/google-gmail";
import {
  useReplyCardAi,
  type ReplyCardAiOptions,
} from "@/lib/use-reply-card-ai";

const DANA: FullMessage = {
  id: "m1",
  threadId: "t1",
  from: "Dana Whitfield <dana@example.org>",
  to: "arturo@goamaru.com",
  subject: "Proposal",
  snippet: "Can you revise the budget?",
  date: "2026-09-15T14:00:00.000Z",
  isRead: true,
  body: "<div>Can you revise the budget?</div>",
  attachments: [],
};

const SAM: FullMessage = {
  ...DANA,
  id: "m2",
  threadId: "t2",
  from: "Sam Ortiz <sam@example.org>",
};

const encoder = new TextEncoder();

function streamed(chunks: string[], headers: Record<string, string> = {}): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/plain; charset=utf-8", ...headers } }
  );
}

function heldDraft(): Response {
  return Response.json({
    draft: "Hi Dana,\n\nI'm holding three times.",
    hold: {
      id: "hold-1",
      status: "pending",
      proposedTimes: [{}, {}, {}],
      expiresAt: "2026-09-25T16:00:00.000Z",
    },
    meetingType: { id: "strategy-meeting", name: "Strategy meeting", durationMinutes: 60 },
  });
}

/** What Arturo typed: the AI writes only from his own notes. */
const NOTES = "sounds good, send some times for next week";

/** The held reply as the card reports it back, untouched since the AI wrote it. */
const UNTOUCHED_HELD_REPLY = {
  draftHtml: "<p>Hi Dana,</p><p>I'm holding three times.</p>",
  draftText: "Hi Dana,\nI'm holding three times.",
};

function setup(
  overrides: Partial<ReplyCardAiOptions> = {},
  draftResponses: Array<() => Response> = [],
  holdsResponse: () => Response = () => Response.json({ ok: true })
) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const queue = [...draftResponses];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "/api/draft") {
      const next = queue.shift();
      if (!next) throw new Error("unexpected draft request");
      return next();
    }
    if (url.startsWith("/api/holds/")) return holdsResponse();
    throw new Error(`unexpected request ${url}`);
  });
  const onDraftHtml = vi.fn();
  const initialProps: ReplyCardAiOptions = {
    message: DANA,
    draftHtml: `<p>${NOTES}</p>`,
    draftText: NOTES,
    onDraftHtml,
    loadThread: vi.fn().mockResolvedValue([DANA]),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    ...overrides,
  };
  const hook = renderHook((props: ReplyCardAiOptions) => useReplyCardAi(props), {
    initialProps,
  });
  return { hook, calls, fetchImpl, onDraftHtml, initialProps };
}

function draftRequests(calls: Array<{ url: string; init?: RequestInit }>) {
  return calls
    .filter((call) => call.url === "/api/draft")
    .map((call) => JSON.parse(String(call.init?.body)));
}

describe("useReplyCardAi", () => {
  it("writes Arturo's notes into a reply in the card", async () => {
    const { hook, calls, onDraftHtml } = setup({}, [
      () => streamed(["Hi Dana,\n\n", "Here are three times that work next week."]),
    ]);

    await act(async () => {
      await hook.result.current.run("write");
    });

    const [request] = draftRequests(calls);
    expect(request.message).toBe(NOTES);
    expect(request.context).toMatchObject({
      mode: "reply",
      instructionMode: "notes",
      replyingTo: { id: "m1" },
      thread: [{ id: "m1" }],
    });
    expect(onDraftHtml).toHaveBeenLastCalledWith(
      "<p>Hi Dana,</p><p>Here are three times that work next week.</p>"
    );
    expect(hook.result.current.action).toBeNull();
    expect(hook.result.current.error).toBeNull();
  });

  // The AI once replied to an invitation "I'm coming solo and will bring a side"
  // from an empty box. Only Arturo can answer for Arturo.
  it("writes nothing until Arturo has typed what to say", async () => {
    const { hook, fetchImpl, onDraftHtml } = setup({ draftHtml: "<p><br></p>", draftText: "  " });

    await act(async () => {
      await hook.result.current.run("write");
    });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(onDraftHtml).not.toHaveBeenCalled();
    expect(hook.result.current.action).toBeNull();
  });

  it("treats what Arturo typed as notes for the reply", async () => {
    const { hook, calls } = setup(
      { draftHtml: "<p>decline, offer Q1</p>", draftText: "decline, offer Q1" },
      [() => streamed(["Hi Dana,"])]
    );

    await act(async () => {
      await hook.result.current.run("write");
    });

    const [request] = draftRequests(calls);
    expect(request.message).toBe("decline, offer Q1");
    expect(request.context.instructionMode).toBe("notes");
  });

  it("polishes typed text as Arturo's own draft", async () => {
    const typed = "thanks for sharing, the data isnt suprising";
    const { hook, calls } = setup({ draftHtml: `<p>${typed}</p>`, draftText: typed }, [
      () => streamed(["Hi Dana,\n\nThanks for sharing. The data isn't surprising."]),
    ]);

    await act(async () => {
      await hook.result.current.run("polish");
    });

    const [request] = draftRequests(calls);
    expect(request.message).toBe(typed);
    expect(request.context.instructionMode).toBe("polish");
  });

  it("does not polish an empty box", async () => {
    const { hook, fetchImpl } = setup({ draftHtml: "", draftText: "" });

    await act(async () => {
      await hook.result.current.run("polish");
    });

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("ignores a second request while the first is still writing", async () => {
    const { hook, calls } = setup({}, [() => streamed(["Hi Dana,"])]);

    await act(async () => {
      await Promise.all([
        hook.result.current.run("write"),
        hook.result.current.run("write"),
      ]);
    });

    expect(draftRequests(calls)).toHaveLength(1);
  });

  it("tracks the holds created with a reply", async () => {
    const { hook } = setup({}, [heldDraft]);

    await act(async () => {
      await hook.result.current.run("write");
    });

    expect(hook.result.current.hold).toEqual({
      id: "hold-1",
      meetingTypeName: "Strategy meeting",
      durationMinutes: 60,
      proposedCount: 3,
      expiresAt: "2026-09-25T16:00:00.000Z",
    });
  });

  it("releases the earlier holds once their replacement reply has arrived", async () => {
    const { hook, calls, initialProps } = setup({}, [
      heldDraft,
      () => streamed(["Hi Dana, new version."]),
    ]);

    await act(async () => {
      await hook.result.current.run("write");
    });
    hook.rerender({ ...initialProps, ...UNTOUCHED_HELD_REPLY });
    await act(async () => {
      await hook.result.current.run("write");
    });

    expect(calls.map((call) => `${call.init?.method} ${call.url}`)).toEqual([
      "POST /api/draft",
      "POST /api/draft",
      "PATCH /api/holds/hold-1",
    ]);
    expect(JSON.parse(String(calls[2].init?.body))).toEqual({ status: "declined" });
    expect(hook.result.current.hold).toBeNull();
  });

  it("keeps the holds, and the reply naming them, when a replacement fails", async () => {
    const { hook, calls, initialProps } = setup({}, [
      heldDraft,
      () => Response.json({ error: "Model unavailable" }, { status: 500 }),
    ]);

    await act(async () => {
      await hook.result.current.run("write");
    });
    hook.rerender({ ...initialProps, ...UNTOUCHED_HELD_REPLY });
    await act(async () => {
      await hook.result.current.run("write");
    });

    expect(calls.some((call) => call.url.startsWith("/api/holds/"))).toBe(false);
    expect(hook.result.current.hold?.id).toBe("hold-1");
    expect(hook.result.current.error).toBe("Model unavailable");
  });

  it("regenerates from the same notes when the AI reply they produced is untouched", async () => {
    const { hook, calls, initialProps } = setup(
      { draftHtml: "<p>decline, offer Q1</p>", draftText: "decline, offer Q1" },
      [
        () => streamed(["Hi Dana,\n\nWe'll pass for now; Q1 works."]),
        () => streamed(["Hi Dana,\n\nWe'll sit this one out; Q1 works."]),
      ]
    );

    await act(async () => {
      await hook.result.current.run("write");
    });
    hook.rerender({
      ...initialProps,
      draftHtml: "<p>Hi Dana,</p><p>We'll pass for now; Q1 works.</p>",
      draftText: "Hi Dana,\nWe'll pass for now; Q1 works.",
    });
    await act(async () => {
      await hook.result.current.run("write");
    });

    const [, second] = draftRequests(calls);
    expect(second.context.instructionMode).toBe("notes");
    expect(second.message).toBe("decline, offer Q1");
  });

  it("keeps the holds of an AI reply Arturo edited and asks for no second set", async () => {
    const { hook, calls, initialProps } = setup({}, [heldDraft, () => streamed(["Hi Dana,"])]);

    await act(async () => {
      await hook.result.current.run("write");
    });
    hook.rerender({
      ...initialProps,
      draftHtml: "<p>Hi Dana, I'm holding three times. Talk soon!</p>",
      draftText: "Hi Dana, I'm holding three times. Talk soon!",
    });
    await act(async () => {
      await hook.result.current.run("write");
    });

    const [, second] = draftRequests(calls);
    expect(second.context).toMatchObject({ instructionMode: "notes", holdsInPlace: true });
    expect(calls.some((call) => call.url.startsWith("/api/holds/"))).toBe(false);
    expect(hook.result.current.hold?.id).toBe("hold-1");
  });

  it("says so, and still writes, when the earlier thread cannot be loaded", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { hook, calls } = setup(
      { loadThread: vi.fn().mockRejectedValue(new Error("Failed to load thread")) },
      [() => streamed(["Hi Dana,"])]
    );

    await act(async () => {
      await hook.result.current.run("write");
    });

    const [request] = draftRequests(calls);
    expect(request.context.thread).toBeUndefined();
    expect(hook.result.current.notice).toMatch(/earlier messages in this thread couldn't be loaded/i);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("stops an unfinished write on request and puts back what was typed", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pulls = 0;
    const twoChunks = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            pulls += 1;
            if (pulls === 1) {
              controller.enqueue(encoder.encode("Hi Da"));
              return;
            }
            await gate;
            controller.enqueue(encoder.encode("na,"));
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/plain" } }
      );
    const { hook, onDraftHtml } = setup(
      { draftHtml: "<p>decline, offer Q1</p>", draftText: "decline, offer Q1" },
      [twoChunks]
    );

    let running!: Promise<void>;
    act(() => {
      running = hook.result.current.run("write");
    });
    await act(async () => {
      await vi.waitFor(() => expect(onDraftHtml).toHaveBeenCalledWith("<p>Hi Da</p>"));
    });
    expect(hook.result.current.isWriting()).toBe(true);

    let restored: string | null = null;
    act(() => {
      restored = hook.result.current.cancel();
    });
    await act(async () => {
      release();
      await running;
    });

    expect(restored).toBe("<p>decline, offer Q1</p>");
    expect(onDraftHtml).toHaveBeenLastCalledWith("<p>decline, offer Q1</p>");
    expect(hook.result.current.isWriting()).toBe(false);
    expect(hook.result.current.action).toBeNull();
  });

  it("treats a rewrite as finished once it is in the card, even while old holds release", async () => {
    let answer!: (response: Response) => void;
    const release = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const { hook, onDraftHtml, initialProps } = setup(
      {},
      [heldDraft, () => streamed(["Hi Dana,\n\nNew version."])],
      () => release as unknown as Response
    );
    await act(async () => {
      await hook.result.current.run("write");
    });
    hook.rerender({ ...initialProps, ...UNTOUCHED_HELD_REPLY });

    let rewriting!: Promise<void>;
    act(() => {
      rewriting = hook.result.current.run("write");
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(onDraftHtml).toHaveBeenLastCalledWith("<p>Hi Dana,</p><p>New version.</p>")
      );
    });

    let stopped: string | null = "not called";
    act(() => {
      stopped = hook.result.current.cancel();
    });
    await act(async () => {
      answer(Response.json({ ok: true }));
      await rewriting;
    });

    expect(stopped).toBeNull();
    expect(onDraftHtml).toHaveBeenLastCalledWith("<p>Hi Dana,</p><p>New version.</p>");
    expect(hook.result.current.hold).toBeNull();
  });

  it("clears a discarded reply at once, and brings it back if its holds stay held", async () => {
    let answer!: (response: Response) => void;
    const release = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const { hook, onDraftHtml, initialProps } = setup(
      {},
      [heldDraft],
      () => release as unknown as Response
    );
    await act(async () => {
      await hook.result.current.run("write");
    });
    const aiReply = "<p>Hi Dana,</p><p>I'm holding three times.</p>";
    hook.rerender({ ...initialProps, draftHtml: aiReply, draftText: "Hi Dana,\nI'm holding three times." });

    let discarding!: Promise<boolean>;
    act(() => {
      discarding = hook.result.current.discard();
    });
    // Cleared before the release round trip, so moving on cannot save it.
    expect(onDraftHtml).toHaveBeenLastCalledWith("");

    let discarded = true;
    await act(async () => {
      answer(Response.json({ error: "Calendar unavailable" }, { status: 503 }));
      discarded = await discarding;
    });

    expect(discarded).toBe(false);
    expect(onDraftHtml).toHaveBeenLastCalledWith(aiReply);
    expect(hook.result.current.hold?.id).toBe("hold-1");
    expect(hook.result.current.error).toBe("Calendar unavailable");
  });

  it("discards a reply and releases its holds", async () => {
    const { hook, calls, onDraftHtml } = setup({}, [heldDraft]);
    await act(async () => {
      await hook.result.current.run("write");
    });

    let discarded = false;
    await act(async () => {
      discarded = await hook.result.current.discard();
    });

    expect(discarded).toBe(true);
    expect(onDraftHtml).toHaveBeenLastCalledWith("");
    expect(calls.at(-1)).toMatchObject({ url: "/api/holds/hold-1", init: { method: "PATCH" } });
    expect(hook.result.current.hold).toBeNull();
  });

  it("has nothing to stop when no write is running", () => {
    const { hook } = setup();

    expect(hook.result.current.cancel()).toBeNull();
    expect(hook.result.current.isWriting()).toBe(false);
  });

  it("marks the offer in a project task reply so Undo holds removes only it", async () => {
    const parts = () => Response.json({
      draft: "Hi Dana,\n\nTue 10\n\nTalk soon.",
      emailIntro: "Hi Dana,", emailOffer: "Tue 10", emailOutro: "Talk soon.",
      hold: { id: "hold-1", status: "pending", proposedTimes: [{}, {}], expiresAt: "2026-09-25T16:00:00.000Z" },
      meetingType: { id: "m", name: "Call", durationMinutes: 30 },
    });
    const { hook, onDraftHtml, initialProps } = setup({}, [parts]);
    await act(async () => { await hook.result.current.run("write"); });
    const html = onDraftHtml.mock.lastCall![0] as string;
    expect(html).toBe('<p>Hi Dana,</p><div data-motion-hold="hold-1"><p>Tue 10</p></div><p>Talk soon.</p>');
    hook.rerender({ ...initialProps, draftHtml: html });
    await act(async () => { await hook.result.current.undoHolds(); });
    expect(onDraftHtml.mock.lastCall![0]).toBe("<p>Hi Dana,</p><p>Talk soon.</p>");
  });

  it("with today's server shape (no emailOutro) gives the intro, then the offer div, then nothing", async () => {
    const today = () => Response.json({
      draft: "Hi Dana,\n\nTue 10",
      emailIntro: "Hi Dana,", emailOffer: "Tue 10",
      hold: { id: "hold-1", status: "pending", proposedTimes: [{}, {}], expiresAt: "2026-09-25T16:00:00.000Z" },
      meetingType: { id: "m", name: "Call", durationMinutes: 30 },
    });
    const { hook, onDraftHtml } = setup({}, [today]);
    await act(async () => { await hook.result.current.run("write"); });
    expect(onDraftHtml.mock.lastCall![0]).toBe('<p>Hi Dana,</p><div data-motion-hold="hold-1"><p>Tue 10</p></div>');
  });

  it("warns that the reply still names released times after Undo holds", async () => {
    const { hook, calls } = setup({}, [heldDraft]);
    await act(async () => {
      await hook.result.current.run("write");
    });

    await act(async () => {
      await hook.result.current.undoHolds();
    });

    expect(calls.at(-1)).toMatchObject({ url: "/api/holds/hold-1", init: { method: "PATCH" } });
    expect(hook.result.current.hold).toBeNull();
    expect(hook.result.current.notice).toMatch(/still names those times/i);
  });

  it("does not report a release failure on a message the user has moved to", async () => {
    let answer!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const { hook, initialProps } = setup({}, [heldDraft], () => pending as unknown as Response);
    await act(async () => {
      await hook.result.current.run("write");
    });

    let releasing!: Promise<boolean>;
    act(() => {
      releasing = hook.result.current.releaseHold();
    });
    hook.rerender({ ...initialProps, message: SAM });
    await act(async () => {
      answer(Response.json({ error: "Hold not found" }, { status: 404 }));
      await releasing;
    });

    expect(hook.result.current.error).toBeNull();
  });

  it("keeps the holds when only polishing the reply's wording", async () => {
    const { hook, calls, initialProps } = setup({}, [
      heldDraft,
      () => streamed(["Hi Dana,\n\nI'm holding three times for us."]),
    ]);

    await act(async () => {
      await hook.result.current.run("write");
    });
    hook.rerender({
      ...initialProps,
      draftHtml: "<p>Hi Dana, I'm holding three times.</p>",
      draftText: "Hi Dana, I'm holding three times.",
    });
    await act(async () => {
      await hook.result.current.run("polish");
    });

    expect(calls.some((call) => call.url.startsWith("/api/holds/"))).toBe(false);
    expect(hook.result.current.hold?.id).toBe("hold-1");
  });

  it("explains when the AI could not create holds", async () => {
    const notice =
      "No holds were created: only 2 open days 3–7 business days out fit a 60-minute Strategy meeting.";
    const { hook } = setup({}, [
      () => streamed(["Hi Dana,"], { "X-Motion-Draft-Notice": encodeURIComponent(notice) }),
    ]);

    await act(async () => {
      await hook.result.current.run("write");
    });

    expect(hook.result.current.notice).toBe(notice);
  });

  it("puts back what Arturo typed when the AI fails partway through", async () => {
    let pulls = 0;
    const failsAfterOneChunk = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1;
            if (pulls === 1) controller.enqueue(encoder.encode("Hi Da"));
            else controller.error(new Error("connection reset"));
          },
        }),
        { headers: { "Content-Type": "text/plain" } }
      );
    const { hook, onDraftHtml } = setup(
      { draftHtml: "<p>decline, offer Q1</p>", draftText: "decline, offer Q1" },
      [failsAfterOneChunk]
    );

    await act(async () => {
      await hook.result.current.run("write");
    });

    expect(onDraftHtml.mock.calls).toEqual([
      ["<p>Hi Da</p>"],
      ["<p>decline, offer Q1</p>"],
    ]);
    expect(hook.result.current.error).toBeTruthy();
    expect(hook.result.current.action).toBeNull();
  });

  function gatedStream() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const response = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            await gate;
            controller.enqueue(encoder.encode("Hi Dana,"));
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/plain" } }
      );
    return { response, release };
  }

  it("never sends a reply for a message the user left while it gathered the thread", async () => {
    const { response, release } = gatedStream();
    const { hook, fetchImpl, onDraftHtml, initialProps } = setup({}, [response]);

    let running!: Promise<void>;
    act(() => {
      running = hook.result.current.run("write");
    });
    hook.rerender({ ...initialProps, message: SAM });
    await act(async () => {
      release();
      await running;
    });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(onDraftHtml).not.toHaveBeenCalled();
    expect(hook.result.current.action).toBeNull();
  });

  it("never writes a reply that is still streaming into another message's card", async () => {
    const { response, release } = gatedStream();
    const { hook, fetchImpl, onDraftHtml, initialProps } = setup({}, [response]);

    let running!: Promise<void>;
    act(() => {
      running = hook.result.current.run("write");
    });
    await act(async () => {
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    });
    hook.rerender({ ...initialProps, message: SAM });
    await act(async () => {
      release();
      await running;
    });

    expect(onDraftHtml).not.toHaveBeenCalled();
    expect(hook.result.current.action).toBeNull();
  });

  it("lets go of a write its screen stopped by hiding, and puts back what was typed", async () => {
    // Email and Projects stay mounted behind other screens; hiding one runs the hook's effect cleanup.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pulls = 0;
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              pulls += 1;
              if (pulls === 1) {
                controller.enqueue(encoder.encode("Hi Da"));
                return;
              }
              await gate;
              controller.enqueue(encoder.encode("na,"));
              controller.close();
            },
          }),
          { headers: { "Content-Type": "text/plain" } }
        )
    );
    const onDraftHtml = vi.fn();
    let mode: "visible" | "hidden" = "visible";
    const props: ReplyCardAiOptions = {
      message: DANA,
      draftHtml: "<p>decline, offer Q1</p>",
      draftText: "decline, offer Q1",
      onDraftHtml,
      loadThread: vi.fn().mockResolvedValue([DANA]),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    };
    const hook = renderHook(() => useReplyCardAi(props), {
      wrapper: ({ children }: { children: ReactNode }) => <Activity mode={mode}>{children}</Activity>,
    });

    let running!: Promise<void>;
    act(() => {
      running = hook.result.current.run("write");
    });
    await act(async () => {
      await vi.waitFor(() => expect(onDraftHtml).toHaveBeenCalledWith("<p>Hi Da</p>"));
    });

    mode = "hidden";
    hook.rerender();
    await act(async () => {
      release();
      await running;
    });
    mode = "visible";
    hook.rerender();

    expect(hook.result.current.action).toBeNull();
    expect(hook.result.current.isWriting()).toBe(false);
    expect(onDraftHtml).toHaveBeenLastCalledWith("<p>decline, offer Q1</p>");
  });

  it("stops tracking, without releasing, the holds of a message the user left", async () => {
    const { hook, calls, initialProps } = setup({}, [heldDraft]);

    await act(async () => {
      await hook.result.current.run("write");
    });
    hook.rerender({ ...initialProps, message: { ...DANA } });
    expect(hook.result.current.hold?.id).toBe("hold-1");

    hook.rerender({ ...initialProps, message: SAM });
    expect(hook.result.current.hold).toBeNull();
    expect(calls.some((call) => call.url.startsWith("/api/holds/"))).toBe(false);
  });

  it("releases the reply's holds on request", async () => {
    const { hook, calls } = setup({}, [heldDraft]);
    await act(async () => {
      await hook.result.current.run("write");
    });

    let released = false;
    await act(async () => {
      released = await hook.result.current.releaseHold();
    });

    expect(released).toBe(true);
    expect(calls.at(-1)).toMatchObject({
      url: "/api/holds/hold-1",
      init: { method: "PATCH" },
    });
    expect(hook.result.current.hold).toBeNull();
  });

  it("keeps the holds and says why when releasing them fails", async () => {
    const { hook } = setup({}, [heldDraft], () =>
      Response.json({ error: "Hold not found" }, { status: 404 })
    );
    await act(async () => {
      await hook.result.current.run("write");
    });

    let released = true;
    await act(async () => {
      released = await hook.result.current.releaseHold();
    });

    expect(released).toBe(false);
    expect(hook.result.current.hold?.id).toBe("hold-1");
    expect(hook.result.current.error).toBe("Hold not found");
  });
});


describe("reviewed meeting offers in a reply", () => {
  const hold = { id: "reviewed-hold", meetingTypeName: "Intro", durationMinutes: 30, proposedCount: 3, expiresAt: "2026-10-07T15:30:00Z" };
  const draftHtml = '<p>Keep my introduction.</p><div data-motion-hold="reviewed-hold"><p>Three meeting options</p></div><p>Keep my closing.</p>';

  it("removes only the inserted offer after a successful calendar release", async () => {
    const { hook, onDraftHtml, calls } = setup({ draftHtml });
    act(() => hook.result.current.adoptHold(hold));
    expect(hook.result.current.hold?.id).toBe(hold.id);
    await act(() => hook.result.current.undoHolds());
    expect(onDraftHtml).toHaveBeenLastCalledWith('<p>Keep my introduction.</p><p>Keep my closing.</p>');
    expect(calls[0].url).toBe("/api/holds/reviewed-hold");
    expect(hook.result.current.hold).toBeNull();
    expect(hook.result.current.notice).toBe("Meeting times removed and calendar holds released.");
  });

  it("keeps the offer and hold when release fails so the user can retry", async () => {
    const { hook, onDraftHtml } = setup({ draftHtml }, [], () => Response.json({ error: "Calendar unavailable" }, { status: 503 }));
    act(() => hook.result.current.adoptHold(hold));
    await act(() => hook.result.current.undoHolds());
    expect(onDraftHtml).not.toHaveBeenCalled();
    expect(hook.result.current.hold?.id).toBe(hold.id);
    expect(hook.result.current.error).toBe("Calendar unavailable");
  });

  it("preserves text edited while the release request is pending", async () => {
    let finish!: (res: Response) => void;
    const response = new Promise<Response>((resolve) => { finish = resolve; });
    const { hook, onDraftHtml, initialProps } = setup({ draftHtml, fetchImpl: vi.fn(() => response) });
    act(() => hook.result.current.adoptHold(hold));
    let undo!: Promise<void>;
    act(() => { undo = hook.result.current.undoHolds(); });
    hook.rerender({ ...initialProps, draftHtml: draftHtml + '<p>Newly added detail.</p>' });
    await act(async () => { finish(Response.json({ ok: true })); await undo; });
    expect(onDraftHtml).toHaveBeenLastCalledWith('<p>Keep my introduction.</p><p>Keep my closing.</p><p>Newly added detail.</p>');
  });
});
