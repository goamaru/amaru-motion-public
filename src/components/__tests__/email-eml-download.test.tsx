/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "reader@example.test" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { "Content-Type": "application/json" },
});
const message = {
  id: "message-1", threadId: "thread-1",
  from: "Nara Kim <nara@example.test>", to: "reader@example.test",
  subject: "Re: Q4 proposal", snippet: "Fictional message for download tests",
  date: "2026-10-01T12:00:00Z", isRead: true, body: "<p>Fictional email.</p>", attachments: [],
};
/* An 8-bit Latin-1 body: the é is the lone byte 0xE9, which any text
   round-trip on the way to the file would corrupt. */
const eml = new Uint8Array(Buffer.from("Subject: Re: Q4 proposal\r\n\r\nCaf\xe9?\r\n", "latin1"));

let originalResponse: () => Response;
const requests: string[] = [];
const saved: { name: string; href: string | null }[] = [];

// jsdom has no element scrolling; opening the first row uses it in the browser.
const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
afterAll(() => {
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

beforeEach(() => {
  requests.length = 0;
  saved.length = 0;
  originalResponse = () => new Response(eml, { headers: { "Content-Type": "message/rfc822" } });
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input, "https://motion.example.test");
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname === "/api/email") return json({ messages: [message] });
    if (url.pathname === "/api/email/thread/thread-1") return json([message]);
    if (url.pathname === "/api/email/message-1/original") {
      // The View original dialog shows the source as text, which can't hold
      // the 0xE9 byte: it arrives as U+FFFD, so it must never feed the file.
      return url.searchParams.get("format") === "eml"
        ? originalResponse()
        : json({ raw: "Subject: Re: Q4 proposal\r\n\r\nCaf�?\r\n" });
    }
    if (url.pathname === "/api/email/labels") return json([]);
    if (url.pathname === "/api/email/outbox") return json([]);
    if (url.pathname === "/api/email/unread-counts") return json({ inbox: 0 });
    if (url.pathname === "/api/integrations/hubspot") return json({ configured: false });
    throw new Error(`Unexpected request: ${input}`);
  }));
  // jsdom implements neither object URLs nor the download a link click starts.
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:eml") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, href: this.getAttribute("href") });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function downloadFromMoreMenu() {
  render(<EmailInbox />);
  fireEvent.click(await screen.findByRole("button", { name: "Re: Q4 proposal" }));
  fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
  const item = await screen.findByRole("menuitem", { name: "Download .eml" });
  await waitFor(() => expect(item.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(item);
}

describe("downloading an email as .eml", () => {
  it("saves the open message's exact bytes, named after its subject", async () => {
    await downloadFromMoreMenu();

    await waitFor(() => expect(saved).toEqual([{ name: "re-q4-proposal.eml", href: "blob:eml" }]));
    expect(requests).toContain("/api/email/message-1/original?format=eml");
    const file = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(eml);
  });

  it("saves the same exact bytes from the View original dialog", async () => {
    render(<EmailInbox />);
    fireEvent.click(await screen.findByRole("button", { name: "Re: Q4 proposal" }));
    fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
    const viewOriginal = await screen.findByRole("menuitem", { name: "View original" });
    await waitFor(() => expect(viewOriginal.getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(viewOriginal);
    await screen.findByText(/Caf�\?/);

    fireEvent.click(screen.getByRole("button", { name: "Download .eml" }));

    await waitFor(() => expect(saved).toEqual([{ name: "re-q4-proposal.eml", href: "blob:eml" }]));
    const file = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(eml);
  });

  it("says why when the email can't be downloaded", async () => {
    originalResponse = () => json({ error: "Raw email source is not available for this message." }, 500);

    await downloadFromMoreMenu();

    expect(await screen.findByText("Raw email source is not available for this message.")).toBeTruthy();
    expect(saved).toEqual([]);
  });
});
