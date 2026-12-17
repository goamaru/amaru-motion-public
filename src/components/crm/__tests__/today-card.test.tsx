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
import type { FullMessage, InboxMessage } from "@/lib/google-gmail";
import { MOVE_TIMEOUT_MS } from "@/components/email/move-to-folder-dialog";
import type { TodayRow } from "@/lib/crm/types";
import { todayBuckets } from "@/lib/crm/types";
import { dayInNewYork } from "@/lib/crm/dates";
import { CrmProvider } from "../CrmProvider";
import { TodayView } from "../TodayView";
import { TodayCard } from "../TodayCard";
import { forgetLoadedThreads } from "../TodayEmail";
import { keepReply, keptReply } from "../TodayReply";
import { buttonClass } from "../ui/Field";

/* The Today card: who and what first, their words in a shaded box, one quiet
   note, and the actions on a strip along the bottom, with Reply as its one
   strong button. */

const dana = '"Dana Reyes" <dana@brightlab.org>';
const me = "Arturo Natella <arturo@goamaru.com>";
const danaId = "00000000-0000-4000-8000-000000000001";
const BrightLab = "00000000-0000-4000-8000-000000000002";
const samId = "00000000-0000-4000-8000-000000000003";
const leeId = "00000000-0000-4000-8000-000000000004";

function summary(
  message: Partial<InboxMessage> & Pick<InboxMessage, "id">,
): InboxMessage {
  return {
    threadId: "thread-1",
    from: dana,
    to: me,
    subject: "Pricing for the toolkit pilot",
    snippet: "",
    date: "Sun, 12 Oct 2026 16:12:00 -0400",
    isRead: true,
    labels: ["INBOX"],
    ...message,
  };
}

function full(message: Partial<FullMessage> & Pick<FullMessage, "id">): FullMessage {
  return {
    ...summary(message),
    body: "",
    attachments: [],
    messageId: `<${message.id}@mail.test>`,
    cc: "",
    ...message,
  };
}

const asked =
  "<p>Could you send pricing for 40 seats? Our board meets on the 22nd.</p>";
/** Gmail's own quote of Dana's message, as it saves it under a reply. */
const danaQuote =
  '<div class="gmail_quote"><div class="gmail_attr">On Sun, Dana wrote:</div>' +
  `<blockquote class="gmail_quote">${asked}</blockquote></div>`;

const summaries = [
  summary({
    id: "m1",
    snippet: "Thanks, reviewing with Sam",
    date: "Wed, 01 Oct 2026 10:00:00 -0400",
  }),
  summary({ id: "m2", snippet: "Could you send pricing for 40 seats?" }),
];
const thread = [
  full({
    id: "m1",
    snippet: "Thanks, reviewing with Sam",
    body: "<p>Thanks, reviewing with Sam.</p>",
    date: "Wed, 01 Oct 2026 10:00:00 -0400",
  }),
  full({ id: "m2", snippet: "Could you send pricing for 40 seats?", body: asked }),
];
/** A reply saved as a Gmail draft in the conversation. */
const draftMessage = full({
  id: "m3",
  draftId: "d-1",
  from: me,
  to: dana,
  subject: "Re: Pricing for the toolkit pilot",
  labels: ["DRAFT"],
  snippet: "Draft words",
  body: `<p>Draft words</p>${danaQuote}`,
  date: "Mon, 13 Oct 2026 09:00:00 -0400",
});
/** The draft as GET /api/email/drafts/d-1 returns it. */
const savedDraft = (patch: Record<string, unknown> = {}) => ({
  draftId: "d-1",
  mode: "reply",
  to: dana,
  cc: "",
  bcc: "",
  subject: "Re: Pricing for the toolkit pilot",
  body: `<p>Draft words</p>${danaQuote}`,
  threadId: "thread-1",
  inReplyTo: "<m2@mail.test>",
  references: "<m2@mail.test>",
  attachments: [],
  ...patch,
});
/** The conversation with that draft in it, as both Gmail reads give it. */
const withDraft = {
  "GET /api/email/thread/thread-1?view=summary": () =>
    json([
      ...summaries,
      summary({ id: "m3", from: me, to: dana, labels: ["DRAFT"], snippet: "Draft words" }),
    ]),
  "GET /api/email/thread/thread-1": () => json([...thread, draftMessage]),
};

const gmailLabels = [
  { id: "INBOX", name: "INBOX", type: "system" },
  { id: "Label_2", name: "Partnerships", type: "user" },
  { id: "Label_1", name: "Clients", type: "user" },
];

const notice =
  "This conversation already has a saved draft. Open it in Email to keep working on it.";

/* Previews are remembered for the whole session by conversation and last
   message, so each test's conversation has a last message of its own: two
   days before now, a millisecond apart from the last test's. */
let serial = 0;
let lastMessageAt = "";
const today = () => dayInNewYork();

/** A reply Arturo owes Dana, at BrightLab, who wrote two days ago. */
function yourMove(patch: Partial<TodayRow> = {}): TodayRow {
  return {
    id: "00000000-0000-4000-8000-0000000000aa",
    kind: "conversation",
    title: "Pricing for the toolkit pilot",
    channel: "email",
    external_id: "thread-1",
    last_message_at: lastMessageAt,
    last_inbound_at: lastMessageAt,
    people: [
      { id: danaId, name: "Dana Reyes", company: { id: BrightLab, name: "BrightLab" } },
    ],
    not_sorted: false,
    bucket: "your_move",
    state: "your_move",
    due_on: today(),
    nudge_number: 0,
    reason: "A human reply needs your response",
    context: {
      elapsed: "Their last message was 2 days ago.",
      summary: "Dana asked for pricing for 40 seats.",
      why: "Their latest message needs your response.",
    },
    draft_ids: [],
    deal_id: null,
    replied_at: null,
    replied_another_way: false,
    reply_saved: false,
    reminder_if_replied: "2026-10-27",
    ...patch,
  };
}

/** Arturo's second follow-up to Dana, due today. */
function followUp(patch: Partial<TodayRow> = {}): TodayRow {
  return yourMove({
    id: "00000000-0000-4000-8000-0000000000bb",
    bucket: "follow_up",
    state: "waiting",
    due_on: today(),
    nudge_number: 2,
    reason: "Follow-up 2 of 3",
    replied_at: "2026-10-13T15:00:00.000Z",
    context: {
      elapsed: "You last reached out 9 days ago.",
      summary: "You sent Dana the pricing.",
      why: "No newer human reply is recorded. Your second follow-up is due.",
    },
    ...patch,
  });
}

