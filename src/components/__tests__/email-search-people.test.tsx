/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "reader@example.test" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const widened = "(ohal) OR {from:rob@example.test to:rob@example.test cc:rob@example.test bcc:rob@example.test}";
const listRequests: URLSearchParams[] = [];
let warmups = 0;
let holdInvoice: Promise<void> | null = null;
const json = (value: unknown) => new Response(JSON.stringify(value), {
  headers: { "Content-Type": "application/json" },
});
const message = (scope: string) => ({
  id: `message-${scope}`, threadId: `thread-${scope}`,
  from: "Sender <sender@example.test>", to: "reader@example.test",
  subject: `Mail in ${scope}`, snippet: "Fictional message for search tests",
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
  warmups = 0;
  holdInvoice = null;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input, "https://motion.example.test");
    if (url.pathname === "/api/email") {
      listRequests.push(url.searchParams);
      const q = url.searchParams.get("q");
      const pageToken = url.searchParams.get("pageToken");
      if (q === "invoice" && holdInvoice) await holdInvoice;
      // Like the server: a first request for "ohal" looks Robert up; a request
      // marked exact asks Gmail what it was sent.
      const lookedUp = q === "ohal" && url.searchParams.get("exact") !== "1";
      const scope = pageToken ? "older" : q ?? url.searchParams.get("category") ?? url.searchParams.get("folder") ?? "inbox";
      return json({
        historyId: "100",
        messages: [message(scope)],
        ...(q && !pageToken ? { nextPageToken: "page-2" } : {}),
        searchPeople: lookedUp ? ["Robert O'Hale"] : [],
        searchQuery: lookedUp ? widened : q,
      });
    }
    if (url.pathname === "/api/email/search-warmup") {
      warmups += 1;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/email/changes") return json({ changed: false });
    if (url.pathname.startsWith("/api/email/thread/thread-")) {
      return json([message(url.pathname.slice("/api/email/thread/thread-".length))]);
    }
    if (url.pathname === "/api/email/labels") return json([]);
    if (url.pathname === "/api/email/outbox") return json([]);
    if (url.pathname === "/api/email/unread-counts") return json({ counts: { INBOX: 0 } });
    if (url.pathname === "/api/integrations/hubspot") return json({ configured: false });
    throw new Error(`Unexpected request: ${input}`);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function search(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Search mail" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Search emails" }));
}

async function searchOhal() {
  render(<EmailInbox />);
  await waitFor(() => expect(listRequests.length).toBeGreaterThan(0));
  search("ohal");
  await screen.findByText("Also searched mail with Robert O'Hale");
}

describe("readying Google's contact search", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts when the search box is focused, a moment before the search is sent, and not on every focus", async () => {
    // The pause between warm-ups outlives a test; start well past any earlier one.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60 * 60_000);
    render(<EmailInbox />);
    await waitFor(() => expect(listRequests.length).toBeGreaterThan(0));
    expect(warmups).toBe(0);

    const box = screen.getByRole("textbox", { name: "Search mail" });
    fireEvent.focus(box);
    await waitFor(() => expect(warmups).toBe(1));
    fireEvent.blur(box);
    fireEvent.focus(box);
    search("ohal");
    await screen.findByText("Also searched mail with Robert O'Hale");

    expect(warmups).toBe(1);
  });
});

describe("a search that also covered people's mail", () => {
  it("names the people under Search results", async () => {
    await searchOhal();
    expect(listRequests.at(-1)?.get("q")).toBe("ohal");
    expect(listRequests.at(-1)?.get("exact")).toBeNull();
  });

  it("asks for older pages with exactly the query the first page used", async () => {
    await searchOhal();
    fireEvent.click(screen.getByRole("button", { name: "Load older emails" }));
    await waitFor(() => expect(listRequests.at(-1)?.get("pageToken")).toBe("page-2"));
    expect(listRequests.at(-1)?.get("q")).toBe(widened);
    expect(listRequests.at(-1)?.get("exact")).toBe("1");
    await screen.findByRole("button", { name: "Mail in older" });
    expect(screen.getByText("Also searched mail with Robert O'Hale")).toBeTruthy();
  });

  it("refreshes a search with the same query, keeping its people", async () => {
    await searchOhal();
    const before = listRequests.length;
    fireEvent.click(screen.getByRole("button", { name: "Refresh mail" }));
    await waitFor(() => expect(listRequests.length).toBeGreaterThan(before));
    expect(listRequests.at(-1)?.get("q")).toBe(widened);
    expect(listRequests.at(-1)?.get("exact")).toBe("1");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Refresh mail" })).not.toHaveProperty("disabled", true));
    expect(screen.getByText("Also searched mail with Robert O'Hale")).toBeTruthy();
  });

  it("names the people on a phone too", async () => {
    vi.stubGlobal("matchMedia", (query: string) => {
      const max = /max-width:\s*(\d+)px/.exec(query);
      return { matches: max ? 390 <= Number(max[1]) : false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false };
    });
    render(<EmailInbox />);
    await waitFor(() => expect(listRequests.length).toBeGreaterThan(0));
    const box = await screen.findByRole("textbox", { name: "Search email" });
    fireEvent.change(box, { target: { value: "ohal" } });
    fireEvent.submit(box.closest("form")!);
    expect(await screen.findByText("Also searched mail with Robert O'Hale")).toBeTruthy();
  });

  it("stops naming them as soon as a different search starts", async () => {
    await searchOhal();

    let release = () => {};
    holdInvoice = new Promise((resolve) => { release = resolve; });
    search("invoice");
    await waitFor(() => expect(listRequests.at(-1)?.get("q")).toBe("invoice"));
    expect(listRequests.at(-1)?.get("exact")).toBeNull();
    expect(screen.queryByText(/Also searched mail with/)).toBeNull();

    release();
    await screen.findByRole("button", { name: "Mail in invoice" });
    expect(screen.queryByText(/Also searched mail with/)).toBeNull();
  });
});
