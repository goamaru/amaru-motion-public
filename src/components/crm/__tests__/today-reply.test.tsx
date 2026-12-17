/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useEffect } from "react";
import type { FullMessage } from "@/lib/google-gmail";
import type { TodayRow } from "@/lib/crm/types";
import { todayBuckets } from "@/lib/crm/types";
import { dayInNewYork, nextBusinessDay } from "@/lib/crm/dates";
import { CrmProvider, useCrm } from "../CrmProvider";
import { CrmApp } from "../CrmApp";
import { TodayView } from "../TodayView";
import { forgetLoadedThreads } from "../TodayEmail";
import { buttonClass } from "../ui/Field";

/* Replying from a Today card: the Email screen's own reply box, sent through
   the same 60-second Outbox, and the card that waits on the answer. */

const dana = '"Dana Reyes" <dana@brightlab.org>';
const me = "Arturo Natella <arturo@goamaru.com>";

function full(message: Partial<FullMessage> & Pick<FullMessage, "id">): FullMessage {
  return {
    threadId: "thread-1",
    from: dana,
    to: me,
    subject: "Pricing for the toolkit pilot",
    snippet: "",
    date: "Sun, 12 Oct 2026 16:12:00 -0400",
    isRead: true,
    labels: ["INBOX"],
    body: "",
    attachments: [],
    messageId: `<${message.id}@mail.test>`,
    cc: "",
    ...message,
  };
}

const thread = [
  full({
    id: "m1",
    snippet: "Thanks, reviewing with Sam",
    body: "<p>Thanks, reviewing with Sam.</p>",
    date: "Wed, 01 Oct 2026 10:00:00 -0400",
  }),
  full({
    id: "m2",
    snippet: "Could you send pricing for 40 seats?",
    body: "<p>Could you send pricing for 40 seats? Our board meets on the 22nd.</p>",
  }),
];

const yourMove: TodayRow = {
  id: "00000000-0000-4000-8000-0000000000aa",
  kind: "conversation",
  title: "Pricing for the toolkit pilot",
  channel: "email",
  external_id: "thread-1",
  last_message_at: "2026-10-12T20:12:00.000Z",
  people: [{ id: "00000000-0000-4000-8000-000000000001", name: "Dana Reyes" }],
  not_sorted: false,
  bucket: "your_move",
  state: "your_move",
  due_on: "2026-10-13",
  nudge_number: 0,
  reason: "A human reply needs your response",
  context: {
    elapsed: "Their last message was yesterday.",
    summary: "Dana asked for pricing for 40 seats.",
    why: "Their latest message needs your response.",
  },
  draft_ids: [],
  deal_id: null,
  replied_at: null,
  replied_another_way: false,
  reply_saved: false,
  reminder_if_replied: "2026-10-21",
};

