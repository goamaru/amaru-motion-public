/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { AttentionGroup, AttentionItem, LaterItem } from "@/lib/home/attention";
import { AttentionList } from "../attention-list";
import { HomeSide, resetSavedDraftsCache } from "../home-side";

/* The two lists on their own: each card, and each row of Waiting and later, opens the exact thing it
   names. Home's briefing and clock are not involved; the cards are handed over as the model makes them,
   and the screens Home would open are spies. */

// Home sits inside the CRM provider in the app; here only the parts of it Home calls.
const crm = vi.hoisted(() => ({ open: vi.fn(), notify: vi.fn(), invalidate: vi.fn() }));
vi.mock("@/components/crm/CrmProvider", async (original) => ({
  ...(await original<typeof import("@/components/crm/CrmProvider")>()),
  useCrm: () => crm,
}));

const opens = { onOpenHold: vi.fn(), onOpenTask: vi.fn(), onOpenCrm: vi.fn() };
const retry = vi.fn();
// Saving the task is Home's job; the list only waits to hear whether it was saved.
const markDone = vi.fn<(item: AttentionItem) => Promise<boolean>>();
// Replying has its own tests (home-reply.test.tsx); here nothing is sent.
const replySent = vi.fn();
// What Home does once a CRM button's press is saved, and once its Undo is: hiding the card and asking for the day.
const cardChanged = vi.fn<(item: AttentionItem) => void>();
const cardRestored = vi.fn<(item: AttentionItem) => void>();

/** A card as the model makes it. Say only what a test changes. */
const card = (over: Partial<AttentionItem> = {}): AttentionItem => ({
  key: "card", kind: "reply", group: "requests", label: "Dana Whitfield · Spring pilot", title: "Reply to Dana",
  detail: null, why: null, chip: null, target: { type: "crm" }, person: null, task: null, actions: null, email: null, ...over,
});
/** What the CRM's buttons read of Dana's email: a sorted reply he owes, their word last. Say only what a test changes. */
const danaRow = (over: Partial<NonNullable<AttentionItem["actions"]>> = {}): NonNullable<AttentionItem["actions"]> => ({
  id: "c1", kind: "conversation", title: "Spring pilot", channel: "email", external_id: "th1", bucket: "your_move",
  not_sorted: false, last_inbound_at: "2026-10-19", replied_at: null, reminder_if_replied: null, deal_id: null,
  people: [{ id: "p1", name: "Dana Whitfield" }], ...over,
});
// An email Dana is waiting on: the CRM's buttons close it, and Reply answers it.
const reply = card({
  key: "crm-c1", target: { type: "thread", threadId: "th1" }, person: { id: "p1", name: "Dana Whitfield" },
  actions: danaRow(),
  email: { threadId: "th1", lastMessageAt: null, repliedAt: null, people: [{ id: "p1", name: "Dana Whitfield" }] },
});
const hold = card({
  key: "hold-h1", kind: "hold", group: "holds", label: "Scheduling hold", title: "Hold for Eastgate Workforce",
  detail: "Confirm the time or release it.", target: { type: "hold", id: "h1" },
});
const task = card({
  key: "task-t1", kind: "task", group: "tasks", label: "Task", title: "Send the proposal",
  target: { type: "task", id: "t1" }, task: { id: "t1", status: "pending" },
});
// A follow-up on LinkedIn: there is no email to open, only the person.
const linkedIn = card({
  key: "crm-c2", kind: "follow_up", group: "follow_ups", label: "Marcus Bell · Intro on LinkedIn", title: "Follow up with Marcus",
  why: "No reply since you wrote on Tue, Oct 13. Check in after a quiet spell.", target: { type: "person", id: "p1" },
  person: { id: "p1", name: "Marcus Bell" },
});

/** `count` cards of one group, titled by their place in it. */
const group = (name: AttentionGroup, count: number): AttentionItem[] =>
  Array.from({ length: count }, (_, i) => card({ key: `${name}-${i + 1}`, group: name, title: `${name} ${i + 1}` }));

const list = (items: AttentionItem[]) => (
  <AttentionList items={items} failed={[]} {...opens} onMarkDone={markDone} onCardChanged={cardChanged} onCardRestored={cardRestored} onReplySent={replySent} onRetry={retry} />
);
const showList = (items: AttentionItem[]) => render(list(items));
const titles = () => screen.queryAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);

