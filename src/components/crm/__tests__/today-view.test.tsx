/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { FullMessage, InboxMessage } from "@/lib/google-gmail";
import type { TodayRow } from "@/lib/crm/types";
import { todayBuckets } from "@/lib/crm/types";
import { dayInNewYork, nextBusinessDay } from "@/lib/crm/dates";
import { CrmProvider } from "../CrmProvider";
import { TodayView } from "../TodayView";
import { forgetLoadedThreads } from "../TodayEmail";
import { keepReply } from "../TodayReply";

const reconnect = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/google-reauth-client", () => ({
  redirectToGoogleReconnect: reconnect,
}));

/* The Today page: one queue at a time (Replies, Due today, Upcoming) beside a
   side column with the review lists, under a heading that says the date and
   when Gmail last synced. */

// Monday, October 19, 2026, noon in New York: tomorrow is a business day.
const NOW = new Date("2026-10-19T16:00:00Z");
const TODAY = "2026-10-19";
const TOMORROW = "2026-10-20";
// Friday, October 23: the next business day is Monday.
const FRIDAY = new Date("2026-10-23T16:00:00Z");

const dana = { id: "00000000-0000-4000-8000-000000000001", name: "Dana Reyes" };
const sam = { id: "00000000-0000-4000-8000-000000000002", name: "Sam Ortiz" };
const lee = { id: "00000000-0000-4000-8000-000000000003", name: "Lee Park" };
const kim = { id: "00000000-0000-4000-8000-000000000004", name: "Kim Tran" };
// Stored the way a spreadsheet import or an Outlook header gives it.
const grace = { id: "00000000-0000-4000-8000-000000000005", name: "Okafor, Grace" };

const danaAddress = '"Dana Reyes" <dana@brightlab.org>';
const me = "Arturo Natella <arturo@goamaru.com>";