/** A recap of yesterday's meeting with Dana, due today. */
function recap(patch: Partial<TodayRow> = {}): TodayRow {
  return {
    id: "meeting-recap",
    kind: "meeting",
    title: "Program planning",
    bucket: "follow_up",
    state: "waiting",
    due_on: today(),
    nudge_number: 0,
    reason: "Suggested meeting recap",
    people: [{ id: danaId, name: "Dana Reyes" }],
    meeting: {
      starts_at: "2026-10-21T14:00:00.000Z",
      ends_at: "2026-10-21T15:00:00.000Z",
    },
    context: { elapsed: "Meeting on 2026-10-21", summary: null, why: "Suggested from your calendar." },
    ...patch,
  };
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function overview(list: TodayRow[]) {
  return {
    buckets: Object.fromEntries(
      todayBuckets.map((bucket) => {
        const items = list.filter((row) => (row.bucket ?? "not_contacted") === bucket);
        return [bucket, { items, total: items.length, counts: {}, nextOffset: null }];
      }),
    ),
  };
}

const queued = () => ({
  id: "out-1",
  to: dana,
  cc: null,
  subject: "Re: Pricing for the toolkit pilot",
  attachments: [],
  status: "queued",
  threadId: "thread-1",
  sendAt: new Date(Date.now() + 60_000).toISOString(),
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

function stubServer(
  overrides: Record<string, (init?: RequestInit) => Response | Promise<Response>> = {},
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    const key = `${method} ${url}`;
    if (overrides[key]) return overrides[key](init);
    if (url === "/api/crm/today?view=overview") return json(overview(rows));
    if (url.startsWith("/api/crm/today?"))
      return json({ items: [], total: 0, counts: {}, nextOffset: null });
    if (url === "/api/email/thread/thread-1?view=summary") return json(summaries);
    if (url === "/api/email/thread/thread-1") return json(thread);
    if (key === "GET /api/email/outbox") return json([]);
    if (key === "POST /api/crm/followups") return json({ ok: true, undo_id: "undo-1" });
    if (key === "POST /api/crm/followups/undo-1/undo") return json({ ok: true });
    if (key === `GET /api/crm/records/people/${danaId}`)
      return json({ id: danaId, name: "Dana Reyes", identities: [], notes: "", draft_ids: [], deals: [] });
    if (key === `GET /api/crm/records/companies/${BrightLab}`)
      return json({ id: BrightLab, name: "BrightLab", notes: "", website: null });
    if (key === "GET /api/email/labels") return json(gmailLabels);
    if (key === "POST /api/email/actions") return json({ ok: true });
    if (key === "GET /api/email/drafts/d-1") return json(savedDraft());
    if (key === "PATCH /api/email/drafts/d-1") return json({ draftId: "d-1", messageId: "msg-d-1b" });
    if (key === "POST /api/email/drafts/d-1/schedule") return json(queued(), 201);
    if (key === "DELETE /api/email/drafts/d-1") return json({ ok: true });
    if (key === "POST /api/email/drafts") return json({ draftId: "draft-2" }, 201);
    if (key === "POST /api/email/outbox") return json(queued(), 201);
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

/** Opens a queue's tab: Due today holds the follow-ups due today. */
async function openQueue(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));
}

/** Opens a folded group in Today's side column. */
async function openSide(name: string) {
  const group = (await screen.findByText(name)).closest("details") as HTMLElement;
  fireEvent.click(group.querySelector("summary")!);
  return group;
}

/** One card on its own, as the Today page will place it. */
function renderCard(row: TodayRow) {
  const onAnswered = vi.fn();
  render(
    <CrmProvider>
      <div id="crm-app">
        <TodayCard row={row} onAnswered={onAnswered} />
      </div>
    </CrmProvider>,
  );
  return onAnswered;
}

/** The card that names this person (or, with no people, says this title). */
async function card(name: string) {
  return (await screen.findAllByText(name))[0].closest("article") as HTMLElement;
}

/** The newest message's words on a card, once Gmail has given them. */
function wordsOf(item: HTMLElement) {
  return waitFor(() => {
    const words = item.querySelector<HTMLElement>(".crm-card-words");
    if (!words) throw new Error("No words box yet");
    return words;
  });
}

/** What a button is called: its label, or failing that its text. */
const nameOf = (button: HTMLElement) =>
  button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "";
const buttonsIn = (scope: Element | null) =>
  within(scope as HTMLElement).queryAllByRole("button").map(nameOf);

const requests = (method: string, url: string) =>
  calls.filter((call) => call.method === method && call.url === url);
const overviewLoads = () => requests("GET", "/api/crm/today?view=overview").length;

/** What the reply box on this card holds. */
function replyText(scope: ParentNode) {
  return scope.querySelector('.crm-today-reply [contenteditable="true"]')?.textContent ?? "";
}

async function typeReply(scope: HTMLElement, html: string) {
  const editor = await waitFor(() => {
    const found = scope.querySelector<HTMLElement>(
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

/** Every request the card made of Email ("motion:crm-email"). */
function emailRequests() {
  const seen: Array<Record<string, unknown>> = [];
  const listen = (event: Event) => seen.push((event as CustomEvent).detail);
  window.addEventListener("motion:crm-email", listen);
  stopListening.push(() => window.removeEventListener("motion:crm-email", listen));
  return seen;
}
let stopListening: Array<() => void> = [];

beforeEach(() => {
  calls = [];
  serial += 1;
  lastMessageAt = new Date(Date.now() - 2 * 86_400_000 - serial).toISOString();
  rows = [yourMove()];
  window.localStorage.clear();
});
afterEach(() => {
  stopListening.forEach((stop) => stop());
  stopListening = [];
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  forgetLoadedThreads();
});

describe("the Today card", () => {
  it("leads with who, what and their words, and drops the repeated lines", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    const who = item.querySelector(".crm-card-who") as HTMLElement;
    expect(who.querySelector(".crm-avatar")?.textContent).toBe("DR");
    expect(who.querySelector(".crm-avatar")?.getAttribute("aria-hidden")).toBe("true");
    expect(within(who).getByRole("button", { name: "Dana Reyes" })).toBeTruthy();
    expect(within(who).getByRole("button", { name: "BrightLab" })).toBeTruthy();
    expect(who.querySelector(".crm-card-when")?.textContent).toBe("2 days ago");

    const subject = item.querySelector(".crm-card-subject") as HTMLElement;
    expect(subject.textContent).toBe("Pricing for the toolkit pilot");
    expect(subject.querySelector("svg")).toBeTruthy();

    const words = await wordsOf(item);
    expect(words.textContent).toBe("Could you send pricing for 40 seats?");
    // Their words are its name, as they read on screen.
    expect(words.getAttribute("aria-label")).toBeNull();
    expect(words.getAttribute("title")).toBe("Show the whole conversation");
    expect(
      within(item).getByRole("button", { name: "Could you send pricing for 40 seats?" }),
    ).toBe(words);
    // Who, then what, then their words.
    expect(who.compareDocumentPosition(subject) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(subject.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(within(item).queryByText(/Reply to Dana/)).toBeNull();
    expect(within(item).queryByText(/Their last message was/)).toBeNull();
    expect(within(item).queryByText(/needs your response/)).toBeNull();
    expect(within(item).queryByText("Dana asked for pricing for 40 seats.")).toBeNull();
    // A reply owed needs no note: their words say it.
    expect(item.querySelector(".crm-card-note")).toBeNull();
  });

  it("has one solid button, Reply, in the primary colours", async () => {
    rows = [
      yourMove(),
      followUp({
        external_id: "thread-2",
        people: [{ id: samId, name: "Sam Ortiz" }],
      }),
    ];
    stubServer();
    renderToday();
    const reply = await card("Dana Reyes");
    expect(
      [...reply.querySelectorAll(".crm-btn-primary")].map((button) => button.textContent),
    ).toEqual(["Reply"]);

    // With the reply box open, the box's Send is the strong button.
    fireEvent.click(within(reply).getByRole("button", { name: "Reply" }));
    await within(reply).findByRole("button", { name: "Send" });
    expect(reply.querySelector(".crm-btn-primary")).toBeNull();

    // A follow-up, under Due today, says Follow up.
    await openQueue("Due today");
    const follow = await card("Sam Ortiz");
    expect(
      [...follow.querySelectorAll(".crm-btn-primary")].map((button) => button.textContent),
    ).toEqual(["Follow up"]);
  });

  it("opens the person from anywhere on the top row", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");

    // The company is a link of its own, which doesn't also open the person.
    fireEvent.click(within(item).getByRole("button", { name: "BrightLab" }));
    await waitFor(() =>
      expect(requests("GET", `/api/crm/records/companies/${BrightLab}`)).toHaveLength(1),
    );
    expect(requests("GET", `/api/crm/records/people/${danaId}`)).toHaveLength(0);

    fireEvent.click(item.querySelector(".crm-card-who")!);
    await waitFor(() =>
      expect(requests("GET", `/api/crm/records/people/${danaId}`)).toHaveLength(1),
    );
  });

  it("opens the conversation in place from their words", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(await wordsOf(item));

    // The whole newest message, and the earlier one folded above it.
    expect(await within(item).findByText(/Our board meets on the 22nd/)).toBeTruthy();
    expect(within(item).getByText("Thanks, reviewing with Sam")).toBeTruthy();
    expect(item.querySelector(".crm-card-words")).toBeNull();
    const hide = within(item).getByRole("button", { name: "Hide email" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    // Focus stays on the card, on the button that folds it away again.
    expect(document.activeElement).toBe(hide);

    fireEvent.click(hide);
    expect(within(item).queryByText(/Our board meets on the 22nd/)).toBeNull();
    expect((await wordsOf(item)).textContent).toBe("Could you send pricing for 40 seats?");
  });

  it("lays out both action rows, with no Archive", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    const first = item.querySelector(".crm-card-actions .crm-card-row1");
    const second = item.querySelector(".crm-card-actions .crm-card-row2");
    expect(buttonsIn(first)).toEqual(["Reply", "Show email", "Snooze"]);
    expect(buttonsIn(second?.querySelector(".crm-card-resolve") ?? null)).toEqual([
      "Replied elsewhere",
      "Done",
      "No action needed",
      "Not interested",
    ]);
    // Spam comes after them, before the Gmail actions: on a phone it starts
    // their line.
    expect(buttonsIn(second)).toEqual([
      "Replied elsewhere",
      "Done",
      "No action needed",
      "Not interested",
      "Spam",
      "Move to folder",
      "Delete",
      "Open in Email",
    ]);
    expect(buttonsIn(second?.querySelector(".crm-card-mail") ?? null)).toEqual([
      "Move to folder",
      "Delete",
      "Open in Email",
    ]);

    const row2 = within(second as HTMLElement);
    expect(row2.getByRole("button", { name: "Replied elsewhere" }).getAttribute("title")).toBe(
      "You answered by phone, a booking link or a new email",
    );
    expect(row2.getByRole("button", { name: "Done" }).getAttribute("title")).toBe(
      "No more reminders unless they write again",
    );
    expect(row2.getByRole("button", { name: "Spam" }).getAttribute("title")).toBe(
      "Stop tracking them, block them and move this email to Gmail's Spam.",
    );
    expect(row2.getByRole("button", { name: "No action needed" }).getAttribute("title")).toBe(
      "No more reminders for this email, even if they write again. They stay in your CRM.",
    );
    // The icons' tips name them, and Delete's says what it will do.
    for (const [name, short, tip] of [
      ["Move to folder", "Move", "Move to folder"],
      ["Delete", "Delete", "Move to Trash. You won't be reminded about it again."],
      ["Open in Email", "Open in Email", "Open in Email"],
    ]) {
      const button = row2.getByRole("button", { name });
      expect(button.getAttribute("title")).toBe(tip);
      expect(button.querySelector(".crm-btn-label")?.textContent).toBe(short);
    }
    expect(within(item).queryByRole("button", { name: /archive/i })).toBeNull();
  });

  it("offers Replied elsewhere only where a reply is owed", async () => {
    rows = [followUp()];
    stubServer();
    renderToday();
    await openQueue("Due today");
    const item = await card("Dana Reyes");
    expect(within(item).getByRole("button", { name: "Done" })).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "Replied elsewhere" })).toBeNull();
  });

  it("marks it Done, with Undo", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Done" }));

    await waitFor(() =>
      expect(requests("POST", "/api/crm/followups")[0]?.body).toEqual({
        kind: "conversation",
        id: rows[0].id,
        action: "done",
      }),
    );
    const toast = await screen.findByText("Done. It comes back if they write again.");
    // The toast carries Undo; the card has no Undo link of its own.
    expect(within(item).queryByRole("button", { name: "Undo" })).toBeNull();
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(requests("POST", "/api/crm/followups/undo-1/undo")).toHaveLength(1),
    );
  });

  it("says what Not interested did, with Undo", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Not interested" }));
    await waitFor(() =>
      expect(requests("POST", "/api/crm/followups")[0]?.body).toMatchObject({
        action: "not_interested",
      }),
    );
    const toast = await screen.findByText(
      "Marked not interested. It comes back if they write again.",
    );
    expect(within(toast).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("asks who Spam stops tracking, ticks whoever wrote, and offers Undo", async () => {
    const choices = `GET /api/crm/never-track/conversation/${yourMove().id}`;
    stubServer({
      [choices]: () =>
        json({
          people: [
            {
              id: danaId,
              name: "Dana Reyes",
              emails: ["dana.reyes@gmail.com", "dana@brightlab.org"],
              wrote: true,
            },
            { id: samId, name: "Sam Ortiz", emails: ["sam@brightlab.org"], wrote: false },
          ],
          domains: [{ domain: "brightlab.org", others: 3 }],
        }),
      "POST /api/crm/never-track/conversation": () =>
        json({
          undo_id: "spam-1",
          entries: ["dana.reyes@gmail.com", "dana@brightlab.org"],
          blocked: ["dana.reyes@gmail.com", "dana@brightlab.org"],
        }),
      "POST /api/crm/never-track/spam-1/undo": () => json({ ok: true, reread: false }),
    });
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Spam" }));
    const dialog = await screen.findByRole("dialog", { name: "Mark as spam?" });
    const dana = (await within(dialog).findByRole("checkbox", {
      name: "Dana Reyes · dana.reyes@gmail.com, dana@brightlab.org",
    })) as HTMLInputElement;
    const sam = within(dialog).getByRole("checkbox", {
      name: "Sam Ortiz · sam@brightlab.org",
    }) as HTMLInputElement;
    const everyone = within(dialog).getByRole("checkbox", {
      name: "Everyone at brightlab.org · 3 other people in your CRM",
    }) as HTMLInputElement;
    expect([dana.checked, sam.checked, everyone.checked]).toEqual([true, false, false]);
    // With no one ticked there is nothing to do.
    const confirm = within(dialog).getByRole("button", { name: "Mark as spam" });
    fireEvent.click(dana);
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(dana);
    const loads = overviewLoads();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(requests("POST", "/api/crm/never-track/conversation")[0]?.body).toEqual({
        id: yourMove().id,
        people: [danaId],
        domains: [],
        block: true,
      }),
    );
    const toast = await screen.findByText(
      "dana.reyes@gmail.com and dana@brightlab.org are blocked. Their email goes to Gmail's Spam.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(overviewLoads()).toBeGreaterThan(loads));
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(requests("POST", "/api/crm/never-track/spam-1/undo")).toHaveLength(1),
    );
  });

  it("ticks everyone on a Spam conversation no one wrote in, and names a domain on its own", async () => {
    rows = [followUp()];
    stubServer({
      [`GET /api/crm/never-track/conversation/${followUp().id}`]: () =>
        json({
          people: [{ id: danaId, name: "Dana Reyes", emails: ["dana@brightlab.org"], wrote: false }],
          domains: [{ domain: "brightlab.org", others: 0 }],
        }),
      "POST /api/crm/never-track/conversation": () =>
        json({
          undo_id: "spam-2",
          entries: ["dana@brightlab.org", "brightlab.org"],
          blocked: ["dana@brightlab.org", "brightlab.org"],
        }),
    });
    renderToday();
    await openQueue("Due today");
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Spam" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      ((await within(dialog).findByRole("checkbox", {
        name: "Dana Reyes · dana@brightlab.org",
      })) as HTMLInputElement).checked,
    ).toBe(true);
    // No one else there: the domain says nothing more.
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Everyone at brightlab.org" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark as spam" }));
    await waitFor(() =>
      expect(requests("POST", "/api/crm/never-track/conversation")[0]?.body).toEqual({
        id: followUp().id,
        people: [danaId],
        domains: ["brightlab.org"],
        block: true,
      }),
    );
    expect(
      await screen.findByText(
        "dana@brightlab.org and everyone at brightlab.org are blocked. Their email goes to Gmail's Spam.",
      ),
    ).toBeTruthy();
  });

  it("moves the conversation to a folder and keeps the card", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    const loads = overviewLoads();

    fireEvent.click(within(item).getByRole("button", { name: "Move to folder" }));
    const dialog = await screen.findByRole("dialog", { name: "Move to folder" });
    fireEvent.click(await within(dialog).findByRole("button", { name: /Partnerships/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));

    const toast = await screen.findByText(
      "Moved to Partnerships in Gmail. The card stays here until you reply or close it.",
    );
    expect(requests("POST", "/api/email/actions").map((call) => call.body)).toEqual([
      {
        threadId: "thread-1",
        targetType: "thread",
        action: "move",
        addLabelIds: ["Label_2"],
        removeLabelIds: ["INBOX"],
      },
    ]);
    // Moving doesn't change the follow-up: the card stays, and nothing reloads.
    expect(item.isConnected).toBe(true);
    expect(requests("POST", "/api/crm/followups")).toHaveLength(0);
    expect(overviewLoads()).toBe(loads);

    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(requests("POST", "/api/email/actions")).toHaveLength(2));
    expect(requests("POST", "/api/email/actions")[1].body).toEqual({
      threadId: "thread-1",
      targetType: "thread",
      action: "move",
      addLabelIds: ["INBOX"],
      removeLabelIds: ["Label_2"],
    });
  });

  it("offers no Undo for a move back to Inbox", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Move to folder" }));
    const dialog = await screen.findByRole("dialog", { name: "Move to folder" });
    fireEvent.click(await within(dialog).findByRole("button", { name: /^Inbox/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));

    const toast = await screen.findByText(
      "Moved to Inbox in Gmail. The card stays here until you reply or close it.",
    );
    expect(within(toast).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("says why an Undo of a move didn't work", async () => {
    let moves = 0;
    stubServer({
      "POST /api/email/actions": () =>
        ++moves === 1
          ? json({ ok: true })
          : json({ error: "Gmail is busy. Try again in a minute." }, 500),
    });
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Move to folder" }));
    const dialog = await screen.findByRole("dialog", { name: "Move to folder" });
    fireEvent.click(await within(dialog).findByRole("button", { name: /Partnerships/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));
    const toast = await screen.findByText(/^Moved to Partnerships in Gmail/);

    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Gmail is busy. Try again in a minute.")).toBeTruthy();
  });

  it("says what a follow-up is about in one plain line", async () => {
    rows = [followUp()];
    stubServer();
    renderToday();
    await openQueue("Due today");
    const item = await card("Dana Reyes");
    const notes = item.querySelectorAll(".crm-card-note");
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toBe("Second of three follow-ups. No reply since Oct 13.");
    const when = item.querySelector(".crm-card-when");
    expect(when?.textContent).toBe("Due today");
    expect(when?.getAttribute("data-tone")).toBe("due");
    expect(within(item).queryByText(/No newer human reply is recorded/)).toBeNull();
    expect(within(item).queryByText(/You last reached out/)).toBeNull();
  });

  it("marks a draft in the conversation and opens it with Reply", async () => {
    stubServer(withDraft);
    renderToday();
    const item = await card("Dana Reyes");
    const chip = await within(item).findByText("Draft ready");
    expect(chip.tagName).toBe("SPAN");
    expect(chip.classList.contains("crm-chip")).toBe(true);
    expect(within(item).queryByRole("button", { name: "Draft ready" })).toBeNull();
    // Their words, not the draft's.
    expect((await wordsOf(item)).textContent).toBe("Could you send pricing for 40 seats?");

    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(replyText(item)).toBe("Draft words"));
    expect(requests("GET", "/api/email/drafts/d-1")).toHaveLength(1);
  });

  it("opens a draft from another conversation in Email", async () => {
    rows = [yourMove({ draft_ids: ["draft-9"] })];
    stubServer();
    const opened = emailRequests();
    renderToday();
    const item = await card("Dana Reyes");
    // The conversation's own read has no draft in it.
    await wordsOf(item);
    const chip = within(item).getByRole("button", { name: "Draft ready" });
    expect(chip.classList.contains("crm-chip")).toBe(true);
    expect(chip.getAttribute("title")).toBe("Opens your draft in Email");
    fireEvent.click(chip);
    expect(opened).toEqual([expect.objectContaining({ draftId: "draft-9" })]);
  });

  it("gives LinkedIn messages their own actions", async () => {
    rows = [
      yourMove({
        id: "00000000-0000-4000-8000-0000000000cc",
        channel: "linkedin",
        external_id: "linkedin-1",
        title: "New message from Dana Reyes",
      }),
    ];
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    const subject = item.querySelector(".crm-card-subject") as HTMLElement;
    expect(subject.querySelector(".crm-chip.crm-chip-linkedin")?.textContent).toBe("LinkedIn");
    expect(subject.textContent).toBe("LinkedIn message");
    expect(item.querySelector(".crm-card-note")?.textContent).toBe(
      "Motion can't send LinkedIn messages. Reply there, then mark it done.",
    );
    const linkedIn = within(item).getByRole("link", { name: "Open LinkedIn" });
    expect(linkedIn.getAttribute("href")).toBe("https://www.linkedin.com/messaging/");
    expect(linkedIn.getAttribute("target")).toBe("_blank");
    expect(linkedIn.classList.contains("crm-btn-secondary")).toBe(true);
    expect(buttonsIn(item.querySelector(".crm-card-row1"))).toEqual(["Done"]);
    expect(buttonsIn(item.querySelector(".crm-card-row2"))).toEqual(["Snooze", "Not interested"]);
    for (const name of ["Reply", "Follow up", "Show email", "Move to folder", "Open in Email"])
      expect(within(item).queryByRole("button", { name })).toBeNull();
    expect(item.querySelector(".crm-card-words")).toBeNull();
    expect(calls.some((call) => call.url.startsWith("/api/email/thread/"))).toBe(false);

    fireEvent.click(within(item).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(requests("POST", "/api/crm/followups")[0]?.body).toMatchObject({
        action: "handled",
      }),
    );
  });

  it("gives a meeting recap its own actions", async () => {
    rows = [recap()];
    stubServer();
    renderToday();
    // A recap is a follow-up: due today, it waits under Due today.
    await openQueue("Due today");
    const item = await card("Dana Reyes");
    const subject = item.querySelector(".crm-card-subject") as HTMLElement;
    expect(subject.textContent).toBe("Program planning");
    expect(subject.querySelector("svg")).toBeTruthy();
    expect(item.querySelector(".crm-card-note")?.textContent).toBe(
      "You met on Wed, Oct 21. Anything to follow up?",
    );
    expect(buttonsIn(item.querySelector(".crm-card-row1"))).toEqual(["View meeting", "Snooze"]);
    expect(buttonsIn(item.querySelector(".crm-card-row2"))).toEqual(["Done"]);
    fireEvent.click(within(item).getByRole("button", { name: "View meeting" }));
    expect(await screen.findByRole("dialog", { name: "Program planning" })).toBeTruthy();
  });

  // Red is for what is due, so a link in the recap's dialog is ink, like the
  // card's other quiet controls.
  it("opens the calendar day from the recap with a link in ink, not red", async () => {
    rows = [recap()];
    stubServer();
    renderToday();
    await openQueue("Due today");
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "View meeting" }));
    const dialog = await screen.findByRole("dialog", { name: "Program planning" });

    const link = within(dialog).getByRole("link", { name: "Open calendar day" });
    expect(link.getAttribute("href")).toBe("https://calendar.google.com/calendar/u/0/r/day/2026/10/21");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noreferrer");
    expect(link.classList.contains("crm-ink-link")).toBe(true);
    // None of the red link's classes (buttonClass("link") is text-heat).
    for (const name of buttonClass("link").split(" ").filter((name) => /heat|accent|red/.test(name)))
      expect(link.classList.contains(name), name).toBe(false);
    expect([...link.classList].filter((name) => /heat|accent|red|rose/.test(name))).toEqual([]);
  });

  // Stored "Last, First": the record keeps it, Today reads it as people say it.
  it("reads a name stored Last, First as First Last on the waiting card and in the recap's dialog", async () => {
    const grace = { id: danaId, name: "Okafor, Grace" };
    stubServer();
    renderCard(
      yourMove({
        people: [grace, { id: samId, name: "Sam Ortiz" }],
        bucket: "coming_up",
        state: "waiting",
        due_on: "2026-10-21",
        reason: "Follow-up 1 of 3",
        user_confirmed: true,
        replied_at: new Date().toISOString(),
        reply_saved: true,
      }),
    );
    const item = await card("Grace Okafor");
    expect(item.classList.contains("crm-card-waiting")).toBe(true);
    expect(item.querySelector(".crm-card-names")?.textContent).toBe("Waiting on Grace Okafor, Sam Ortiz");
    expect(item.querySelector(".crm-avatar")?.textContent).toBe("GO");
    expect(within(item).getByRole("button", { name: "Grace Okafor" })).toBeTruthy();
    expect(screen.queryByText(/Okafor, Grace/)).toBeNull();
    cleanup();

    rows = [recap({ people: [grace, { id: samId, name: "Sam Ortiz" }] })];
    renderToday();
    await openQueue("Due today");
    const recapCard = await card("Grace Okafor");
    fireEvent.click(within(recapCard).getByRole("button", { name: "View meeting" }));
    const dialog = await screen.findByRole("dialog", { name: "Program planning" });
    expect(within(dialog).getByText("With Grace Okafor, Sam Ortiz")).toBeTruthy();
    expect(screen.queryByText(/Okafor, Grace/)).toBeNull();
    // Only the display changed: nothing was written under the record.
    expect(calls.filter((call) => call.method !== "GET" && call.url.startsWith("/api/crm/records/"))).toEqual([]);
  });

  it("keeps the waiting card's lines, with its actions in the two rows", async () => {
    stubServer();
    renderCard(
      yourMove({
        bucket: "coming_up",
        state: "waiting",
        due_on: "2026-10-21",
        reason: "Follow-up 1 of 3",
        user_confirmed: true,
        replied_at: new Date().toISOString(),
        reply_saved: true,
      }),
    );
    const item = await card("Dana Reyes");
    expect(item.classList.contains("crm-card-waiting")).toBe(true);
    expect(item.querySelector(".crm-card-names")?.textContent).toBe("Waiting on Dana Reyes");
    expect(item.querySelector(".crm-card-when")?.textContent).toBe("Reminder Oct 21");
    expect(within(item).getByText("You replied today")).toBeTruthy();
    expect(within(item).getByText("Reminder Wed, Oct 21 if Dana doesn't answer")).toBeTruthy();
    expect(within(item).getByText("Saved to Dana's record")).toBeTruthy();
    expect(buttonsIn(item.querySelector(".crm-card-row1"))).toEqual([
      "Show email",
      "Reply",
      "Change reminder",
    ]);
    expect(buttonsIn(item.querySelector(".crm-card-row2"))).toEqual([
      "Done",
      "Move to folder",
      "Delete",
      "Open in Email",
    ]);
    // A reply already sent: no words box and no note beside the lines.
    expect(item.querySelector(".crm-card-words")).toBeNull();
    expect(item.querySelector(".crm-card-note")).toBeNull();
  });

  it("asks Gmail for no preview on the waiting card", async () => {
    stubServer();
    renderCard(
      yourMove({
        bucket: "coming_up",
        state: "waiting",
        due_on: "2026-10-21",
        reason: "Follow-up 1 of 3",
        user_confirmed: true,
        replied_at: new Date().toISOString(),
        reply_saved: true,
      }),
    );
    const item = await card("Dana Reyes");
    expect(item.classList.contains("crm-card-waiting")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests("GET", "/api/email/thread/thread-1?view=summary")).toHaveLength(0);
    // Show email still reads the conversation.
    fireEvent.click(within(item).getByRole("button", { name: "Show email" }));
    expect(await within(item).findByText(/Our board meets on the 22nd/)).toBeTruthy();
  });
});