beforeEach(() => {
  for (const fn of [...Object.values(opens), ...Object.values(crm), retry, replySent, cardChanged, cardRestored]) fn.mockReset();
  markDone.mockReset().mockResolvedValue(true);
  resetSavedDraftsCache();
  // Saved drafts, in the side column, asks Gmail; these tests have none.
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => [] }) as unknown as Response);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("A card's button", () => {
  it("asks for the exact hold and task", () => {
    showList([hold, task]);
    fireEvent.click(screen.getByRole("button", { name: "Review hold" }));
    expect(opens.onOpenHold).toHaveBeenCalledTimes(1);
    expect(opens.onOpenHold).toHaveBeenCalledWith("h1");

    fireEvent.click(screen.getByRole("button", { name: "Open task" }));
    expect(opens.onOpenTask).toHaveBeenCalledTimes(1);
    expect(opens.onOpenTask).toHaveBeenCalledWith("t1");
    // Neither falls back to a list.
    expect(opens.onOpenCrm).not.toHaveBeenCalled();
  });

  it("opens the person when there's no email", () => {
    showList([linkedIn]);
    fireEvent.click(screen.getByRole("button", { name: "Open in CRM" }));
    expect(crm.open).toHaveBeenCalledTimes(1);
    expect(crm.open).toHaveBeenCalledWith({ kind: "people", id: "p1" });
    expect(opens.onOpenCrm).not.toHaveBeenCalled();
  });

  it("opens the CRM's list when there is no thread and nobody to open", () => {
    showList([card({ key: "crm-c3", kind: "follow_up", group: "follow_ups", title: "Follow up with Proposal" })]);
    fireEvent.click(screen.getByRole("button", { name: "Open in CRM" }));
    expect(opens.onOpenCrm).toHaveBeenCalledTimes(1);
    expect(crm.open).not.toHaveBeenCalled();
  });

  it("opens the email thread, and no screen", () => {
    showList([card({ target: { type: "thread", threadId: "th1" } })]);
    const asked: Array<Record<string, unknown>> = [];
    const listen = (event: Event) => asked.push((event as CustomEvent).detail);
    window.addEventListener("motion:crm-email", listen);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Open in Email" }));
    } finally {
      window.removeEventListener("motion:crm-email", listen);
    }
    expect(asked).toEqual([{ threadId: "th1", requestId: expect.any(String) }]);
    expect(crm.open).not.toHaveBeenCalled();
  });

  it("says why the card is there under its detail", () => {
    showList([card({ detail: "Dana needs pricing", why: "They wrote on Mon, Oct 19." })]);
    const lines = [...screen.getByRole("article").querySelectorAll("p")];
    expect(lines.map((line) => [line.className, line.textContent])).toEqual([
      ["home-reason", "Dana needs pricing"],
      ["home-why", "They wrote on Mon, Oct 19."],
    ]);
  });
});

