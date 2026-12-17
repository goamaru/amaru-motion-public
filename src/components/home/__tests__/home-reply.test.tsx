/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Activity } from "react";
import type { BriefingData, HomeFollowUp } from "@/lib/briefing";
import { todayBuckets, type TodayRow } from "@/lib/crm/types";
import type { FullMessage } from "@/lib/google-gmail";
import type { AttentionItem } from "@/lib/home/attention";
import { resetChanges } from "@/lib/home/changes";
import { CrmProvider } from "@/components/crm/CrmProvider";
import { forgetLoadedThreads } from "@/components/crm/TodayEmail";
import { keepReply, keptReply } from "@/components/crm/TodayReply";
import { TodayView } from "@/components/crm/TodayView";
import { AttentionList } from "../attention-list";
import { HomeView } from "../home-view";
import { resetSavedDraftsCache } from "../home-side";

/* Replying on Home: Today's reply box, right on a "Needs your attention" card, sent through the same 60-second Outbox.
   The real CRM provider is here, for its toast. Fetch is stubbed: nothing reaches Gmail, Outbox or the AI. */

const jane = '"Jane Doe" <jane@acme.example>';
const me = "Sam Lee <sam@motion.example>";

function full(message: Partial<FullMessage> & Pick<FullMessage, "id">): FullMessage {
  return {
    threadId: "thread-j",
    from: jane,
    to: me,
    subject: "Pilot pricing",
    snippet: "",
    date: "Tue, 27 Oct 2026 10:05:00 -0400",
    isRead: true,
    labels: ["INBOX"],
    body: "",
    attachments: [],
    messageId: `<${message.id}@mail.test>`,
    cc: "",
    ...message,
  };
}

// Jane's conversation, oldest first. The box answers her newest email.
const thread = [
  full({ id: "j1", snippet: "Thanks for the call", body: "<p>Thanks for the call.</p>", date: "Mon, 26 Oct 2026 09:00:00 -0400" }),
  full({ id: "j2", snippet: "Could you send pricing?", body: "<p>Could you send pricing for 12 seats? We decide on Friday.</p>" }),
];
/** When Jane's newest email came, as the CRM has it. */
const JANE_WROTE = "2026-10-27T14:05:00.000Z";

/** What the CRM's buttons read of a conversation: a sorted reply he owes, their word last. Say only what a test changes. */
const row = (id: string, name: string, thread: string | undefined, over: Partial<NonNullable<AttentionItem["actions"]>> = {}): NonNullable<AttentionItem["actions"]> => ({
  id, kind: "conversation", title: "Pilot pricing", channel: thread ? "email" : "linkedin", external_id: thread, bucket: "your_move",
  not_sorted: false, last_inbound_at: "2026-10-27", replied_at: null, reminder_if_replied: null, deal_id: null,
  people: [{ id: `p-${id}`, name }], ...over,
});

/** A card as the model makes it: Jane's email, waiting on a reply. Say only what a test changes. */
const card = (over: Partial<AttentionItem> = {}): AttentionItem => ({
  key: "crm-c1", kind: "reply", group: "requests", label: "Jane Doe · Pilot pricing", title: "Reply to Jane",
  detail: "Jane asked for pricing for 12 seats.", why: "They wrote today.", chip: { text: "Waiting on you", tone: "due" },
  target: { type: "thread", threadId: "thread-j" }, person: { id: "p1", name: "Jane Doe" }, task: null,
  actions: row("c1", "Jane Doe", "thread-j"),
  email: { threadId: "thread-j", lastMessageAt: JANE_WROTE, repliedAt: null, people: [{ id: "p1", name: "Jane Doe" }] },
  ...over,
});
const replyToJane = card();
const newFromBo = card({
  key: "crm-c2", label: "Bo Chen · Intro", title: "New email from Bo", chip: { text: "Not sorted yet", tone: "neutral" },
  target: { type: "thread", threadId: "thread-b" }, person: { id: "p2", name: "Bo Chen" },
  actions: row("c2", "Bo Chen", "thread-b", { bucket: "needs_review", not_sorted: true }),
  email: { threadId: "thread-b", lastMessageAt: JANE_WROTE, repliedAt: null, people: [{ id: "p2", name: "Bo Chen" }] },
});
const followUpLee = card({
  key: "crm-c3", kind: "follow_up", group: "follow_ups", label: "Lee Park · Renewal", title: "Follow up with Lee",
  target: { type: "thread", threadId: "thread-l" }, person: { id: "p3", name: "Lee Park" },
  actions: row("c3", "Lee Park", "thread-l", { bucket: "follow_up", replied_at: "2026-10-20T13:00:00.000Z" }),
  email: { threadId: "thread-l", lastMessageAt: JANE_WROTE, repliedAt: "2026-10-20T13:00:00.000Z", people: [{ id: "p3", name: "Lee Park" }] },
});
const hold = card({
  key: "hold-h1", kind: "hold", group: "holds", label: "Scheduling hold", title: "Hold for Acme", detail: "Confirm the time or release it.",
  why: null, chip: null, target: { type: "hold", id: "h1" }, person: null, actions: null, email: null,
});
const task = card({
  key: "task-t1", kind: "task", group: "tasks", label: "Task", title: "Send the proposal", detail: null, why: null, chip: null,
  target: { type: "task", id: "t1" }, person: null, task: { id: "t1", status: "pending" }, actions: null, email: null,
});
// A reminder with no email: a LinkedIn conversation. Its button opens the person.
const reminder = card({
  key: "crm-c4", kind: "follow_up", group: "reminders", label: "Bo Chen · Intro on LinkedIn", title: "Follow up with Bo",
  target: { type: "person", id: "p2" }, person: { id: "p2", name: "Bo Chen" },
  actions: row("c4", "Bo Chen", undefined, { bucket: "follow_up", last_inbound_at: null }), email: null,
});

const queued = (sendAt: number) => ({
  id: "out-1",
  to: jane,
  cc: null,
  subject: "Re: Pilot pricing",
  attachments: [],
  status: "queued",
  threadId: "thread-j",
  sendAt: new Date(sendAt).toISOString(),
  attempts: 0,
  lastError: null,
  nextRetryAt: null,
  sentAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
/** What GET /api/email/outbox lists. */
let outboxList: unknown[] = [];
/** How long Outbox holds a reply; below zero, it goes at once. */
let sendDelayMs = 60_000;
/** What Outbox answers once it has tried to send the reply. */
let delivered: () => unknown = () => ({ ...queued(Date.now()), status: "sent" });
/** The day /api/briefing answers, and the one it answers once Outbox has sent the reply. */
let day: BriefingData | null = null;
let dayAfterSend: BriefingData | null = null;

function stubServer(overrides: Record<string, (init?: RequestInit) => Response | Promise<Response>> = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      let body: unknown = init?.body;
      if (typeof body === "string") body = JSON.parse(body);
      calls.push({ url, method, body });
      const key = `${method} ${url}`;
      if (overrides[key]) return overrides[key](init);
      if (url === "/api/email/thread/thread-j") return json(thread);
      if (url.startsWith("/api/briefing")) return json(day);
      if (key === "GET /api/email/outbox") return json(outboxList);
      if (key === "POST /api/email/outbox") return json(queued(Date.now() + sendDelayMs), 201);
      if (key === "PATCH /api/email/outbox/out-1") return json({ ...queued(Date.now()), status: "cancelled" });
      if (key === "POST /api/email/outbox/process") {
        // Outbox sent it, and the CRM recorded it.
        if (dayAfterSend) day = dayAfterSend;
        return json({ processed: 1, items: [delivered()] });
      }
      if (key === "POST /api/email/drafts") return json({ draftId: "draft-1" }, 201);
      // Saved drafts, in Home's side column.
      if (url.startsWith("/api/email/drafts")) return json([]);
      return json({ items: [], total: 0, nextCursor: null });
    }),
  );
}