describe("no way round the draft binding", () => {
  /** A reply kept for thread-1, minimized and bound to the Gmail draft d-1. */
  function keepBoundReply() {
    keepReply("thread-1", {
      html: "<p>Draft words</p>",
      attachments: [],
      open: false,
      savedDraftId: "d-1",
      envelope: {
        threadId: "thread-1",
        to: dana,
        subject: "Re: Pricing for the toolkit pilot",
        inReplyTo: "<m2@mail.test>",
        references: "<m2@mail.test>",
        tail: danaQuote,
      },
      draftVersion: null,
      hold: null,
      outboxId: null,
    });
  }
  const unsorted = (patch: Partial<TodayRow> = {}) =>
    yourMove({ bucket: "needs_review", state: "needs_review", not_sorted: true, ...patch });

  it("offers no Open conversation on an unsorted card whose reply is a Gmail draft", async () => {
    keepBoundReply();
    rows = [
      unsorted(),
      unsorted({
        id: "00000000-0000-4000-8000-0000000000dd",
        external_id: "thread-2",
        people: [{ id: samId, name: "Sam Ortiz" }],
      }),
    ];
    stubServer();
    renderToday();
    // Unsorted conversations wait at the side, under Review suggestions.
    const review = await openSide("Review suggestions");
    // Nothing kept for Sam: his unsorted card opens the conversation in Email.
    const sam = await card("Sam Ortiz");
    expect(within(sam).getByRole("button", { name: "Open conversation" })).toBeTruthy();

    const item = await card("Dana Reyes");
    expect(item.closest("details")).toBe(review);
    expect(within(item).queryByRole("button", { name: "Open conversation" })).toBeNull();
    expect(within(item).queryByRole("button", { name: "Open in Email" })).toBeNull();
    // The way out is the box's own Open in Email, which saves first.
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    expect(await within(item).findByRole("button", { name: "Open in Email" })).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "Open conversation" })).toBeNull();
  });

  it("never opens the draft the box is bound to from its Draft ready chip", async () => {
    // Dana's drafts include this conversation's own, and Gmail can't give the
    // preview that would say the draft is here.
    rows = [yourMove({ draft_ids: ["d-1"] })];
    stubServer({
      "GET /api/email/thread/thread-1?view=summary": () =>
        json({ error: "Failed to fetch thread" }, 500),
      "GET /api/email/thread/thread-1": () => json([...thread, draftMessage]),
    });
    const opened = emailRequests();
    renderToday();
    const item = await card("Dana Reyes");
    await waitFor(() =>
      expect(requests("GET", "/api/email/thread/thread-1?view=summary")).toHaveLength(1),
    );
    // No box yet, so nothing to protect: the chip opens their draft.
    expect(within(item).getByRole("button", { name: "Draft ready" })).toBeTruthy();

    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(replyText(item)).toBe("Draft words"));
    const chip = within(item).getByText("Draft ready");
    expect(chip.tagName).toBe("SPAN");
    expect(within(item).queryByRole("button", { name: "Draft ready" })).toBeNull();
    fireEvent.click(chip);
    fireEvent.click(item.querySelector(".crm-card-subject")!);

    fireEvent.click(within(item).getByRole("button", { name: "Minimize reply" }));
    await waitFor(() => expect(within(item).queryByRole("button", { name: "Send" })).toBeNull());
    expect(within(item).getByText("Draft ready").tagName).toBe("SPAN");
    fireEvent.click(within(item).getByText("Draft ready"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(opened).toEqual([]);
  });

  it("opens the conversation's draft in Email from an unsorted card with no reply", async () => {
    rows = [unsorted()];
    stubServer(withDraft);
    const opened = emailRequests();
    renderToday();
    await openSide("Review suggestions");
    const item = await card("Dana Reyes");
    // No Reply here to open it with, so the chip does.
    const chip = await within(item).findByRole("button", { name: "Draft ready" });
    expect(chip.getAttribute("title")).toBe("Opens your draft in Email");
    expect(within(item).queryByRole("button", { name: "Reply" })).toBeNull();
    fireEvent.click(chip);
    expect(opened).toEqual([expect.objectContaining({ threadId: "thread-1" })]);
  });
});