function summary(message: Partial<InboxMessage> & Pick<InboxMessage, "id">): InboxMessage {
  return {
    threadId: "thread-1",
    from: danaAddress,
    to: me,
    subject: "Pricing for the toolkit pilot",
    snippet: "",
    date: "Sat, 17 Oct 2026 10:00:00 -0400",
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
const asked = { id: "m1", snippet: "Could you send pricing for 40 seats?" };
const summaries = [summary(asked)];
const thread = [full({ ...asked, body: "<p>Could you send pricing for 40 seats?</p>" })];

/** A conversation on Today; Dana's reply by default. */
function conversation(patch: Partial<TodayRow> & Pick<TodayRow, "id">): TodayRow {
  return {
    kind: "conversation",
    title: "Pricing for the toolkit pilot",
    channel: "email",
    external_id: `thread-${patch.id}`,
    last_message_at: "2026-10-17T14:00:00.000Z",
    people: [dana],
    not_sorted: false,
    bucket: "your_move",
    state: "your_move",
    due_on: TODAY,
    nudge_number: 0,
    reason: "A human reply needs your response",
    draft_ids: [],
    deal_id: null,
    replied_at: null,
    replied_another_way: false,
    reply_saved: false,
    reminder_if_replied: "2026-10-23",
    ...patch,
  };
}

/** The reply Arturo owes Dana. */
const reply = conversation({
  id: "00000000-0000-4000-8000-0000000000a1",
  external_id: "thread-1",
});

/** A follow-up due today, to Lee. */
const dueToday = conversation({
  id: "00000000-0000-4000-8000-0000000000a2",
  title: "Workshop proposal",
  people: [lee],
  bucket: "follow_up",
  state: "waiting",
  nudge_number: 1,
  reason: "Follow-up 1 of 3",
  replied_at: "2026-10-13T15:00:00.000Z",
});

/** Someone not contacted yet. */
function uncontacted(
  id: string,
  name: string,
  patch: Partial<TodayRow> = {},
): TodayRow {
  return {
    id,
    kind: "person",
    title: name,
    bucket: null,
    state: "none",
    due_on: null,
    nudge_number: 0,
    reason: "Not contacted yet",
    priority: null,
    draft_ids: [],
    ...patch,
  };
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function page(items: TodayRow[], patch: Record<string, unknown> = {}) {
  return { items, total: items.length, counts: {}, laterCount: 0, nextOffset: null, ...patch };
}

/** Every bucket's first page from `list`, as the server builds the overview,
 * with the next business day's follow-ups listed on their own. */
function overview(list: TodayRow[]) {
  const buckets = Object.fromEntries(
    todayBuckets.map((bucket) => [
      bucket,
      page(list.filter((row) => (row.bucket ?? "not_contacted") === bucket)),
    ]),
  );
  const day = nextBusinessDay(dayInNewYork());
  return {
    buckets,
    counts: Object.fromEntries(todayBuckets.map((bucket) => [bucket, buckets[bucket].items.length])),
    next_day: {
      day,
      items: list.filter(
        (row) =>
          row.bucket === "coming_up" && row.due_on === day && row.reason !== "Meeting scheduled",
      ),
    },
    synced_at: syncedAt,
  };
}
type Overview = ReturnType<typeof overview>;

const queued = (sendAt: number) => ({
  id: "out-1",
  to: danaAddress,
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
  createdAt: new Date(sendAt - 60_000).toISOString(),
  updatedAt: new Date().toISOString(),
});

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let rows: TodayRow[] = [];
let syncedAt: string | null = null;
/** What the server changes in the overview it built from `rows`. */
let shape: (built: Overview) => unknown = (built) => built;
let reviews: { items: unknown[]; total: number } = { items: [], total: 0 };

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
    if (url === "/api/crm/today?view=overview") return json(shape(overview(rows)));
    if (url.startsWith("/api/crm/today?")) return json(page([]));
    if (url === "/api/crm/reviews?offset=0") return json(reviews);
    const record = /^\/api\/crm\/records\/(people|companies)\/([^/?]+)$/.exec(url);
    if (record)
      return json({
        id: record[2],
        name: "Someone",
        identities: [],
        notes: "",
        website: null,
        draft_ids: [],
        deals: [],
      });
    if (url === "/api/email/thread/thread-1?view=summary") return json(summaries);
    if (url === "/api/email/thread/thread-1") return json(thread);
    if (url.startsWith("/api/email/thread/")) return json([]);
    if (key === "GET /api/email/outbox") return json([]);
    // Its minute already over: Outbox sends it at once.
    if (key === "POST /api/email/outbox") return json(queued(Date.now() - 1_000), 201);
    if (key === "POST /api/crm/followups") return json({ ok: true, undo_id: "undo-1" });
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

const requests = (method: string, url: string) =>
  calls.filter((call) => call.method === method && call.url === url);

/** A queue's tab, by the words before its count. */
const tab = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

/** On screen: not inside a queue or a group that is hidden. Text queries find
 * hidden content too; role queries leave it out. */
const shown = (element: Element) => !element.closest("[hidden]");

/** What the reply box on this card holds. */
const replyText = (scope: ParentNode) =>
  scope.querySelector('.crm-today-reply [contenteditable="true"]')?.textContent ?? "";

/** The card that names this person. */
async function card(name: string, scope: HTMLElement = document.body) {
  return (await within(scope).findAllByText(name))[0].closest("article") as HTMLElement;
}

/** A side group, by its name. */
const sideGroup = (name: string) =>
  within(screen.getByRole("complementary", { name: "Other work" }))
    .getByText(name)
    .closest("details") as HTMLDetailsElement;

/** The after-reply card's heading, whose names are links of their own. */
const waitingOn = (names: string) => (_: string, element: Element | null) =>
  !!element?.classList.contains("crm-card-names") &&
  element.textContent === `Waiting on ${names}`;

/** Every request the page made of Email ("motion:crm-email"). */
function emailRequests() {
  const seen: Array<Record<string, unknown>> = [];
  const listen = (event: Event) => seen.push((event as CustomEvent).detail);
  window.addEventListener("motion:crm-email", listen);
  stopListening.push(() => window.removeEventListener("motion:crm-email", listen));
  return seen;
}
let stopListening: Array<() => void> = [];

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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  calls = [];
  rows = [reply];
  syncedAt = new Date(NOW.getTime() - 8 * 60_000).toISOString();
  shape = (built) => built;
  reviews = { items: [], total: 0 };
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  stopListening.forEach((stop) => stop());
  stopListening = [];
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  forgetLoadedThreads();
});

describe("the Today page", () => {
  it("heads the page Today. with the date and the last sync", async () => {
    stubServer();
    renderToday();
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Today.");
    // The period is the brand's punctuation, not words to read out.
    const period = heading.querySelector(".crm-period");
    expect(period?.textContent).toBe(".");
    expect(period?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText("Monday, October 19").classList.contains("crm-today-date")).toBe(true);

    const synced = await screen.findByText("Synced 8 min ago");
    expect(synced.classList.contains("crm-synced")).toBe(true);
    expect(synced.querySelector(".crm-sync-dot")?.hasAttribute("data-fresh")).toBe(true);
    expect(screen.queryByText("Your relationships, in motion")).toBeNull();
    expect(screen.queryByText(/Who needs you, what is waiting/)).toBeNull();
  });

  it("marks an old sync, and says nothing of syncing before Gmail has synced", async () => {
    syncedAt = new Date(NOW.getTime() - 45 * 60_000).toISOString();
    stubServer();
    const view = renderToday();
    const synced = await screen.findByText("Synced 45 min ago");
    expect(synced.querySelector(".crm-sync-dot")?.hasAttribute("data-fresh")).toBe(false);
    view.unmount();

    syncedAt = null;
    renderToday();
    await card("Dana Reyes");
    expect(screen.queryByText(/^Synced/)).toBeNull();
    expect(document.querySelector(".crm-synced")).toBeNull();
  });

  it("says when Google signed Motion out, with a button to reconnect it", async () => {
    shape = (built) => ({
      ...built,
      sync: {
        note: "Google signed Motion out, so new email and meetings aren't reaching the CRM. Reconnect Google, and sync picks up again within five minutes.",
        action: "reconnect_google",
      },
    });
    stubServer();
    renderToday();
    const note = await screen.findByRole("status");
    expect(note.classList.contains("crm-sync-note")).toBe(true);
    expect(note.textContent).toContain("Google signed Motion out");
    // The synced line stays, but its dot no longer says all is well.
    const synced = await screen.findByText("Synced 8 min ago");
    expect(synced.querySelector(".crm-sync-dot")?.hasAttribute("data-fresh")).toBe(false);
    fireEvent.click(within(note).getByRole("button", { name: "Reconnect Google" }));
    expect(reconnect).toHaveBeenCalledTimes(1);
    // So Today can sync at once on coming back from Google.
    expect(window.sessionStorage.getItem("motion:crm-google-reconnect")).toBe(
      String(NOW.getTime()),
    );
  });

  it("syncs at once on coming back from Google, then shows what that sync found", async () => {
    window.sessionStorage.setItem(
      "motion:crm-google-reconnect",
      String(NOW.getTime() - 60_000),
    );
    let synced = false;
    let finish!: () => void;
    const run = new Promise<Response>((resolve) => {
      finish = () => {
        synced = true;
        resolve(json({ ok: true }));
      };
    });
    shape = (built) => ({
      ...built,
      sync: synced
        ? { note: null, action: null }
        : {
            note: "Google signed Motion out, so new email and meetings aren't reaching the CRM. Reconnect Google, and sync picks up again within five minutes.",
            action: "reconnect_google",
          },
    });
    stubServer({ "POST /api/crm/sync/run": () => run });
    renderToday();
    await card("Dana Reyes");
    // The last answer still says signed out; the note says what's happening.
    expect(screen.getByRole("status").textContent).toBe("Checking Google and syncing now…");
    expect(screen.queryByRole("button", { name: "Reconnect Google" })).toBeNull();
    expect(window.sessionStorage.getItem("motion:crm-google-reconnect")).toBeNull();
    expect(calls.filter((call) => call.url === "/api/crm/sync/run")).toEqual([
      { url: "/api/crm/sync/run", method: "POST", body: {} },
    ]);
    finish();
    // That sync done, Today asks again: all is well, so the note goes.
    await waitFor(() => expect(document.querySelector(".crm-sync-note")).toBeNull());
  });

  it("doesn't sync again for a reconnect begun long ago", async () => {
    window.sessionStorage.setItem(
      "motion:crm-google-reconnect",
      String(NOW.getTime() - 16 * 60_000),
    );
    stubServer();
    renderToday();
    await card("Dana Reyes");
    expect(calls.some((call) => call.url === "/api/crm/sync/run")).toBe(false);
  });

  it("opens Settings from a note about a failing step, and shows nothing while sync is fine", async () => {
    shape = (built) => ({
      ...built,
      sync: {
        note: "Meetings haven't synced since 9:10 AM: Google refused access. Email is still coming in.",
        action: "open_settings",
      },
    });
    stubServer();
    const view = renderToday();
    const note = await screen.findByRole("status");
    const opened = vi.fn();
    window.addEventListener("motion:crm-settings", opened);
    fireEvent.click(within(note).getByRole("button", { name: "Open Settings" }));
    window.removeEventListener("motion:crm-settings", opened);
    expect(opened).toHaveBeenCalledTimes(1);
    view.unmount();

    shape = (built) => ({ ...built, sync: { note: null, action: null } });
    renderToday();
    await card("Dana Reyes");
    expect(document.querySelector(".crm-sync-note")).toBeNull();
  });

  it("opens on Replies and switches queues", async () => {
    rows = [reply, dueToday];
    stubServer();
    const view = renderToday();
    const queues = await screen.findByRole("navigation", { name: "Your next actions" });
    await waitFor(() =>
      expect(within(queues).getAllByRole("button").map((button) => button.textContent)).toEqual([
        "Replies 1",
        "Due today 1",
        "Upcoming 0",
      ]),
    );
    expect(tab("Replies").getAttribute("aria-pressed")).toBe("true");
    expect(tab("Due today").getAttribute("aria-pressed")).toBe("false");
    expect(tab("Upcoming").getAttribute("aria-pressed")).toBe("false");
    const replies = screen.getByRole("region", { name: "Replies" });
    expect(await card("Dana Reyes", replies)).toBeTruthy();
    // Due today waits, mounted but hidden.
    expect(screen.queryByRole("region", { name: "Follow-ups due today" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Lee Park" })).toBeNull();

    fireEvent.click(tab("Due today"));
    expect(tab("Due today").getAttribute("aria-pressed")).toBe("true");
    expect(tab("Replies").getAttribute("aria-pressed")).toBe("false");
    const due = screen.getByRole("region", { name: "Follow-ups due today" });
    expect(await card("Lee Park", due)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dana Reyes" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Replies" })).toBeNull();
    expect(replies.hasAttribute("hidden")).toBe(true);

    // Replies again, each time Today opens.
    view.unmount();
    renderToday();
    await card("Dana Reyes");
    expect(tab("Replies").getAttribute("aria-pressed")).toBe("true");
  });

  it("shows each queue's count, and Due today's in red while anything is due", async () => {
    const counts = { your_move: 1, follow_up: 2, coming_up: 3, needs_review: 0, not_contacted: 0 };
    shape = (built) => ({ ...built, counts });
    stubServer();
    const view = renderToday();
    const count = (name: string) => tab(name).querySelector(".crm-queue-count") as HTMLElement;
    await waitFor(() => expect(count("Due today")?.textContent).toBe("2"));
    expect(count("Replies").textContent).toBe("1");
    expect(count("Upcoming").textContent).toBe("3");
    // The count is part of the tab's name.
    expect(screen.getByRole("button", { name: "Due today 2" })).toBe(tab("Due today"));
    expect(count("Due today").classList.contains("is-due")).toBe(true);
    expect(count("Replies").classList.contains("is-due")).toBe(false);
    expect(count("Upcoming").classList.contains("is-due")).toBe(false);

    // The selected tab is a solid pill: its count isn't red there.
    fireEvent.click(tab("Due today"));
    expect(count("Due today").classList.contains("is-due")).toBe(false);
    fireEvent.click(tab("Upcoming"));
    expect(count("Due today").classList.contains("is-due")).toBe(true);
    view.unmount();

    // Nothing due: no red.
    shape = (built) => ({ ...built, counts: { ...counts, follow_up: 0 } });
    renderToday();
    await waitFor(() => expect(count("Due today")?.textContent).toBe("0"));
    expect(count("Due today").classList.contains("is-due")).toBe(false);
  });

  it("says when a queue is empty", async () => {
    rows = [];
    stubServer();
    const view = renderToday();
    const caughtUp = await screen.findByText("You're caught up on replies.");
    expect(caughtUp.classList.contains("crm-queue-empty")).toBe(true);
    expect(shown(caughtUp)).toBe(true);
    fireEvent.click(tab("Due today"));
    const noneDue = screen.getByText("No follow-ups due today.");
    expect(noneDue.classList.contains("crm-queue-empty")).toBe(true);
    expect([shown(noneDue), shown(caughtUp)]).toEqual([true, false]);
    fireEvent.click(tab("Upcoming"));
    const nextDay = screen.getByText("Tomorrow's follow-ups");
    expect(nextDay.classList.contains("crm-next-day")).toBe(true);
    const noneTomorrow = screen.getByText("No follow-ups scheduled for tomorrow.");
    expect(noneTomorrow.classList.contains("crm-queue-empty")).toBe(true);
    expect([shown(nextDay), shown(noneTomorrow), shown(noneDue)]).toEqual([true, true, false]);
    // Nothing scheduled at all: no empty list under it.
    expect(screen.queryByRole("heading", { name: "Scheduled next" })).toBeNull();
    view.unmount();

    // On a Friday, Monday is the next day follow-ups fall on.
    vi.setSystemTime(FRIDAY);
    renderToday();
    await screen.findByText("You're caught up on replies.");
    fireEvent.click(tab("Upcoming"));
    expect(shown(screen.getByText("Monday's follow-ups"))).toBe(true);
    expect(shown(screen.getByText("No follow-ups scheduled for Monday."))).toBe(true);
  });

  it("shows tomorrow's follow-ups as cards and the rest as Scheduled next rows", async () => {
    const agreed = conversation({
      id: "00000000-0000-4000-8000-0000000000b1",
      title: "Spring workshops",
      bucket: "coming_up",
      state: "scheduled",
      due_on: TOMORROW,
      reason: "Agreed follow-up date",
    });
    const meeting = conversation({
      id: "00000000-0000-4000-8000-0000000000b2",
      title: "Planning call",
      people: [lee],
      bucket: "coming_up",
      state: "scheduled",
      due_on: TOMORROW,
      reason: "Meeting scheduled",
    });
    const reminder = conversation({
      id: "00000000-0000-4000-8000-0000000000b3",
      title: "Workshop dates",
      people: [sam],
      bucket: "coming_up",
      state: "waiting",
      due_on: "2026-10-22",
      reason: "Follow-up 1 of 3",
      replied_at: "2026-10-16T15:00:00.000Z",
    });
    const nobody = conversation({
      id: "00000000-0000-4000-8000-0000000000b4",
      title: "Board update",
      people: [],
      bucket: "coming_up",
      state: "scheduled",
      due_on: "2026-10-23",
      reason: "Snoozed",
    });
    rows = [agreed, meeting, reminder, nobody];
    stubServer();
    renderToday();
    await screen.findByText("You're caught up on replies.");
    fireEvent.click(tab("Upcoming"));

    expect(screen.getByText("Tomorrow's follow-up").classList.contains("crm-next-day")).toBe(true);
    const cards = screen.getByRole("region", { name: "Upcoming follow-ups" });
    const followUp = await card("Dana Reyes", cards);
    expect(followUp.querySelector(".crm-card-when")?.textContent).toBe("Due tomorrow");
    expect(within(cards).getAllByRole("article")).toHaveLength(1);

    expect(screen.getByRole("heading", { name: "Scheduled next" }).classList.contains("crm-scheduled-heading")).toBe(true);
    const scheduled = document.querySelectorAll<HTMLElement>(".crm-scheduled .crm-scheduled-row");
    expect(scheduled).toHaveLength(3);
    const [meetingRow, samRow, nobodyRow] = scheduled;

    // A meeting tomorrow stays a line, with its chip.
    expect(meetingRow.querySelector(".crm-scheduled-date")?.textContent).toBe("Tue, Oct 20");
    expect(within(meetingRow).getByRole("button", { name: "Lee Park" })).toBeTruthy();
    expect(within(meetingRow).getByText("Planning call")).toBeTruthy();
    const chip = meetingRow.querySelector(".crm-chip.crm-chip-meeting");
    expect(chip?.textContent).toBe("Meeting");
    expect(chip?.querySelector("svg")).toBeTruthy();

    expect(samRow.querySelector(".crm-scheduled-date")?.textContent).toBe("Thu, Oct 22");
    expect(within(samRow).getByText("Reminder if Sam doesn't answer · Workshop dates")).toBeTruthy();
    expect(samRow.querySelector(".crm-chip-meeting")).toBeNull();

    // No one to open: the row is only words.
    expect(within(nobodyRow).getByText("Snoozed until this date · Board update")).toBeTruthy();
    expect(within(nobodyRow).queryByRole("button")).toBeNull();
    fireEvent.click(nobodyRow);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.some((call) => call.url.startsWith("/api/crm/records/"))).toBe(false);

    // Anywhere on a row opens its person: here, the date.
    fireEvent.click(samRow.querySelector(".crm-scheduled-date")!);
    await waitFor(() =>
      expect(requests("GET", `/api/crm/records/people/${sam.id}`)).toHaveLength(1),
    );
  });

  // Everyone you're meeting dates all their conversations by the meeting, so
  // Upcoming's first page can be meetings alone. The server lists the next
  // business day's follow-ups itself.
  it("shows the next business day's follow-ups even when meetings fill Upcoming's first page", async () => {
    const meetings = Array.from({ length: 50 }, (_, index) =>
      conversation({
        id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
        title: `Planning call ${index + 1}`,
        people: [lee],
        bucket: "coming_up",
        state: "scheduled",
        due_on: TODAY,
        reason: "Meeting scheduled",
      }),
    );
    const agreed = conversation({
      id: "00000000-0000-4000-8000-0000000000b1",
      title: "Spring workshops",
      bucket: "coming_up",
      state: "scheduled",
      due_on: TOMORROW,
      reason: "Agreed follow-up date",
    });
    rows = [...meetings, agreed];
    // The server's first page of Upcoming: fifty meetings, and the follow-up
    // further on.
    shape = (built) => ({
      ...built,
      buckets: { ...built.buckets, coming_up: page(meetings, { total: 51, nextOffset: 50 }) },
    });
    stubServer();
    renderToday();
    await screen.findByText("You're caught up on replies.");
    fireEvent.click(tab("Upcoming"));

    expect(screen.getByText("Tomorrow's follow-up")).toBeTruthy();
    const cards = screen.getByRole("region", { name: "Upcoming follow-ups" });
    const followUp = await card("Dana Reyes", cards);
    expect(followUp.querySelector(".crm-card-when")?.textContent).toBe("Due tomorrow");
    expect(screen.queryByText("No follow-ups scheduled for tomorrow.")).toBeNull();
    // The meetings stay Scheduled next's lines.
    expect(document.querySelectorAll(".crm-scheduled .crm-scheduled-row").length).toBeGreaterThan(0);
  });

  it("leaves the next day's follow-ups out of Scheduled next's later pages: they're page one's cards", async () => {
    const meetings = Array.from({ length: 50 }, (_, index) =>
      conversation({
        id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
        title: `Planning call ${index + 1}`,
        people: [lee],
        bucket: "coming_up",
        state: "scheduled",
        due_on: TODAY,
        reason: "Meeting scheduled",
      }),
    );
    const agreed = conversation({
      id: "00000000-0000-4000-8000-0000000000b1",
      title: "Spring workshops",
      bucket: "coming_up",
      state: "scheduled",
      due_on: TOMORROW,
      reason: "Agreed follow-up date",
    });
    rows = [...meetings, agreed];
    shape = (built) => ({
      ...built,
      buckets: { ...built.buckets, coming_up: page(meetings, { total: 51, nextOffset: 50 }) },
    });
    stubServer({
      "GET /api/crm/today?bucket=coming_up&offset=50&later=false": () =>
        json(page([agreed], { total: 51, nextOffset: null })),
    });
    renderToday();
    await screen.findByText("You're caught up on replies.");
    fireEvent.click(tab("Upcoming"));
    expect(await card("Dana Reyes", screen.getByRole("region", { name: "Upcoming follow-ups" }))).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "45 more in the next 14 days" }));
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(requests("GET", "/api/crm/today?bucket=coming_up&offset=50&later=false")).toHaveLength(1),
    );
    expect(await screen.findByRole("button", { name: "First page" })).toBeTruthy();
    const lines = [...document.querySelectorAll(".crm-scheduled .crm-scheduled-row")];
    expect(lines.some((line) => line.textContent?.includes("Spring workshops"))).toBe(false);
  });

  // The reply's conversation can now be due the next business day, listed
  // only with Upcoming's next-day follow-ups: the card where it was answered
  // still takes the CRM's copy from there.
  it("takes an answered card's newest copy from the next day's list too", async () => {
    const meetings = Array.from({ length: 50 }, (_, index) =>
      conversation({
        id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
        title: `Planning call ${index + 1}`,
        people: [lee],
        bucket: "coming_up",
        state: "scheduled",
        due_on: TODAY,
        reason: "Meeting scheduled",
      }),
    );
    const waiting: TodayRow = {
      ...reply,
      bucket: "coming_up",
      state: "waiting",
      due_on: TOMORROW,
      reason: "Reminder date you picked",
      user_confirmed: true,
      last_message_at: NOW.toISOString(),
      replied_at: NOW.toISOString(),
      reply_saved: true,
    };
    rows = [reply, ...meetings];
    shape = (built) => ({
      ...built,
      buckets: { ...built.buckets, coming_up: page(meetings, { total: 51, nextOffset: 50 }) },
    });
    stubServer({
      "POST /api/email/outbox/process": () => {
        // Sent: the conversation is due tomorrow now, past the meetings.
        rows = [waiting, ...meetings];
        return json({ processed: 1, items: [{ ...queued(Date.now()), status: "sent" }] });
      },
    });
    renderToday();
    const replies = await screen.findByRole("region", { name: "Replies" });
    const item = await card("Dana Reyes", replies);
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply(item, "<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));

    expect(await within(item).findByText("Saved to Dana's record")).toBeTruthy();
    expect(item.closest("section")).toBe(screen.getByRole("region", { name: "Replies" }));
  });

  // Everyone in a meeting has all their conversations dated by it: the server
  // sends Upcoming one line per meeting instead.
  it("lists an upcoming meeting once: when, who's in it, and how many conversations wait on it", async () => {
    const cafe: TodayRow = {
      id: "00000000-0000-4000-8000-0000000009a1",
      kind: "upcoming_meeting",
      title: "Career Cafe and Business Builders",
      state: "scheduled",
      bucket: "coming_up",
      due_on: "2026-10-22",
      nudge_number: 0,
      reason: "Meeting scheduled",
      people: [dana, sam, lee, kim],
      meeting: { starts_at: "2026-10-22T15:00:00.000Z", ends_at: "2026-10-22T16:00:00.000Z" },
      conversations_waiting: 154,
      draft_ids: [],
    };
    const coffee: TodayRow = {
      ...cafe,
      id: "00000000-0000-4000-8000-0000000009a2",
      title: "Virtual coffee",
      due_on: "2026-10-23",
      people: [lee],
      meeting: { starts_at: "2026-10-23T17:00:00.000Z", ends_at: "2026-10-23T17:30:00.000Z" },
      conversations_waiting: 1,
    };
    rows = [cafe, coffee];
    stubServer();
    renderToday();
    await screen.findByText("You're caught up on replies.");
    fireEvent.click(tab("Upcoming"));

    const [cafeLine, coffeeLine] = [
      ...document.querySelectorAll<HTMLElement>(".crm-scheduled .crm-scheduled-row"),
    ];
    expect(cafeLine.classList.contains("crm-scheduled-meeting")).toBe(true);
    expect(cafeLine.querySelector(".crm-scheduled-date")?.textContent).toBe("Thu, Oct 2211:00 AM");
    expect(cafeLine.querySelector(".crm-scheduled-date small")?.textContent).toBe("11:00 AM");
    expect(cafeLine.querySelector(".crm-scheduled-title")?.textContent).toBe(
      "Career Cafe and Business Builders",
    );
    expect(cafeLine.querySelector(".crm-scheduled-what")?.textContent).toBe(
      "With Dana Reyes, Sam Ortiz, Lee Park +1 · 154 conversations wait until then",
    );
    expect(within(cafeLine).getByRole("button", { name: "Sam Ortiz" })).toBeTruthy();
    expect(cafeLine.querySelector(".crm-chip.crm-chip-meeting")?.textContent).toBe("Meeting");
    expect(coffeeLine.querySelector(".crm-scheduled-what")?.textContent).toBe(
      "With Lee Park · 1 conversation waits until then",
    );
    // The count counts each meeting once: the server's own count.
    expect(tab("Upcoming").textContent).toBe("Upcoming 2");

    // Anywhere on the line opens its first person.
    fireEvent.click(cafeLine.querySelector(".crm-scheduled-date")!);
    await waitFor(() =>
      expect(requests("GET", `/api/crm/records/people/${dana.id}`)).toHaveLength(1),
    );
  });

  it("finds the next day's follow-ups on its first page when the server doesn't list them", async () => {
    const agreed = conversation({
      id: "00000000-0000-4000-8000-0000000000b1",
      title: "Spring workshops",
      bucket: "coming_up",
      state: "scheduled",
      due_on: TOMORROW,
      reason: "Agreed follow-up date",
    });
    rows = [agreed];
    // A server from before it listed them, or one whose day has turned since.
    for (const next_day of [undefined, { day: "2026-10-21", items: [] }]) {
      shape = (built) => ({ ...built, next_day });
      stubServer();
      const view = renderToday();
      await screen.findByText("You're caught up on replies.");
      fireEvent.click(tab("Upcoming"));
      const cards = screen.getByRole("region", { name: "Upcoming follow-ups" });
      expect(await card("Dana Reyes", cards)).toBeTruthy();
      view.unmount();
    }
  });

  it("shows more of the next 14 days, then later dates", async () => {
    const days = ["2026-10-21", "2026-10-22", "2026-10-23", "2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29"];
    rows = days.map((day, index) =>
      conversation({
        id: `00000000-0000-4000-8000-0000000000c${index}`,
        title: `Topic ${index + 1}`,
        people: [kim],
        bucket: "coming_up",
        state: "scheduled",
        due_on: day,
        reason: "Follow-up scheduled",
      }),
    );
    const later = ["2026-11-10", "2026-11-11", "2026-11-12"].map((day, index) =>
      conversation({
        id: `00000000-0000-4000-8000-0000000000d${index}`,
        title: `Later topic ${index + 1}`,
        people: [kim],
        bucket: "coming_up",
        state: "scheduled",
        due_on: day,
        reason: "Follow-up scheduled",
      }),
    );
    const afterThem = conversation({
      id: "00000000-0000-4000-8000-0000000000d9",
      title: "Topic 51",
      people: [kim],
      bucket: "coming_up",
      state: "scheduled",
      due_on: "2026-10-30",
      reason: "Follow-up scheduled",
    });
    // The server has a page past these seven.
    shape = (built) => ({
      ...built,
      buckets: {
        ...built.buckets,
        coming_up: { ...built.buckets.coming_up, total: 51, nextOffset: 50, laterCount: 3 },
      },
    });
    stubServer({
      "GET /api/crm/today?bucket=coming_up&offset=0&later=true": () =>
        json(page(later, { laterCount: 3 })),
      "GET /api/crm/today?bucket=coming_up&offset=50&later=false": () =>
        json(page([afterThem], { total: 51, laterCount: 3 })),
    });
    renderToday();
    await screen.findByText("You're caught up on replies.");
    fireEvent.click(tab("Upcoming"));
    const list = document.querySelector(".crm-scheduled") as HTMLElement;
    const lines = () => list.querySelectorAll(".crm-scheduled-row");
    expect(lines()).toHaveLength(5);
    expect(within(list).queryByText(/Topic 6/)).toBeNull();

    // What the click reveals: the rest of this page, not the next one.
    const more = within(list).getByRole("button", { name: "2 more in the next 14 days" });
    expect(more.classList.contains("crm-scheduled-more")).toBe(true);
    expect(within(list).queryByRole("button", { name: "Next page" })).toBeNull();
    fireEvent.click(more);
    expect(lines()).toHaveLength(7);
    expect(within(list).getByText(/Topic 7/)).toBeTruthy();
    expect(within(list).getByRole("button", { name: "Next page" })).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: "Show fewer" }));
    expect(lines()).toHaveLength(5);

    expect(requests("GET", "/api/crm/today?bucket=coming_up&offset=0&later=true")).toHaveLength(0);
    fireEvent.click(within(list).getByRole("button", { name: "Later scheduled · 3" }));
    expect(await within(list).findByText(/Later topic 3/)).toBeTruthy();
    expect(requests("GET", "/api/crm/today?bucket=coming_up&offset=0&later=true")).toHaveLength(1);
    expect(lines()).toHaveLength(8);
    expect(
      within(list).getByText(/Later topic 1/).closest(".crm-scheduled-row")?.querySelector(".crm-scheduled-date")
        ?.textContent,
    ).toBe("Tue, Nov 10");

    fireEvent.click(within(list).getByRole("button", { name: "Hide later dates" }));
    expect(within(list).queryByText(/Later topic/)).toBeNull();
    expect(lines()).toHaveLength(5);
    expect(within(list).getByRole("button", { name: "Later scheduled · 3" })).toBeTruthy();

    // The server's next page, then back.
    fireEvent.click(within(list).getByRole("button", { name: "2 more in the next 14 days" }));
    fireEvent.click(within(list).getByRole("button", { name: "Next page" }));
    expect(await within(list).findByText(/Topic 51/)).toBeTruthy();
    expect(requests("GET", "/api/crm/today?bucket=coming_up&offset=50&later=false")).toHaveLength(1);
    expect(lines()).toHaveLength(1);
    fireEvent.click(within(list).getByRole("button", { name: "First page" }));
    expect(await within(list).findByText(/Topic 7/)).toBeTruthy();
  });

  it("pages through a long queue, ten at a time", async () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      conversation({
        id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
        title: `Question ${index + 1}`,
        people: [{ id: `00000000-0000-4000-8000-0000000002${String(index).padStart(2, "0")}`, name: `Person ${index + 1}` }],
      }),
    );
    const next = conversation({
      id: "00000000-0000-4000-8000-000000000300",
      title: "Question 51",
      people: [{ id: "00000000-0000-4000-8000-000000000301", name: "Person 51" }],
    });
    rows = many;
    shape = (built) => ({
      ...built,
      buckets: { ...built.buckets, your_move: { ...built.buckets.your_move, total: 51, nextOffset: 50 } },
    });
    stubServer({
      "GET /api/crm/today?bucket=your_move&offset=50&later=false": () =>
        json(page([next], { total: 51 })),
    });
    renderToday();
    const replies = await screen.findByRole("region", { name: "Replies" });
    await card("Person 10", replies);
    expect(within(replies).getAllByRole("article")).toHaveLength(10);
    expect(within(replies).queryByText("Person 11")).toBeNull();
    expect(within(replies).queryByRole("button", { name: "Next page" })).toBeNull();

    const showMore = within(replies).getByRole("button", { name: "Show more" });
    // Quiet, never the red link style.
    expect(showMore.className).toBe("crm-page-link");
    fireEvent.click(showMore);
    expect(within(replies).getAllByRole("article")).toHaveLength(12);
    expect(within(replies).getByRole("button", { name: "Next page" }).className).toBe("crm-page-link");
    fireEvent.click(within(replies).getByRole("button", { name: "Next page" }));
    expect(await card("Person 51", replies)).toBeTruthy();
    expect(within(replies).getAllByRole("article")).toHaveLength(1);
    expect(requests("GET", "/api/crm/today?bucket=your_move&offset=50&later=false")).toHaveLength(1);

    fireEvent.click(within(replies).getByRole("button", { name: "First page" }));
    expect(await card("Person 12", replies)).toBeTruthy();
    expect(within(replies).queryByText("Person 51")).toBeNull();
  });

  // Every queue stays mounted so its cards keep their state; the others are hidden.
  it("keeps Upcoming mounted but hidden until its tab is chosen", async () => {
    stubServer();
    renderToday();
    await card("Dana Reyes");
    const upcoming = document.querySelector(".crm-upcoming") as HTMLElement;
    expect(upcoming.hasAttribute("hidden")).toBe(true);

    fireEvent.click(tab("Upcoming"));
    expect(upcoming.hasAttribute("hidden")).toBe(false);
    // The same element, mounted all along.
    expect(document.querySelector(".crm-upcoming")).toBe(upcoming);

    fireEvent.click(tab("Due today"));
    expect(upcoming.hasAttribute("hidden")).toBe(true);
    fireEvent.click(tab("Upcoming"));
    expect(upcoming.hasAttribute("hidden")).toBe(false);
  });

  it("offers the server's next page at once when every loaded scheduled row already shows", async () => {
    const scheduledOn = (days: string[]) =>
      days.map((day, index) =>
        conversation({
          id: `00000000-0000-4000-8000-0000000000e${index}`,
          title: `Topic ${index + 1}`,
          people: [kim],
          bucket: "coming_up",
          state: "scheduled",
          due_on: day,
          reason: "Follow-up scheduled",
        }),
      );
    // The server has a page past what it sent.
    shape = (built) => ({
      ...built,
      buckets: {
        ...built.buckets,
        coming_up: { ...built.buckets.coming_up, total: 51, nextOffset: 50 },
      },
    });
    const afterThem = conversation({
      id: "00000000-0000-4000-8000-0000000000e9",
      title: "Topic 51",
      people: [kim],
      bucket: "coming_up",
      state: "scheduled",
      due_on: "2026-10-30",
      reason: "Follow-up scheduled",
    });
    stubServer({
      "GET /api/crm/today?bucket=coming_up&offset=50&later=false": () =>
        json(page([afterThem], { total: 51 })),
    });

    // Exactly the five that show first: nothing is left to reveal, so no "N more"
    // button stands between the rows and the next page.
    rows = scheduledOn(["2026-10-21", "2026-10-22", "2026-10-23", "2026-10-26", "2026-10-27"]);
    const view = renderToday();
    await screen.findByText("You're caught up on replies.");
    fireEvent.click(tab("Upcoming"));
    const list = document.querySelector(".crm-scheduled") as HTMLElement;
    expect(list.querySelectorAll(".crm-scheduled-row")).toHaveLength(5);
    expect(within(list).queryByRole("button", { name: /more in the next 14 days/ })).toBeNull();
    fireEvent.click(within(list).getByRole("button", { name: "Next page" }));
    expect(await within(list).findByText(/Topic 51/)).toBeTruthy();
    expect(requests("GET", "/api/crm/today?bucket=coming_up&offset=50&later=false")).toHaveLength(1);
    view.unmount();

    // One row more than shows first: the page's own rows come before its next page.
    rows = scheduledOn([
      "2026-10-21",
      "2026-10-22",
      "2026-10-23",
      "2026-10-26",
      "2026-10-27",
      "2026-10-28",
    ]);
    renderToday();
    await screen.findByText("You're caught up on replies.");
    fireEvent.click(tab("Upcoming"));
    const longer = document.querySelector(".crm-scheduled") as HTMLElement;
    expect(longer.querySelectorAll(".crm-scheduled-row")).toHaveLength(5);
    expect(within(longer).queryByRole("button", { name: "Next page" })).toBeNull();
    fireEvent.click(within(longer).getByRole("button", { name: "1 more in the next 14 days" }));
    expect(within(longer).getByRole("button", { name: "Next page" })).toBeTruthy();
  });

  // The record keeps the name it is stored under; Today reads it as people say it.
  it("reads a name stored Last, First as First Last, in a card's header and in a scheduled row", async () => {
    const owed = conversation({
      id: "00000000-0000-4000-8000-0000000000a5",
      external_id: "thread-1",
      people: [grace, sam],
    });
    const reminder = conversation({
      id: "00000000-0000-4000-8000-0000000000b5",
      title: "Workshop dates",
      people: [grace],
      bucket: "coming_up",
      state: "waiting",
      due_on: "2026-10-22",
      reason: "Follow-up 1 of 3",
      replied_at: "2026-10-16T15:00:00.000Z",
    });
    rows = [owed, reminder];
    stubServer();
    renderToday();

    const replies = await screen.findByRole("region", { name: "Replies" });
    const item = await card("Grace Okafor", replies);
    const who = item.querySelector(".crm-card-who") as HTMLElement;
    expect(who.querySelector(".crm-card-names")?.textContent).toBe("Grace Okafor, Sam Ortiz");
    expect(who.querySelector(".crm-avatar")?.textContent).toBe("GO");
    expect(within(who).getByRole("button", { name: "Grace Okafor" })).toBeTruthy();
    expect(within(who).queryByRole("button", { name: "Okafor, Grace" })).toBeNull();

    fireEvent.click(tab("Upcoming"));
    const row = document.querySelector(".crm-scheduled .crm-scheduled-row") as HTMLElement;
    expect(row.querySelector(".crm-scheduled-who")?.textContent).toBe("Grace Okafor");
    expect(within(row).getByRole("button", { name: "Grace Okafor" })).toBeTruthy();
    // The sentence already used her first name.
    expect(within(row).getByText("Reminder if Grace doesn't answer · Workshop dates")).toBeTruthy();
    expect(screen.queryByText(/Okafor, Grace/)).toBeNull();

    // Still her record, stored as it was: opening it reads it and writes nothing.
    fireEvent.click(within(row).getByRole("button", { name: "Grace Okafor" }));
    await waitFor(() =>
      expect(requests("GET", `/api/crm/records/people/${grace.id}`)).toHaveLength(1),
    );
    expect(calls.filter((call) => call.method !== "GET" && call.url.startsWith("/api/crm/"))).toEqual([]);
  });
});