/** The same conversation once the CRM has the reply. */
const waitingRow = (patch: Partial<TodayRow> = {}): TodayRow => ({
  ...yourMove,
  bucket: "coming_up",
  state: "waiting",
  due_on: "2026-10-21",
  reason: "Follow-up 1 of 3",
  user_confirmed: true,
  replied_at: new Date().toISOString(),
  reply_saved: true,
  reminder_if_replied: "2026-10-27",
  ...patch,
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function overview(rows: TodayRow[]) {
  return {
    buckets: Object.fromEntries(
      todayBuckets.map((bucket) => {
        const items = rows.filter((row) => (row.bucket ?? "not_contacted") === bucket);
        return [bucket, { items, total: items.length, counts: {}, nextOffset: null }];
      }),
    ),
  };
}

const queued = (sendAt: number) => ({
  id: "out-1",
  to: dana,
  cc: null,
  subject: "Re: Pricing for the toolkit pilot",
  attachments: [],
  status: "queued",
  threadId: "thread-1",
  sendAt: new Date(sendAt).toISOString(),
  attempts: 0,
  lastError: null,
  nextRetryAt: null,
  sentAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let rows: TodayRow[] = [];
let outboxList: unknown[] = [];
let sendDelayMs = 60_000;

function stubServer(overrides: Record<string, (init?: RequestInit) => Response> = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    const key = `${method} ${url}`;
    if (overrides[key]) return overrides[key](init);
    if (url === "/api/crm/today?view=overview") return json(overview(rows));
    if (url.startsWith("/api/crm/today?")) return json({ items: [], total: 0, counts: {}, nextOffset: null });
    if (url === "/api/email/thread/thread-1?view=summary") return json(thread);
    if (url === "/api/email/thread/thread-1") return json(thread);
    if (key === "GET /api/email/outbox") return json(outboxList);
    if (key === "POST /api/email/outbox") return json(queued(Date.now() + sendDelayMs), 201);
    if (key === "PATCH /api/email/outbox/out-1")
      return json({ ...queued(Date.now()), status: "cancelled" });
    if (key === "POST /api/email/outbox/process") {
      // The CRM records the reply: it is the conversation's newest message.
      rows = [waitingRow({ last_message_at: new Date().toISOString() })];
      return json({ processed: 1, items: [{ ...queued(Date.now()), status: "sent" }] });
    }
    if (key === "POST /api/crm/followups") return json({ ok: true, undo_id: "undo-1" });
    if (key === "POST /api/email/drafts") return json({ draftId: "draft-1" }, 201);
    return json({ items: [], total: 0, nextCursor: null });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderToday() {
  return render(
    <CrmProvider>
      <div id="crm-app">
        <TodayView />
      </div>
    </CrmProvider>,
  );
}

/** Reloads the CRM the way the minute timer, window focus or another card's
 * action does. */
let reload: () => void = () => {};
function ReloadProbe() {
  const { invalidate } = useCrm();
  useEffect(() => {
    reload = invalidate;
  }, [invalidate]);
  return null;
}

/** The whole CRM workspace, opened on Today. */
function renderWorkspace() {
  return render(
    <CrmProvider>
      <ReloadProbe />
      <CrmApp />
    </CrmProvider>,
  );
}

/** What the reply box on a card (or anywhere) holds. */
function replyText(scope: ParentNode = document) {
  return (
    scope.querySelector('.crm-today-reply [contenteditable="true"]')
      ?.textContent ?? ""
  );
}

/** The overview that fails while `offline()` says so, as in a network blip. */
function flakyOverview(offline: () => boolean) {
  return {
    "GET /api/crm/today?view=overview": () => {
      if (offline()) throw new TypeError("Failed to fetch");
      return json(overview(rows));
    },
  };
}

const overviewLoads = () =>
  calls.filter((call) => call.url === "/api/crm/today?view=overview").length;

/** The card that names this person. */
async function card(name: string) {
  return (await screen.findAllByText(name))[0].closest("article") as HTMLElement;
}

/** Opens a queue's tab: Upcoming holds the cards due the next business day. */
async function openQueue(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));
}

/** Opens a folded group in Today's side column. */
function openSide(name: string) {
  const group = screen.getByText(name).closest("details") as HTMLElement;
  fireEvent.click(group.querySelector("summary")!);
  return group;
}

/** The next day follow-ups fall on: Upcoming shows its follow-ups as cards. */
const nextDay = () => nextBusinessDay(dayInNewYork());

/** The after-reply card's heading, "Waiting on Dana Reyes", whose names are
 * links of their own. */
const waitingOn = (names: string) => (_: string, element: Element | null) =>
  !!element?.classList.contains("crm-card-names") &&
  element.textContent === `Waiting on ${names}`;

async function typeReply(html: string) {
  const editor = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      '.crm-today-reply .read-reply-card [contenteditable="true"]',
    );
    if (!found) throw new Error("Reply box not open");
    return found;
  });
  editor.innerHTML = html;
  fireEvent.input(editor);
  // The editor commits typing on blur, as when the user tabs to Send.
  fireEvent.blur(editor);
}

function formOf(call: Call | undefined): Record<string, string> {
  const form = call?.body as FormData;
  return Object.fromEntries([...form.entries()].map(([key, value]) => [key, String(value)]));
}

beforeEach(() => {
  calls = [];
  rows = [yourMove];
  outboxList = [];
  sendDelayMs = 60_000;
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  forgetLoadedThreads();
});