describe("Review Focus", () => {
  it("still draws a card for a conversation with no people", async () => {
    rows = [yourMove({ people: [] })];
    stubServer();
    renderToday();
    const item = await card("Pricing for the toolkit pilot");
    const who = item.querySelector(".crm-card-who") as HTMLElement;
    expect(who.querySelector(".crm-avatar")).toBeNull();
    expect(who.querySelector(".crm-card-names")?.textContent).toBe("Pricing for the toolkit pilot");
    expect(within(who).queryAllByRole("button")).toHaveLength(0);
    expect(item.querySelector(".crm-card-subject")?.textContent).toBe(
      "Pricing for the toolkit pilot",
    );
    const words = await wordsOf(item);
    expect(
      within(item).getByRole("button", { name: "Could you send pricing for 40 seats?" }),
    ).toBe(words);
    expect(within(item).getByRole("button", { name: "Reply" })).toBeTruthy();
    expect(within(item).getByRole("button", { name: "Done" })).toBeTruthy();
    // No one to stop tracking.
    expect(within(item).queryByRole("button", { name: "Spam" })).toBeNull();

    // The top row has no one to open.
    fireEvent.click(who);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.some((call) => call.url.startsWith("/api/crm/records/"))).toBe(false);
  });

  it("lists everyone in a group thread", async () => {
    rows = [
      yourMove({
        people: [
          { id: danaId, name: "Dana Reyes", company: { id: BrightLab, name: "BrightLab" } },
          {
            id: samId,
            name: "Sam Ortiz",
            company: { id: "00000000-0000-4000-8000-000000000009", name: "Ortiz Group" },
          },
          { id: leeId, name: "Lee Park" },
        ],
      }),
    ];
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    const names = item.querySelector(".crm-card-names") as HTMLElement;
    // Every person a link of their own, then the lead person's company.
    expect(buttonsIn(names)).toEqual(["Dana Reyes", "Sam Ortiz", "Lee Park", "BrightLab"]);
    expect(names.textContent).toMatch(/^Dana Reyes, Sam Ortiz, Lee Park/);
    expect(within(item).queryByText("Ortiz Group")).toBeNull();
    expect(item.querySelector(".crm-avatar")?.textContent).toBe("DR");
    expect((await wordsOf(item)).textContent).toBe("Could you send pricing for 40 seats?");

    // A sentence names one person only when there is one.
    fireEvent.click(within(item).getByRole("button", { name: "Replied elsewhere" }));
    expect(
      await screen.findByText("Noted. Reminder Tue, Oct 27 if no one answers."),
    ).toBeTruthy();
  });

  it("draws no words box when Gmail can't give a preview", async () => {
    stubServer({
      "GET /api/email/thread/thread-1?view=summary": () =>
        json({ error: "Failed to fetch thread" }, 500),
    });
    renderToday();
    const item = await card("Dana Reyes");
    await waitFor(() =>
      expect(requests("GET", "/api/email/thread/thread-1?view=summary")).toHaveLength(1),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(item.querySelector(".crm-card-words")).toBeNull();
    expect(within(item).queryByRole("alert")).toBeNull();
    expect(item.querySelector(".crm-card-subject")?.textContent).toBe(
      "Pricing for the toolkit pilot",
    );
    expect(within(item).getByRole("button", { name: "Reply" })).toBeTruthy();

    fireEvent.click(within(item).getByRole("button", { name: "Show email" }));
    expect(await within(item).findByText(/Our board meets on the 22nd/)).toBeTruthy();
  });
});