describe("answered cards", () => {
  it("keeps a card in Replies after the reply goes, as the waiting card", async () => {
    const waiting: TodayRow = {
      ...reply,
      bucket: "coming_up",
      state: "waiting",
      due_on: "2026-10-23",
      reason: "Follow-up 1 of 3",
      user_confirmed: true,
      // The CRM has the reply: it is the conversation's last message now.
      last_message_at: NOW.toISOString(),
      replied_at: NOW.toISOString(),
      reply_saved: true,
      reminder_if_replied: "2026-10-28",
    };
    stubServer({
      "POST /api/email/outbox/process": () => {
        // Sent, and the overview now lists the conversation in Upcoming only.
        rows = [waiting];
        return json({ processed: 1, items: [{ ...queued(Date.now()), status: "sent" }] });
      },
    });
    renderToday();
    const replies = await screen.findByRole("region", { name: "Replies" });
    const item = await card("Dana Reyes", replies);
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply(item, "<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));

    expect(await within(item).findByText("Saved to Dana's record")).toBeTruthy();
    expect(within(item).getByText(waitingOn("Dana Reyes"))).toBeTruthy();
    expect(within(item).getByText("Reminder Fri, Oct 23 if Dana doesn't answer")).toBeTruthy();
    // The same card, still under Replies.
    expect(item.isConnected).toBe(true);
    expect(item.closest("section")).toBe(screen.getByRole("region", { name: "Replies" }));
    expect(tab("Replies").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("You're caught up on replies.")).toBeNull();
    expect(requests("POST", "/api/email/outbox/process")).toHaveLength(1);
  });

  it("keeps the sent reply's own reminder until the CRM has the email itself", async () => {
    // Gmail couldn't be read after sending: the CRM confirmed the reply, but
    // the conversation's newest message is still Dana's.
    const confirmed: TodayRow = {
      ...reply,
      bucket: "coming_up",
      state: "waiting",
      due_on: "2026-10-23",
      reason: "Follow-up 1 of 3",
      user_confirmed: true,
      replied_at: NOW.toISOString(),
      reply_saved: false,
      // What one more reply would get, not this one.
      reminder_if_replied: "2026-10-28",
    };
    stubServer({
      "POST /api/email/outbox/process": () => {
        rows = [confirmed];
        return json({ processed: 1, items: [{ ...queued(Date.now()), status: "sent" }] });
      },
    });
    renderToday();
    const item = await card("Dana Reyes", await screen.findByRole("region", { name: "Replies" }));
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply(item, "<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));

    // The reload after sending has landed: Upcoming lists the conversation.
    await waitFor(() => expect(tab("Upcoming").textContent).toBe("Upcoming 1"));
    expect(within(item).getByText("You replied today")).toBeTruthy();
    expect(within(item).getByText("Reminder Fri, Oct 23 if Dana doesn't answer")).toBeTruthy();
    expect(within(item).queryByText(/Oct 28/)).toBeNull();
    expect(item.isConnected).toBe(true);
  });

  it("keeps a reply waiting in Outbox on its card while another queue is open", async () => {
    rows = [reply, dueToday];
    stubServer({
      // A whole minute to go.
      "POST /api/email/outbox": () => json(queued(Date.now() + 60_000), 201),
    });
    renderToday();
    const item = await card("Dana Reyes", await screen.findByRole("region", { name: "Replies" }));
    fireEvent.click(within(item).getByRole("button", { name: "Reply" }));
    await typeReply(item, "<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(within(item).getByRole("button", { name: "Send" }));
    expect(await within(item).findByRole("button", { name: "Undo" })).toBeTruthy();

    fireEvent.click(tab("Due today"));
    expect(await card("Lee Park", screen.getByRole("region", { name: "Follow-ups due today" }))).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    fireEvent.click(tab("Replies"));

    // The same card, still sending: Undo, and no second Reply.
    expect(await card("Dana Reyes", screen.getByRole("region", { name: "Replies" }))).toBe(item);
    expect(within(item).getByText(/^Sending in \d:\d\d$/)).toBeTruthy();
    expect(within(item).getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "Reply" })).toBeNull();
    expect(requests("POST", "/api/email/outbox")).toHaveLength(1);
  });

  it("keeps a card answered another way, even once the CRM lists it nowhere", async () => {
    stubServer({
      "POST /api/crm/followups": () => {
        // Its reminder falls past this page of Upcoming.
        rows = [];
        return json({ ok: true, undo_id: "undo-1" });
      },
    });
    const view = renderToday();
    const replies = await screen.findByRole("region", { name: "Replies" });
    const item = await card("Dana Reyes", replies);
    fireEvent.click(within(item).getByRole("button", { name: "Replied elsewhere" }));

    expect(await within(item).findByText("You replied another way today")).toBeTruthy();
    expect(within(item).getByText(waitingOn("Dana Reyes"))).toBeTruthy();
    expect(within(item).getByText("Reminder Fri, Oct 23 if Dana doesn't answer")).toBeTruthy();
    expect(within(item).queryByText("Saved to Dana's record")).toBeNull();
    expect(item.isConnected).toBe(true);
    expect(requests("GET", "/api/crm/today?view=overview").length).toBeGreaterThan(1);

    // Remembered for this visit only.
    view.unmount();
    renderToday();
    expect(await screen.findByText("You're caught up on replies.")).toBeTruthy();
    expect(screen.queryByText("Dana Reyes")).toBeNull();
  });
});

describe("the side column", () => {
  it("keeps the review lists at the side, folded, and remembers them", async () => {
    const unsorted = conversation({
      id: "00000000-0000-4000-8000-0000000000e1",
      title: "Introductions",
      people: [sam],
      bucket: "needs_review",
      state: "needs_review",
      not_sorted: true,
      due_on: null,
      reason: "Response needed has not been confirmed",
      activity_at: "2026-10-16T15:00:00.000Z",
    });
    rows = [reply, unsorted];
    reviews = {
      items: [
        {
          id: "review-1",
          kind: "identity_match",
          payload: { name: "J. Ellis", identities: [{ kind: "email", value: "j.ellis@example.org" }] },
        },
      ],
      total: 1,
    };
    stubServer();
    const view = renderToday();
    await card("Dana Reyes");
    const review = sideGroup("Review suggestions");
    expect(review.open).toBe(false);
    expect(sideGroup("Start a conversation").open).toBe(false);
    // Its count: unsorted conversations and the questions waiting on you.
    await waitFor(() => expect(review.querySelector(".crm-side-count")?.textContent).toBe("2"));
    expect(screen.queryByText("Sam Ortiz")).toBeNull();
    expect(screen.queryByText("Who is J. Ellis?")).toBeNull();

    fireEvent.click(review.querySelector("summary")!);
    const item = await card("Sam Ortiz", review);
    expect(item.classList.contains("crm-card")).toBe(true);
    expect(await within(review).findByText("Who is J. Ellis?")).toBeTruthy();
    expect(
      within(review).getByText("Updates and questions that need your judgment.").classList.contains(
        "crm-side-description",
      ),
    ).toBe(true);
    expect(window.localStorage.getItem("amaru-motion-crm-side:review")).toBe("open");

    // Open again the next time Today opens; the other group stays folded.
    view.unmount();
    renderToday();
    await card("Dana Reyes");
    expect(sideGroup("Review suggestions").open).toBe(true);
    expect(await card("Sam Ortiz", sideGroup("Review suggestions"))).toBeTruthy();
    expect(sideGroup("Start a conversation").open).toBe(false);

    fireEvent.click(sideGroup("Review suggestions").querySelector("summary")!);
    await waitFor(() =>
      expect(window.localStorage.getItem("amaru-motion-crm-side:review")).toBe("closed"),
    );
    // Folded: hidden, but kept, so a reply begun there keeps its box.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Sam Ortiz" })).toBeNull());
    expect(sideGroup("Review suggestions").querySelector(".crm-side-body")?.hasAttribute("hidden")).toBe(
      true,
    );
  });

  // Red is for what is due and for Send: the questions' paging and Ignore are
  // links in ink.
  it("pages the review questions and ignores one with ink links, not red ones", async () => {
    const question = (n: number) => ({
      id: `review-${n}`,
      kind: "identity_match",
      payload: { name: `Person ${n}`, identities: [{ kind: "email", value: `p${n}@example.org` }] },
    });
    rows = [reply];
    reviews = { items: [question(1)], total: 60 };
    stubServer({
      "GET /api/crm/reviews?offset=50": () => json({ items: [question(51)], total: 60 }),
    });
    renderToday();
    await card("Dana Reyes");
    const review = sideGroup("Review suggestions");
    fireEvent.click(review.querySelector("summary")!);
    expect(await within(review).findByText("Who is Person 1?")).toBeTruthy();
    const ink = (element: HTMLElement) => {
      expect(element.classList.contains("crm-ink-link"), element.textContent ?? "").toBe(true);
      expect([...element.classList].filter((name) => /heat|accent|red|rose/.test(name))).toEqual([]);
    };
    ink(within(review).getByRole("button", { name: "Ignore" }));
    const next = within(review).getByRole("button", { name: "Next" });
    ink(next);

    fireEvent.click(next);
    expect(await within(review).findByText("Who is Person 51?")).toBeTruthy();
    ink(within(review).getByRole("button", { name: "Previous" }));
  });

  it("keeps a reply begun at the side while its group is folded", async () => {
    const unsorted = conversation({
      id: "00000000-0000-4000-8000-0000000000e2",
      external_id: "thread-1",
      title: "Introductions",
      people: [sam],
      bucket: "needs_review",
      state: "needs_review",
      not_sorted: true,
      due_on: null,
      reason: "Response needed has not been confirmed",
      activity_at: "2026-10-16T15:00:00.000Z",
    });
    rows = [unsorted];
    // An unsorted card offers Reply only for a reply already begun.
    keepReply("thread-1", {
      html: "<p>Thanks, Sam.</p>",
      attachments: [],
      open: true,
      savedDraftId: null,
      envelope: null,
      draftVersion: null,
      hold: null,
      outboxId: null,
    });
    stubServer();
    renderToday();
    await screen.findByText("You're caught up on replies.");
    const review = sideGroup("Review suggestions");
    fireEvent.click(review.querySelector("summary")!);
    const item = await card("Sam Ortiz", review);
    await typeReply(item, "<p>Thanks, Sam. Both dates work for us.</p>");

    fireEvent.click(review.querySelector("summary")!);
    await waitFor(() => expect(review.querySelector(".crm-side-body")?.hasAttribute("hidden")).toBe(true));
    expect(within(review).queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.click(review.querySelector("summary")!);
    await waitFor(() => expect(review.querySelector(".crm-side-body")?.hasAttribute("hidden")).toBe(false));

    // The same card, its box open with the words typed.
    expect(await card("Sam Ortiz", review)).toBe(item);
    expect(replyText(item)).toBe("Thanks, Sam. Both dates work for us.");
    expect(within(item).getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("lists people to start with, and opens them from anywhere on the row", async () => {
    const morgan = uncontacted("00000000-0000-4000-8000-0000000000f1", "Morgan Chen", {
      priority: "top10",
      draft_ids: ["draft-9"],
    });
    const luis = uncontacted("00000000-0000-4000-8000-0000000000f2", "Luis Ortega", { priority: "high" });
    const jess = uncontacted("00000000-0000-4000-8000-0000000000f3", "Jess Liu", { priority: "explore" });
    const harbor = uncontacted("00000000-0000-4000-8000-0000000000f4", "Harbor City Works", {
      kind: "company",
    });
    rows = [reply, morgan, luis, jess, harbor];
    stubServer();
    const opened = emailRequests();
    renderToday();
    await card("Dana Reyes");
    const start = sideGroup("Start a conversation");
    await waitFor(() => expect(start.querySelector(".crm-side-count")?.textContent).toBe("4"));
    fireEvent.click(start.querySelector("summary")!);
    expect(await within(start).findByText("People you haven't contacted yet.")).toBeTruthy();

    const rowOf = (name: string) =>
      within(start).getByRole("button", { name }).closest(".crm-side-row") as HTMLElement;
    const first = await waitFor(() => rowOf("Morgan Chen"));
    const company = rowOf("Harbor City Works");
    expect(first.querySelector(".crm-chip.crm-chip-top10")?.textContent).toBe("Top 10");
    const chipOf = (name: string) => rowOf(name).querySelector(".crm-chip:not(button)");
    expect(chipOf("Luis Ortega")?.textContent).toBe("High");
    expect(chipOf("Luis Ortega")?.classList.contains("crm-chip-top10")).toBe(false);
    expect(chipOf("Jess Liu")?.textContent).toBe("Explore");
    expect(company.querySelector(".crm-chip")).toBeNull();
    // Only someone with a draft waiting has the chip that opens it.
    expect(within(rowOf("Luis Ortega")).queryByRole("button", { name: "Draft ready" })).toBeNull();

    // Draft ready opens the draft in Email, and not the record.
    const draft = within(first).getByRole("button", { name: "Draft ready" });
    expect(draft.classList.contains("crm-chip")).toBe(true);
    fireEvent.click(draft);
    expect(opened).toEqual([expect.objectContaining({ draftId: "draft-9" })]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.some((call) => call.url.startsWith("/api/crm/records/"))).toBe(false);

    // Anywhere else on the row opens the record: a person, then a company.
    fireEvent.click(first.querySelector(".crm-chip-top10")!);
    await waitFor(() =>
      expect(requests("GET", `/api/crm/records/people/${morgan.id}`)).toHaveLength(1),
    );
    fireEvent.click(company);
    await waitFor(() =>
      expect(requests("GET", `/api/crm/records/companies/${harbor.id}`)).toHaveLength(1),
    );
    expect(
      screen.getByText(/Nothing is sent without you\./).classList.contains("crm-side-foot"),
    ).toBe(true);
  });

  it("reads a person stored Last, First as First Last in the Start list, and leaves a company's comma alone", async () => {
    const okafor = uncontacted("00000000-0000-4000-8000-0000000000f5", "Okafor, Grace", {
      priority: "high",
    });
    const harbor = uncontacted("00000000-0000-4000-8000-0000000000f6", "Harbor City Works, Inc.", {
      kind: "company",
    });
    rows = [reply, okafor, harbor];
    stubServer();
    renderToday();
    await card("Dana Reyes");
    const start = sideGroup("Start a conversation");
    await waitFor(() => expect(start.querySelector(".crm-side-count")?.textContent).toBe("2"));
    fireEvent.click(start.querySelector("summary")!);

    const names = await waitFor(() => {
      const found = [...start.querySelectorAll(".crm-side-row-name")].map((name) => name.textContent);
      if (found.length < 2) throw new Error("Start list not drawn yet");
      return found;
    });
    expect(names).toEqual(["Grace Okafor", "Harbor City Works, Inc."]);
    expect(within(start).getByRole("button", { name: "Grace Okafor" })).toBeTruthy();

    // Its row opens the record by id: a person, stored as it was.
    fireEvent.click(within(start).getByRole("button", { name: "Grace Okafor" }));
    await waitFor(() =>
      expect(requests("GET", `/api/crm/records/people/${okafor.id}`)).toHaveLength(1),
    );
  });
});