const opens = { onOpenHold: vi.fn(), onOpenTask: vi.fn(), onOpenCrm: vi.fn() };
const markDone = vi.fn(async () => true);
const replySent = vi.fn();

function showList(items: AttentionItem[]) {
  return render(
    <CrmProvider>
      <AttentionList items={items} failed={[]} {...opens} onMarkDone={markDone} onCardChanged={vi.fn()} onCardRestored={vi.fn()} onReplySent={replySent} onRetry={vi.fn()} />
    </CrmProvider>,
  );
}

/** Jane's conversation as Today lists it: your move. */
const janeToday: TodayRow = {
  id: "c1", kind: "conversation", title: "Pilot pricing", channel: "email", external_id: "thread-j",
  last_message_at: JANE_WROTE, people: [{ id: "p1", name: "Jane Doe" }], not_sorted: false, bucket: "your_move",
  state: "your_move", due_on: "2026-10-27", nudge_number: 0, reason: "A human reply needs your response",
  draft_ids: [], deal_id: null, replied_at: null, replied_another_way: false, reply_saved: false,
};
const todayOverview = () =>
  json({
    buckets: Object.fromEntries(
      todayBuckets.map((bucket) => {
        const items = bucket === "your_move" ? [janeToday] : [];
        return [bucket, { items, total: items.length, counts: {}, nextOffset: null }];
      }),
    ),
  });

/** The app keeps the CRM mounted, hidden, while Home shows (WorkbenchShell's Activity), and draws Home anew on each visit. */
const screens = (today: "visible" | "hidden", home: boolean) => (
  <CrmProvider>
    <Activity mode={today}>
      <div id="crm-app">
        <TodayView />
      </div>
    </Activity>
    {home && (
      <AttentionList items={[replyToJane]} failed={[]} {...opens} onMarkDone={markDone} onCardChanged={vi.fn()} onCardRestored={vi.fn()} onReplySent={replySent} onRetry={vi.fn()} />
    )}
  </CrmProvider>
);

/** Jane's card on Today, once Today has drawn it. */
const todayCard = () =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>("article.crm-card");
    if (!found) throw new Error("Today not drawn");
    return found;
  });

/** Outbox as it is: it lists a reply while it waits, and sends it only if it is still waiting when asked. */
function stubOutbox() {
  let waiting = false;
  stubServer({
    "GET /api/crm/today?view=overview": todayOverview,
    "POST /api/email/outbox": () => {
      const item = queued(Date.now() + sendDelayMs);
      waiting = true;
      outboxList = [item];
      return json(item, 201);
    },
    "PATCH /api/email/outbox/out-1": () => {
      waiting = false;
      outboxList = [];
      return json({ ...queued(Date.now()), status: "cancelled" });
    },
    "POST /api/email/outbox/process": () => {
      if (!waiting) return json({ processed: 0, items: [] });
      waiting = false;
      outboxList = [];
      return json({ processed: 1, items: [delivered()] });
    },
  });
}

/** Waits until a reply queued at `queuedAt` is due, and long enough after for a card to ask Outbox about it. */
const pastSendTime = (queuedAt: number) =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, queuedAt + sendDelayMs - Date.now()) + 300));

/** The card with this title. */
const cardOf = (title: string) => screen.getByRole("heading", { level: 3, name: title }).closest("article") as HTMLElement;
const buttonsOf = (title: string) => within(cardOf(title)).getAllByRole("button").map((button) => button.textContent);

/** The reply box's editor, once the email it answers has loaded. */
function editor(scope: ParentNode = document) {
  return waitFor(() => {
    const found = scope.querySelector<HTMLElement>('.crm-today-reply .read-reply-card [contenteditable="true"]');
    if (!found) throw new Error("Reply box not ready");
    return found;
  });
}

async function typeReply(html: string, scope: ParentNode = document) {
  const box = await editor(scope);
  box.innerHTML = html;
  fireEvent.input(box);
  // The editor commits typing on blur, as when the user tabs to Send.
  fireEvent.blur(box);
}

/** What the reply box on a card holds. */
const replyText = (scope: ParentNode) => scope.querySelector('.crm-today-reply [contenteditable="true"]')?.textContent ?? "";

function formOf(call: Call | undefined): Record<string, string> {
  const form = call?.body as FormData;
  return Object.fromEntries([...form.entries()].map(([key, value]) => [key, String(value)]));
}

/** Opens Reply on Jane's card, types, and sends. */
async function sendReplyToJane(words = "<p>Pricing for 12 seats is attached.</p>") {
  const item = cardOf("Reply to Jane");
  fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
  await typeReply(words, item);
  fireEvent.click(within(item).getByRole("button", { name: "Send" }));
  return item;
}

beforeEach(() => {
  calls = [];
  outboxList = [];
  sendDelayMs = 60_000;
  delivered = () => ({ ...queued(Date.now()), status: "sent" });
  day = null;
  dayAfterSend = null;
  for (const fn of [...Object.values(opens), replySent]) fn.mockReset();
  markDone.mockReset().mockResolvedValue(true);
  window.localStorage.clear();
  resetChanges();
  resetSavedDraftsCache();
  stubServer();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  forgetLoadedThreads();
  resetChanges();
});