describe("what the card tells the page", () => {
  it("says when a reply goes from the card", async () => {
    const row = yourMove();
    stubServer();
    const onAnswered = renderCard(row);
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply(item, "<p>Pricing for 40 seats is attached.</p>");
    expect(onAnswered).not.toHaveBeenCalled();
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onAnswered).toHaveBeenCalledWith(row, "sent"));
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it("says when it was answered elsewhere, once the CRM has it", async () => {
    const row = yourMove();
    let fail = true;
    stubServer({
      "POST /api/crm/followups": () =>
        fail ? json({ error: "Couldn't save that. Try again." }, 500) : json({ ok: true, undo_id: "undo-1" }),
    });
    const onAnswered = renderCard(row);
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Replied elsewhere" }));
    expect(await within(item).findByText("Couldn't save that. Try again.")).toBeTruthy();
    expect(onAnswered).not.toHaveBeenCalled();

    fail = false;
    fireEvent.click(within(item).getByRole("button", { name: "Replied elsewhere" }));
    await waitFor(() => expect(onAnswered).toHaveBeenCalledWith(row, "elsewhere"));
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });
});

describe("handing a reply to Email", () => {
  it("lets go of a reply handed to Email, and reads the conversation afresh next time", async () => {
    stubServer();
    const opened = emailRequests();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply(item, "<p>Pricing for 40 seats is attached.</p>");
    const reads = requests("GET", "/api/email/thread/thread-1").length;

    // The box's own Open in Email: the card's is out of the way while it's open.
    fireEvent.click(within(item).getByRole("button", { name: "Open in Email" }));
    await waitFor(() => expect(opened).toEqual([expect.objectContaining({ threadId: "thread-1" })]));
    expect(requests("POST", "/api/email/drafts")).toHaveLength(1);
    await waitFor(() => expect(item.querySelector(".crm-today-reply")).toBeNull());
    expect(keptReply("thread-1")).toBeNull();

    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await waitFor(() =>
      expect(requests("GET", "/api/email/thread/thread-1")).toHaveLength(reads + 1),
    );
  });

  it("keeps its own Open in Email hidden while the reply is a Gmail draft", async () => {
    stubServer(withDraft);
    const view = renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(replyText(item)).toBe("Draft words"));
    fireEvent.click(within(item).getByRole("button", { name: "Minimize reply" }));
    await waitFor(() => expect(within(item).queryByRole("button", { name: "Send" })).toBeNull());
    expect(within(item).queryByRole("button", { name: "Open in Email" })).toBeNull();
    expect(within(item).getByRole("button", { name: "Move to folder" })).toBeTruthy();

    // Still bound when Today opens again.
    view.unmount();
    renderToday();
    const back = await card("Dana Reyes");
    expect(keptReply("thread-1")?.savedDraftId).toBe("d-1");
    expect(within(back).getByRole("button", { name: "Move to folder" })).toBeTruthy();
    expect(within(back).queryByRole("button", { name: "Open in Email" })).toBeNull();
  });

  it("shows Open in Email again once Discard deletes the reply's draft and closes the box", async () => {
    stubServer(withDraft);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(replyText(item)).toBe("Draft words"));
    await waitFor(() => expect(keptReply("thread-1")?.savedDraftId).toBe("d-1"));
    fireEvent.click(within(item).getByRole("button", { name: "Discard this reply" }));
    await waitFor(() => expect(requests("DELETE", "/api/email/drafts/d-1")).toHaveLength(1));
    await waitFor(() => expect(item.querySelector(".crm-today-reply")).toBeNull());
    expect(await within(item).findByRole("button", { name: "Open in Email" })).toBeTruthy();
    expect(document.activeElement).toBe(within(item).getByRole("button", { name: "Reply" }));
    // Nothing is kept that would bring the deleted draft back with the next Reply.
    expect(keptReply("thread-1")).toBeNull();
  });

  it("shows Open in Email beside words that aren't a draft yet", async () => {
    stubServer();
    const opened = emailRequests();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply(item, "<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Minimize reply" }));
    fireEvent.click(await within(item).findByRole("button", { name: "Open in Email" }));
    expect(opened).toEqual([expect.objectContaining({ threadId: "thread-1" })]);
    // Nothing was saved to Gmail, and the words stay with the card.
    expect(requests("POST", "/api/email/drafts")).toHaveLength(0);
    expect(keptReply("thread-1")?.html).toBe("<p>Pricing for 40 seats is attached.</p>");
  });

  it("opens a draft the box can't hold in Email, and leaves the words in the box", async () => {
    stubServer({
      ...withDraft,
      "GET /api/email/drafts/d-1": () => json(savedDraft({ cc: "sam@brightlab.org" })),
    });
    const opened = emailRequests();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await within(item).findByText(notice);
    await typeReply(item, "<p>Pricing for 40 seats is attached.</p>");
    const reads = requests("GET", "/api/email/thread/thread-1").length;

    fireEvent.click(within(item).getByRole("button", { name: "Open draft in Email" }));
    expect(opened).toEqual([expect.objectContaining({ draftId: "d-1" })]);
    expect(replyText(item)).toBe("Pricing for 40 seats is attached.");
    expect(keptReply("thread-1")).toMatchObject({
      html: "<p>Pricing for 40 seats is attached.</p>",
      savedDraftId: null,
    });
    // Email may change the conversation: it is read afresh next time.
    fireEvent.click(within(item).getByRole("button", { name: "Show email" }));
    await waitFor(() =>
      expect(requests("GET", "/api/email/thread/thread-1")).toHaveLength(reads + 1),
    );
  });

  it("keeps answering through a resumed draft after Today opens again", async () => {
    stubServer(withDraft);
    const view = renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(replyText(item)).toBe("Draft words"));
    await typeReply(item, "<p>Draft words, with pricing for 40 seats.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Minimize reply" }));

    view.unmount();
    renderToday();
    const back = await card("Dana Reyes");
    fireEvent.click(within(back).getByRole("button", { name: "Reply" }));
    await waitFor(() =>
      expect(replyText(back)).toBe("Draft words, with pricing for 40 seats."),
    );
    fireEvent.click(await within(back).findByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(requests("POST", "/api/email/drafts/d-1/schedule")).toHaveLength(1),
    );
    // Through the draft's own quote, not a fresh one.
    const sent = formOf(requests("PATCH", "/api/email/drafts/d-1").at(-1));
    expect(sent.htmlBody).toMatch(/^<p>Draft words, with pricing for 40 seats\.<\/p>/);
    expect(sent.htmlBody.endsWith(danaQuote)).toBe(true);
    expect(requests("POST", "/api/email/outbox")).toHaveLength(0);
  });
});

/* Discard on a card throws the reply away and closes the box, as the Email
   screen's Discard does. It used to empty the box and leave it open, so on an
   empty box it seemed to do nothing (Arturo, 2026-12-02). */
