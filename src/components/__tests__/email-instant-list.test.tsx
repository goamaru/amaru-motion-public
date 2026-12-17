/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "reader@example.test" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

type Row = ReturnType<typeof row> & { threadHistoryId?: string };
const row = (name: string, extra: { isRead?: boolean } = {}) => ({
  id: `message-${name}`, threadId: `thread-${name}`,
  from: "Sender <sender@example.test>", to: "reader@example.test",
  subject: `Mail ${name}`, snippet: "Fictional message for list tests",
  date: "2026-10-01T12:00:00Z", isRead: extra.isRead ?? true,
  body: "<p>Fictional email.</p>", attachments: [],
});
/** A row as Gmail lists it now: with the version of its conversation. */
const versioned = (name: string, threadHistoryId: string): Row => ({ ...row(name), threadHistoryId });

/* The mailbox as Gmail holds it, by view. A list answer is what the mailbox
   held when it was asked, however late the answer arrives. */
let mailbox: Record<string, Row[]> = {};
let mailboxChanged = false;
// Gmail's mailbox cursor when a list is read, and whether lists fail.
let mailboxHistoryId = "100";
let listsFail = false;
let listHold: Promise<void> | null = null;
const listRequests: URLSearchParams[] = [];
const changeChecks: Array<string | null> = [];

