/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "reader@example.test" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const json = (value: unknown) => new Response(JSON.stringify(value), {
  headers: { "Content-Type": "application/json" },
});
const message = (who: string) => ({
  id: `message-${who}`, threadId: `thread-${who}`,
  from: `${who} <${who}@example.test>`, to: "reader@example.test",
  subject: `Mail from ${who}`, snippet: "Fictional message for new-mail tests",
  date: "2026-10-01T12:00:00Z", isRead: true, body: `<p>Fictional email from ${who}.</p>`, attachments: [],
});

// What Gmail would answer, and what the screen asked it.
const mailbox = { newMail: false, otherChange: false, listFails: false, countsFail: false };
const checks: Array<"arrivals" | "full"> = [];
const threadReads: string[] = [];
let listLoads = 0;
let countRequests = 0;
let visibility: DocumentVisibilityState = "visible";
// Held answers: the request has reached the server and waits for release.
const holds: { check: Promise<void> | null; list: Promise<void> | null } = { check: null, list: null };
function hold(kind: keyof typeof holds) {
  let release = () => {};
  holds[kind] = new Promise<void>((resolve) => { release = resolve; });
  return () => { holds[kind] = null; release(); };
}

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
afterAll(() => {
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  Reflect.deleteProperty(document, "visibilityState");
});

beforeEach(() => {
  Object.assign(mailbox, { newMail: false, otherChange: false, listFails: false, countsFail: false });
  checks.length = 0;
  threadReads.length = 0;
  listLoads = 0;
  countRequests = 0;
  holds.check = null;
  holds.list = null;
  visibility = "visible";
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input, "https://motion.example.test");
    if (url.pathname === "/api/email") {
      listLoads++;
      if (holds.list) await holds.list;
      if (mailbox.listFails) return new Response("Unavailable", { status: 503 });
      const rows = [message("first"), message("second")];
      return json({ historyId: "100", messages: mailbox.newMail ? [message("arrival"), ...rows] : rows });
    }
    if (url.pathname === "/api/email/changes") {
      const arrivalsOnly = url.searchParams.get("scope") === "arrivals";
      checks.push(arrivalsOnly ? "arrivals" : "full");
      if (holds.check) await holds.check;
      // A saved draft or an archive elsewhere is a change, but not new mail.
      return json({ changed: mailbox.newMail || (!arrivalsOnly && mailbox.otherChange) });
    }
    if (url.pathname.startsWith("/api/email/thread/thread-")) {
      const who = url.pathname.slice("/api/email/thread/thread-".length);
      threadReads.push(who);
      return json([message(who)]);
    }
    if (url.pathname === "/api/email/labels") return json([]);
    if (url.pathname === "/api/email/outbox") return json([]);
    if (url.pathname === "/api/email/unread-counts") {
      countRequests++;
      return mailbox.countsFail ? new Response("Unavailable", { status: 503 }) : json({ counts: { INBOX: 1 } });
    }
    if (url.pathname === "/api/integrations/hubspot") return json({ configured: false });
    throw new Error(`Unexpected request: ${input}`);
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const rowShown = (subject: string) => screen.queryByRole("button", { name: subject }) !== null;

async function openInbox() {
  render(<EmailInbox />);
  await screen.findByRole("button", { name: "Mail from first" });
}

/** Steps the clock to the screen's next mail check, so a test knows where its beat falls. */
async function untilNextCheck() {
  const before = checks.length;
  for (let waited = 0; checks.length === before && waited < 7_000; waited += 100) await advance(100);
  expect(checks.length).toBeGreaterThan(before);
}

async function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
}