describe("Discard on the card", () => {
  it("closes the box and goes back to Reply, and the next Reply starts empty", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply(item, "<p>Pricing for 40 seats is attached.</p>");
    await waitFor(() => expect(keptReply("thread-1")?.html).toContain("Pricing for 40 seats"));
    fireEvent.click(within(item).getByRole("button", { name: "Discard this reply" }));

    await waitFor(() => expect(item.querySelector(".crm-today-reply")).toBeNull());
    const reply = within(item).getByRole("button", { name: "Reply" });
    expect(document.activeElement).toBe(reply);
    expect(keptReply("thread-1")).toBeNull();
    // Thrown away: the words don't come back with the next Reply.
    fireEvent.click(reply);
    await waitFor(() =>
      expect(item.querySelector('.crm-today-reply .read-reply-card [contenteditable="true"]')).not.toBeNull(),
    );
    expect(replyText(item)).toBe("");
  });

  it("closes an empty box", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await waitFor(() =>
      expect(item.querySelector('.crm-today-reply .read-reply-card [contenteditable="true"]')).not.toBeNull(),
    );
    fireEvent.click(within(item).getByRole("button", { name: "Discard this reply" }));

    await waitFor(() => expect(item.querySelector(".crm-today-reply")).toBeNull());
    expect(document.activeElement).toBe(within(item).getByRole("button", { name: "Reply" }));
  });

  it("keeps the box, words and all, when deleting its Gmail draft is called off", async () => {
    stubServer(withDraft);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(replyText(item)).toBe("Draft words"));
    fireEvent.click(within(item).getByRole("button", { name: "Discard this reply" }));

    await waitFor(() => expect(confirm).toHaveBeenCalledWith("Discard this draft permanently?"));
    expect(item.querySelector(".crm-today-reply")).not.toBeNull();
    expect(replyText(item)).toBe("Draft words");
    expect(requests("DELETE", "/api/email/drafts/d-1")).toHaveLength(0);
  });

  it("goes to Show email on an unsorted card, which offers Reply only for a reply begun", async () => {
    keepReply("thread-1", {
      html: "<p>Pricing for 40 seats is attached.</p>",
      attachments: [],
      open: true,
      savedDraftId: null,
      envelope: null,
      draftVersion: null,
      hold: null,
      outboxId: null,
    });
    rows = [yourMove({ bucket: "needs_review", state: "needs_review", not_sorted: true })];
    stubServer();
    renderToday();
    await openSide("Review suggestions");
    const item = await card("Dana Reyes");
    await waitFor(() => expect(replyText(item)).toBe("Pricing for 40 seats is attached."));
    fireEvent.click(within(item).getByRole("button", { name: "Discard this reply" }));

    await waitFor(() => expect(item.querySelector(".crm-today-reply")).toBeNull());
    expect(within(item).queryByRole("button", { name: "Reply" })).toBeNull();
    expect(document.activeElement).toBe(within(item).getByRole("button", { name: "Show email" }));
    expect(keptReply("thread-1")).toBeNull();
  });
});

/* Delete on a card: the conversation goes to Gmail's Trash, as the Email
   screen's Delete sends it, and the card closes as Done closes it. One Undo
   brings both back. */
describe("No action needed on the card", () => {
  const resolveOf = (item: HTMLElement) => buttonsIn(item.querySelector(".crm-card-resolve"));
  const unsorted = (patch: Partial<TodayRow> = {}) =>
    yourMove({ bucket: "needs_review", state: "needs_review", not_sorted: true, ...patch });
  const NO_ACTION = "No action needed";

  it("shows where their word is last, in place of Hide", async () => {
    stubServer();
    renderCard(yourMove());
    expect(resolveOf(await card("Dana Reyes"))).toEqual([
      "Replied elsewhere",
      "Done",
      NO_ACTION,
      "Not interested",
    ]);
    cleanup();

    renderCard(unsorted());
    const waiting = resolveOf(await card("Dana Reyes"));
    expect(waiting).toContain(NO_ACTION);
    expect(waiting).not.toContain("Hide");
  });

  it("doesn't show where his word is last, or no one has written: their answer is what he wants", async () => {
    stubServer();
    for (const row of [
      followUp(),
      unsorted({ replied_at: "2026-10-13T15:00:00.000Z" }),
      yourMove({ last_inbound_at: null }),
    ]) {
      renderCard(row);
      const item = await card("Dana Reyes");
      expect(within(item).queryByRole("button", { name: NO_ACTION })).toBeNull();
      expect(within(item).queryByRole("button", { name: "Hide" })).toBeNull();
      cleanup();
    }
  });

  it("leaves Hide on a LinkedIn card, where a conversation is the person", async () => {
    stubServer();
    renderCard(
      unsorted({
        channel: "linkedin",
        external_id: "linkedin-1",
        title: "New message from Dana Reyes",
      }),
    );
    const item = await card("Dana Reyes");
    expect(within(item).getByRole("button", { name: "Hide" })).toBeTruthy();
    expect(within(item).queryByRole("button", { name: NO_ACTION })).toBeNull();
  });

  it("closes it for good, says the person stays, and offers Undo", async () => {
    stubServer();
    renderToday();
    const item = await card("Dana Reyes");
    const button = within(item).getByRole("button", { name: NO_ACTION });
    expect(button.getAttribute("title")).toBe(
      "No more reminders for this email, even if they write again. They stay in your CRM.",
    );
    fireEvent.click(button);
    await waitFor(() =>
      expect(requests("POST", "/api/crm/followups")[0]?.body).toEqual({
        kind: "conversation",
        id: rows[0].id,
        action: "no_action",
      }),
    );
    const toast = await screen.findByText(
      "No more reminders for this email. Dana stays in your CRM.",
    );
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(requests("POST", "/api/crm/followups/undo-1/undo")).toHaveLength(1),
    );
  });

  it("says They stay for several people, and no more with no one on the card", async () => {
    rows = [
      yourMove({
        people: [
          { id: danaId, name: "Dana Reyes" },
          { id: samId, name: "Sam Ortiz" },
        ],
      }),
    ];
    stubServer();
    renderToday();
    fireEvent.click(within(await card("Dana Reyes")).getByRole("button", { name: NO_ACTION }));
    expect(
      await screen.findByText("No more reminders for this email. They stay in your CRM."),
    ).toBeTruthy();
    cleanup();

    rows = [yourMove({ people: [] })];
    renderToday();
    fireEvent.click(
      within(await card("Pricing for the toolkit pilot")).getByRole("button", { name: NO_ACTION }),
    );
    expect(await screen.findByText("No more reminders for this email.")).toBeTruthy();
  });

  it("keeps the card and says why when the CRM refuses, as it does once he has written last", async () => {
    const refusal =
      "You wrote last in this conversation, so their answer will still show. Use Done to stop reminders.";
    stubServer({ "POST /api/crm/followups": () => json({ error: refusal }, 409) });
    renderToday();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: NO_ACTION }));
    expect(await within(item).findByText(refusal)).toBeTruthy();
    expect(item.isConnected).toBe(true);
  });
});