describe("Mark done", () => {
  const buttonsOf = (title: string) =>
    within(screen.getByRole("heading", { level: 3, name: title }).closest("article") as HTMLElement).getAllByRole("button");
  const markDoneButton = () => screen.getByRole("button", { name: /^Mark(ing)? done/ }) as HTMLButtonElement;

  it("sits beside the card's own button on a task, and on no email or hold", () => {
    showList([hold, task, reply]);
    expect(screen.getAllByRole("button", { name: "Mark done" })).toHaveLength(1);
    expect(buttonsOf("Send the proposal").map((button) => button.textContent)).toEqual(["Open task", "Mark done"]);
    // An email is closed with the CRM's own buttons (D37), not Mark done.
    expect(buttonsOf("Reply to Dana").map((button) => button.textContent)).not.toContain("Mark done");
    expect(buttonsOf("Hold for Eastgate Workforce").map((button) => button.textContent)).toEqual(["Review hold"]);
  });

  it("tells a screen reader which task it belongs to", () => {
    showList([task, card({ ...task, key: "task-t2", title: "Book the room", task: { id: "t2", status: "pending" } })]);
    const described = screen.getAllByRole("button", { name: "Mark done" }).map((button) => document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent);
    expect(described).toEqual(["Send the proposal", "Book the room"]);
  });

  it("hands over the task card it was pressed on, and opens nothing", () => {
    const pressed = task;
    showList([pressed]);
    fireEvent.click(markDoneButton());
    expect(markDone).toHaveBeenCalledTimes(1);
    expect(markDone).toHaveBeenCalledWith(pressed);
    // Marking done is not opening the task, the email or the CRM.
    expect(opens.onOpenTask).not.toHaveBeenCalled();
    expect(opens.onOpenCrm).not.toHaveBeenCalled();
    expect(crm.open).not.toHaveBeenCalled();
  });

  it("can't be pressed again while the task is being saved", async () => {
    let finish!: (saved: boolean) => void;
    markDone.mockReturnValueOnce(new Promise<boolean>((resolve) => { finish = resolve; }));
    showList([task]);
    fireEvent.click(markDoneButton());

    expect(markDoneButton().textContent).toBe("Marking done…");
    // Dimmed for a screen reader, but not `disabled`: a disabled button can't keep keyboard focus (see below).
    expect(markDoneButton().getAttribute("aria-disabled")).toBe("true");
    expect(markDoneButton().disabled).toBe(false);
    fireEvent.click(markDoneButton());
    expect(markDone).toHaveBeenCalledTimes(1);

    // Saved: the card goes with Home's next draw, so the button doesn't come back to be pressed twice.
    await act(async () => finish(true));
    expect(markDoneButton().getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // A disabled button isn't focusable, so a keyboard user's focus would drop to the page when it was disabled, and a failed
  // save would leave them nowhere. It stays in the tab order while it saves, and keeps focus through a failure.
  it("keeps keyboard focus on Mark done while it saves, and when the save fails", async () => {
    let finish!: (saved: boolean) => void;
    markDone.mockReturnValueOnce(new Promise<boolean>((resolve) => { finish = resolve; }));
    showList([task]);
    const button = markDoneButton();
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(button);
    expect(button.disabled).toBe(false);

    // Someone who tabs away and back while it saves finds it still focusable.
    screen.getByRole("button", { name: "Open task" }).focus();
    button.focus();
    expect(document.activeElement).toBe(button);

    await act(async () => finish(false));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't mark it done.");
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
  });

  it.each([
    ["isn't saved", () => markDone.mockResolvedValueOnce(false)],
    ["fails outright", () => markDone.mockRejectedValueOnce(new Error("Failed to fetch"))],
  ])("says so when the task %s, and lets you try again", async (_, fail) => {
    fail();
    showList([task]);
    fireEvent.click(markDoneButton());

    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't mark it done.");
    expect(markDoneButton().textContent).toBe("Mark done");
    expect(markDoneButton().hasAttribute("aria-disabled")).toBe(false);

    // The line belongs to the attempt that failed: a new one clears it.
    fireEvent.click(markDoneButton());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(markDone).toHaveBeenCalledTimes(2);
  });
});

// An email's card, and a recap's, takes the CRM card's buttons from the piece Today's card uses (D37). What each press
// does has its own tests (card-actions.test.tsx, today-card.test.tsx); here, which buttons a card draws and where,
// and what the list does once a press is saved.
describe("The CRM's buttons on a card", () => {
  const cardOf = (title: string) => screen.getByRole("heading", { level: 3, name: title }).closest("article") as HTMLElement;
  const names = (scope: HTMLElement) => within(scope).getAllByRole("button").map((button) => button.textContent);
  /** The CRM's answer to a press: saved, with an Undo, unless a test says otherwise. */
  const crmAnswers = (answer: () => Response = () => new Response(JSON.stringify({ ok: true, undo_id: "undo-1" }), { status: 200 })) =>
    vi.stubGlobal("fetch", async (url: string) => (String(url).startsWith("/api/crm/") ? answer() : ({ ok: true, json: async () => [] }) as unknown as Response));
  const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  it("puts Snooze at the end of the card's own row, and the CRM card's second row under it", () => {
    showList([reply]);
    const item = cardOf("Reply to Dana");
    expect(names(item.querySelector(".attention-bottom") as HTMLElement)).toEqual(["Reply", "Open in Email", "Show email", "Snooze"]);
    const second = item.querySelector(".attention-resolve") as HTMLElement;
    // The CRM's own row, so it is laid out as the CRM's is, on phones too.
    expect(second.className).toBe("attention-resolve crm-card-row2");
    expect(names(second.querySelector(".crm-card-resolve") as HTMLElement)).toEqual(["Replied elsewhere", "Done", "No action needed", "Not interested"]);
    expect(names(second)).toEqual(["Replied elsewhere", "Done", "No action needed", "Not interested", "Spam", "Move", "Delete", "Dana Whitfield"]);
    // Open in Email stays the card's own labelled button: Gmail's group here is Move and Delete.
    expect(within(second).queryByRole("button", { name: "Open in Email" })).toBeNull();
  });

  it("shows No action needed only where their word is last", () => {
    showList([card({ ...reply, key: "crm-his", title: "Follow up with Dana", actions: danaRow({ bucket: "follow_up", replied_at: "2026-10-20T13:00:00.000Z" }) })]);
    expect(names(cardOf("Follow up with Dana"))).not.toContain("No action needed");
    expect(names(cardOf("Follow up with Dana"))).toContain("Done");
  });

  it("shows Replied elsewhere only on a sorted reply he owes", () => {
    showList([card({ ...reply, key: "crm-new", title: "New email from Dana", actions: danaRow({ bucket: "needs_review", not_sorted: true }) })]);
    expect(names(cardOf("New email from Dana"))).not.toContain("Replied elsewhere");
    expect(names(cardOf("New email from Dana"))).toContain("No action needed");
  });

  it("gives a meeting recap Snooze and Done, and a LinkedIn message Not interested too", () => {
    const recap = card({
      key: "crm-m1", kind: "follow_up", group: "follow_ups", title: "Follow up with Sam", target: { type: "person", id: "p3" },
      person: { id: "p3", name: "Sam Ortiz" },
      actions: { id: "m1", kind: "meeting", title: "Program planning", bucket: "follow_up", people: [{ id: "p3", name: "Sam Ortiz" }] },
    });
    const message = card({ ...linkedIn, actions: danaRow({ id: "c2", channel: "linkedin", external_id: undefined, bucket: "follow_up", last_inbound_at: null }) });
    showList([recap, message]);
    fireEvent.click(screen.getByRole("button", { name: "Show 1 more follow-up" }));
    expect(names(cardOf("Follow up with Sam"))).toEqual(["Open in CRM", "Snooze", "Done", "Sam Ortiz"]);
    expect(names(cardOf("Follow up with Marcus"))).toEqual(["Open in CRM", "Snooze", "Done", "Not interested", "Marcus Bell"]);
  });

  it("draws a card whose row says the least a row can, with the buttons that allows", () => {
    // Only an id, a kind and its list: what a server's row would say is in home-attention.test.ts.
    showList([card({ ...reply, actions: { id: "c1", kind: "conversation", title: "Spring pilot", bucket: "your_move" } })]);
    expect(names(cardOf("Reply to Dana"))).toEqual(["Reply", "Open in Email", "Show email", "Snooze", "Done", "Not interested", "Dana Whitfield"]);
  });

  it("tells Home once a press is saved, and gives focus to the card that takes its place", async () => {
    crmAnswers();
    const next = card({ ...reply, key: "crm-c9", title: "Reply to Bo", actions: danaRow({ id: "c9" }) });
    const { rerender } = showList([reply, next]);
    const done = within(cardOf("Reply to Dana")).getByRole("button", { name: "Done" });
    done.focus();
    fireEvent.click(done);
    await settled();

    expect(cardChanged).toHaveBeenCalledTimes(1);
    expect(cardChanged).toHaveBeenCalledWith(reply);
    expect(crm.notify).toHaveBeenCalledWith("Done. It comes back if they write again.", [{ label: "Undo", run: expect.any(Function) }]);

    // Home hides the card; the button that was pressed goes with it, and focus with the button.
    rerender(list([next]));
    expect(document.activeElement).toBe(within(cardOf("Reply to Bo")).getByRole("button", { name: "Reply" }));

    // Undo, from the notice, tells Home too.
    await act(async () => { await (crm.notify.mock.calls[0][1] as Array<{ run(): Promise<void> }>)[0].run(); });
    expect(cardRestored).toHaveBeenCalledWith(reply);
  });

  it("says why under the buttons when a press fails, keeps the card, and gives focus back to the button", async () => {
    crmAnswers(() => new Response(JSON.stringify({ error: "You wrote last in this conversation, so their answer will still show. Use Done to stop reminders." }), { status: 409 }));
    showList([reply]);
    const item = cardOf("Reply to Dana");
    const button = within(item).getByRole("button", { name: "No action needed" });
    fireEvent.click(button);
    // A browser takes focus off a button the moment it is disabled, as it is while the press is out: focus is on the page.
    expect(button).toHaveProperty("disabled", true);
    expect(document.activeElement).toBe(document.body);
    await settled();

    expect(within(item).getByRole("alert").textContent).toBe("You wrote last in this conversation, so their answer will still show. Use Done to stop reminders.");
    expect(cardChanged).not.toHaveBeenCalled();
    expect(button).toHaveProperty("disabled", false);
    expect(document.activeElement).toBe(button);
  });

  it("gives focus back to Delete when Gmail took the email but the CRM didn't close the card", async () => {
    // Only the CRM refuses: the reason goes to the notice, not under the buttons, and the card stays.
    vi.stubGlobal("fetch", async (url: string) =>
      String(url) === "/api/crm/followups"
        ? new Response(JSON.stringify({ error: "The CRM is busy." }), { status: 503 })
        : new Response(JSON.stringify({ ok: true }), { status: 200 }));
    showList([reply]);
    const item = cardOf("Reply to Dana");
    const button = within(item).getByRole("button", { name: "Delete" });
    fireEvent.click(button);
    expect(document.activeElement).toBe(document.body);
    await settled();

    expect(crm.notify).toHaveBeenCalledWith("The email is in Trash, but the card couldn't be marked done. The CRM is busy.", { label: "Undo", run: expect.any(Function) });
    expect(cardChanged).not.toHaveBeenCalled();
    expect(within(item).queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("leaves focus where it is while one of its boxes is open", async () => {
    crmAnswers(() => new Response(JSON.stringify({ error: "Choose a future snooze date." }), { status: 400 }));
    showList([reply]);
    const item = cardOf("Reply to Dana");
    const snooze = within(item).getByRole("button", { name: "Snooze" });
    fireEvent.click(snooze);
    const box = screen.getByRole("dialog", { name: "Snooze follow-up" });
    fireEvent.click(within(box).getByRole("button", { name: "Next week" }));
    // The box's own Snooze is disabled while the press is out, so a browser leaves focus on the page.
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(within(box).getByRole("button", { name: "Snooze" }));
    await settled();

    // The box says why and stays open. Focus isn't thrown to the card behind it, where Tab would walk the page.
    expect(within(box).getByText("Choose a future snooze date.")).toBeTruthy();
    expect(document.activeElement).not.toBe(snooze);
    expect(item.contains(document.activeElement)).toBe(false);
  });

  it("tells a screen reader which card each of the CRM's buttons belongs to", () => {
    const other = card({ ...reply, key: "crm-c9", title: "Reply to Bo", actions: danaRow({ id: "c9" }) });
    showList([reply, other]);
    for (const title of ["Reply to Dana", "Reply to Bo"]) {
      const item = cardOf(title);
      const theirs = [...item.querySelectorAll<HTMLElement>("button.crm-btn-quiet")];
      expect(theirs.map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual([
        "Snooze", "Replied elsewhere", "Done", "No action needed", "Not interested", "Spam", "Move to folder", "Delete",
      ]);
      // Delete moves real mail: with five emails on Home, "Delete" alone doesn't say whose.
      for (const button of theirs) expect(document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent).toBe(title);
    }
  });
});

describe("Show more", () => {
  // Each group draws this many cards, then names the rest in its own word.
  const WORDS = [
    ["requests", 5, "email", "emails"],
    ["tasks", 5, "task", "tasks"],
    ["reminders", 3, "reminder", "reminders"],
    ["follow_ups", 1, "follow-up", "follow-ups"],
  ] as const;

  it.each(WORDS)("draws a %s group's first %i cards and offers the rest as %s or %s", (name, shown, one, many) => {
    const { rerender } = showList(group(name, shown + 1));
    expect(screen.getAllByRole("article")).toHaveLength(shown);
    expect(screen.getByRole("button", { name: `Show 1 more ${one}` })).toBeTruthy();

    rerender(list(group(name, shown + 2)));
    expect(screen.getAllByRole("article")).toHaveLength(shown);
    expect(screen.getByRole("button", { name: `Show 2 more ${many}` })).toBeTruthy();

    // A group that fits has nothing to hide.
    rerender(list(group(name, shown)));
    expect(screen.getAllByRole("article")).toHaveLength(shown);
    expect(screen.queryByRole("button", { name: /^Show / })).toBeNull();
  });

  it("draws the groups in the order the model gives them", () => {
    const items = [...group("requests", 1), hold, ...group("tasks", 1), ...group("reminders", 1), ...group("follow_ups", 1)];
    showList(items);
    expect(titles()).toEqual(items.map((item) => item.title));
  });

  it("never caps holds", () => {
    showList(Array.from({ length: 7 }, (_, i) => card({ ...hold, key: `hold-h${i + 1}`, title: `Hold ${i + 1}` })));
    expect(screen.getAllByRole("article")).toHaveLength(7);
    expect(screen.queryByRole("button", { name: /^Show / })).toBeNull();
  });

  it("opens one group at a time, in place", () => {
    showList([...group("requests", 7), hold, ...group("tasks", 7)]);
    expect(screen.getAllByRole("article")).toHaveLength(11);
    expect(screen.getAllByRole("button", { name: /^Show / }).map((button) => button.textContent)).toEqual(["Show 2 more emails", "Show 2 more tasks"]);

    fireEvent.click(screen.getByRole("button", { name: "Show 2 more emails" }));
    // The two emails come in before the hold. The tasks still hide theirs.
    expect(titles()).toEqual([
      "requests 1", "requests 2", "requests 3", "requests 4", "requests 5", "requests 6", "requests 7",
      "Hold for Eastgate Workforce",
      "tasks 1", "tasks 2", "tasks 3", "tasks 4", "tasks 5",
    ]);
    expect(screen.getAllByRole("button", { name: /^Show / }).map((button) => button.textContent)).toEqual(["Show fewer", "Show 2 more tasks"]);
    expect(screen.getByRole("button", { name: "Show 2 more tasks" }).getAttribute("aria-expanded")).toBe("false");

    // Show fewer closes the emails alone.
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getAllByRole("article")).toHaveLength(11);
    expect(screen.getByRole("button", { name: "Show 2 more emails" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps focus on the toggle as it opens and closes its group", () => {
    showList(group("requests", 7));
    const toggle = screen.getByRole("button", { name: "Show 2 more emails" });
    toggle.focus();

    fireEvent.click(toggle);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show fewer" }));
    fireEvent.click(document.activeElement as Element);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show 2 more emails" }));
  });

  it("keeps a group open through a refresh that changes its cards", () => {
    const { rerender } = showList(group("requests", 7));
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more emails" }));

    rerender(list(group("requests", 8)));
    expect(screen.getAllByRole("article")).toHaveLength(8);
    expect(screen.getByRole("button", { name: "Show fewer" }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("Waiting and later", () => {
  const later: LaterItem[] = [
    { key: "task-t2", title: "Order name badges", when: "Due Mon, Oct 26", target: { type: "task", id: "t2" } },
    { key: "hold-h2", title: "Hold for Lakeside University", when: "Expires Fri, Oct 23", target: { type: "hold", id: "h2" } },
  ];

  it("asks for the exact hold and task a row names", async () => {
    render(<HomeSide later={later} {...opens} />);
    // The side column asks Gmail for drafts as it opens; let that answer land.
    await screen.findByText("No saved drafts.");
    fireEvent.click(screen.getByText("Waiting and later"));

    fireEvent.click(screen.getByRole("button", { name: /^Order name badges/ }));
    expect(opens.onOpenTask).toHaveBeenCalledTimes(1);
    expect(opens.onOpenTask).toHaveBeenCalledWith("t2");

    fireEvent.click(screen.getByRole("button", { name: /^Hold for Lakeside University/ }));
    expect(opens.onOpenHold).toHaveBeenCalledTimes(1);
    expect(opens.onOpenHold).toHaveBeenCalledWith("h2");
    expect(opens.onOpenCrm).not.toHaveBeenCalled();
  });
});