describe("Reply on a Home card", () => {
  it("sits beside Open in Email on every card with an email, and on no other card", () => {
    showList([replyToJane, newFromBo, hold, task, reminder, followUpLee]);
    // Reply first, then the card's own button and Show email, with Snooze ending the row; then the CRM card's second
    // row, by the CRM's rules: a reply he owes can be Replied elsewhere, an email whose last word is theirs needs no
    // action, and each has Spam, Move and Delete before the person at the right.
    const gmail = ["Spam", "Move", "Delete"];
    expect(buttonsOf("Reply to Jane")).toEqual(["Reply", "Open in Email", "Show email", "Snooze", "Replied elsewhere", "Done", "No action needed", "Not interested", ...gmail, "Jane Doe"]);
    expect(buttonsOf("New email from Bo")).toEqual(["Reply", "Open in Email", "Show email", "Snooze", "Done", "No action needed", "Not interested", ...gmail, "Bo Chen"]);
    expect(buttonsOf("Follow up with Lee")).toEqual(["Reply", "Open in Email", "Show email", "Snooze", "Done", "Not interested", ...gmail, "Lee Park"]);
    // A hold and a task are as they were. A reminder with no email has no Reply and nothing of Gmail's.
    expect(buttonsOf("Hold for Acme")).toEqual(["Review hold"]);
    expect(buttonsOf("Send the proposal")).toEqual(["Open task", "Mark done"]);
    expect(buttonsOf("Follow up with Bo")).toEqual(["Open in CRM", "Snooze", "Done", "Not interested", "Bo Chen"]);
  });

  it("fills Reply where someone is waiting on you, and leaves a follow-up's plain", () => {
    showList([replyToJane, followUpLee]);
    const filled = (title: string, name: string) =>
      within(cardOf(title)).getByRole("button", { name }).classList.contains("home-btn-primary");
    expect(filled("Reply to Jane", "Reply")).toBe(true);
    expect(filled("Follow up with Lee", "Reply")).toBe(false);
    // One filled button to a card: Open in Email beside Reply is the plain one.
    expect(filled("Reply to Jane", "Open in Email")).toBe(false);
    expect(filled("Follow up with Lee", "Open in Email")).toBe(false);
  });

  it("tells a screen reader which card each Reply belongs to", () => {
    showList([replyToJane, newFromBo]);
    const described = screen
      .getAllByRole("button", { name: "Reply" })
      .map((button) => document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent);
    expect(described).toEqual(["Reply to Jane", "New email from Bo"]);
  });

  it("opens Today's reply box on the card, answering the newest email, and sends nothing until Send", async () => {
    const email = vi.fn();
    window.addEventListener("motion:crm-email", email);
    try {
      showList([replyToJane]);
      const item = cardOf("Reply to Jane");
      fireEvent.click(within(item).getByRole("button", { name: "Reply" }));

      expect(await within(item).findByRole("button", { name: "Send" })).toBeTruthy();
      expect(item.querySelector(".crm-today-reply .read-reply-label")?.textContent).toContain("Reply to Jane");
      // Today's own tools: the AI, meeting times, files, a Gmail draft, and Open in Email.
      for (const name of ["Write with AI", /Add meeting times/, "Attach files", "Save this reply as a draft", /Open in Email/])
        expect(within(item).getByRole("button", { name })).toBeTruthy();
      // While it is open, the box is the way to Email: the card's own Open in Email and Reply wait until it is minimized.
      // The box's link has the same name, so the card's button is found by its item key.
      expect(within(item).queryByRole("button", { name: "Reply" })).toBeNull();
      expect(item.querySelector("button[data-item-key]")).toBeNull();
      expect(within(item).getByRole("button", { name: "Done" })).toBeTruthy();
      // Not Delete, while it is being answered: it would close the reply with the card.
      expect(within(item).queryByRole("button", { name: "Delete" })).toBeNull();

      await typeReply("<p>Pricing for 12 seats is attached.</p>", item);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(calls.some((call) => call.method === "POST" && call.url.startsWith("/api/email"))).toBe(false);
      expect(email).not.toHaveBeenCalled();
      // It read only the conversation it answers: its newest words for the card, then all of it for the box.
      expect(calls.filter((call) => call.url.startsWith("/api/email/thread")).map((call) => call.url)).toEqual([
        "/api/email/thread/thread-j?view=summary",
        "/api/email/thread/thread-j",
      ]);
    } finally {
      window.removeEventListener("motion:crm-email", email);
    }
  });

  it("sends through Outbox exactly as Today's does, and the card shows the minute with Undo", async () => {
    showList([replyToJane]);
    const item = await sendReplyToJane();

    expect(await within(item).findByText(/^Sending in (1:00|0:[0-5]\d)$/)).toBeTruthy();
    expect(within(item).getByRole("button", { name: "Undo" })).toBeTruthy();
    const sent = formOf(calls.find((call) => call.method === "POST" && call.url === "/api/email/outbox"));
    expect(sent).toMatchObject({
      to: jane,
      subject: "Re: Pilot pricing",
      threadId: "thread-j",
      inReplyTo: "<j2@mail.test>",
      references: "<j2@mail.test>",
      mode: "reply",
      delaySeconds: "60",
    });
    expect(sent.htmlBody).toMatch(/^<p>Pricing for 12 seats is attached\.<\/p>/);
    expect(sent.htmlBody).toContain("We decide on Friday.");
    // Waiting its minute, it is answered: no second Reply, and none of the CRM's buttons, until Outbox has sent it.
    expect(item.querySelector(".crm-today-reply")).toBeNull();
    expect(within(item).queryByRole("button", { name: "Reply" })).toBeNull();
    for (const name of ["Done", "Snooze", "No action needed", "Not interested", "Spam", "Move to folder", "Delete"])
      expect(within(item).queryByRole("button", { name })).toBeNull();
    // The person's link is back beside the card's own button, with no second row for it alone.
    expect(item.querySelector(".attention-resolve")).toBeNull();
    expect(within(item).getByRole("button", { name: "Jane Doe" })).toBeTruthy();
    // Outbox, and the reply in it, are still a click away.
    expect(within(item).getByRole("button", { name: "Open in Email" })).toBeTruthy();
    expect(calls.some((call) => call.url === "/api/email/outbox/process")).toBe(false);
    expect(replySent).not.toHaveBeenCalled();
  });

  it("still shows the reply in its minute on a card folded away and shown again", async () => {
    stubOutbox();
    // Five emails show at first; Jane's is the sixth.
    const others = Array.from({ length: 5 }, (_, i) =>
      card({ key: `crm-x${i}`, title: `Reply to Person ${i}`, target: { type: "crm" }, person: null, email: null }),
    );
    showList([...others, replyToJane]);
    fireEvent.click(screen.getByRole("button", { name: "Show 1 more email" }));
    const item = await sendReplyToJane();
    await within(item).findByText(/^Sending in/);

    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    fireEvent.click(screen.getByRole("button", { name: "Show 1 more email" }));
    const again = cardOf("Reply to Jane");
    expect(await within(again).findByText(/^Sending in/)).toBeTruthy();
    expect(buttonsOf("Reply to Jane")).toEqual(["Open in Email", "Show email", "Jane Doe", "Undo"]);
    // Undo still has its words, and the card, folded and shown again, doesn't take them for still waiting.
    fireEvent.click(within(again).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(replyText(again)).toBe("Pricing for 12 seats is attached."));
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    fireEvent.click(screen.getByRole("button", { name: "Show 1 more email" }));
    await waitFor(() => expect(replyText(cardOf("Reply to Jane"))).toBe("Pricing for 12 seats is attached."));
    expect(within(cardOf("Reply to Jane")).queryByText(/^Sending in/)).toBeNull();
  });

  it("describes Undo by its card's title too", async () => {
    showList([replyToJane]);
    const item = await sendReplyToJane();
    const undo = await within(item).findByRole("button", { name: "Undo" });
    expect(document.getElementById(undo.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Reply to Jane");
  });

  it("puts the words back in the box with Undo", async () => {
    showList([replyToJane]);
    const item = await sendReplyToJane();
    fireEvent.click(await within(item).findByRole("button", { name: "Undo" }));

    await waitFor(() =>
      expect(calls.find((call) => call.method === "PATCH" && call.url === "/api/email/outbox/out-1")?.body).toEqual({ action: "cancel" }),
    );
    await waitFor(() => expect(replyText(item)).toContain("Pricing for 12 seats is attached."));
    expect(within(item).getByRole("button", { name: "Send" })).toBeTruthy();
    expect(within(item).queryByText(/^Sending in/)).toBeNull();
  });

  it("says on the card when it is too late to undo", async () => {
    stubServer({ "PATCH /api/email/outbox/out-1": () => json({ error: "Already sending" }, 409) });
    showList([replyToJane]);
    const item = await sendReplyToJane();
    const undo = await within(item).findByRole("button", { name: "Undo" });
    undo.focus();
    fireEvent.click(undo);

    expect((await within(item).findByRole("alert")).textContent).toBe("Too late to undo: the reply is already on its way.");
    // Undo keeps keyboard focus through it, as Mark done does.
    expect(document.activeElement).toBe(undo);
    expect(undo.hasAttribute("aria-disabled")).toBe(false);
  });

  it("says Reply sent to Jane once Outbox sends it, and asks Home for the day after it", async () => {
    sendDelayMs = -1_000;
    showList([replyToJane]);
    const item = await sendReplyToJane();

    const toast = await screen.findByText("Reply sent to Jane.");
    expect(toast.closest(".crm-toast")).toBeTruthy();
    expect(replySent).toHaveBeenCalledTimes(1);
    expect(replySent).toHaveBeenCalledWith(replyToJane);
    // Until Home's next draw, the card says it is answered, and offers no second reply.
    expect(within(item).getByText("You replied today")).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(within(item).queryByRole("button", { name: "Reply" })).toBeNull();
  });

  it("says why on the card when Outbox couldn't send it", async () => {
    sendDelayMs = -1_000;
    delivered = () => ({ ...queued(Date.now()), status: "failed", lastError: "Gmail turned the address down." });
    showList([replyToJane]);
    const item = await sendReplyToJane();

    expect((await within(item).findByRole("alert")).textContent).toBe("Gmail turned the address down.");
    expect(replySent).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Reply sent/)).toBeNull();
    // Email's Outbox is where it can be sent again.
    expect(within(item).getByRole("button", { name: "Open in Email" })).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "Reply" })).toBeNull();
  });

  // The card's Open in Email would open Email without saving the box's newer words to its Gmail draft first.
  it("keeps Open in Email hidden while a minimized box is bound to a Gmail draft", async () => {
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 12 seats is attached.</p>", item);
    fireEvent.click(within(item).getByRole("button", { name: "Save this reply as a draft" }));
    await within(item).findByText("Draft saved to Gmail.");
    fireEvent.click(within(item).getByRole("button", { name: "Minimize reply" }));

    // Bound to a Gmail draft, the box is the way to Email, and Delete waits: it would send the draft to Trash.
    expect(buttonsOf("Reply to Jane")).toEqual(["Reply", "Show email", "Snooze", "Replied elsewhere", "Done", "No action needed", "Not interested", "Spam", "Move", "Jane Doe"]);
  });

  it("keeps the typed words as a Gmail draft when the box opens Email", async () => {
    const email = vi.fn();
    window.addEventListener("motion:crm-email", email);
    try {
      showList([replyToJane]);
      const item = cardOf("Reply to Jane");
      fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
      await typeReply("<p>Pricing for 12 seats is attached.</p>", item);
      fireEvent.click(within(item).getByRole("button", { name: /Open in Email/ }));

      await waitFor(() => expect(email).toHaveBeenCalledTimes(1));
      expect(email.mock.calls[0][0].detail.threadId).toBe("thread-j");
      expect(formOf(calls.find((call) => call.method === "POST" && call.url === "/api/email/drafts"))).toMatchObject({
        threadId: "thread-j",
        inReplyTo: "<j2@mail.test>",
        mode: "reply",
      });
    } finally {
      window.removeEventListener("motion:crm-email", email);
    }
  });
});