describe("new mail on the Email screen", () => {
  it("shows new mail within five seconds", async () => {
    await openInbox();
    await untilNextCheck();
    mailbox.newMail = true;

    await advance(5_000);

    await waitFor(() => expect(rowShown("Mail from arrival")).toBe(true), { timeout: 1_000 });
  });

  it("leaves Motion's own changes, like a saved draft, to the 30-second check", async () => {
    await openInbox();
    await untilNextCheck();
    const loads = listLoads;
    mailbox.otherChange = true;

    await advance(24_000);
    expect(checks.slice(-4)).toEqual(["arrivals", "arrivals", "arrivals", "arrivals"]);
    expect(listLoads).toBe(loads);

    await advance(7_000);
    expect(checks.at(-1)).toBe("full");
    await waitFor(() => expect(listLoads).toBe(loads + 1));
  });

  it("doesn't check while Motion is in the background", async () => {
    await openInbox();
    await untilNextCheck();
    const asked = checks.length;
    await setVisibility("hidden");

    await advance(60_000);

    expect(checks).toHaveLength(asked);
  });

  it("asks about every change as soon as you come back", async () => {
    await openInbox();
    await untilNextCheck();
    const loads = listLoads;
    await setVisibility("hidden");
    await advance(10_000);
    mailbox.otherChange = true; // Archived on the phone meanwhile.

    await setVisibility("visible");

    await waitFor(() => expect(listLoads).toBe(loads + 1), { timeout: 1_000 });
    expect(checks.at(-1)).toBe("full");
  });

  it("keeps its five-second beat after you come back", async () => {
    await openInbox();
    await untilNextCheck();
    await setVisibility("hidden");
    await advance(7_000); // The next beat falls while Motion is hidden.
    await setVisibility("visible"); // A full check, between beats.
    await waitFor(() => expect(checks.at(-1)).toBe("full"));
    mailbox.newMail = true;

    await advance(3_500); // Reaches the beat ten seconds after the first one.

    await waitFor(() => expect(rowShown("Mail from arrival")).toBe(true), { timeout: 1_000 });
  });

  it("still warms a conversation you point at between checks", async () => {
    await openInbox();
    await untilNextCheck();

    fireEvent.mouseEnter(screen.getByRole("button", { name: "Mail from second" }));

    await waitFor(() => expect(threadReads).toContain("second"), { timeout: 1_000 });
  });

  it("doesn't reload an inbox that failed to load every five seconds", async () => {
    mailbox.listFails = true;
    render(<EmailInbox />);
    await waitFor(() => expect(listLoads).toBeGreaterThan(0));
    const loads = listLoads;

    await advance(26_000);

    // Only the 30-second check retries it.
    expect(listLoads - loads).toBe(1);
  });

  it("backs off when a list that loaded stops loading", async () => {
    await openInbox();
    await untilNextCheck();
    mailbox.listFails = true;
    mailbox.newMail = true; // Every beat would say yes, since the list can't catch up.
    const loads = listLoads;

    await advance(26_000);

    expect(listLoads - loads).toBe(1);
  });

  it("keeps checking after you press Refresh while a check is out", async () => {
    await openInbox();
    await untilNextCheck();
    const releaseCheck = hold("check");
    await advance(5_000); // The next beat's check now waits on Gmail.
    const releaseList = hold("list");
    fireEvent.click(screen.getByRole("button", { name: "Refresh mail" }));
    mailbox.newMail = true;

    await act(async () => { releaseCheck(); }); // The check says there is new mail…
    await act(async () => { releaseList(); }); // …and the Refresh answer arrives.

    const refresh = screen.getByRole("button", { name: "Refresh mail" });
    await waitFor(() => expect(refresh).toHaveProperty("disabled", false), { timeout: 1_000 });
    const asked = checks.length;
    await advance(10_000);
    expect(checks.length).toBeGreaterThan(asked);
  });

  it("asks about every change once when a tab switch fires both events", async () => {
    await openInbox();
    await untilNextCheck();
    await setVisibility("hidden");
    await advance(10_000);
    const asked = checks.length;

    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(checks).toHaveLength(asked + 1));
    await untilNextCheck();

    expect(checks.slice(asked)).toEqual(["full", "arrivals"]);
  });

  it("asks about every change within 30 seconds, even when a beat runs early in its slot", async () => {
    await openInbox();
    await untilNextCheck(); // Asks about every change.
    const loads = listLoads;
    mailbox.otherChange = true;
    // Browsers run each beat a few milliseconds late, by a varying amount.
    vi.setSystemTime(Date.now() - 10);

    await advance(30_500);

    expect(listLoads).toBe(loads + 1);
  });

  it("re-asks a failing unread badge every two minutes, not every beat", async () => {
    mailbox.countsFail = true;
    await openInbox();
    await advance(100);
    const asked = countRequests;

    await advance(61_000);

    expect(countRequests - asked).toBe(1);
  });
});