describe("replying on a Today card", () => {
  it("opens the Email screen's reply box on the card instead of leaving for Email", async () => {
    stubServer();
    const email = vi.fn();
    window.addEventListener("motion:crm-email", email);
    try {
      renderToday();
      const item = await card("Dana Reyes");
      fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
      expect(await within(item).findByRole("button", { name: "Send" })).toBeTruthy();
      expect(item.querySelector(".read-reply-label")?.textContent).toContain("Reply to Dana");
      expect(within(item).getByRole("button", { name: "Write with AI" })).toBeTruthy();
      expect(within(item).getByRole("button", { name: /Add meeting times/ })).toBeTruthy();
      expect(email).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("motion:crm-email", email);
    }
  });

  // Stored "Last, First", as an Outlook header gives it: the box still greets
  // the first name.
  it("names a Last, First recipient by their first name", async () => {
    const grace = '"Okafor, Grace" <grace@brightlab.org>';
    const graceThread = thread.map((message) => ({ ...message, from: grace }));
    rows = [{ ...yourMove, people: [{ id: yourMove.people![0].id, name: "Okafor, Grace" }] }];
    stubServer({
      "GET /api/email/thread/thread-1": () => json(graceThread),
      "GET /api/email/thread/thread-1?view=summary": () => json(graceThread),
    });
    renderToday();
    const item = await card("Grace Okafor");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    // Once the email is in, the box answers its sender.
    await waitFor(() =>
      expect(within(item).getByRole("button", { name: "Write with AI" }).hasAttribute("disabled")).toBe(false),
    );
    const label = item.querySelector(".read-reply-label")?.textContent ?? "";
    expect(label).toContain("Reply to Grace");
    expect(label).not.toContain("Okafor");
  });

  // Red is for what is due and for Send.
  it("offers Try again in ink when the email to reply to can't load", async () => {
    let fail = true;
    stubServer({
      "GET /api/email/thread/thread-1": () =>
        fail ? json({ error: "Failed to fetch thread" }, 500) : json(thread),
    });
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    expect(await within(item).findByText(/Couldn't load this email to reply to/)).toBeTruthy();
    const again = within(item).getByRole("button", { name: "Try again" });
    expect(again.classList.contains("crm-ink-link")).toBe(true);
    expect([...again.classList].filter((name) => /heat|accent|red|rose/.test(name))).toEqual([]);

    fail = false;
    fireEvent.click(again);
    await waitFor(() =>
      expect(within(item).getByRole("button", { name: "Write with AI" }).hasAttribute("disabled")).toBe(false),
    );
    expect(within(item).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("sends nothing until Send is pressed", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.some((call) => call.method === "POST" && call.url.startsWith("/api/email"))).toBe(false);
  });

  it("sends through Outbox exactly as Email does, then waits on them with the reminder", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));

    await within(item).findByText(waitingOn("Dana Reyes"));
    const sent = formOf(calls.find((call) => call.method === "POST" && call.url === "/api/email/outbox"));
    expect(sent).toMatchObject({
      to: dana,
      subject: "Re: Pricing for the toolkit pilot",
      threadId: "thread-1",
      inReplyTo: "<m2@mail.test>",
      references: "<m2@mail.test>",
      mode: "reply",
      delaySeconds: "60",
    });
    expect(sent.htmlBody).toMatch(/^<p>Pricing for 40 seats is attached\.<\/p>/);
    expect(sent.htmlBody).toContain("Arturo Natella");
    expect(sent.htmlBody).toContain("Our board meets on the 22nd.");
    expect(sent.body).toContain("Pricing for 40 seats is attached.");

    expect(within(item).getByText(/Sending in (1:00|0:[0-5]\d)/)).toBeTruthy();
    expect(within(item).getByText("Reminder Wed, Oct 21 if Dana doesn't answer")).toBeTruthy();
    expect(within(item).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("takes the reply back with Undo while it waits in Outbox", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));
    fireEvent.click(await within(item).findByRole("button", { name: "Undo" }));

    await waitFor(() =>
      expect(
        calls.find((call) => call.method === "PATCH" && call.url === "/api/email/outbox/out-1")?.body,
      ).toEqual({ action: "cancel" }),
    );
    // The reply is back in the box, ready to edit and send again.
    await waitFor(() =>
      expect(
        document.querySelector('.crm-today-reply [contenteditable="true"]')?.textContent,
      ).toContain("Pricing for 40 seats is attached."),
    );
    expect(within(item).getByRole("button", { name: "Send" })).toBeTruthy();
    expect(within(item).queryByText(waitingOn("Dana Reyes"))).toBeNull();
  });

  it("sends when the undo window ends and shows what the CRM saved", async () => {
    sendDelayMs = -1_000;
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));

    // The CRM's own card replaces the one that was sending.
    const saved = await screen.findByText("Saved to Dana's record");
    const waiting = saved.closest("article") as HTMLElement;
    expect(within(waiting).getByText(waitingOn("Dana Reyes"))).toBeTruthy();
    expect(within(waiting).getByText("You replied today")).toBeTruthy();
    expect(within(waiting).getByText("Reminder Wed, Oct 21 if Dana doesn't answer")).toBeTruthy();
    const actions = (row: string) =>
      within(waiting.querySelector(`.crm-card-actions .${row}`) as HTMLElement)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(actions("crm-card-row1")).toEqual(["Show email", "Reply", "Change reminder"]);
    expect(actions("crm-card-row2")).toEqual([
      "Done",
      "Move to folder",
      "Delete",
      "Open in Email",
    ]);
    expect(calls.some((call) => call.url === "/api/email/outbox/process")).toBe(true);
    expect(calls.filter((call) => call.url === "/api/crm/today?view=overview").length).toBeGreaterThan(1);
  });

  it("shows a reply still in Outbox when Today opens again", async () => {
    outboxList = [queued(Date.now() + 40_000)];
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    expect(within(item).getByText(waitingOn("Dana Reyes"))).toBeTruthy();
    expect(within(item).getByText(/Sending in 0:[0-4]\d/)).toBeTruthy();
    expect(within(item).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  // Red is for what is due and for Send: Undo is clear without it.
  it("shows Undo as an ink text button on the waiting line, not the red link", async () => {
    outboxList = [queued(Date.now() + 40_000)];
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    const undo = within(item).getByRole("button", { name: "Undo" });
    expect(undo.classList.contains("crm-ink-link")).toBe(true);
    expect(undo.getAttribute("type")).toBe("button");
    // None of the red link's classes (buttonClass("link") is text-heat).
    for (const name of buttonClass("link").split(" ").filter((name) => /heat|accent|red/.test(name)))
      expect(undo.classList.contains(name), name).toBe(false);
    expect([...undo.classList].filter((name) => /heat|accent|red|rose/.test(name))).toEqual([]);
    // It sits beside the countdown, in the lines whose focus ring is ink.
    expect(undo.closest(".crm-waiting-lines")).toBeTruthy();
    expect(undo.previousElementSibling?.textContent).toMatch(/^Sending in 0:[0-4]\d$/);

    // And it still takes the reply back.
    fireEvent.click(undo);
    await waitFor(() =>
      expect(
        calls.find((call) => call.method === "PATCH" && call.url === "/api/email/outbox/out-1")?.body,
      ).toEqual({ action: "cancel" }),
    );
  });

  it("writes from the user's notes with the same AI as Email", async () => {
    const draft = vi.fn(() => new Response("Hi Dana, here is the pricing for 40 seats.", {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    }));
    stubServer({ "POST /api/draft": draft });
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>send pricing for 40 seats</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Write with AI" }));

    await waitFor(() =>
      expect(document.querySelector('.crm-today-reply [contenteditable="true"]')?.textContent).toContain(
        "Hi Dana, here is the pricing for 40 seats.",
      ),
    );
    const request = calls.find((call) => call.url === "/api/draft")!.body as {
      message: string;
      context: { mode: string; instructionMode: string; replyingTo: { id: string }; thread: unknown[] };
    };
    expect(request.message).toBe("send pricing for 40 seats");
    expect(request.context).toMatchObject({ mode: "reply", instructionMode: "notes", replyingTo: { id: "m2" } });
    expect(request.context.thread).toHaveLength(2);
    expect(calls.some((call) => call.url.startsWith("/api/email/outbox") && call.method === "POST")).toBe(false);
  });

  // Cheryl asked for "a couple of options in November"; the box used to ask her for her dates instead.
  const offer = "Tue, Nov 3 · 11:30 AM\nWed, Nov 4 · 11:30 AM\nThu, Nov 5 · 11:30 AM";
  /** What /api/draft answers when it has held three times and written the reply around them. */
  const heldReply = () => json({
    draft: `Hi Dana,\n\nLunch in November would be lovely.\n\n${offer}`,
    emailIntro: "Hi Dana,\n\nLunch in November would be lovely.",
    emailOffer: offer,
    hold: { id: "hold-1", status: "pending", proposedTimes: [{}, {}, {}], expiresAt: null },
    meetingType: { id: "in-person", name: "In person", durationMinutes: 60, meetingMode: "in_person", bookingLink: "" },
  });

  it("holds times and offers them when the notes ask for times, as Email does", async () => {
    const draft = vi.fn(heldReply);
    const released = vi.fn(() => json({ ok: true }));
    stubServer({ "POST /api/draft": draft, "PATCH /api/holds/hold-1": released });
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Propose a few dates for an in-person lunch in November</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Write with AI" }));

    // The card keeps the holds, as it does those from Add meeting times: Undo holds releases them.
    const undo = await within(item).findByRole("button", { name: "Undo holds" });
    expect(within(item).getByText("3 calendar holds created")).toBeTruthy();
    expect(replyText(item)).toContain("Lunch in November would be lovely.");
    expect(replyText(item)).toContain("Wed, Nov 4 · 11:30 AM");
    const request = calls.find((call) => call.url === "/api/draft")!.body as { message: string; context: Record<string, unknown> };
    expect(request.message).toBe("Propose a few dates for an in-person lunch in November");
    // Not "put holds" in so many words: the server's AI reads the notes and decides.
    expect(request.context).toMatchObject({ mode: "reply", instructionMode: "notes", schedulingMode: "offer", recipientHeader: dana });
    expect(within(item).queryByText(/Open this draft in Email/)).toBeNull();

    fireEvent.click(undo);
    await waitFor(() => expect(released).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String((released.mock.calls[0] as unknown as [RequestInit])[0].body))).toEqual({ status: "declined" });
    await waitFor(() => expect(within(item).queryByRole("button", { name: "Undo holds" })).toBeNull());
  });

  it("tells the server the reply already holds times, so asking again never makes a second set", async () => {
    const draft = vi.fn()
      .mockImplementationOnce(heldReply)
      .mockImplementationOnce(() => json({ error: "This draft already has meeting holds. Release them before requesting a new set." }, 400));
    stubServer({ "POST /api/draft": draft });
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Propose a few dates for lunch in November</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Write with AI" }));
    await within(item).findByRole("button", { name: "Undo holds" });
    const first = calls.filter((call) => call.url === "/api/draft")[0].body as { context: Record<string, unknown> };
    expect(first.context.holdsInPlace).toBe(false);

    // The times are typed over by hand; the holds behind them are still on the calendar.
    await typeReply("<p>Propose a few dates for lunch in November</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Write with AI" }));
    await waitFor(() => expect(draft).toHaveBeenCalledTimes(2));
    const second = calls.filter((call) => call.url === "/api/draft")[1].body as { context: Record<string, unknown> };
    expect(second.context.holdsInPlace).toBe(true);
    expect(await within(item).findByText(/already has meeting holds/)).toBeTruthy();
  });

  // Email puts a reply taken back from Outbox in its box with its holds; Today's box dropped them, leaving the times
  // held with no Undo holds, and a Discard that freed nothing.
  it("takes a sent reply back with its holds when Undo stops it in Outbox", async () => {
    const released = vi.fn(() => json({ ok: true }));
    stubServer({ "POST /api/draft": heldReply, "PATCH /api/holds/hold-1": released });
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Propose a few dates for lunch in November</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Write with AI" }));
    await within(item).findByRole("button", { name: "Undo holds" });

    fireEvent.click(within(item).getByRole("button", { name: "Send" }));
    fireEvent.click(await within(item).findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(replyText(item)).toContain("Wed, Nov 4 · 11:30 AM"));

    // Back in the box, the holds are its own again: Undo holds frees them.
    fireEvent.click(await within(item).findByRole("button", { name: "Undo holds" }));
    await waitFor(() => expect(released).toHaveBeenCalledTimes(1));
    // Sending never released them: only Undo holds did.
    expect(calls.filter((call) => call.method === "PATCH" && call.url === "/api/holds/hold-1")).toHaveLength(1);
  });

  it("keeps the typed reply as a Gmail draft when opening Email", async () => {
    stubServer();
    const email = vi.fn();
    window.addEventListener("motion:crm-email", email);
    try {
      renderToday();
      const item = await card("Dana Reyes");
      fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
      await typeReply("<p>Pricing for 40 seats is attached.</p>");
      fireEvent.click(within(item).getByRole("button", { name: /Open in Email/ }));

      await waitFor(() => expect(email).toHaveBeenCalled());
      expect(email.mock.calls[0][0].detail.threadId).toBe("thread-1");
      expect(formOf(calls.find((call) => call.method === "POST" && call.url === "/api/email/drafts"))).toMatchObject({
        threadId: "thread-1",
        inReplyTo: "<m2@mail.test>",
        mode: "reply",
      });
    } finally {
      window.removeEventListener("motion:crm-email", email);
    }
  });
});