describe("Spam on the card: the move to Gmail's Spam and the block", () => {
  const TICK = "Move this email to Gmail's Spam and block them";
  const BLOCKED = "dana@brightlab.org is blocked. Their email goes to Gmail's Spam.";
  const one = { entries: ["dana@brightlab.org"], blocked: ["dana@brightlab.org"] };
  /** The box's choices for Dana's card, and a server that takes the press:
   * the card leaves Today, and Undo brings it back. */
  const spamServer = (
    answer: { entries: string[]; blocked?: string[] } = one,
    more: Parameters<typeof stubServer>[0] = {},
  ) => ({
    [`GET /api/crm/never-track/conversation/${yourMove().id}`]: () =>
      json({
        people: [
          { id: danaId, name: "Dana Reyes", emails: ["dana@brightlab.org"], wrote: true },
        ],
        domains: [{ domain: "brightlab.org", others: 0 }],
      }),
    "POST /api/crm/never-track/conversation": () => {
      rows = [];
      return json({ undo_id: "spam-1", ...answer });
    },
    "POST /api/crm/never-track/spam-1/undo": () => {
      rows = [yourMove()];
      return json({ ok: true, reread: false });
    },
    ...more,
  });
  const press = { id: yourMove().id, people: [danaId], domains: [] };
  const toSpam = {
    threadId: "thread-1",
    targetType: "thread",
    action: "move",
    addLabelIds: ["SPAM"],
    removeLabelIds: ["INBOX"],
  };
  const toInbox = { ...toSpam, addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] };
  /** What went to Never track and to Gmail, in order. */
  const posts = () =>
    calls
      .filter(
        (call) =>
          call.method === "POST" &&
          (call.url === "/api/email/actions" || call.url.startsWith("/api/crm/never-track")),
      )
      .map((call) => [call.url, call.body]);
  /** Opens the box on Dana's card, once its choices have loaded. */
  async function openBox(render: () => unknown = renderToday) {
    render();
    const item = await card("Dana Reyes");
    fireEvent.click(within(item).getByRole("button", { name: "Spam" }));
    const dialog = await screen.findByRole("dialog", { name: "Mark as spam?" });
    await within(dialog).findByRole("checkbox", { name: "Dana Reyes · dana@brightlab.org" });
    return { item, dialog };
  }
  const markAsSpam = (dialog: HTMLElement) =>
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark as spam" }));
  const tick = (dialog: HTMLElement) =>
    within(dialog).getByRole("checkbox", { name: TICK }) as HTMLInputElement;

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ticks the move and the block, under who and which domains, and says what each choice does", async () => {
    stubServer(spamServer());
    const { dialog } = await openBox();
    expect(
      within(dialog)
        .getAllByRole("checkbox")
        .map((box) => box.closest("label")?.textContent),
    ).toEqual(["Dana Reyes · dana@brightlab.org", "Everyone at brightlab.org", TICK]);
    expect(tick(dialog).checked).toBe(true);
    const on =
      "They're never added to the CRM again, and their new email goes to Gmail's Spam. To see it, open Spam in Gmail.";
    const off = "The email stays in Gmail. Undo right after, or later in Settings, Never track.";
    expect(within(dialog).getByText(on)).toBeTruthy();
    expect(within(dialog).queryByText(off)).toBeNull();

    fireEvent.click(tick(dialog));
    expect(within(dialog).getByText(off)).toBeTruthy();
    expect(within(dialog).queryByText(on)).toBeNull();
  });

  it("marks it as spam: Never track with the block first, then the move in Gmail, then one notice", async () => {
    let gmail!: (response: Response) => void;
    stubServer(
      spamServer(one, {
        "POST /api/email/actions": () =>
          new Promise<Response>((resolve) => {
            gmail = resolve;
          }),
      }),
    );
    const { item, dialog } = await openBox();
    markAsSpam(dialog);

    await waitFor(() =>
      expect(posts()).toEqual([
        ["/api/crm/never-track/conversation", { ...press, block: true }],
        ["/api/email/actions", toSpam],
      ]),
    );
    // While Gmail answers, the box waits and nothing is announced.
    expect(within(dialog).getByRole("button", { name: "Mark as spam" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.queryByText(BLOCKED)).toBeNull();

    gmail(json({ ok: true }));
    const toast = await screen.findByText(BLOCKED);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(item.isConnected).toBe(false));
    expect(within(toast).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("brings it all back with one Undo: the email to the Inbox first, then the people", async () => {
    stubServer(spamServer());
    const { dialog } = await openBox();
    markAsSpam(dialog);
    const toast = await screen.findByText(BLOCKED);
    await waitFor(() => expect(screen.queryByText("Dana Reyes")).toBeNull());

    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));

    expect(await card("Dana Reyes")).toBeTruthy();
    expect(posts().slice(2)).toEqual([
      ["/api/email/actions", toInbox],
      ["/api/crm/never-track/spam-1/undo", {}],
    ]);
    await waitFor(() => expect(screen.queryByText(BLOCKED)).toBeNull());
  });

  it("with the tick off, does exactly what Spam did before: no block, and nothing asked of Gmail", async () => {
    stubServer(spamServer({ entries: ["dana@brightlab.org"], blocked: [] }));
    const { dialog } = await openBox();
    fireEvent.click(tick(dialog));
    markAsSpam(dialog);

    const toast = await screen.findByText("dana@brightlab.org won't be added to the CRM again.");
    expect(posts()).toEqual([["/api/crm/never-track/conversation", press]]);
    expect(Object.keys(posts()[0][1] as object)).toEqual(["id", "people", "domains"]);

    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(requests("POST", "/api/crm/never-track/spam-1/undo")).toHaveLength(1),
    );
    expect(requests("POST", "/api/email/actions")).toHaveLength(0);
  });

  it("says they were already on the list when the tick is off and nothing was added", async () => {
    stubServer(spamServer({ entries: [], blocked: [] }));
    const { dialog } = await openBox();
    fireEvent.click(tick(dialog));
    markAsSpam(dialog);
    expect(await screen.findByText("They're already on your Never track list.")).toBeTruthy();
  });

  it("still stops tracking and blocks them when Gmail won't move the email, and says why", async () => {
    // Two hours ago, so Gmail's wait is over before the next test, and before
    // Delete's own refusal test, which sets its clock an hour back.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() - 7_200_000);
    const limited =
      "Gmail is temporarily rate-limiting this mailbox. Wait 30 seconds, then try again. Unfinished changes have not been confirmed.";
    stubServer(
      spamServer(one, {
        "POST /api/email/actions": () =>
          json({ error: limited, code: "GMAIL_QUOTA_EXCEEDED", retryAfterSeconds: 30 }, 429),
      }),
    );
    const { item, dialog } = await openBox();
    markAsSpam(dialog);

    const toast = await screen.findByText(
      `dana@brightlab.org is blocked. This email couldn't be moved to Gmail's Spam. ${limited}`,
    );
    // Never track and the block stand: the card is gone.
    await waitFor(() => expect(item.isConnected).toBe(false));
    expect(screen.queryByRole("dialog")).toBeNull();

    // Nothing went to Spam, so Undo has nothing to ask of Gmail.
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(requests("POST", "/api/crm/never-track/spam-1/undo")).toHaveLength(1),
    );
    expect(requests("POST", "/api/email/actions")).toHaveLength(1);
  });

  it("says the email couldn't be moved when Gmail gives no reason", async () => {
    stubServer(
      spamServer(one, {
        "POST /api/email/actions": () => new Response("Bad gateway", { status: 502 }),
      }),
    );
    const { dialog } = await openBox();
    markAsSpam(dialog);
    expect(
      await screen.findByText(
        "dana@brightlab.org is blocked. This email couldn't be moved to Gmail's Spam.",
      ),
    ).toBeTruthy();
  });

  it("says so when Gmail doesn't answer in time, and Undo still moves the email back", async () => {
    stubServer(
      spamServer(one, {
        // The move to Spam never answers; the move back does.
        "POST /api/email/actions": (init) =>
          String(init?.body).includes('"addLabelIds":["SPAM"]')
            ? new Promise<Response>(() => {})
            : json({ ok: true }),
      }),
    );
    const { dialog } = await openBox();

    vi.useFakeTimers({ shouldAdvanceTime: true });
    markAsSpam(dialog);
    await waitFor(() => expect(requests("POST", "/api/email/actions")).toHaveLength(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOVE_TIMEOUT_MS);
    });
    const toast = await screen.findByText(
      "dana@brightlab.org is blocked. Gmail didn't answer in time, so this email may not have moved to Gmail's Spam.",
    );
    vi.useRealTimers();

    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(posts().slice(2)).toEqual([
        ["/api/email/actions", toInbox],
        ["/api/crm/never-track/spam-1/undo", {}],
      ]),
    );
  });

  it("writes is for one entry and are for several, and says when they were blocked already", async () => {
    for (const [blocked, notice] of [
      [["brightlab.org"], "Everyone at brightlab.org is blocked. Their email goes to Gmail's Spam."],
      [
        ["dana@brightlab.org", "brightlab.org", "dana.reyes@gmail.com"],
        "dana@brightlab.org and 2 more are blocked. Their email goes to Gmail's Spam.",
      ],
      [[], "They're already blocked. Their email goes to Gmail's Spam."],
    ] as const) {
      rows = [yourMove()];
      stubServer(spamServer({ entries: [], blocked: [...blocked] }));
      const { dialog } = await openBox();
      markAsSpam(dialog);
      expect(await screen.findByText(notice)).toBeTruthy();
      cleanup();
    }
  });

  it("asks nothing of Gmail when Never track fails, and says why in the box", async () => {
    const refusal = "Pick people on this conversation.";
    stubServer(
      spamServer(one, {
        "POST /api/crm/never-track/conversation": () => json({ error: refusal }, 400),
      }),
    );
    const { item, dialog } = await openBox();
    markAsSpam(dialog);
    expect(await within(dialog).findByText(refusal)).toBeTruthy();
    expect(requests("POST", "/api/email/actions")).toHaveLength(0);
    expect(item.isConnected).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Mark as spam" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("says why when Gmail won't move the email back, and does the rest once it has", async () => {
    let tries = 0;
    stubServer(
      spamServer(one, {
        "POST /api/email/actions": (init) =>
          String(init?.body).includes('"addLabelIds":["INBOX"]') && tries++ === 0
            ? json({ error: "Backend Error" }, 500)
            : json({ ok: true }),
      }),
    );
    const { dialog } = await openBox();
    markAsSpam(dialog);
    fireEvent.click(within(await screen.findByText(BLOCKED)).getByRole("button", { name: "Undo" }));

    // Nothing is put back in the CRM while the email is still in Spam.
    const said = await screen.findByText("Backend Error");
    expect(requests("POST", "/api/crm/never-track/spam-1/undo")).toHaveLength(0);

    fireEvent.click(within(said).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(posts().slice(2)).toEqual([
        ["/api/email/actions", toInbox],
        ["/api/email/actions", toInbox],
        ["/api/crm/never-track/spam-1/undo", {}],
      ]),
    );
    expect(await card("Dana Reyes")).toBeTruthy();
  });

  it("does only what is left when Undo is pressed again after the people couldn't be put back", async () => {
    const failed = "Couldn't save that. Try again.";
    let tries = 0;
    stubServer(
      spamServer(one, {
        "POST /api/crm/never-track/spam-1/undo": () => {
          if (tries++ === 0) return json({ error: failed }, 500);
          rows = [yourMove()];
          return json({ ok: true, reread: false });
        },
      }),
    );
    const { dialog } = await openBox();
    markAsSpam(dialog);
    fireEvent.click(within(await screen.findByText(BLOCKED)).getByRole("button", { name: "Undo" }));

    const said = await screen.findByText(
      `The email is back in your Inbox, but they couldn't be put back in the CRM. ${failed}`,
    );
    fireEvent.click(within(said).getByRole("button", { name: "Undo" }));

    await waitFor(() =>
      expect(requests("POST", "/api/crm/never-track/spam-1/undo")).toHaveLength(2),
    );
    // The email was moved back once, not twice.
    expect(requests("POST", "/api/email/actions").map((call) => call.body)).toEqual([
      toSpam,
      toInbox,
    ]);
    expect(await card("Dana Reyes")).toBeTruthy();
  });

  it("blocks them on a card Gmail holds no conversation for, with nothing to move", async () => {
    const row = yourMove({ external_id: undefined });
    stubServer(spamServer());
    const { dialog } = await openBox(() => renderCard(row));
    expect(tick(dialog).checked).toBe(true);
    markAsSpam(dialog);
    expect(await screen.findByText(BLOCKED)).toBeTruthy();
    expect(posts()).toEqual([["/api/crm/never-track/conversation", { ...press, block: true }]]);
  });
});

