/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "reader@example.test" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const listRequests: URLSearchParams[] = [];
let categoryCounts = { INBOX: 4, CATEGORY_PERSONAL: 1, CATEGORY_SOCIAL: 2, CATEGORY_PROMOTIONS: 0, CATEGORY_UPDATES: 1 };
let newMailArrived = false;
let failCounts = false;
let failMailbox = false;
let triageMessages: ReturnType<typeof message>[] | null = null;
let throttleDelete = false;
let loseMoveReply = false;
// Actions whose answer never reaches the page; bulk ones are "bulk:<action>".
const lostReplies = new Set<string>();
let listHold: Promise<void> | null = null;
const actionRequests: Array<{ action: string; threadId: string }> = [];
let countRequests = 0;

const json = (value: unknown) => new Response(JSON.stringify(value), {
  headers: { "Content-Type": "application/json" },
});
const message = (scope: string | null) => ({
  id: `message-${scope}`, threadId: `thread-${scope}`,
  from: "Sender <sender@example.test>", to: "reader@example.test",
  subject: `Mail in ${scope}`, snippet: "Fictional message for navigation tests",
  date: "2026-10-01T12:00:00Z", isRead: true, body: "<p>Fictional email.</p>", attachments: [],
});
// jsdom has no element scrolling; opening the first row uses it in the browser.
const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
afterAll(() => {
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

beforeEach(() => {
  listRequests.length = 0;
  categoryCounts = { INBOX: 4, CATEGORY_PERSONAL: 1, CATEGORY_SOCIAL: 2, CATEGORY_PROMOTIONS: 0, CATEGORY_UPDATES: 1 };
  newMailArrived = false;
  failCounts = false;
  failMailbox = false;
  triageMessages = null;
  throttleDelete = false;
  loseMoveReply = false;
  lostReplies.clear();
  listHold = null;
  actionRequests.length = 0;
  countRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "https://motion.example.test");
    if (url.pathname === "/api/email") {
      listRequests.push(url.searchParams);
      if (listHold) await listHold;
      const scope = url.searchParams.get("q") ?? url.searchParams.get("labelId")
        ?? url.searchParams.get("category") ?? url.searchParams.get("folder");
      if (failMailbox) return new Response("Unavailable", { status: 503 });
      return json({ historyId: "100", messages: triageMessages ?? (newMailArrived ? [message("arrival"), message(scope)] : [message(scope)]) });
    }
    if (url.pathname === "/api/email/actions") {
      const body = JSON.parse(String(init?.body));
      actionRequests.push(body);
      // Gmail's answer never reaches the page: the request stays open for good.
      if (loseMoveReply && body.action === "move") return new Promise<Response>(() => {});
      if (lostReplies.has(body.action)) {
        // Gmail did the work; only its answer is lost.
        if (body.action === "read") triageMessages = triageMessages?.map(item => item.threadId === body.threadId ? { ...item, isRead: true } : item) ?? null;
        return new Promise<Response>(() => {});
      }
      if (throttleDelete && body.action === "trash") return Response.json({ code: "GMAIL_QUOTA_EXCEEDED", retryAfterSeconds: 60, error: "Gmail needs a pause. Wait 60 seconds, then try again." }, { status: 429, headers: { "Retry-After": "60" } });
      if (["trash", "archive", "move"].includes(body.action)) triageMessages = triageMessages?.filter(item => item.threadId !== body.threadId) ?? null;
      return json({ ok: true });
    }
    if (url.pathname === "/api/email/actions/bulk" && loseMoveReply) return new Promise<Response>(() => {});
    if (url.pathname === "/api/email/actions/bulk") {
      const body = JSON.parse(String(init?.body));
      if (lostReplies.has(`bulk:${body.action}`)) return new Promise<Response>(() => {});
      const threadIds: string[] = body.targets.map((target: { threadId: string }) => target.threadId);
      if (["trash", "archive"].includes(body.action)) triageMessages = triageMessages?.filter(item => !threadIds.includes(item.threadId)) ?? null;
      return json({ succeededThreadIds: threadIds, failedThreadIds: [] });
    }
    if (url.pathname === "/api/email/changes") return json({ changed: newMailArrived });
    if (url.pathname.startsWith("/api/email/thread/thread-")) {
      return json([message(url.pathname.slice("/api/email/thread/thread-".length))]);
    }
    if (url.pathname === "/api/email/labels") {
      return json([{ id: "Label_work", name: "Work", type: "user" }]);
    }
    if (url.pathname === "/api/email/outbox") return json([]);
    if (url.pathname === "/api/email/unread-counts") { countRequests++; return failCounts ? new Response("Unavailable", { status: 503 }) : json({ counts: categoryCounts }); }
    if (url.pathname === "/api/integrations/hubspot") return json({ configured: false });
    throw new Error(`Unexpected request: ${input}`);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openMenu() {
  fireEvent.click(screen.getByRole("button", { name: /^More folders and mail options:/ }));
}

async function selectMenuItem(name: string) {
  openMenu();
  fireEvent.click(screen.getByRole("menuitemradio", { name: name === "Inbox" ? /^Inbox/ : name }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

async function expectScope(folder: string, category: string | null = null) {
  await waitFor(() => {
    const latest = listRequests.at(-1);
    expect(latest?.get("folder")).toBe(folder);
    expect(latest?.get("category")).toBe(category);
    expect(latest?.get("labelId")).toBeNull();
    expect(latest?.get("q")).toBeNull();
    expect(latest?.get("pageToken")).toBeNull();
  });
}

describe("email category navigation", () => {
  it.each(["Social", "Promotions", "Updates", "Primary"])(
    "clears %s when Inbox is selected, including on repeated visits",
    async (category) => {
      render(<EmailInbox />);
      await expectScope("inbox", "primary");
      await selectMenuItem(category);
      await expectScope("inbox", category.toLowerCase());

      await selectMenuItem("Inbox");

      await expectScope("inbox");
      await screen.findByRole("button", { name: "Mail in inbox" });
      expect(screen.queryByRole("button", { name: `Mail in ${category.toLowerCase()}` })).toBeNull();
      expect(screen.getByRole("button", { name: "More folders and mail options: Inbox" })).toBeTruthy();
      openMenu();
      expect(screen.getByRole("menuitemradio", { name: category }).getAttribute("aria-checked")).toBe("false");
      expect(screen.getAllByRole("menuitemradio", { name: "All" })[1].getAttribute("aria-checked")).toBe("true");
      fireEvent.keyDown(screen.getByRole("menuitemradio", { name: /^Inbox/ }), { key: "Enter" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      await selectMenuItem(category);
      await expectScope("inbox", category.toLowerCase());
      await selectMenuItem("Inbox");
      await expectScope("inbox");
    },
  );

  it.each(["Primary", "Social", "Promotions", "Updates"])(
    "opens %s from Starred with the matching inbox request and heading",
    async (category) => {
      render(<EmailInbox />);
      await expectScope("inbox", "primary");
      await selectMenuItem("Starred");
      await expectScope("starred");

      await selectMenuItem(category);

      await expectScope("inbox", category.toLowerCase());
      await screen.findByRole("button", { name: `Mail in ${category.toLowerCase()}` });
      expect(screen.queryByRole("button", { name: "Mail in starred" })).toBeNull();
      expect(screen.getByRole("button", { name: `More folders and mail options: ${category}` })).toBeTruthy();
      openMenu();
      expect(screen.getByRole("menuitemradio", { name: category }).getAttribute("aria-checked")).toBe("true");
      expect(screen.getByRole("menuitemradio", { name: "Starred" }).getAttribute("aria-checked")).toBe("false");
    },
  );

  it("opens all inbox categories from a custom label", async () => {
    render(<EmailInbox />);
    await expectScope("inbox", "primary");
    await selectMenuItem("Work");
    await waitFor(() => expect(listRequests.at(-1)?.get("labelId")).toBe("Label_work"));
    openMenu();
    // The first All belongs to Show; the second belongs to Categories.
    fireEvent.click(screen.getAllByRole("menuitemradio", { name: "All" })[1]);

    await expectScope("inbox");
    expect(screen.getByRole("button", { name: "More folders and mail options: Inbox" })).toBeTruthy();
  });

  it("leaves a custom label for the folder chosen next", async () => {
    render(<EmailInbox />);
    await expectScope("inbox", "primary");
    await selectMenuItem("Work");
    await waitFor(() => expect(listRequests.at(-1)?.get("labelId")).toBe("Label_work"));

    await selectMenuItem("Drafts");

    await expectScope("drafts");
    expect(screen.getByRole("button", { name: "More folders and mail options: Drafts" })).toBeTruthy();
  });

  it("leaves an all-mail search when selecting Social", async () => {
    render(<EmailInbox />);
    await expectScope("inbox", "primary");
    fireEvent.change(screen.getByRole("textbox", { name: "Search mail" }), { target: { value: "proposal" } });
    fireEvent.click(screen.getByRole("button", { name: "Search emails" }));
    await waitFor(() => expect(listRequests.at(-1)?.get("q")).toBe("proposal"));

    await selectMenuItem("Social");

    await expectScope("inbox", "social");
    expect(screen.getByRole("textbox", { name: "Search mail" })).toHaveProperty("value", "");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
  });

  it("opens Social from a custom label using the keyboard", async () => {
    render(<EmailInbox />);
    await expectScope("inbox", "primary");
    await selectMenuItem("Work");
    await waitFor(() => expect(listRequests.at(-1)?.get("labelId")).toBe("Label_work"));
    openMenu();

    fireEvent.keyDown(screen.getByRole("menuitemradio", { name: "Social" }), { key: "Enter" });

    await expectScope("inbox", "social");
    await screen.findByRole("button", { name: "Mail in social" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More folders and mail options: Social" }));
  });

  it.each(["Starred", "Work"])("does not highlight an inbox category while browsing %s", async (folder) => {
    render(<EmailInbox />);
    await expectScope("inbox", "primary");
    await selectMenuItem(folder);
    await screen.findByRole("button", { name: `More folders and mail options: ${folder}` });

    openMenu();

    expect(screen.getByRole("menuitemradio", { name: folder }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "Primary" }).getAttribute("aria-checked")).toBe("false");
  });
});


describe("shared toolbar and live category updates", () => {
  it("shows arrivals on focus at the top of the inbox without changing the reader", async () => {
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    newMailArrived = true;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await screen.findByRole("button", { name: "Mail in arrival" });
    expect(document.querySelector(".read-subject2")?.textContent).toBe("Mail in primary");
    expect(screen.queryByRole("button", { name: "Show new mail" })).toBeNull();
    expect(listRequests.at(-1)?.get("refresh")).toBe("1");
  });

  it.each(["refresh", "focus"])("restores a later inbox reply after a move on %s", async (trigger) => {
    triageMessages = [message("one"), message("two")];
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    fireEvent.click(screen.getByRole("button", { name: "Move to folder" }));
    const dialog = await screen.findByRole("dialog", { name: "Move Email" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Work Gmail label/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move to Work" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Move Email" })).toBeNull());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Mail in one" })).toBeNull());
    await waitFor(() => expect(document.querySelector(".read-subject2")?.textContent).toBe("Mail in two"));
    triageMessages = [{ ...message("one"), id: "new-reply", subject: "New reply after filing" }, message("two")];
    newMailArrived = true;
    if (trigger === "focus") {
      const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
      try { await act(async () => { window.dispatchEvent(new Event("focus")); }); }
      finally { now.mockRestore(); }
    } else fireEvent.click(screen.getByRole("button", { name: "Refresh mail" }));
    await screen.findByRole("button", { name: "New reply after filing" });
    expect(listRequests.at(-1)?.get("refresh")).toBe("1");
  });

  it("offers new mail without resetting a scrolled list", async () => {
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    const list = document.querySelector<HTMLElement>("[data-email-scroll-root]")!;
    list.scrollTop = 500;
    newMailArrived = true;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await screen.findByRole("button", { name: "Show new mail" });
    expect(screen.queryByRole("button", { name: "Mail in arrival" })).toBeNull();
    expect(list.scrollTop).toBe(500);
  });

  it("does not reload conversations or badges when Gmail history is unchanged", async () => {
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    const initialLists = listRequests.length;
    const initialCounts = vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/email/unread-counts").length;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith("/api/email/changes?historyId=100"))).toBe(true);
    expect(listRequests).toHaveLength(initialLists);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/email/unread-counts")).toHaveLength(initialCounts);
  });
  it("keeps one search and the current-message Move to folder action, with no Archive, in the same toolbar", async () => {
    render(<EmailInbox />);
    await expectScope("inbox", "primary");
    const toolbar = screen.getByRole("region", { name: "Mail toolbar" });
    await waitFor(() => expect(within(toolbar).getByRole("button", { name: "Move to folder" })).toBeTruthy());
    expect(within(toolbar).queryByRole("button", { name: /archive/i })).toBeNull();
    expect(within(toolbar).getByRole("textbox", { name: "Search mail" })).toBeTruthy();
    expect(screen.getAllByRole("textbox", { name: "Search mail" })).toHaveLength(1);
  });

  it("opens a visible category and clears the prior list filter", async () => {
    render(<EmailInbox />);
    await expectScope("inbox", "primary");
    fireEvent.click(screen.getByRole("button", { name: "Starred" }));
    fireEvent.click(screen.getByRole("button", { name: "Social, 2 unread conversations" }));
    await expectScope("inbox", "social");
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Social, 2 unread conversations" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("updates badges on focus without moving the reader or replacing the selected list", async () => {
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    fireEvent.click(screen.getByRole("button", { name: "Select email: Mail in primary" }));
    categoryCounts = { ...categoryCounts, CATEGORY_SOCIAL: 3 };
    newMailArrived = true;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await screen.findByRole("button", { name: "Social, 3 unread conversations" });
    const show = await screen.findByRole("button", { name: "Show new mail" });
    expect(screen.queryByRole("button", { name: "Mail in arrival" })).toBeNull();
    expect(screen.getByRole("button", { name: "Selected. Mail in primary" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear email selection" })).toBeTruthy();
    expect(document.querySelector(".read-subject2")?.textContent).toBe("Mail in primary");
    fireEvent.click(show);
    await screen.findByRole("button", { name: "Mail in arrival" });
    expect(document.querySelector(".read-subject2")?.textContent).toBe("Mail in primary");
  });

  it("keeps counts and the reader on a background failure", async () => {
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Social, 2 unread conversations" });
    await screen.findByRole("button", { name: "Move to folder" });
    failCounts = true;
    failMailbox = true;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByRole("button", { name: "Social, 2 unread conversations" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mail in primary" })).toBeTruthy();
  });

  it("keeps search usable with the list collapsed", async () => {
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    fireEvent.click(screen.getByRole("button", { name: "Expand email" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search mail" }), { target: { value: "proposal" } });
    fireEvent.click(screen.getByRole("button", { name: "Search emails" }));
    await screen.findByRole("button", { name: "Mail in proposal" });
    expect(document.querySelector(".mail-list")).toBeTruthy();
  });
});

describe("rapid email deletion", () => {
  it.each([false, true])("advances through several deletes without per-action reloads (compact=%s)", async (compact) => {
    triageMessages = [message("one"), message("two"), message("three"), message("four")];
    render(<EmailInbox compact={compact} />);
    if (compact) fireEvent.click(await screen.findByRole("button", { name: "Mail in one" }));
    await screen.findByRole("button", { name: "Move to folder" });
    const initialLists = listRequests.length;
    const initialCounts = countRequests;
    for (const next of ["two", "three", "four"]) {
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(document.querySelector(".read-subject2")?.textContent).toBe(`Mail in ${next}`));
      await waitFor(() => expect(screen.getByRole("button", { name: "Delete" })).toHaveProperty("disabled", false));
    }
    expect(actionRequests.filter(item => item.action === "trash")).toHaveLength(3);
    expect(listRequests).toHaveLength(initialLists);
    expect(countRequests).toBe(initialCounts);
    await waitFor(() => expect(countRequests).toBe(initialCounts + 1), { timeout: 2500 });
  });
  it("keeps the failed email visible and stops repeated delete requests during cooldown", async () => {
    triageMessages = [message("one"), message("two")];
    throttleDelete = true;
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "Mail in one" })).toBeTruthy();
    expect(document.querySelector(".read-subject2")?.textContent).toBe("Mail in one");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Wait"));
    expect(actionRequests.filter(item => item.action === "trash")).toHaveLength(1);
    expect(screen.queryByText(/Make sure you're signed in/)).toBeNull();
  });
});

describe("moving an email", () => {
  it("stops waiting when Gmail's answer never arrives, says so, and lets a retry through", async () => {
    triageMessages = [message("one"), message("two")];
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    fireEvent.click(screen.getByRole("button", { name: "Move to folder" }));
    const dialog = await screen.findByRole("dialog", { name: "Move Email" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Work Gmail label/ }));
    loseMoveReply = true;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(within(dialog).getByRole("button", { name: "Move to Work" }));
      await within(dialog).findByRole("button", { name: "Moving..." });
      const listsBefore = listRequests.length;

      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });

      expect(within(dialog).getByRole("alert").textContent).toMatch(/may have moved/i);
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", false);
      // The list is re-read so it shows whether the move landed.
      await waitFor(() => expect(listRequests.length).toBeGreaterThan(listsBefore));
    } finally {
      vi.useRealTimers();
    }

    loseMoveReply = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Move to Work" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Move Email" })).toBeNull());
    expect(actionRequests.filter(item => item.action === "move")).toHaveLength(2);
  });

  it("stops waiting on a multi-select move whose answer never arrives", async () => {
    triageMessages = [message("one"), message("two")];
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    fireEvent.click(screen.getByRole("button", { name: "Select email: Mail in one" }));
    fireEvent.click(screen.getByRole("button", { name: "Select email: Mail in two" }));
    fireEvent.click(screen.getByRole("button", { name: "Move selected conversations to folder" }));
    const dialog = await screen.findByRole("dialog", { name: "Move Email" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Work Gmail label/ }));
    loseMoveReply = true;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(within(dialog).getByRole("button", { name: "Move to Work" }));
      await within(dialog).findByRole("button", { name: "Moving..." });
      const listsBefore = listRequests.length;

      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

      expect(within(dialog).getByRole("alert").textContent).toMatch(/may have gone through/i);
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", false);
      await waitFor(() => expect(listRequests.length).toBeGreaterThan(listsBefore));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("other clicks whose Gmail answer never arrives", () => {
  // A successful list reload clears the notice, so hold it to read the notice.
  function holdListReload() {
    let release = () => {};
    listHold = new Promise<void>((resolve) => { release = resolve; });
    return () => { listHold = null; release(); };
  }
  const reloadedSince = (count: number) => listRequests.slice(count).some((params) => params.get("refresh") === "1");
  // The server may have finished, so a timeout must never read as a failure.
  function expectUnconfirmedNotice() {
    const notice = screen.getByRole("alert").textContent;
    expect(notice).toMatch(/may have gone through/i);
    expect(notice).not.toMatch(/could not|failed/i);
  }

  it.each([
    ["Move 2 selected emails to Trash", "trash"],
    ["Mark selected conversations as read", "read"],
  ])("unlocks %s after the bulk limit and re-reads the list", async (buttonName, action) => {
    triageMessages = [message("one"), message("two"), message("three")];
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    fireEvent.click(screen.getByRole("button", { name: "Select email: Mail in one" }));
    fireEvent.click(screen.getByRole("button", { name: "Select email: Mail in two" }));
    lostReplies.add(`bulk:${action}`);
    const releaseList = holdListReload();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const listsBefore = listRequests.length;
      fireEvent.click(screen.getByRole("button", { name: buttonName }));
      await waitFor(() => expect(screen.getByRole("button", { name: buttonName })).toHaveProperty("disabled", true));

      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

      expectUnconfirmedNotice();
      expect(screen.getByRole("button", { name: buttonName })).toHaveProperty("disabled", false);
      expect(reloadedSince(listsBefore)).toBe(true);
    } finally {
      releaseList();
      vi.useRealTimers();
    }
  });

  it.each([
    ["one email", "untrash", 15_000],
    ["several emails", "bulk:untrash", 60_000],
  ])("keeps Undo for %s usable after the limit and re-reads the list", async (scope, lostAction, limitMs) => {
    triageMessages = [message("one"), message("two"), message("three")];
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    let releaseList = () => {};
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      if (scope === "one email") {
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Select email: Mail in one" }));
        fireEvent.click(screen.getByRole("button", { name: "Select email: Mail in two" }));
        fireEvent.click(screen.getByRole("button", { name: "Move 2 selected emails to Trash" }));
      }
      const undo = await screen.findByRole("button", { name: "Undo" });
      lostReplies.add(lostAction);
      releaseList = holdListReload();
      const listsBefore = listRequests.length;
      fireEvent.click(undo);
      await screen.findByRole("button", { name: "Undoing…" });

      // Longer than the Undo bar normally stays up: it must not vanish mid-wait.
      await act(async () => { await vi.advanceTimersByTimeAsync(limitMs); });

      expectUnconfirmedNotice();
      expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty("disabled", false);
      expect(reloadedSince(listsBefore)).toBe(true);
    } finally {
      releaseList();
      vi.useRealTimers();
    }
  });

  it("stops waiting to mark an opened email read, quietly, and keeps it read", async () => {
    triageMessages = [{ ...message("one"), isRead: false }, message("two")];
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Move to folder" });
    expect(screen.getByRole("button", { name: "Mail in one" }).className).toContain("unread");
    lostReplies.add("read");
    const releaseList = holdListReload();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const listsBefore = listRequests.length;
      fireEvent.click(screen.getByRole("button", { name: "Mail in one" }));
      await waitFor(() => expect(actionRequests.some((item) => item.action === "read")).toBe(true));

      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });

      // Gmail most likely marked it read, so the row is not flipped back to unread.
      expect(screen.getByRole("button", { name: "Mail in one" }).className).not.toContain("unread");
      // Opening an email is not a command, so no notice appears.
      expect(screen.queryByRole("alert")).toBeNull();
      expect(reloadedSince(listsBefore)).toBe(true);
    } finally {
      releaseList();
      vi.useRealTimers();
    }
  });
});
