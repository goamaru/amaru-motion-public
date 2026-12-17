/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "reader@example.test", name: "Reader Person" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

/** One fictional email; each person below writes in a conversation of their own. */
const email = (who: string, subject: string, extra: Record<string, unknown> = {}) => ({
  id: `m-${who}`, threadId: `t-${who}`, from: `${who} <${who}@example.test>`,
  to: "Reader Person <reader@example.test>", subject, snippet: `A note from ${who}`,
  date: "2026-10-01T12:00:00Z", isRead: true, labels: ["INBOX"],
  body: `<p>${who} wrote this one.</p>`, attachments: [], messageId: `<${who}@example.test>`, ...extra,
});

/** Gmail's conversations, newest first, as the inbox lists them. */
let threads = new Map<string, Array<Record<string, unknown>>>();
const posts: string[] = [];
let listings = 0;

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
afterAll(() => {
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

beforeEach(() => {
  threads = new Map([
    ["t-ana", [email("ana", "Workshop dates")]],
    ["t-ben", [email("ben", "Employer panel")]],
    ["t-cy", [email("cy", "Résumé review")]],
  ]);
  posts.length = 0;
  listings = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "https://motion.example.test");
    const method = init?.method ?? "GET";
    if (method === "POST") posts.push(url.pathname);
    if (url.pathname === "/api/email") {
      listings += 1;
      // A conversation's row is its newest email, a saved draft included, as the server builds it.
      const rows = [...threads.values()].map((thread) => ({ ...thread.at(-1), body: undefined, attachments: undefined }));
      return json({ historyId: String(listings), messages: rows });
    }
    if (url.pathname.startsWith("/api/email/thread/")) {
      return json(threads.get(decodeURIComponent(url.pathname.slice("/api/email/thread/".length))) ?? []);
    }
    if (url.pathname === "/api/email/outbox" && method === "POST") {
      const form = init?.body as FormData;
      const now = Date.now();
      return json({
        id: "outbox-1", to: String(form.get("to")), cc: null, subject: String(form.get("subject")),
        htmlBody: String(form.get("htmlBody")), attachments: [], status: "queued", threadId: String(form.get("threadId")),
        sendAt: new Date(now + 60_000).toISOString(), attempts: 0, lastError: null, nextRetryAt: null, sentAt: null,
        gmailMessageId: null, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
      }, 201);
    }
    if (url.pathname === "/api/email/outbox") return json([]);
    if (url.pathname === "/api/email/outbox/process") return json({ processed: 0, items: [] });
    if (url.pathname === "/api/email/actions") return json({ ok: true });
    if (url.pathname === "/api/email/changes") return json({ changed: false });
    if (url.pathname === "/api/email/contacts") return json([]);
    if (url.pathname === "/api/email/labels") return json([]);
    if (url.pathname === "/api/email/unread-counts") return json({ counts: {} });
    if (url.pathname === "/api/integrations/hubspot") return json({ configured: false });
    throw new Error(`Unexpected request: ${method} ${input}`);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const openRow = () => document.querySelector<HTMLElement>('.mail-item[aria-current="true"]');

/** Waits for a conversation's own words: open all the way, not only its subject from the list. */
const opened = (who: string) => screen.findByText(`${who} wrote this one.`);
/** Ben's conversation ends in the reader's saved draft, which it shows open; his own email sits above it. */
const benOpened = () =>
  waitFor(() => expect(document.querySelector(".mail-read")?.textContent).toContain("A note from ben"));

describe("moving between emails in the reader", () => {
  it("answers an email, then moves on to the next one and back", async () => {
    render(<EmailInbox />);
    await opened("ana");
    expect(openRow()?.textContent).toContain("Workshop dates");

    fireEvent.click(button("Reply"));
    const editor = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.read-reply-card [contenteditable="true"]');
      if (!found) throw new Error("The reply card's editor is not on screen");
      return found;
    });
    editor.innerHTML = "<p>Thursday works.</p>";
    fireEvent.input(editor);
    fireEvent.blur(editor);
    fireEvent.click(button("Send"));
    await waitFor(() => expect(posts).toContain("/api/email/outbox"));

    // Gmail takes the reply: it is the conversation's newest email now, so
    // the list's row for the conversation carries the reply's id.
    threads.get("t-ana")!.push(email("reader", "Re: Workshop dates", {
      id: "m-ana-reply", threadId: "t-ana", from: "Reader Person <reader@example.test>", labels: ["SENT"],
    }));
    const listedBefore = listings;
    fireEvent.click(button("Refresh mail"));
    await waitFor(() => expect(listings).toBeGreaterThan(listedBefore));

    // Still the open conversation's row, and still a way on from it.
    await waitFor(() => expect(openRow()?.textContent).toContain("Workshop dates"));
    await waitFor(() => expect(button("Older message").disabled).toBe(false));
    fireEvent.click(button("Older message"));
    await opened("ben");
    expect(openRow()?.textContent).toContain("Employer panel");

    // Back to Ana's conversation, which now ends in the reply that went out.
    fireEvent.click(button("Newer message"));
    await waitFor(() => expect(document.querySelector(".mail-read")?.textContent).toContain("A note from ana"));
    expect(openRow()?.textContent).toContain("Workshop dates");
  });

  it("moves on from an email Home opened, though its row is a saved draft", async () => {
    // A reply waits in Ben's conversation as a draft, so his row is the draft.
    threads.get("t-ben")!.push(email("reader", "Re: Employer panel", {
      id: "m-ben-draft", threadId: "t-ben", from: "Reader Person <reader@example.test>", labels: ["DRAFT"],
    }));
    const { rerender } = render(<EmailInbox />);
    await opened("ana");

    // Home's "Needs your attention" hands over the conversation, which opens at Ben's own email.
    rerender(<EmailInbox crmRequest={{ requestId: "home-1", threadId: "t-ben" }} />);
    await benOpened();

    await waitFor(() => expect(openRow()?.textContent).toContain("Employer panel"));
    await waitFor(() => expect(button("Older message").disabled).toBe(false));
    fireEvent.click(button("Older message"));
    await opened("cy");

    fireEvent.click(button("Newer message"));
    await benOpened();
    await waitFor(() => expect(button("Newer message").disabled).toBe(false));
    fireEvent.click(button("Newer message"));
    await opened("ana");
    await waitFor(() => expect(button("Newer message").disabled).toBe(true));
  });
});