const json = (value: unknown) => new Response(JSON.stringify(value), {
  headers: { "Content-Type": "application/json" },
});
// jsdom has no element scrolling; opening a row uses it in the browser.
const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
afterAll(() => {
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

beforeEach(() => {
  mailbox = {};
  mailboxChanged = false;
  mailboxHistoryId = "100";
  listsFail = false;
  listHold = null;
  listRequests.length = 0;
  changeChecks.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "https://motion.example.test");
    if (url.pathname === "/api/email") {
      listRequests.push(url.searchParams);
      if (listsFail) return Response.json({ error: "Gmail is unavailable" }, { status: 503 });
      const view = url.searchParams.get("category") ?? url.searchParams.get("folder") ?? "inbox";
      // A conversation the screen holds at the listed version comes back blank.
      const known = new Map((url.searchParams.get("known") ?? "").split(",").filter(Boolean)
        .map((pair) => pair.split(":") as [string, string]));
      const rows: Row[] = JSON.parse(JSON.stringify(mailbox[view] ?? []));
      const answer = { historyId: mailboxHistoryId, messages: rows.map((item) =>
        item.threadHistoryId && known.get(item.threadId) === item.threadHistoryId
          ? { kept: true, id: item.threadId, threadId: item.threadId, threadHistoryId: item.threadHistoryId,
              from: "", to: "", subject: "", snippet: "", date: "", isRead: true }
          : item) };
      if (listHold) await listHold;
      return json(answer);
    }
    if (url.pathname === "/api/email/actions") {
      const body = JSON.parse(String(init?.body));
      if (body.action === "read") {
        for (const rows of Object.values(mailbox)) {
          for (const item of rows) if (item.threadId === body.threadId) item.isRead = true;
        }
      }
      return json({ ok: true });
    }
    if (url.pathname === "/api/email/changes") {
      changeChecks.push(url.searchParams.get("historyId"));
      return json({ changed: mailboxChanged });
    }
    if (url.pathname.startsWith("/api/email/thread/thread-")) {
      return json([row(url.pathname.slice("/api/email/thread/thread-".length))]);
    }
    if (url.pathname === "/api/email/labels") return json([]);
    if (url.pathname === "/api/email/outbox") return json([]);
    if (url.pathname === "/api/email/unread-counts") return json({ counts: {} });
    if (url.pathname === "/api/integrations/hubspot") return json({ configured: false });
    throw new Error(`Unexpected request: ${input}`);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Hold every list answer until released, as a slow Gmail would. */
function holdLists() {
  let release = () => {};
  listHold = new Promise<void>((resolve) => { release = resolve; });
  return () => { listHold = null; release(); };
}
const listPane = () => document.querySelector<HTMLElement>("[data-email-scroll-root]")!;
const placeholderRows = () => listPane().querySelector(".animate-pulse");
const rowButton = (name: string) => screen.queryByRole("button", { name: `Mail ${name}` });
/** A mouse resting on a row: it enters the list, then the row, which redraws. */
function pointAt(name: string) {
  fireEvent.pointerEnter(listPane());
  fireEvent.mouseEnter(rowButton(name)!);
}

async function selectView(name: string) {
  fireEvent.click(screen.getByRole("button", { name: /^More folders and mail options:/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

/** The background check for new mail, as a returning window triggers it. */
async function checkForNewMail() {
  mailboxChanged = true;
  const before = listRequests.length;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor(() => expect(listRequests.length).toBeGreaterThan(before));
}

describe("a mailbox view seen before", () => {
  it("shows at once, without placeholder rows, while Gmail is asked again", async () => {
    mailbox = { primary: [row("primary")], social: [row("social")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail primary" });
    await selectView("Social");
    await screen.findByRole("button", { name: "Mail social" });
    const release = holdLists();
    const before = listRequests.length;

    await selectView("Primary");

    // Gmail's answer is held back, yet the rows are on screen.
    await waitFor(() => expect(rowButton("primary")).toBeTruthy());
    expect(placeholderRows()).toBeNull();
    await waitFor(() => expect(listRequests.length).toBeGreaterThan(before));
    expect(listRequests.at(-1)?.get("category")).toBe("primary");
    release();
  });

  it("takes in what Gmail answers when the reader is away from the list", async () => {
    mailbox = { primary: [row("primary")], social: [row("social")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail primary" });
    await selectView("Social");
    await screen.findByRole("button", { name: "Mail social" });
    mailbox.primary = [row("arrival"), row("primary")];

    await selectView("Primary");

    await screen.findByRole("button", { name: "Mail arrival" });
    expect(screen.queryByRole("button", { name: "Show new mail" })).toBeNull();
  });
});

describe("rows under the pointer", () => {
  it("hold new mail while the pointer is over the list, and show it once the pointer leaves", async () => {
    mailbox = { primary: [row("primary")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail primary" });
    pointAt("primary");
    mailbox.primary = [row("arrival"), row("primary")];

    await checkForNewMail();

    await screen.findByRole("button", { name: "Show new mail" });
    expect(rowButton("arrival")).toBeNull();
    fireEvent.pointerLeave(listPane());
    await screen.findByRole("button", { name: "Mail arrival" });
    expect(screen.queryByRole("button", { name: "Show new mail" })).toBeNull();
  });

  it("keep a conversation archived elsewhere until the pointer leaves, then drop it", async () => {
    mailbox = { primary: [row("one"), row("two")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail two" });
    pointAt("two");
    mailbox.primary = [row("two")];

    await checkForNewMail();

    expect(rowButton("one")).toBeTruthy();
    fireEvent.pointerLeave(listPane());
    await waitFor(() => expect(rowButton("one")).toBeNull());
    expect(rowButton("two")).toBeTruthy();
  });

  it("stay put while some are selected, and catch up once the selection is cleared", async () => {
    mailbox = { primary: [row("one"), row("two")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail two" });
    fireEvent.click(screen.getByRole("button", { name: "Select email: Mail two" }));
    mailbox.primary = [row("two")];

    await checkForNewMail();

    expect(rowButton("one")).toBeTruthy();
    // Cleared from the toolbar: the pointer never comes back over the list.
    fireEvent.click(screen.getByRole("button", { name: "Clear email selection" }));
    await waitFor(() => expect(rowButton("one")).toBeNull());
  });

  it("are not held for a pointer whose list was collapsed away under it", async () => {
    mailbox = { primary: [row("primary")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail primary" });
    pointAt("primary");
    // The list goes and comes back; the pointer never "left" it.
    fireEvent.click(screen.getByRole("button", { name: "Expand email" }));
    fireEvent.click(await screen.findByRole("button", { name: "Show inbox list" }));
    await screen.findByRole("button", { name: "Mail primary" });
    mailbox.primary = [row("arrival"), row("primary")];

    await checkForNewMail();

    await screen.findByRole("button", { name: "Mail arrival" });
  });

  it("still take a conversation read elsewhere, in place", async () => {
    mailbox = { primary: [row("one", { isRead: false }), row("two")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail two" });
    expect(rowButton("one")?.className).toContain("unread");
    pointAt("two");
    mailbox.primary = [row("one"), row("two")];

    await checkForNewMail();

    await waitFor(() => expect(rowButton("one")?.className).not.toContain("unread"));
    expect(screen.queryByRole("button", { name: "Show new mail" })).toBeNull();
  });
});

describe("the mailbox cursor", () => {
  it("goes back to what a remembered view was read at, never ahead of its rows", async () => {
    mailbox = { primary: [row("primary")], social: [row("social")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail primary" });
    mailboxHistoryId = "200";
    await selectView("Social");
    await screen.findByRole("button", { name: "Mail social" });
    // Gmail can't be reached: Primary's rows from cursor 100 are all there is.
    listsFail = true;

    await selectView("Primary");
    await waitFor(() => expect(rowButton("primary")).toBeTruthy());
    await screen.findByRole("alert");
    await act(async () => { window.dispatchEvent(new Event("focus")); });

    // Mail that came between 100 and 200 is not in these rows: ask since 100.
    await waitFor(() => expect(changeChecks.length).toBeGreaterThan(0));
    expect(changeChecks.at(-1)).toBe("100");
  });
});

describe("answers older than the reader's own changes", () => {
  it("leave an email opened during the check read", async () => {
    mailbox = { primary: [row("one", { isRead: false }), row("two")], social: [row("social")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail two" });
    await selectView("Social");
    await screen.findByRole("button", { name: "Mail social" });
    const release = holdLists();
    const before = listRequests.length;
    await selectView("Primary");
    // Gmail is asked while the email is still unread; the answer comes late.
    await waitFor(() => expect(listRequests.length).toBeGreaterThan(before));

    fireEvent.click(rowButton("one")!);
    await waitFor(() => expect(rowButton("one")?.className).not.toContain("unread"));
    release();

    await waitFor(() => expect(listHold).toBeNull());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(rowButton("one")?.className).not.toContain("unread");
  });
});

describe("Refresh", () => {
  it("keeps the rows on screen while Gmail answers", async () => {
    mailbox = { primary: [row("one"), row("two")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail two" });
    const release = holdLists();
    mailbox.primary = [row("arrival"), row("one"), row("two")];

    fireEvent.click(screen.getByRole("button", { name: "Refresh mail" }));

    await waitFor(() => expect(listRequests.at(-1)?.get("refresh")).toBe("1"));
    expect(rowButton("one")).toBeTruthy();
    expect(placeholderRows()).toBeNull();
    release();
    await screen.findByRole("button", { name: "Mail arrival" });
  });
});

describe("conversations the screen already holds", () => {
  it("names them to Gmail and fills in the blank rows it gets back from its own copies", async () => {
    mailbox = { primary: [versioned("one", "11"), versioned("two", "21")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail two" });
    // Nothing is held before the first answer.
    expect(listRequests[0]?.get("known")).toBeNull();

    await checkForNewMail();

    await waitFor(() => expect(listRequests.at(-1)?.get("known")).toBe("thread-one:11,thread-two:21"));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(rowButton("one")).toBeTruthy();
    expect(rowButton("two")).toBeTruthy();
  });

  it("shows a conversation as Gmail now has it once its version moved", async () => {
    mailbox = { primary: [versioned("one", "11"), versioned("two", "21")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail two" });
    mailbox.primary = [{ ...versioned("two", "22"), subject: "Mail two, answered" }, versioned("one", "11")];

    await checkForNewMail();

    await screen.findByRole("button", { name: "Mail two, answered" });
    expect(listRequests.at(-1)?.get("known")).toBe("thread-one:11,thread-two:21");
    expect(rowButton("one")).toBeTruthy();
  });

  it("names what a view last showed when the screen goes back to it", async () => {
    mailbox = { primary: [versioned("one", "11")], social: [versioned("social", "51")] };
    render(<EmailInbox />);
    await screen.findByRole("button", { name: "Mail one" });
    await selectView("Social");
    await screen.findByRole("button", { name: "Mail social" });
    const before = listRequests.length;

    await selectView("Primary");

    await waitFor(() => expect(listRequests.length).toBeGreaterThan(before));
    expect(listRequests.at(-1)?.get("known")).toBe("thread-one:11");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(rowButton("one")).toBeTruthy();
  });
});