describe("Delete on the card", () => {
  const bo = {
    id: "00000000-0000-4000-8000-0000000000b1",
    name: "Bo Chen",
    company: { id: "00000000-0000-4000-8000-0000000000b2", name: "Acme" },
  };
  /** Bo Chen's out-of-office reply, the kind of email Delete is for. */
  const autoReply = (patch: Partial<TodayRow> = {}) =>
    yourMove({ title: "Automatic reply: Pricing for the toolkit pilot", people: [bo], ...patch });
  // Bo's word is last, so deleting it ends the conversation for good (D36).
  const DELETED = "Deleted. You won't be reminded about this conversation again.";
  const mailOf = (item: HTMLElement) => buttonsIn(item.querySelector(".crm-card-mail"));
  /** Done takes the card off Today, and its Undo puts it back. */
  const closing = {
    "POST /api/crm/followups": () => {
      rows = [];
      return json({ ok: true, undo_id: "undo-1" });
    },
    "POST /api/crm/followups/undo-1/undo": () => {
      rows = [autoReply()];
      return json({ ok: true });
    },
  };
  /** What went to Gmail and to the follow-up, in order. */
  const posts = () =>
    calls
      .filter(
        (call) =>
          call.method === "POST" &&
          (call.url === "/api/email/actions" || call.url.startsWith("/api/crm/followups")),
      )
      .map((call) => [call.url, call.body]);
  const trash = { threadId: "thread-1", targetType: "thread", action: "trash" };
  const untrash = { threadId: "thread-1", targetType: "thread", action: "untrash" };

  beforeEach(() => {
    rows = [autoReply()];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows on an email card, beside Move to folder, and on no card without an email", async () => {
    stubServer();
    renderCard(autoReply());
    expect(mailOf(await card("Bo Chen"))).toEqual(["Move to folder", "Delete", "Open in Email"]);
    cleanup();

    for (const row of [
      recap({ people: [bo] }),
      autoReply({
        id: "00000000-0000-4000-8000-0000000000cc",
        channel: "linkedin",
        external_id: "linkedin-1",
        title: "New message from Bo Chen",
      }),
      // An email conversation Gmail holds no thread for.
      autoReply({ external_id: undefined }),
    ]) {
      renderCard(row);
      const item = await card("Bo Chen");
      expect(within(item).queryByRole("button", { name: "Delete" })).toBeNull();
      cleanup();
    }
  });

  it("sends the conversation to Trash, then marks it done, and the card closes", async () => {
    let answer!: (response: Response) => void;
    stubServer({
      ...closing,
      "POST /api/email/actions": () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    renderToday();
    const item = await card("Bo Chen");
    fireEvent.click(within(item).getByRole("button", { name: "Delete" }));

    // No dialog first: Undo is the way back, as on the Email screen.
    expect(screen.queryByRole("dialog")).toBeNull();
    // While Gmail answers, nothing else on the card can close it.
    await waitFor(() =>
      expect(within(item).getByRole("button", { name: "Delete" })).toHaveProperty("disabled", true),
    );
    expect(within(item).getByRole("button", { name: "Done" })).toHaveProperty("disabled", true);
    expect(posts()).toEqual([["/api/email/actions", trash]]);

    answer(json({ ok: true }));
    const toast = await screen.findByText(DELETED);
    // Marked done only once the email is in Trash.
    expect(posts()).toEqual([
      ["/api/email/actions", trash],
      ["/api/crm/followups", { kind: "conversation", id: autoReply().id, action: "done" }],
    ]);
    await waitFor(() => expect(item.isConnected).toBe(false));
    expect(screen.queryByText("Bo Chen")).toBeNull();
    expect(within(toast).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("brings both back with one Undo: out of Trash first, then the Done undone", async () => {
    stubServer(closing);
    renderToday();
    fireEvent.click(within(await card("Bo Chen")).getByRole("button", { name: "Delete" }));
    const toast = await screen.findByText(DELETED);
    await waitFor(() => expect(screen.queryByText("Bo Chen")).toBeNull());

    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));

    expect(await card("Bo Chen")).toBeTruthy();
    expect(posts().slice(2)).toEqual([
      ["/api/email/actions", untrash],
      ["/api/crm/followups/undo-1/undo", {}],
    ]);
    await waitFor(() => expect(screen.queryByText(DELETED)).toBeNull());
  });

  it("keeps the card and says why when Gmail won't delete it, and marks nothing done", async () => {
    // An hour ago, so Gmail's wait is over before the next test.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() - 3_600_000);
    const limited =
      "Gmail is temporarily rate-limiting this mailbox. Wait 30 seconds, then try again. Unfinished changes have not been confirmed.";
    stubServer({
      ...closing,
      "POST /api/email/actions": () =>
        json({ error: limited, code: "GMAIL_QUOTA_EXCEEDED", retryAfterSeconds: 30 }, 429),
    });
    renderToday();
    const item = await card("Bo Chen");
    fireEvent.click(within(item).getByRole("button", { name: "Delete" }));

    // The Email screen's own words for a Delete Gmail refused.
    expect((await within(item).findByRole("alert")).textContent).toBe(limited);
    expect(requests("POST", "/api/crm/followups")).toHaveLength(0);
    expect(screen.queryByText(DELETED)).toBeNull();
    expect(item.isConnected).toBe(true);
    expect(within(item).getByRole("button", { name: "Delete" })).toHaveProperty("disabled", false);

    // Pressed again within the wait, it doesn't ask Gmail, and says how long is left.
    fireEvent.click(within(item).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(within(item).getByRole("alert").textContent).toBe(
        "Gmail is temporarily rate-limiting this mailbox. Wait 30 seconds, then try again.",
      ),
    );
    expect(requests("POST", "/api/email/actions")).toHaveLength(1);
    expect(requests("POST", "/api/crm/followups")).toHaveLength(0);
  });

  it("keeps the card when Gmail doesn't answer in time, and asks for Delete again", async () => {
    stubServer({ ...closing, "POST /api/email/actions": () => new Promise<Response>(() => {}) });
    renderToday();
    const item = await card("Bo Chen");

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(within(item).getByRole("button", { name: "Delete" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOVE_TIMEOUT_MS);
    });

    expect(within(item).getByRole("alert").textContent).toBe(
      "Gmail didn't answer in time, so it may be in Trash anyway. Press Delete again to finish.",
    );
    expect(requests("POST", "/api/crm/followups")).toHaveLength(0);
    expect(within(item).getByRole("button", { name: "Delete" })).toHaveProperty("disabled", false);
  });

  it("says so when the email went to Trash but the card couldn't be marked done, and Undo still takes it out", async () => {
    stubServer({
      "POST /api/crm/followups": () => json({ error: "Couldn't save that. Try again." }, 500),
    });
    renderToday();
    const item = await card("Bo Chen");
    fireEvent.click(within(item).getByRole("button", { name: "Delete" }));

    const toast = await screen.findByText(
      "The email is in Trash, but the card couldn't be marked done. Couldn't save that. Try again.",
    );
    expect(item.isConnected).toBe(true);
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(screen.queryByText(/^The email is in Trash/)).toBeNull());
    expect(posts()).toEqual([
      ["/api/email/actions", trash],
      ["/api/crm/followups", { kind: "conversation", id: autoReply().id, action: "done" }],
      ["/api/email/actions", untrash],
    ]);
  });

  it("says the email is out of Trash when Undo can't reopen the card, and then tries only the card", async () => {
    const changed = "This follow-up changed since that action. Review the current record instead.";
    stubServer({ ...closing, "POST /api/crm/followups/undo-1/undo": () => json({ error: changed }, 409) });
    renderToday();
    fireEvent.click(within(await card("Bo Chen")).getByRole("button", { name: "Delete" }));
    fireEvent.click(within(await screen.findByText(DELETED)).getByRole("button", { name: "Undo" }));

    const said = await screen.findByText(
      `The email is out of Trash, but the card couldn't come back. ${changed}`,
    );
    fireEvent.click(within(said).getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(requests("POST", "/api/crm/followups/undo-1/undo")).toHaveLength(2));
    expect(requests("POST", "/api/email/actions").map((call) => call.body)).toEqual([trash, untrash]);
  });

  it("waits while a reply is being written or sits in Outbox", async () => {
    stubServer();
    renderToday();
    const item = await card("Bo Chen");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply(item, "<p>Thanks, I'll write again when you're back.</p>");
    // Deleting would close the card under the reply.
    expect(mailOf(item)).toEqual(["Move to folder"]);

    // Minimized, its words are kept for the card, and Delete is back.
    fireEvent.click(within(item).getByRole("button", { name: "Minimize reply" }));
    await waitFor(() => expect(mailOf(item)).toEqual(["Move to folder", "Delete", "Open in Email"]));

    // A reply in Outbox waits its minute, and Delete waits with Move to folder.
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    fireEvent.click(await within(item).findByRole("button", { name: "Send" }));
    const sending = (await screen.findByText(/Sending in/)).closest("article") as HTMLElement;
    expect(mailOf(sending)).toEqual(["Open in Email"]);
  });

  it("waits while the reply is a Gmail draft in the conversation, which Trash would take too", async () => {
    stubServer(withDraft);
    renderToday();
    const item = await card("Bo Chen");
    // Until Reply takes the draft up, the card holds no reply.
    expect(mailOf(item)).toEqual(["Move to folder", "Delete", "Open in Email"]);
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(replyText(item)).toBe("Draft words"));
    fireEvent.click(within(item).getByRole("button", { name: "Minimize reply" }));
    await waitFor(() => expect(within(item).queryByRole("button", { name: "Send" })).toBeNull());

    expect(mailOf(item)).toEqual(["Move to folder"]);
  });

  it("says it comes back if they answer when his word is last", async () => {
    // He wrote to Bo last and is waiting: their answer must still show.
    rows = [
      autoReply({
        bucket: "follow_up",
        state: "waiting",
        reason: "Follow-up 1 of 3",
        replied_at: "2026-10-13T15:00:00.000Z",
      }),
    ];
    stubServer(closing);
    // On its own: Today files a follow-up under Due today.
    renderCard(rows[0]);
    const item = await card("Bo Chen");
    const button = within(item).getByRole("button", { name: "Delete" });
    expect(button.getAttribute("title")).toBe("Move to Trash. It comes back if they answer.");
    fireEvent.click(button);
    expect(await screen.findByText("Deleted. It comes back if they answer.")).toBeTruthy();
    // Trash, then closed as Done closes it: their answer reopens it.
    expect(posts()).toEqual([
      ["/api/email/actions", trash],
      ["/api/crm/followups", { kind: "conversation", id: autoReply().id, action: "done" }],
    ]);
  });

  it("is a button named Delete: Email's trash icon on a wide screen, a short label on a phone", async () => {
    stubServer();
    renderToday();
    const item = await card("Bo Chen");
    const button = within(item.querySelector(".crm-card-mail") as HTMLElement).getByRole("button", {
      name: "Delete",
    });
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    // Its hover tip says what it does; its name stays Delete.
    expect(button.getAttribute("title")).toBe(
      "Move to Trash. You won't be reminded about it again.",
    );
    expect(button.querySelector(".crm-btn-label")?.textContent).toBe("Delete");
    const icon = button.querySelector("svg");
    expect(icon?.classList.contains("lucide-trash-2")).toBe(true);
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    // Reached with Tab, and pressed with Enter or Space, as any button is.
    expect(button.hasAttribute("tabindex")).toBe(false);
    button.focus();
    expect(document.activeElement).toBe(button);
  });
});
