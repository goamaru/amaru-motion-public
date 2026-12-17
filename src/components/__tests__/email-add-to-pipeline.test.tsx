/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CrmProvider } from "@/components/crm/CrmProvider";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "reader@example.test" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

/* The Email screen inside the CRM: an open email offers Add to pipeline,
   asking about everyone on its conversation except the reader. */

const json = (value: unknown) => new Response(JSON.stringify(value), {
  headers: { "Content-Type": "application/json" },
});
const fromAda = {
  id: "message-1", threadId: "thread-1",
  from: "Ada Lovelace <ada@acme.test>", to: "reader@example.test", cc: "Bo Chen <bo@acme.test>",
  subject: "Pilot", snippet: "Fictional message for pipeline tests",
  date: "2026-10-01T12:00:00Z", isRead: true, body: "<p>Shall we start a pilot?</p>", attachments: [],
};
const readerReply = {
  ...fromAda, id: "message-2",
  from: "Reader <reader@example.test>", to: "Ada Lovelace <ada@acme.test>", cc: "",
  subject: "Re: Pilot", date: "2026-10-02T12:00:00Z", body: "<p>Yes, let's.</p>",
};
let thread: unknown[] = [];
/** While set, reading the conversation from Gmail waits for it. */
let threadHeld: Promise<void> | null = null;
const pipelineRequests: URLSearchParams[] = [];
const pipelineSaves: unknown[] = [];

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
afterAll(() => {
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

beforeEach(() => {
  thread = [fromAda];
  threadHeld = null;
  pipelineRequests.length = 0;
  pipelineSaves.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "https://motion.example.test");
    if (url.pathname === "/api/email") return json({ historyId: "100", messages: [fromAda] });
    if (url.pathname === "/api/email/thread/thread-1") {
      if (threadHeld) await threadHeld;
      return json(thread);
    }
    if (url.pathname === "/api/crm/pipeline/email" && init?.method === "POST") {
      pipelineSaves.push(JSON.parse(String(init.body)));
      return json({ deal_id: "deal-1", created_deal: true, attached: true, next_sync: false, earlier: 0, skipped: [] });
    }
    if (url.pathname === "/api/crm/pipeline/email") {
      pipelineRequests.push(url.searchParams);
      return json({
        deal: null, people: [], company: null, domain: "acme.test", open_deals: [],
        stages: [{ key: "exploring", label: "Exploring", kind: "open" }],
      });
    }
    if (url.pathname === "/api/email/changes") return json({ changed: false });
    if (url.pathname === "/api/email/labels") return json([]);
    if (url.pathname === "/api/email/outbox") return json([]);
    if (url.pathname === "/api/email/unread-counts") return json({ counts: { INBOX: 1 } });
    if (url.pathname === "/api/integrations/hubspot") return json({ configured: false });
    throw new Error(`Unexpected request: ${input}`);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Add to pipeline on the Email screen", () => {
  it("sits beside the sender, and asks about everyone on the email but you", async () => {
    render(<CrmProvider><EmailInbox /></CrmProvider>);
    await waitFor(() => expect(pipelineRequests.at(-1)?.get("emails")).toBe("ada@acme.test,bo@acme.test"));
    expect(pipelineRequests.at(-1)?.get("thread")).toBe("thread-1");
    const button = await screen.findByRole("button", { name: "Add to pipeline" });
    expect(button.closest(".read-from-row")).not.toBeNull();
  });

  it("moves to the toolbar for a conversation of several emails, the other side first", async () => {
    thread = [fromAda, readerReply];
    render(<CrmProvider><EmailInbox /></CrmProvider>);
    await waitFor(() => expect(
      screen.queryByRole("button", { name: "Add to pipeline" })?.closest(".read-toolbar"),
    ).toBeTruthy());
    await waitFor(() => expect(pipelineRequests.at(-1)?.get("emails")).toBe("ada@acme.test,bo@acme.test"));
  });

  it("keeps the card open, as typed, when the conversation loads and the button moves to the toolbar", async () => {
    // Gmail's read of the conversation lands after the CRM's answer, so the
    // button starts beside the sender.
    thread = [fromAda, readerReply];
    let release!: () => void;
    threadHeld = new Promise((resolve) => (release = resolve));
    render(<CrmProvider><EmailInbox /></CrmProvider>);
    const button = await screen.findByRole("button", { name: "Add to pipeline" });
    expect(button.closest(".read-from-row")).not.toBeNull();
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Add to pipeline" });
    const type = (label: string, value: string) =>
      fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
    type("Name for ada@acme.test", "Ada King");
    type("Value", "$4,500");
    type("Next step", "Send the invite");

    // The conversation loads: two emails, so the sender row gives way to the
    // thread and the button moves to the toolbar.
    release();
    await waitFor(() => expect(
      screen.getByRole("button", { name: "Add to pipeline" }).closest(".read-toolbar"),
    ).not.toBeNull());
    const card = screen.getByRole("dialog", { name: "Add to pipeline" });
    const box = (label: string) => within(card).getByLabelText(label);
    expect(within(card).getByRole("checkbox", { name: /bo@acme\.test/ })).toHaveProperty("checked", true);
    expect(box("Name for ada@acme.test")).toHaveProperty("value", "Ada King");
    expect(box("Value")).toHaveProperty("value", "$4,500");
    expect(box("Next step")).toHaveProperty("value", "Send the invite");

    fireEvent.click(within(card).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(pipelineSaves).toHaveLength(1));
    expect(pipelineSaves[0]).toMatchObject({
      thread_id: "thread-1",
      people: [{ email: "ada@acme.test", name: "Ada King" }, { email: "bo@acme.test" }],
      deal: { name: "Ada King", value_cents: 450000, next_step: "Send the invite" },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("isn't there outside the CRM", async () => {
    render(<EmailInbox />);
    await waitFor(() => expect(document.querySelector(".read-from-row")).not.toBeNull());
    expect(screen.queryByRole("button", { name: "Add to pipeline" })).toBeNull();
    expect(pipelineRequests).toEqual([]);
  });
});