describe("after replying", () => {
  it("records a reply made another way without sending anything", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Replied elsewhere" }));

    await waitFor(() =>
      expect(calls.find((call) => call.url === "/api/crm/followups")?.body).toEqual({
        kind: "conversation",
        id: yourMove.id,
        action: "replied_elsewhere",
      }),
    );
    expect(calls.some((call) => call.url.startsWith("/api/email/outbox") && call.method === "POST")).toBe(false);
  });

  it("calls the end of a conversation Done", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    expect(within(item).queryByRole("button", { name: "Stop reminders" })).toBeNull();
    fireEvent.click(within(item).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(calls.find((call) => call.url === "/api/crm/followups")?.body).toMatchObject({ action: "done" }),
    );
  });

  it("says when they replied another way, and changes the reminder date", async () => {
    rows = [waitingRow({ due_on: nextDay(), replied_another_way: true, reply_saved: false })];
    stubServer();
    renderToday();
    await openQueue("Upcoming");
    const item = await card("Dana Reyes");
    expect(within(item).getByText(waitingOn("Dana Reyes"))).toBeTruthy();
    expect(within(item).getByText("You replied another way today")).toBeTruthy();
    expect(within(item).queryByText("Saved to Dana's record")).toBeNull();

    fireEvent.click(within(item).getByRole("button", { name: "Change reminder" }));
    const dialog = await screen.findByRole("dialog", { name: "Change reminder" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Tomorrow" }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Save reminder" }));
    });
    await waitFor(() =>
      expect(calls.find((call) => call.url === "/api/crm/followups")?.body).toMatchObject({
        kind: "conversation",
        id: yourMove.id,
        action: "snooze",
        until: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      }),
    );
  });

  it("offers Replied elsewhere only where a reply is owed", async () => {
    rows = [waitingRow({ due_on: nextDay() })];
    stubServer();
    renderToday();
    await openQueue("Upcoming");
    const item = await card("Dana Reyes");
    expect(within(item).getByText(waitingOn("Dana Reyes"))).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "Replied elsewhere" })).toBeNull();
  });
});