describe("one reply to a conversation, on Home and Today", () => {
  const kept = { attachments: [], savedDraftId: null, envelope: null, draftVersion: null, hold: null };

  it("shows a reply started on a Today card, and leaves focus where it is", async () => {
    // Today's card keeps what is typed by conversation.
    keepReply("thread-j", { ...kept, html: "<p>Started on Today.</p>", open: true, outboxId: null });
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");

    await waitFor(() => expect(replyText(item)).toBe("Started on Today."));
    expect(within(item).getByRole("button", { name: "Send" })).toBeTruthy();
    // Home drew it; nobody opened it, so it takes no focus.
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves out a reply kept from before you last replied, so it isn't sent twice", async () => {
    keepReply("thread-j", { ...kept, html: "<p>Written before.</p>", open: true, outboxId: null });
    // You replied since, from Email or Gmail.
    showList([card({ email: { ...replyToJane.email!, repliedAt: new Date(Date.now() + 60_000).toISOString() } })]);
    const item = cardOf("Reply to Jane");

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(item.querySelector(".crm-today-reply")).toBeNull();
    expect(keptReply("thread-j")).toBeNull();
  });

  it("leaves Today's box as it was when the CRM shows again and nothing was written elsewhere", async () => {
    stubServer({ "GET /api/crm/today?view=overview": todayOverview });
    const view = render(screens("visible", false));
    const today = await todayCard();
    fireEvent.click(within(today).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Started on Today.</p>", today);
    fireEvent.click(within(today).getByRole("button", { name: "Save this reply as a draft" }));
    await within(today).findByText("Draft saved to Gmail.");
    const box = today.querySelector(".crm-today-reply");

    // Out of sight and back, to Email, say, with the reply left alone.
    view.rerender(screens("hidden", false));
    view.rerender(screens("visible", false));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(today.querySelector(".crm-today-reply")).toBe(box);
    expect(replyText(today)).toBe("Started on Today.");
    expect(within(today).getByText("Draft saved to Gmail.")).toBeTruthy();
  });

  it("keeps what is typed here for Today's card", async () => {
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Started on Home.</p>", item);

    await waitFor(() => expect(keptReply("thread-j")?.html).toBe("<p>Started on Home.</p>"));
  });

  it("shows a reply still in Outbox when Home opens again, and Undo brings its words back", async () => {
    keepReply("thread-j", { ...kept, html: "<p>Sent from Today.</p>", open: true, outboxId: "out-1" });
    outboxList = [queued(Date.now() + 40_000)];
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");

    expect(await within(item).findByText(/^Sending in 0:[0-4]\d$/)).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "Reply" })).toBeNull();
    fireEvent.click(within(item).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(replyText(item)).toBe("Sent from Today."));
  });

  // A reply started on Today and finished on Home must come back to Today finished, not as Today last held it.
  it("brings words finished on Home back to Today's card, which stayed mounted out of sight", async () => {
    stubServer({ "GET /api/crm/today?view=overview": todayOverview });
    const view = render(screens("visible", false));
    const today = await todayCard();
    fireEvent.click(within(today).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Started on Today.</p>", today);

    // Home shows; the CRM stays mounted out of sight.
    view.rerender(screens("hidden", true));
    const homeCard = document.querySelector("article.attention-row") as HTMLElement;
    await waitFor(() => expect(replyText(homeCard)).toBe("Started on Today."));
    await typeReply("<p>Started on Today. Finished on Home.</p>", homeCard);
    await waitFor(() => expect(keptReply("thread-j")?.html).toBe("<p>Started on Today. Finished on Home.</p>"));

    // Back to the CRM: Home goes, Today shows again.
    view.rerender(screens("visible", false));
    await waitFor(() => expect(replyText(today)).toBe("Started on Today. Finished on Home."));
    expect(keptReply("thread-j")?.html).toBe("<p>Started on Today. Finished on Home.</p>");
  });

  it("sends from Today a file attached on Home to the reply begun on Today", async () => {
    stubServer({ "GET /api/crm/today?view=overview": todayOverview });
    const view = render(screens("visible", false));
    const today = await todayCard();
    fireEvent.click(within(today).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing attached.</p>", today);

    // On Home, a file and nothing else.
    view.rerender(screens("hidden", true));
    const homeCard = document.querySelector("article.attention-row") as HTMLElement;
    await waitFor(() => expect(replyText(homeCard)).toBe("Pricing attached."));
    const input = within(homeCard).getByLabelText("Attach files to this reply") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [new File(["%PDF"], "pricing.pdf", { type: "application/pdf" })] });
    fireEvent.change(input);
    await within(homeCard).findByText("pricing.pdf");

    view.rerender(screens("visible", false));
    await within(today).findByText("pricing.pdf");
    fireEvent.click(within(today).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/email/outbox")).toBe(true));
    const form = calls.find((call) => call.method === "POST" && call.url === "/api/email/outbox")!.body as FormData;
    expect([...form.values()].filter((value) => value instanceof File).map((file) => (file as File).name)).toEqual(["pricing.pdf"]);
  });

  it("keeps Today's card on a reply sent from Email while a reply begun beside it is finished on Home", async () => {
    // Sent from Email: Outbox has it, and no words are kept for it. A reply begun on Today waits beside it.
    outboxList = [queued(Date.now() + 40_000)];
    keepReply("thread-j", { ...kept, html: "<p>Begun on Today.</p>", open: true, outboxId: null });
    stubServer({ "GET /api/crm/today?view=overview": todayOverview });
    const view = render(screens("visible", false));
    const today = await todayCard();
    await within(today).findByText(/^Sending in/);

    view.rerender(screens("hidden", true));
    const homeCard = document.querySelector("article.attention-row") as HTMLElement;
    await waitFor(() => expect(replyText(homeCard)).toBe("Begun on Today."));
    await typeReply("<p>Begun on Today. Finished on Home.</p>", homeCard);
    await waitFor(() => expect(keptReply("thread-j")?.html).toBe("<p>Begun on Today. Finished on Home.</p>"));

    view.rerender(screens("visible", false));
    await waitFor(() => expect(replyText(today)).toBe("Begun on Today. Finished on Home."));
    // Still in Outbox: Today still says so, so it isn't answered twice.
    expect(within(today).getByText(/^Sending in/)).toBeTruthy();
  });

  it("lets Today's card go of a reply taken back on Home, rather than call it sent", async () => {
    sendDelayMs = 800;
    stubOutbox();
    const view = render(screens("visible", false));
    const today = await todayCard();
    fireEvent.click(within(today).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 12 seats.</p>", today);
    const queuedAt = Date.now();
    fireEvent.click(within(today).getByRole("button", { name: "Send" }));
    await within(today).findByText(/^Sending in/);

    // Home shows within the minute, and its Undo takes the reply back out of Outbox.
    view.rerender(screens("hidden", true));
    const homeCard = document.querySelector("article.attention-row") as HTMLElement;
    fireEvent.click(await within(homeCard).findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(replyText(homeCard)).toBe("Pricing for 12 seats."));

    // Back to the CRM, past the time it would have gone: nothing was sent, and Today doesn't say it was.
    view.rerender(screens("visible", false));
    await pastSendTime(queuedAt);
    expect(screen.queryByText("Reply sent to Jane.")).toBeNull();
    expect(within(today).queryByText(/^(Sending in|You replied)/)).toBeNull();
    expect(calls.filter((call) => call.url === "/api/email/outbox/process")).toEqual([]);
    // The words wait in Today's box as Home left them, and the card can be done with again.
    expect(replyText(today)).toBe("Pricing for 12 seats.");
    expect(within(today).getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("gives Today's card its Reply back once the reply taken back on Home is discarded there", async () => {
    sendDelayMs = 800;
    stubOutbox();
    const view = render(screens("visible", false));
    const today = await todayCard();
    fireEvent.click(within(today).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 12 seats.</p>", today);
    const queuedAt = Date.now();
    fireEvent.click(within(today).getByRole("button", { name: "Send" }));
    await within(today).findByText(/^Sending in/);

    view.rerender(screens("hidden", true));
    const homeCard = document.querySelector("article.attention-row") as HTMLElement;
    fireEvent.click(await within(homeCard).findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(replyText(homeCard)).toBe("Pricing for 12 seats."));
    // Not answering after all.
    fireEvent.click(within(homeCard).getByRole("button", { name: "Discard this reply" }));
    await waitFor(() => expect(keptReply("thread-j")).toBeNull());

    view.rerender(screens("visible", false));
    await pastSendTime(queuedAt);
    expect(screen.queryByText("Reply sent to Jane.")).toBeNull();
    expect(within(today).queryByText(/^(Sending in|You replied)/)).toBeNull();
    for (const name of ["Reply", "Done"]) expect(within(today).getByRole("button", { name })).toBeTruthy();
  });

  it("says a reply sent from Today has gone once, though it went while Home showed", async () => {
    sendDelayMs = 300;
    stubOutbox();
    const view = render(screens("visible", false));
    const today = await todayCard();
    fireEvent.click(within(today).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 12 seats.</p>", today);
    fireEvent.click(within(today).getByRole("button", { name: "Send" }));
    await within(today).findByText(/^Sending in/);

    // Home shows, and follows the reply until it goes.
    view.rerender(screens("hidden", true));
    await screen.findByText("Reply sent to Jane.");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));

    // Back to the CRM: Today doesn't say it again.
    view.rerender(screens("visible", false));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.queryByText("Reply sent to Jane.")).toBeNull();
    expect(calls.filter((call) => call.url === "/api/email/outbox/process")).toHaveLength(1);
  });

  // Sent from Email's own composer, its words are Email's: Home can't put them back, so it has no Undo. Email's Outbox
  // can, keeping them as a draft, and Open in Email goes there.
  it("offers no Undo for a reply whose words it doesn't have", async () => {
    outboxList = [queued(Date.now() + 40_000)];
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");

    expect(await within(item).findByText(/^Sending in 0:[0-4]\d$/)).toBeTruthy();
    expect(buttonsOf("Reply to Jane")).toEqual(["Open in Email", "Show email", "Jane Doe"]);
  });

  it("asks Outbox nothing when no card has an email", async () => {
    showList([hold, task, reminder]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.filter((call) => call.url.startsWith("/api/email"))).toEqual([]);
  });
});

describe("keyboard focus", () => {
  it("goes into the box as Reply opens it: the box while the email loads, then the editor", async () => {
    let release!: () => void;
    stubServer({ "GET /api/email/thread/thread-j": () => new Promise((resolve) => (release = () => resolve(json(thread)))) });
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");
    const reply = within(item).getByRole("button", { name: "Reply" });
    reply.focus();
    fireEvent.click(reply);

    expect(document.activeElement).toBe(item.querySelector(".crm-today-reply"));
    await act(async () => release());
    expect(document.activeElement).toBe(await editor(item));
  });

  it("stays where it was moved while the email loads", async () => {
    let release!: () => void;
    stubServer({ "GET /api/email/thread/thread-j": () => new Promise((resolve) => (release = () => resolve(json(thread)))) });
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    const person = within(item).getByRole("button", { name: "Jane Doe" });
    person.focus();

    await act(async () => release());
    await editor(item);
    expect(document.activeElement).toBe(person);
  });

  // Reply and Open in Email wait while the box is open, so Minimize is the way back out, even before the email has loaded.
  it("can leave the box by Minimize while its email loads, and when it couldn't load", async () => {
    let release!: () => void;
    stubServer({
      "GET /api/email/thread/thread-j": () => new Promise((resolve) => (release = () => resolve(json({ error: "Gmail is down" }, 500)))),
    });
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    const minimize = within(item).getByRole("button", { name: "Minimize reply" }) as HTMLButtonElement;
    expect(minimize.disabled).toBe(false);

    await act(async () => release());
    expect(await within(item).findByText(/Couldn't load this email to reply to/)).toBeTruthy();
    expect(minimize.disabled).toBe(false);
    fireEvent.click(minimize);
    expect(document.activeElement).toBe(within(item).getByRole("button", { name: "Reply" }));
  });

  it("goes back to Reply when the box is minimized, and into the box again when it reopens", async () => {
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 12 seats is attached.</p>", item);
    fireEvent.click(within(item).getByRole("button", { name: "Minimize reply" }));

    const reply = within(item).getByRole("button", { name: "Reply" });
    expect(document.activeElement).toBe(reply);
    // The same box, words and all.
    fireEvent.click(reply);
    expect(document.activeElement).toBe(await editor(item));
    expect(replyText(item)).toBe("Pricing for 12 seats is attached.");
  });

  // Arturo, 2026-12-02: "Why can't I discard messages?" Discard emptied the box and left it open, so on an empty box it
  // seemed to do nothing. It closes the box, as the Email screen's Discard does.
  it("closes the box on Discard and goes back to Reply, and the next Reply starts empty", async () => {
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Pricing for 12 seats is attached.</p>", item);
    await waitFor(() => expect(keptReply("thread-j")?.html).toContain("Pricing for 12 seats"));
    fireEvent.click(within(item).getByRole("button", { name: "Discard this reply" }));

    await waitFor(() => expect(item.querySelector(".crm-today-reply")).toBeNull());
    const reply = within(item).getByRole("button", { name: "Reply" });
    expect(document.activeElement).toBe(reply);
    expect(keptReply("thread-j")).toBeNull();
    // Thrown away: the words don't come back with the next Reply.
    fireEvent.click(reply);
    await editor(item);
    expect(replyText(item)).toBe("");
  });

  it("closes an empty box on Discard", async () => {
    showList([replyToJane]);
    const item = cardOf("Reply to Jane");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await editor(item);
    fireEvent.click(within(item).getByRole("button", { name: "Discard this reply" }));

    await waitFor(() => expect(item.querySelector(".crm-today-reply")).toBeNull());
    expect(document.activeElement).toBe(within(item).getByRole("button", { name: "Reply" }));
  });

  it("goes to the line saying the reply waits in Outbox when Send takes the box away, and back into the box on Undo", async () => {
    showList([replyToJane]);
    const item = await sendReplyToJane();
    const waiting = (await within(item).findByText(/^Sending in/)).closest("p");
    expect(document.activeElement).toBe(waiting);

    fireEvent.click(within(item).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(replyText(item)).toContain("Pricing for 12 seats is attached."));
    expect(document.activeElement).toBe(await editor(item));
  });

  it("stays on the waiting line when Outbox couldn't send the reply, and the line says why", async () => {
    sendDelayMs = 300;
    delivered = () => ({ ...queued(Date.now()), status: "failed", lastError: "Gmail turned the address down." });
    showList([replyToJane]);
    const item = await sendReplyToJane();
    const waiting = (await within(item).findByText(/^Sending in/)).closest("p");
    expect(document.activeElement).toBe(waiting);

    const alert = await within(item).findByRole("alert");
    expect(document.activeElement).toBe(waiting);
    expect(alert.textContent).toBe("Gmail turned the address down.");
    expect(waiting?.contains(alert)).toBe(true);
  });

  it("goes from Undo to the waiting line when Outbox couldn't send the reply", async () => {
    sendDelayMs = 300;
    delivered = () => ({ ...queued(Date.now()), status: "failed", lastError: "Gmail turned the address down." });
    showList([replyToJane]);
    const item = await sendReplyToJane();
    const waiting = (await within(item).findByText(/^Sending in/)).closest("p");
    within(item).getByRole("button", { name: "Undo" }).focus();

    await within(item).findByRole("alert");
    expect(document.activeElement).toBe(waiting);
  });

  it("goes from Undo to the waiting line when the minute ends and the card stays", async () => {
    sendDelayMs = 300;
    showList([replyToJane]);
    const item = await sendReplyToJane();
    (await within(item).findByRole("button", { name: "Undo" })).focus();

    const said = await within(item).findByText("You replied today");
    expect(document.activeElement).toBe(said.closest("p"));
  });
});

describe("Home once the reply has gone", () => {
  const props = {
    onOpenTasks: vi.fn(), onOpenCalendar: vi.fn(), onOpenHolds: vi.fn(),
    onOpenCrm: vi.fn(), onOpenKitt: vi.fn(), onAskKitt: vi.fn(),
  };
  // Jane wrote last, in an email thread: a reply card.
  const janeRow: HomeFollowUp = {
    id: "c1", title: "Pilot pricing", reason: "They wrote last", due_on: "2026-10-27", bucket: "your_move",
    kind: "conversation", dueReason: "request", cameDueOn: "2026-10-27", wroteOn: "2026-10-27", youWroteOn: null,
    summary: "Jane asked for pricing for 12 seats.", threadId: "thread-j", lastMessageAt: JANE_WROTE, repliedAt: null,
    people: [{ id: "p1", name: "Jane Doe" }],
  };
  const boRow: HomeFollowUp = {
    ...janeRow, id: "c2", title: "Intro", summary: null, threadId: "thread-b", people: [{ id: "p2", name: "Bo Chen" }],
  };
  const briefing = (...items: HomeFollowUp[]): BriefingData => ({
    greeting: "Good morning",
    date: "Tuesday, October 27",
    timeZone: "America/New_York",
    todayKey: "2026-10-27",
    failed: [],
    calendar: { total: 0, events: [] },
    emails: { unread: 0, items: [] },
    tasks: { total: 0, unscheduledCount: 0, items: [] },
    holds: { pending: 0, items: [] },
    followUps: { counts: {}, items, older: 0 },
  });
  const briefingCalls = () => calls.filter((call) => call.url.startsWith("/api/briefing")).map((call) => call.url);

  async function showHome() {
    render(
      <CrmProvider>
        <HomeView {...props} />
      </CrmProvider>,
    );
    await screen.findByRole("heading", { level: 3, name: "Reply to Jane" });
  }

  it("takes the card away with the day built after the reply, and focus goes to the card in its place", async () => {
    sendDelayMs = -1_000;
    day = briefing(janeRow, boRow);
    // The CRM recorded the reply: Jane is no longer waiting on you.
    dayAfterSend = briefing(boRow);
    await showHome();
    await sendReplyToJane();

    await screen.findByText("Reply sent to Jane.");
    await waitFor(() => expect(screen.queryByRole("heading", { level: 3, name: "Reply to Jane" })).toBeNull());
    // The day built after the reply, not the server's 15-second copy.
    expect(briefingCalls()).toEqual(["/api/briefing", "/api/briefing?fresh=1"]);
    expect(screen.getByText("1 item needs your attention.")).toBeTruthy();
    // Focus was on Jane's card as it went.
    expect(document.activeElement).toBe(within(cardOf("Reply to Bo")).getByRole("button", { name: "Reply" }));
  });

  it("gives focus to the next card's Reply, not its email's words, once they have loaded", async () => {
    sendDelayMs = -1_000;
    day = briefing(janeRow, boRow);
    dayAfterSend = briefing(boRow);
    stubServer({ "GET /api/email/thread/thread-b?view=summary": () => json(thread.map((message) => ({ ...message, threadId: "thread-b" }))) });
    await showHome();
    const bo = cardOf("Reply to Bo");
    expect(await within(bo).findByRole("button", { name: "Could you send pricing?" })).toBeTruthy();
    await sendReplyToJane();

    await waitFor(() => expect(screen.queryByRole("heading", { level: 3, name: "Reply to Jane" })).toBeNull());
    expect(document.activeElement).toBe(within(cardOf("Reply to Bo")).getByRole("button", { name: "Reply" }));
  });

  it("gives focus to the next card's Reply when its conversation is open", async () => {
    sendDelayMs = -1_000;
    day = briefing(janeRow, boRow);
    dayAfterSend = briefing(boRow);
    stubServer({ "GET /api/email/thread/thread-b": () => json(thread.map((message) => ({ ...message, threadId: "thread-b" }))) });
    await showHome();
    const bo = cardOf("Reply to Bo");
    fireEvent.click(within(bo).getByRole("button", { name: "Show email" }));
    expect(await within(bo).findByText(/We decide on Friday\./)).toBeTruthy();
    await sendReplyToJane();

    await waitFor(() => expect(screen.queryByRole("heading", { level: 3, name: "Reply to Jane" })).toBeNull());
    expect(document.activeElement).toBe(within(cardOf("Reply to Bo")).getByRole("button", { name: "Reply" }));
  });

  it("gives focus to the card above when the last card goes, its emails open or not", async () => {
    sendDelayMs = -1_000;
    // Bo's card first, then Jane's: Jane's is the last one.
    day = briefing(boRow, { ...janeRow, lastMessageAt: "2026-10-27T13:05:00.000Z" });
    dayAfterSend = briefing(boRow);
    stubServer({ "GET /api/email/thread/thread-b": () => json(thread.map((message) => ({ ...message, threadId: "thread-b" }))) });
    await showHome();
    const order = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
    expect(order.indexOf("Reply to Bo")).toBeLessThan(order.indexOf("Reply to Jane"));
    const bo = cardOf("Reply to Bo");
    fireEvent.click(within(bo).getByRole("button", { name: "Show email" }));
    expect(await within(bo).findByText(/We decide on Friday\./)).toBeTruthy();
    await sendReplyToJane();

    await waitFor(() => expect(screen.queryByRole("heading", { level: 3, name: "Reply to Jane" })).toBeNull());
    expect(document.activeElement).toBe(within(cardOf("Reply to Bo")).getByRole("button", { name: "Reply" }));
  });

  it("moves the card on as the CRM now sees it", async () => {
    sendDelayMs = -1_000;
    day = briefing(janeRow);
    // Now the newest message is the reply, and the CRM lists the conversation as a follow-up.
    dayAfterSend = briefing({
      ...janeRow, bucket: "follow_up", dueReason: "nudge", lastMessageAt: "2026-10-27T15:00:00.000Z", repliedAt: "2026-10-27T15:00:00.000Z",
    });
    await showHome();
    await sendReplyToJane();

    const moved = await screen.findByRole("heading", { level: 3, name: "Follow up with Jane" });
    const item = moved.closest("article") as HTMLElement;
    expect(within(item).queryByText("You replied today")).toBeNull();
    expect(within(item).getByRole("button", { name: "Reply" })).toBeTruthy();
    // Focus was on the waiting line as the card moved: it goes to the card in its new place.
    expect(document.activeElement).toBe(within(item).getByRole("button", { name: "Reply" }));
  });

  it("gives focus to Reply when the waiting line goes and the card stays", async () => {
    sendDelayMs = 300;
    day = briefing(janeRow);
    // Jane wrote again: the same card, a newer last message.
    dayAfterSend = briefing({ ...janeRow, lastMessageAt: "2026-10-27T15:00:00.000Z" });
    await showHome();
    const item = await sendReplyToJane();
    const waiting = (await within(item).findByText(/^Sending in/)).closest("p");
    expect(document.activeElement).toBe(waiting);

    await waitFor(() => expect(within(item).queryByRole("button", { name: "Reply" })).toBeTruthy());
    expect(cardOf("Reply to Jane")).toBe(item);
    expect(document.activeElement).toBe(within(item).getByRole("button", { name: "Reply" }));
  });

  it("keeps the card answered while the CRM hasn't recorded the reply", async () => {
    sendDelayMs = -1_000;
    day = briefing(janeRow);
    await showHome();
    const item = await sendReplyToJane();

    await screen.findByText("Reply sent to Jane.");
    await waitFor(() => expect(briefingCalls()).toEqual(["/api/briefing", "/api/briefing?fresh=1"]));
    // The same conversation, its newest message unchanged: no second reply yet.
    expect(cardOf("Reply to Jane")).toBe(item);
    expect(within(item).getByText("You replied today")).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "Reply" })).toBeNull();
  });
});

/* Arturo, Oct 29 2026: "can you help so I can respond here and not needing to go into email? I currently go to email
   and go back to this window to see what's next in the queue." */
describe("reading the email on a Home card", () => {
  const summaryOf = (messages: FullMessage[]) => ({ "GET /api/email/thread/thread-j?view=summary": () => json(messages) });
  // Previews are kept for the session by conversation and last message: a moment of its own keeps each test's words apart.
  const janeAt = (lastMessageAt: string, over: Partial<AttentionItem> = {}) =>
    card({ email: { ...replyToJane.email!, lastMessageAt }, ...over });

  it("shows the newest email's words, and the whole conversation in their place", async () => {
    stubServer(summaryOf(thread));
    showList([janeAt("2026-10-27T14:05:01.000Z")]);
    const item = cardOf("Reply to Jane");
    const words = await within(item).findByRole("button", { name: "Could you send pricing?" });
    expect(words.title).toBe("Show the whole conversation");

    fireEvent.click(words);
    // The newest email open, the earlier one folded above it, as Email reads a conversation.
    expect(await within(item).findByText(/We decide on Friday\./)).toBeTruthy();
    expect(within(item).getByText("Thanks for the call")).toBeTruthy();
    expect(item.querySelector(".home-words")).toBeNull();
    // Focus stays on the card, on the button that folds the conversation away again.
    const hide = within(item).getByRole("button", { name: "Hide email" });
    expect(document.activeElement).toBe(hide);
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(hide.getAttribute("aria-controls")!)?.classList.contains("crm-email-thread")).toBe(true);

    fireEvent.click(hide);
    expect(within(item).queryByText(/We decide on Friday\./)).toBeNull();
    expect(within(item).getByRole("button", { name: "Could you send pricing?" })).toBeTruthy();
    expect(within(item).getByRole("button", { name: "Show email" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("starts a follow-up's words with You:, since the newest email is yours", async () => {
    const mine = full({ id: "j3", from: me, to: jane, labels: ["SENT"], snippet: "Just checking in on pricing", body: "<p>Just checking in on pricing.</p>" });
    stubServer(summaryOf([...thread, mine]));
    showList([janeAt("2026-10-28T14:05:00.000Z", { key: "crm-f2", kind: "follow_up", group: "follow_ups", title: "Follow up with Jane" })]);
    expect(await within(cardOf("Follow up with Jane")).findByRole("button", { name: "You: Just checking in on pricing" })).toBeTruthy();
  });

  it("opens the conversation from Show email when its words couldn't be read", async () => {
    showList([janeAt("2026-10-27T14:05:02.000Z")]);
    const item = cardOf("Reply to Jane");
    await waitFor(() => expect(calls.some((call) => call.url === "/api/email/thread/thread-j?view=summary")).toBe(true));
    expect(item.querySelector(".home-words")).toBeNull();
    fireEvent.click(within(item).getByRole("button", { name: "Show email" }));
    expect(await within(item).findByText(/We decide on Friday\./)).toBeTruthy();
  });

  it("keeps the conversation open while the reply is written under it", async () => {
    stubServer(summaryOf(thread));
    showList([janeAt("2026-10-27T14:05:03.000Z")]);
    const item = cardOf("Reply to Jane");
    fireEvent.click(within(item).getByRole("button", { name: "Show email" }));
    expect(await within(item).findByText(/We decide on Friday\./)).toBeTruthy();
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await editor(item);
    expect(within(item).getByText(/We decide on Friday\./)).toBeTruthy();
    expect(within(item).getByRole("button", { name: "Hide email" })).toBeTruthy();
  });
});

describe("the follow-up queue", () => {
  // Home shows one follow-up at a time. Lee's has its own conversation.
  const followUpJane = card({ key: "crm-f1", kind: "follow_up", group: "follow_ups", title: "Follow up with Jane", label: "Jane Doe · Pilot pricing" });
  const leeNext: AttentionItem = { ...followUpLee, email: { ...followUpLee.email!, threadId: "thread-l" } };
  const leeShown = () => screen.queryByRole("heading", { level: 3, name: "Follow up with Lee" });

  it("shows the next follow-up as soon as a reply waits in Outbox, and keeps it after Undo", async () => {
    showList([followUpJane, leeNext]);
    expect(leeShown()).toBeNull();
    expect(screen.getByRole("button", { name: "Show 1 more follow-up" })).toBeTruthy();

    const item = cardOf("Follow up with Jane");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Just checking in on pricing.</p>", item);
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));

    // Answered: Jane's card stays for its minute, and the next one in the queue is right below it.
    expect(await within(item).findByText(/^Sending in /)).toBeTruthy();
    await waitFor(() => expect(leeShown()).toBeTruthy());
    expect(screen.queryByRole("button", { name: /^Show \d+ more/ })).toBeNull();

    // Taken back, Jane's card needs you again, and Lee's isn't pulled away from under you: Home shows one card more
    // until its next draw.
    fireEvent.click(within(item).getByRole("button", { name: "Undo" }));
    expect(await within(item).findByRole("button", { name: "Send" })).toBeTruthy();
    expect(leeShown()).toBeTruthy();
  });

  it("never folds away a card whose own reply waits out its minute when the one above is taken back", async () => {
    const moLast: AttentionItem = { ...leeNext, key: "crm-c8", title: "Follow up with Mo", email: { ...leeNext.email!, threadId: "thread-m" } };
    stubServer({ "GET /api/email/thread/thread-l": () => json(thread.map((message) => ({ ...message, threadId: "thread-l" }))) });
    showList([followUpJane, leeNext, moLast]);
    const jane = cardOf("Follow up with Jane");
    fireEvent.click(within(jane).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Just checking in on pricing.</p>", jane);
    fireEvent.click(within(jane).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(leeShown()).toBeTruthy());

    const lee = cardOf("Follow up with Lee");
    fireEvent.click(within(lee).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Checking in on the renewal.</p>", lee);
    fireEvent.click(within(lee).getByRole("button", { name: "Send" }));
    expect(await within(lee).findByText(/^Sending in /)).toBeTruthy();
    expect(await screen.findByRole("heading", { level: 3, name: "Follow up with Mo" })).toBeTruthy();

    fireEvent.click(within(jane).getByRole("button", { name: "Undo" }));
    expect(await within(jane).findByRole("button", { name: "Send" })).toBeTruthy();
    // Lee's reply is still in its minute, on its card, with its Undo.
    expect(within(cardOf("Follow up with Lee")).getByText(/^Sending in /)).toBeTruthy();
    expect(within(cardOf("Follow up with Lee")).getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("keeps the next follow-up when Outbox couldn't send the one above", async () => {
    sendDelayMs = -1_000;
    delivered = () => ({ ...queued(Date.now()), status: "failed", lastError: "Gmail turned the address down." });
    showList([followUpJane, leeNext]);
    const item = cardOf("Follow up with Jane");
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply("<p>Just checking in on pricing.</p>", item);
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));
    expect((await within(item).findByRole("alert")).textContent).toBe("Gmail turned the address down.");
    expect(leeShown()).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(leeShown()).toBeTruthy();
  });

  it("shows the next follow-up when Home opens on a reply still in its minute", async () => {
    outboxList = [queued(Date.now() + 60_000)];
    showList([followUpJane, leeNext]);
    expect(await within(cardOf("Follow up with Jane")).findByText(/^Sending in /)).toBeTruthy();
    await waitFor(() => expect(leeShown()).toBeTruthy());
  });

  it("keeps the next follow-up folded away while the first still needs you", async () => {
    showList([followUpJane, leeNext]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(leeShown()).toBeNull();
  });
});
