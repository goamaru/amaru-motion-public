/** @vitest-environment jsdom */
import { Activity, StrictMode, type ReactElement } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CrmEmailRequest } from "@/components/crm/api";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "reader@example.test" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const json = (value: unknown) => new Response(JSON.stringify(value), {
  headers: { "Content-Type": "application/json" },
});
const message = (who: string, subject: string) => ({
  id: `message-${who}`, threadId: `thread-${who}`,
  from: `${who} <${who}@example.test>`, to: "reader@example.test",
  subject, snippet: "Fictional message for handoff tests",
  date: "2026-10-01T12:00:00Z", isRead: true, body: `<p>Fictional email from ${who}.</p>`, attachments: [],
});
const earlier = message("earlier", "Earlier conversation");
const target = message("target", "Conversation the CRM asked for");
let releaseTarget: (() => void) | null = null;
const threadRequests: string[] = [];
const listRequests: URLSearchParams[] = [];
const draftRequests: string[] = [];
const messageRequests: string[] = [];

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
afterAll(() => {
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

beforeEach(() => {
  releaseTarget = null;
  threadRequests.length = 0;
  listRequests.length = 0;
  draftRequests.length = 0;
  messageRequests.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input, "https://motion.example.test");
    if (url.pathname === "/api/email") {
      listRequests.push(url.searchParams);
      // No drafts saved: the Drafts folder has nothing to open by itself.
      return json({ historyId: "100", messages: url.searchParams.get("folder") === "drafts" ? [] : [earlier] });
    }
    if (url.pathname === "/api/email/thread/thread-earlier") {
      threadRequests.push("earlier");
      return json([earlier]);
    }
    if (url.pathname === "/api/email/thread/thread-target") {
      threadRequests.push("target");
      // Held open: Gmail (or a busy database) is slow to answer.
      await new Promise<void>((resolve) => { releaseTarget = resolve; });
      return json([target]);
    }
    if (url.pathname === "/api/email/message-target") {
      messageRequests.push("target");
      return json(target);
    }
    if (url.pathname === "/api/email/drafts/draft-1") {
      draftRequests.push("draft-1");
      return json({ draftId: "draft-1", messageId: "message-draft", to: "someone@example.test", cc: "", bcc: "", subject: "Saved draft subject", body: "<p>Half a reply.</p>", threadId: "", mode: "new", attachments: [] });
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

const subjectShown = (subject: string) =>
  Array.from(document.querySelectorAll(".sj")).some((node) => node.textContent === subject);
/** The Inbox's first conversation is open all the way: its body has arrived, not only the subject, which shows from the list row first. */
const firstConversationOpen = () => screen.findByText("Fictional email from earlier.");

describe("opening a conversation from the CRM", () => {
  it("replaces the open conversation with a loading notice until the requested one arrives", async () => {
    const { rerender } = render(<EmailInbox />);
    await firstConversationOpen();

    rerender(<EmailInbox crmRequest={{ requestId: "crm-1", threadId: "thread-target" }} />);

    // The earlier conversation must not stay on screen while the new one loads.
    await screen.findByText("Opening conversation…");
    expect(subjectShown("Earlier conversation")).toBe(false);

    await waitFor(() => expect(releaseTarget).not.toBeNull());
    releaseTarget!();
    await waitFor(() => expect(subjectShown("Conversation the CRM asked for")).toBe(true));
    expect(screen.queryByText("Opening conversation…")).toBeNull();
  });

  it("keeps the conversation open when the CRM asks for the one already showing", async () => {
    const { rerender } = render(<EmailInbox />);
    await firstConversationOpen();

    rerender(<EmailInbox crmRequest={{ requestId: "crm-2", threadId: "thread-earlier" }} />);

    await waitFor(() => expect(threadRequests.filter((t) => t === "earlier").length).toBeGreaterThan(0));
    // Opening it again used to toggle it closed.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subjectShown("Earlier conversation")).toBe(true);
    expect(screen.queryByText("Your conversations, in focus")).toBeNull();
  });
});

describe("opening a folder from the CRM", () => {
  it("lands on Drafts without opening a conversation or starting a message", async () => {
    const { rerender } = render(<EmailInbox />);
    await firstConversationOpen();

    rerender(<EmailInbox crmRequest={{ requestId: "crm-3", folder: "drafts" }} />);

    // Email says where it is, and asked Gmail for that folder.
    await screen.findByRole("button", { name: "More folders and mail options: Drafts" });
    await waitFor(() => expect(listRequests.at(-1)?.get("folder")).toBe("drafts"));
    // A request that names nothing to open used to start a blank message; this one must not.
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByText("Opening conversation…")).toBeNull();
  });

  it("lands on Drafts when the request is what opens Email", async () => {
    // First visit: Email mounts with the request already in hand, while its own Inbox load is under way.
    render(<EmailInbox crmRequest={{ requestId: "crm-8", folder: "drafts" }} />);

    await screen.findByRole("button", { name: "More folders and mail options: Drafts" });
    await waitFor(() => expect(listRequests.at(-1)?.get("folder")).toBe("drafts"));
    // The Inbox answer that was already on its way didn't pull Email back to it.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByRole("button", { name: "More folders and mail options: Drafts" })).toBeTruthy();
    expect(listRequests.at(-1)?.get("folder")).toBe("drafts");
  });

  it("leaves a search behind: the list is the Drafts folder, not the search's results", async () => {
    const { rerender } = render(<EmailInbox />);
    await firstConversationOpen();
    fireEvent.change(screen.getByRole("textbox", { name: "Search mail" }), { target: { value: "proposal" } });
    fireEvent.click(screen.getByRole("button", { name: "Search emails" }));
    await waitFor(() => expect(listRequests.at(-1)?.get("q")).toBe("proposal"));

    rerender(<EmailInbox crmRequest={{ requestId: "crm-6", folder: "drafts" }} />);

    // A search would otherwise outrank the folder, and the click would land on its results.
    await waitFor(() => {
      const latest = listRequests.at(-1);
      expect(latest?.get("folder")).toBe("drafts");
      expect(latest?.get("q")).toBeNull();
      expect(latest?.get("labelId")).toBeNull();
    });
    expect(screen.getByRole("textbox", { name: "Search mail" })).toHaveProperty("value", "");
  });

  // A draft alone is how Home's saved drafts open; with a folder beside it the draft still wins.
  it.each([
    ["a draft", { draftId: "draft-1" }],
    ["a draft and a folder", { draftId: "draft-1", folder: "drafts" as const }],
  ])("opens the draft, not the folder, for %s", async (_, request) => {
    const { rerender } = render(<EmailInbox />);
    await firstConversationOpen();

    rerender(<EmailInbox crmRequest={{ requestId: "crm-7", ...request }} />);

    await screen.findByDisplayValue("Saved draft subject");
    expect(screen.getByRole("button", { name: "More folders and mail options: Primary" })).toBeTruthy();
    expect(listRequests.some((query) => query.get("folder") === "drafts")).toBe(false);
  });

  it("opens the conversation, not the folder, when a request names both", async () => {
    const { rerender } = render(<EmailInbox />);
    await firstConversationOpen();

    rerender(<EmailInbox crmRequest={{ requestId: "crm-5", threadId: "thread-target", folder: "drafts" }} />);

    await screen.findByText("Opening conversation…");
    await waitFor(() => expect(releaseTarget).not.toBeNull());
    releaseTarget!();
    await waitFor(() => expect(subjectShown("Conversation the CRM asked for")).toBe(true));
    // Still in the Inbox: the folder is only for a request with nothing else to open.
    expect(screen.getByRole("button", { name: "More folders and mail options: Primary" })).toBeTruthy();
    expect(listRequests.some((query) => query.get("folder") === "drafts")).toBe(false);
  });

  it("still starts a new message for a request that names no thread, draft or folder", async () => {
    const { rerender } = render(<EmailInbox />);
    await firstConversationOpen();

    rerender(<EmailInbox crmRequest={{ requestId: "crm-4", to: "someone@example.test", subject: "Hello there" }} />);

    await screen.findByDisplayValue("Hello there");
    expect(screen.getByDisplayValue("someone@example.test")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    // The folder is where it was.
    expect(screen.getByRole("button", { name: "More folders and mail options: Primary" })).toBeTruthy();
  });
});

/** Email as the workbench shell holds it: kept in an Activity, and left holding the last hand-off it was given. */
function Shell({ visible = true, request = null }: { visible?: boolean; request?: CrmEmailRequest | null }) {
  return <Activity mode={visible ? "visible" : "hidden"}><EmailInbox crmRequest={request} /></Activity>;
}
const folderButton = (name: string) => screen.findByRole("button", { name: `More folders and mail options: ${name}` });
async function pickFolder(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name: /^More folders and mail options:/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name }));
}
/** Email goes behind another screen and comes back from the top bar, with time for whatever the return sets off. */
async function hideAndShow(rerender: (ui: ReactElement) => void, request: CrmEmailRequest) {
  rerender(<Shell visible={false} request={request} />);
  rerender(<Shell request={request} />);
  await new Promise((resolve) => setTimeout(resolve, 200));
}
const targetFetches = () => threadRequests.filter((thread) => thread === "target").length;

describe("a hand-off from another screen, with Email hidden and shown again", () => {
  it("lands on Drafts once: going on to the Inbox sticks", async () => {
    const request: CrmEmailRequest = { requestId: "crm-9", folder: "drafts" };
    const { rerender } = render(<Shell />);
    await firstConversationOpen();
    rerender(<Shell request={request} />);
    await folderButton("Drafts");
    await pickFolder(/^Inbox/);
    await folderButton("Inbox");
    const draftsAsked = () => listRequests.filter((query) => query.get("folder") === "drafts").length;
    const before = draftsAsked();
    expect(before).toBeGreaterThan(0);

    await hideAndShow(rerender, request);

    // Still in the Inbox, and Gmail wasn't asked for Drafts again.
    expect(screen.getByRole("button", { name: "More folders and mail options: Inbox" })).toBeTruthy();
    expect(draftsAsked()).toBe(before);
  });

  it("opens a conversation once: coming back doesn't fetch it again", async () => {
    const request: CrmEmailRequest = { requestId: "crm-10", threadId: "thread-target" };
    const { rerender } = render(<Shell />);
    await firstConversationOpen();
    rerender(<Shell request={request} />);
    await waitFor(() => expect(releaseTarget).not.toBeNull());
    releaseTarget!();
    await waitFor(() => expect(subjectShown("Conversation the CRM asked for")).toBe(true));
    // The reader goes on to another folder; the conversation they were sent to is behind them.
    await pickFolder("Starred");
    await folderButton("Starred");
    expect(targetFetches()).toBe(1);

    await hideAndShow(rerender, request);

    expect(targetFetches()).toBe(1);
    expect(screen.getByRole("button", { name: "More folders and mail options: Starred" })).toBeTruthy();
  });

  it("opens a message once: coming back doesn't fetch it again", async () => {
    const request: CrmEmailRequest = { requestId: "crm-15", messageId: "message-target" };
    const { rerender } = render(<Shell />);
    await firstConversationOpen();
    rerender(<Shell request={request} />);
    await waitFor(() => expect(releaseTarget).not.toBeNull());
    releaseTarget!();
    await waitFor(() => expect(subjectShown("Conversation the CRM asked for")).toBe(true));
    await pickFolder("Starred");
    await folderButton("Starred");
    expect(messageRequests).toEqual(["target"]);

    await hideAndShow(rerender, request);

    expect(messageRequests).toEqual(["target"]);
    expect(screen.getByRole("button", { name: "More folders and mail options: Starred" })).toBeTruthy();
  });

  it("opens a draft once: coming back doesn't fetch it and reopen it", async () => {
    const request: CrmEmailRequest = { requestId: "crm-11", draftId: "draft-1" };
    const { rerender } = render(<Shell />);
    await firstConversationOpen();
    rerender(<Shell request={request} />);
    await screen.findByDisplayValue("Saved draft subject");
    fireEvent.click(screen.getByRole("button", { name: "Close and save draft" }));
    await waitFor(() => expect(screen.queryByDisplayValue("Saved draft subject")).toBeNull());
    expect(draftRequests).toEqual(["draft-1"]);

    await hideAndShow(rerender, request);

    expect(draftRequests).toEqual(["draft-1"]);
    expect(screen.queryByDisplayValue("Saved draft subject")).toBeNull();
  });

  it("starts a message once: coming back doesn't start it again", async () => {
    const request: CrmEmailRequest = { requestId: "crm-14", to: "someone@example.test", subject: "Hello there" };
    const { rerender } = render(<Shell />);
    await firstConversationOpen();
    rerender(<Shell request={request} />);
    await screen.findByDisplayValue("Hello there");
    // The reader gives it up.
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByDisplayValue("Hello there")).toBeNull());

    await hideAndShow(rerender, request);

    expect(screen.queryByDisplayValue("Hello there")).toBeNull();
  });

  // Hiding Email mid-open cuts the open short; that one is still owed, so it runs when Email is shown again.
  it("still opens a conversation that hiding cut short, once Email is shown again", async () => {
    const request: CrmEmailRequest = { requestId: "crm-12", threadId: "thread-target" };
    const { rerender } = render(<Shell />);
    await firstConversationOpen();
    rerender(<Shell request={request} />);
    await waitFor(() => expect(releaseTarget).not.toBeNull());
    expect(targetFetches()).toBe(1);

    rerender(<Shell visible={false} request={request} />);
    // Gmail answers while Email is hidden, and nobody is there to use the answer.
    releaseTarget!();
    rerender(<Shell request={request} />);

    await waitFor(() => expect(targetFetches()).toBe(2));
    releaseTarget!();
    await waitFor(() => expect(subjectShown("Conversation the CRM asked for")).toBe(true));
  });

  // StrictMode runs an effect, undoes it and runs it again before keeping it; the first run is cut short.
  it("opens the conversation under StrictMode too", async () => {
    render(<StrictMode><Shell request={{ requestId: "crm-13", threadId: "thread-target" }} /></StrictMode>);
    await waitFor(() => expect(releaseTarget).not.toBeNull());
    releaseTarget!();
    await waitFor(() => expect(subjectShown("Conversation the CRM asked for")).toBe(true));
  });
});