describe("when Today reloads", () => {
  /** A second card, in another list, with no email to load. */
  const jordan: TodayRow = {
    id: "00000000-0000-4000-8000-0000000000bb",
    kind: "person",
    title: "Jordan Ellis",
    bucket: null,
    state: "none",
    due_on: null,
    nudge_number: 0,
    reason: "Ready for a first conversation",
  };
  const quietLine =
    /^Couldn't refresh — showing what loaded at \d{1,2}:\d{2} [AP]M\. Trying again\.$/;

  it("keeps every card and the reply being typed when a reload fails", async () => {
    rows = [yourMove, jordan];
    let offline = false;
    stubServer(flakyOverview(() => offline));
    renderWorkspace();
    const item = await card("Dana Reyes");
    // Jordan waits at the side, under Start a conversation.
    openSide("Start a conversation");
    await screen.findByText("Jordan Ellis");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 40 seats is attached.</p>");

    offline = true;
    act(() => reload());

    // One quiet line instead of the same error in every list.
    await screen.findByText(quietLine);
    expect(screen.queryByText("Failed to fetch")).toBeNull();
    expect(item.isConnected).toBe(true);
    expect(screen.getByText("Jordan Ellis")).toBeTruthy();
    expect(replyText(item)).toContain("Pricing for 40 seats is attached.");
    expect(within(item).getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("tries again on its own and drops the line once a reload works", async () => {
    const timers = vi.spyOn(window, "setTimeout");
    let offline = false;
    stubServer(flakyOverview(() => offline));
    renderWorkspace();
    await card("Dana Reyes");
    offline = true;
    act(() => reload());
    await screen.findByText(quietLine);

    offline = false;
    const retry = timers.mock.calls.filter(([, ms]) => ms === 30_000).at(-1)?.[0];
    expect(typeof retry).toBe("function");
    act(() => (retry as () => void)());
    await waitFor(() => expect(screen.queryByText(quietLine)).toBeNull());
    expect((await card("Dana Reyes")).isConnected).toBe(true);
  });

  it("brings a half-typed reply back when its card moves to another list", async () => {
    stubServer();
    renderWorkspace();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 40 seats is attached.</p>");

    // Sync sorted the conversation again: it now waits in Needs review, at
    // the side under Review suggestions.
    rows = [
      { ...yourMove, bucket: "needs_review", state: "needs_review", not_sorted: true },
    ];
    act(() => reload());

    const needsReview = openSide("Review suggestions");
    const moved = (await within(needsReview).findAllByText("Dana Reyes"))[0].closest(
      "article",
    ) as HTMLElement;
    expect(moved.closest("details")).toBe(needsReview);
    expect(item.isConnected).toBe(false);
    await waitFor(() =>
      expect(replyText(moved)).toContain("Pricing for 40 seats is attached."),
    );
    expect(within(moved).getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("keeps a half-typed reply when Today closes and opens again", async () => {
    stubServer();
    renderWorkspace();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 40 seats is attached.</p>");

    fireEvent.click(screen.getByRole("button", { name: "People" }));
    await waitFor(() => expect(screen.queryAllByText("Dana Reyes")).toHaveLength(0));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));

    const back = await card("Dana Reyes");
    await waitFor(() =>
      expect(replyText(back)).toContain("Pricing for 40 seats is attached."),
    );
  });

  it("forgets a discarded reply", async () => {
    stubServer();
    renderWorkspace();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Discard this reply" }));
    await waitFor(() => expect(replyText(item)).toBe(""));

    fireEvent.click(screen.getByRole("button", { name: "People" }));
    await waitFor(() => expect(screen.queryAllByText("Dana Reyes")).toHaveLength(0));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    const back = await card("Dana Reyes");
    expect(within(back).getByRole("button", { name: "Reply" })).toBeTruthy();
    expect(back.querySelector(".crm-today-reply")).toBeNull();
  });

  it("puts a sent reply back in the box on Undo after Today reopens", async () => {
    stubServer();
    renderWorkspace();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));
    await within(item).findByText(waitingOn("Dana Reyes"));

    // Today closes and opens while the reply waits its minute in Outbox.
    outboxList = [queued(Date.now() + 40_000)];
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    await waitFor(() => expect(screen.queryAllByText("Dana Reyes")).toHaveLength(0));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    const waiting = await card("Dana Reyes");
    expect(within(waiting).getByText(waitingOn("Dana Reyes"))).toBeTruthy();
    fireEvent.click(within(waiting).getByRole("button", { name: "Undo" }));

    await waitFor(() =>
      expect(replyText()).toContain("Pricing for 40 seats is attached."),
    );
  });

  it("waits to refresh while a reply is being written, then catches up", async () => {
    stubServer();
    renderWorkspace();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    const before = overviewLoads();

    fireEvent.focus(window);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(overviewLoads()).toBe(before);

    fireEvent.click(within(item).getByRole("button", { name: "Minimize reply" }));
    await waitFor(() => expect(overviewLoads()).toBe(before + 1));
  });
});
