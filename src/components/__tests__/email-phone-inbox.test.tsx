/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Activity, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";
import { PhoneNav } from "../workbench/phone-nav";
import type { KittContext } from "@/lib/kitt-handoff";
import { readRecentMoveFolders } from "@/lib/email-recent-folders";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "reader@example.test", name: "Reader Person" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
const mail = (id: string, from: string, subject: string, body: string, extra: Record<string, unknown> = {}) => ({
  id: `m-${id}`, threadId: `t-${id}`, from, to: "Reader Person <reader@example.test>", subject,
  snippet: body.replace(/<[^>]+>/g, " ").trim().slice(0, 60), date: "2026-10-01T12:00:00Z", isRead: false,
  labels: ["INBOX", "UNREAD"], body, attachments: [], messageId: `<${id}@example.test>`, ...extra,
});

let inbox: ReturnType<typeof mail>[] = [];
const removed = new Map<string, ReturnType<typeof mail>>();
const actions: Array<Record<string, unknown>> = [];
const snoozes: Array<Record<string, unknown>> = [];
// Controls for the guard tests: hold a trash until released, refuse an action,
// give Dana's thread a Cc and a saved reply that resumes in the card.
let releaseTrash: (() => void) | null = null;
let holdTrash = false;
let refuse: string | null = null;
let danaWithDraft = false;
let refuseDraftSave = false;
const drafts: Array<Record<string, unknown>> = [];
const scheduled: string[] = [];
let meetingDraft: Record<string, unknown> | null = null;
const holdActions: Array<Record<string, unknown>> = [];

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
afterAll(() => {
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "");
  inbox = [
    mail("dana", "Dana Whitfield <dana@example.test>", "Workshop dates for December", "<p>Could you send the session outline and a presenter bio?</p>"),
    mail("marcus", "Marcus Bell <marcus@example.test>", "Employer panel next month", "<p>Is Tuesday or Thursday better?</p>"),
  ];
  removed.clear();
  actions.length = 0;
  snoozes.length = 0;
  releaseTrash = null;
  holdTrash = false;
  refuse = null;
  danaWithDraft = false;
  refuseDraftSave = false;
  drafts.length = 0;
  scheduled.length = 0;
  meetingDraft = null;
  holdActions.length = 0;
  vi.stubGlobal("matchMedia", (query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query);
    return { matches: max ? 390 <= Number(max[1]) : false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false };
  });
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "https://motion.example.test");
    const path = url.pathname;
    if (path === "/api/email") return json({ historyId: "1", // The list carries no bodies; JSON drops the undefined fields.
      // As the server does, the inbox leaves out conversations snoozed until later.
      messages: inbox.filter((message) => !snoozes.some((snooze) => snooze.threadId === message.threadId))
        .map((message) => ({ ...message, body: undefined, attachments: undefined, messageId: undefined })) });
    if (path.startsWith("/api/email/thread/")) {
      const id = decodeURIComponent(path.slice("/api/email/thread/".length));
      const thread = [...inbox, ...removed.values()].filter((message) => message.threadId === id);
      if (id === "t-dana" && danaWithDraft) {
        return json([
          { ...thread[0], cc: "Sam Lee <sam@example.test>" },
          { ...mail("draft", "Reader Person <reader@example.test>", "Re: Workshop dates for December", "<p>Saved words for Dana.</p>"),
            threadId: "t-dana", draftId: "r-1", to: "Dana Whitfield <dana@example.test>", labels: ["DRAFT"], isRead: true },
        ]);
      }
      return json(thread);
    }
    if (path === "/api/email/drafts/r-1") {
      return json({ draftId: "r-1", messageId: "m-draft", to: "Dana Whitfield <dana@example.test>", cc: "", bcc: "",
        subject: "Re: Workshop dates for December", body: "<p>Saved words for Dana.</p>", threadId: "t-dana",
        inReplyTo: "<dana@example.test>", references: "<dana@example.test>", mode: "reply", attachments: [] });
    }
    if (path === "/api/email/snooze") { snoozes.push(JSON.parse(String(init?.body))); return json({ ok: true }); }
    if (path === "/api/email/actions") {
      const body = JSON.parse(String(init?.body));
      actions.push(body);
      if (refuse === body.action) return Response.json({ error: "Gmail refused the change." }, { status: 500 });
      if (holdTrash && body.action === "trash") await new Promise<void>((resolve) => { releaseTrash = resolve; });
      const hit = inbox.find((message) => message.threadId === body.threadId) ?? removed.get(body.threadId);
      if (body.action === "trash" || (body.action === "move" && body.removeLabelIds?.includes("INBOX"))) {
        if (hit) removed.set(body.threadId, hit);
        inbox = inbox.filter((message) => message.threadId !== body.threadId);
      }
      if ((body.action === "untrash" || (body.action === "move" && body.addLabelIds?.includes("INBOX"))) && hit && !inbox.includes(hit)) {
        inbox = [hit, ...inbox];
        removed.delete(body.threadId);
      }
      return json({ ok: true });
    }
    if (path === "/api/email/labels") return json([{ id: "Label_clients", name: "Clients", type: "user" }]);
    if (path === "/api/email/unread-counts") return json({ counts: { INBOX: 2, CATEGORY_PERSONAL: 2 } });
    if (path === "/api/email/changes") return json({ changed: false });
    if (path === "/api/email/outbox") return json([]);
    if (path === "/api/integrations/hubspot") return json({ configured: false });
    if (path === "/api/draft") {
      drafts.push(JSON.parse(String(init?.body)));
      if (meetingDraft) return json(meetingDraft);
      return new Response("Hi Dana,\n\nThursday works. I'll send the outline and bio by Friday.", { headers: { "Content-Type": "text/plain" } });
    }
    if (path.startsWith("/api/holds/") && init?.method === "PATCH") {
      holdActions.push({ path, ...JSON.parse(String(init.body)) });
      return json({ ok: true });
    }
    if (path.startsWith("/api/email/drafts") && path.endsWith("/schedule")) { scheduled.push(path); return json({}); }
    if (path.startsWith("/api/email/drafts")) return refuseDraftSave
      ? Response.json({ error: "Draft could not be saved." }, { status: 500 })
      : json({ draftId: "draft-1", id: "draft-1", messageId: "draft-message-1", attachments: [] });
    return json([]);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function rowShell(subject: string): HTMLElement {
  return screen.getByRole("button", { name: new RegExp(`^(Unread\\. )?${subject}`) }).closest<HTMLElement>(".email-swipe")!;
}

/** Opens a conversation and waits until it has loaded from Gmail. */
async function openConversation(subject: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^(Unread\\. )?${subject}`) }));
  await waitFor(() => expect((screen.getByRole("button", { name: "Draft reply with AI" }) as HTMLButtonElement).disabled).toBe(false));
}

/** The open email's own words. The list stays mounted under the reader, so its previews say the same. */
const readerSays = (words: string) =>
  waitFor(() => expect(document.querySelector(".email-phone-reader .read-body")?.textContent).toContain(words));

async function swipe(shell: HTMLElement, dx: number) {
  await act(async () => {
    fireEvent.pointerDown(shell, { pointerId: 3, clientX: 200, clientY: 40, button: 0, isPrimary: true });
    fireEvent.pointerMove(shell, { pointerId: 3, clientX: 200 + Math.sign(dx) * 20, clientY: 41 });
    fireEvent.pointerMove(shell, { pointerId: 3, clientX: 200 + dx, clientY: 42 });
    fireEvent.pointerUp(shell, { pointerId: 3, clientX: 200 + dx, clientY: 42 });
  });
}

/** A finger turns the open email's page: dragged left for Older, right for Newer. */
async function turnPage(dx: number) {
  const page = document.querySelector<HTMLElement>(".email-phone-reader .email-phone-pager-page")!;
  const finger = { pointerId: 4, button: 0, isPrimary: true, pointerType: "touch" };
  await act(async () => {
    fireEvent.pointerDown(page, { ...finger, clientX: 200, clientY: 300 });
    fireEvent.pointerMove(page, { ...finger, clientX: 200 + Math.sign(dx) * 20, clientY: 301 });
    fireEvent.pointerMove(page, { ...finger, clientX: 200 + dx, clientY: 302 });
    fireEvent.pointerUp(page, { ...finger, clientX: 200 + dx, clientY: 302 });
  });
}

/** A finger lands on the list at its top, pulls well past the mark and lets go. */
async function pullDown(target: HTMLElement) {
  // jsdom has no Touch to build a TouchEvent from: an event carrying the same lists will do.
  const fire = (type: "touchstart" | "touchmove" | "touchend", y: number) => {
    const finger = { identifier: 5, clientX: 180, clientY: y };
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      touches: { value: type === "touchend" ? [] : [finger] },
      changedTouches: { value: [finger] },
    });
    target.dispatchEvent(event);
  };
  await act(async () => {
    fire("touchstart", 120);
    for (const y of [150, 220, 300]) fire("touchmove", y);
    fire("touchend", 300);
  });
}

async function openInbox(props: Partial<Parameters<typeof EmailInbox>[0]> = {}) {
  render(<><EmailInbox compact onAskKitt={vi.fn()} onNavigate={vi.fn()} {...props} /><PhoneNav activeTab="email" onTabChange={vi.fn()} /></>);
  await screen.findByRole("button", { name: /^Unread\. Workshop dates for December/ });
}

describe("Email on a phone", () => {
  it("uses browser Back for the folder picker, then the email, without leaving the inbox", async () => {
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(screen.getByRole("button", { name: "Move to folder" }));
    await screen.findByRole("dialog", { name: "Move to folder" });
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Move to folder" })).toBeNull());
    expect(screen.getByRole("heading", { name: "Workshop dates for December" })).toBeTruthy();
    expect(actions.some(action => action.action === "move")).toBe(false);
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Back to inbox" })).toBeNull());
    expect(screen.getByRole("button", { name: /^Workshop dates for December/ })).toBeTruthy();
  });

  it("keeps unsent reply text when Back cannot save, and retries safely", async () => {
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(screen.getByRole("button", { name: "Reply manually" }));
    const composer = await screen.findByRole("region", { name: "Reply" });
    const editor = composer.querySelector<HTMLElement>("[contenteditable]")!;
    refuseDraftSave = true;
    fireEvent.input(editor, { target: { innerHTML: "<p>Please keep my unsent reply.</p>" } });
    await act(async () => window.history.back());
    await screen.findByText("Draft could not be saved.");
    expect(screen.getByRole("region", { name: "Reply" }).textContent).toContain("Please keep my unsent reply.");
    refuseDraftSave = false;
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.queryByRole("region", { name: "Reply" })).toBeNull());
    expect(screen.getByRole("button", { name: "Back to inbox" })).toBeTruthy();
    expect(scheduled).toEqual([]);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/send"))).toBe(false);
  });

  it("retains a resumed reply while Back and Forward reveal and reopen the same reader", async () => {
    danaWithDraft = true;
    await openInbox();
    await openConversation("Workshop dates for December");
    await screen.findByRole("button", { name: "Resume reply" });
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Back to inbox" })).toBeNull());
    await act(async () => window.history.forward());
    fireEvent.click(await screen.findByRole("button", { name: "Resume reply" }));
    const composer = await screen.findByRole("region", { name: "Edit draft" });
    expect(composer.textContent).toContain("Saved words for Dana.");
    const writes = vi.mocked(fetch).mock.calls.filter(([url, options]) => String(url).startsWith("/api/email/drafts") && options?.method === "POST");
    expect(writes).toHaveLength(0);
  });

  it("shows Gmail's unread figure on the bottom bar", async () => {
    await openInbox();
    await screen.findByRole("button", { name: "Email, 2 unread" });
  });

  it("asks Gmail again when the list is pulled down from its top", async () => {
    await openInbox();
    const freshReads = () => vi.mocked(fetch).mock.calls.filter(([url]) => /^\/api\/email\?.*\brefresh=1\b/.test(String(url)));
    expect(freshReads()).toHaveLength(0);
    inbox = [mail("nina", "Nina Park <nina@example.test>", "Venue walkthrough", "<p>Can we walk the venue on Monday?</p>"), ...inbox];
    await pullDown(rowShell("Workshop dates for December"));
    await screen.findByRole("button", { name: /^Unread\. Venue walkthrough, from Nina Park/ });
    expect(freshReads()).toHaveLength(1);
  });

  it("sends a left swipe to Trash, and Undo brings the conversation back", async () => {
    await openInbox();
    await swipe(rowShell("Workshop dates for December"), -140);
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({ action: "trash", threadId: "t-dana" })));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Unread\. Workshop dates for December/ })).toBeNull());
    const toast = await screen.findByText('Moved "Workshop dates for December" to Trash');
    fireEvent.click(within(toast.parentElement!).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({ action: "untrash", threadId: "t-dana" })));
    await screen.findByRole("button", { name: /^Unread\. Workshop dates for December/ });
  });

  it("asks where a right swipe should go, and moves only on a tap", async () => {
    await openInbox();
    await swipe(rowShell("Employer panel next month"), 140);
    const sheet = await screen.findByRole("dialog", { name: "Move to folder" });
    expect(within(sheet).getByText("Currently in Inbox")).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "Move to Starred" })).toBeNull();
    expect(within(sheet).queryByRole("button", { name: "Move to Important" })).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Move to folder" })).toBeNull());
    expect(actions).toEqual([]);

    await swipe(rowShell("Employer panel next month"), 140);
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Move to folder" })).getByRole("button", { name: "Move to Clients" }));
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({
      action: "move", threadId: "t-marcus", addLabelIds: ["Label_clients"], removeLabelIds: ["INBOX"],
    })));
    const toast = await screen.findByText("Moved to Clients");
    expect(readRecentMoveFolders("reader@example.test")).toEqual(["Label_clients"]);
    fireEvent.click(within(toast.parentElement!).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({
      action: "move", threadId: "t-marcus", addLabelIds: ["INBOX"], removeLabelIds: ["Label_clients"],
    })));
    await screen.findByRole("button", { name: /^Unread\. Employer panel next month/ });
    await swipe(rowShell("Workshop dates for December"), 140);
    const recent = await screen.findByRole("list", { name: "Recent folders" });
    expect(within(recent).getByRole("button", { name: "Move to Clients" })).toBeTruthy();
  });

  it("does not remember a destination when Gmail refuses the move", async () => {
    refuse = "move";
    await openInbox();
    await swipe(rowShell("Employer panel next month"), 140);
    const picker = await screen.findByRole("dialog", { name: "Move to folder" });
    fireEvent.click(within(picker).getByRole("button", { name: "Move to Clients" }));
    await within(picker).findByText("This email could not be moved. Please try again.");
    expect(readRecentMoveFolders("reader@example.test")).toEqual([]);
    expect(screen.queryByText("Moved to Clients")).toBeNull();
  });

  it("stars from the list without opening the conversation", async () => {
    await openInbox();
    fireEvent.click(screen.getByRole("button", { name: "Star Employer panel next month" }));
    expect(screen.getByRole("button", { name: "Unstar Employer panel next month" }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({ action: "star", threadId: "t-marcus" })));
    expect(screen.queryByRole("button", { name: "Draft reply with AI" })).toBeNull();
  });

  it("hands KITT the open email, and replies by hand without the AI", async () => {
    const onAskKitt = vi.fn<(context: KittContext | null) => void>();
    await openInbox({ onAskKitt });
    await openConversation("Workshop dates for December");
    fireEvent.click(await screen.findByRole("button", { name: "Ask KITT about this email" }));
    const context = onAskKitt.mock.calls[0][0]!;
    expect(context.label).toContain("Workshop dates for December");
    expect(context.text).toContain("session outline");
    expect(context.text).toContain("m-dana");
    expect(context.text).toContain("t-dana");

    fireEvent.click(screen.getByRole("button", { name: "Reply manually" }));
    const composer = await screen.findByRole("region", { name: "Reply" });
    expect((within(composer).getByRole("textbox", { name: "Subject" }) as HTMLInputElement).value).toBe("Re: Workshop dates for December");
    expect(drafts).toEqual([]);
  });

  it("drafts a reply with AI into the editor for review, and sends nothing", async () => {
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(await screen.findByRole("button", { name: "Draft reply with AI" }));
    const sheet = await screen.findByRole("dialog", { name: "Draft a reply" });
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Anything to include/ }), { target: { value: "Thursday works" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Draft reply" }));

    const composer = await screen.findByRole("region", { name: "Reply" });
    await waitFor(() => expect(drafts).toHaveLength(1));
    expect(drafts[0]).toMatchObject({ message: "Thursday works", context: expect.objectContaining({ instructionMode: "notes", mode: "reply" }) });
    await waitFor(() => expect(composer.querySelector("[contenteditable]")?.textContent).toContain("Thursday works. I'll send the outline"));
    expect(await within(composer).findByText(/Review it before sending/)).toBeTruthy();
    expect(scheduled).toEqual([]);
  });

  it("uses the phone's writing request to add held dates, and Undo holds releases and removes them", async () => {
    meetingDraft = {
      draft: "Hi Dana,\n\nLunch would be lovely.\n\nMonday, November 2 at 11:30 AM EST",
      emailIntro: "Hi Dana,\n\nLunch would be lovely.",
      emailOffer: "Monday, November 2 at 11:30 AM EST",
      hold: { id: "lunch-hold", proposedTimes: [{}, {}, {}], expiresAt: "2026-11-04T18:30:00Z" },
      meetingType: { name: "In person", durationMinutes: 60 },
    };
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(await screen.findByRole("button", { name: "Draft reply with AI" }));
    const sheet = await screen.findByRole("dialog", { name: "Draft a reply" });
    fireEvent.change(within(sheet).getByRole("textbox", { name: /Anything to include/ }), {
      target: { value: "Respond and offer in person lunch dates in November and put holds" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Draft reply" }));
    const composer = await screen.findByRole("region", { name: "Reply" });
    await within(composer).findByText("3 calendar holds created");
    expect(drafts[0]).toMatchObject({ context: { schedulingMode: "requested", recipientHeader: "Dana Whitfield <dana@example.test>" } });
    const editor = composer.querySelector("[contenteditable]")!;
    expect(editor.querySelector('[data-motion-hold="lunch-hold"]')?.textContent).toContain("November 2");
    fireEvent.click(within(composer).getByRole("button", { name: "Undo rewrite" }));
    expect(editor.querySelector('[data-motion-hold="lunch-hold"]')).toBeTruthy();
    expect(holdActions).toEqual([]);
    fireEvent.click(within(composer).getByRole("button", { name: "Undo holds" }));
    await waitFor(() => expect(editor.querySelector("[data-motion-hold]")).toBeNull());
    expect(within(composer).queryByText(/Meeting times and calendar holds remain/)).toBeNull();
    expect(holdActions).toEqual([{ path: "/api/holds/lunch-hold", status: "declined" }]);
    expect(scheduled).toEqual([]);
  });

  it("resumes a saved reply as the reply it is, not to everyone", async () => {
    danaWithDraft = true;
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(await screen.findByRole("button", { name: "Resume reply" }));
    const composer = await screen.findByRole("region", { name: "Edit draft" });
    expect(within(composer).queryByRole("textbox", { name: "Cc" })).toBeNull();
    expect((within(composer).getByRole("textbox", { name: "To" }) as HTMLInputElement).value).toContain("dana@example.test");
    expect((within(composer).getByRole("textbox", { name: "To" }) as HTMLInputElement).value).not.toContain("sam@example.test");
  });

  it("offers no swipes in Trash or Drafts", async () => {
    await openInbox();
    fireEvent.click(screen.getByRole("button", { name: "Open mail folders" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Motion" })).getByRole("button", { name: "Trash" }));
    await screen.findByRole("heading", { name: "Trash" });
    await screen.findByRole("button", { name: /^Unread\. Workshop dates for December/ });
    expect(document.querySelector(".email-swipe-under")).toBeNull();
    await swipe(rowShell("Workshop dates for December"), -140);
    await swipe(rowShell("Workshop dates for December"), 140);
    expect(actions).toEqual([]);
    expect(screen.queryByRole("dialog", { name: "Move to folder" })).toBeNull();
  });

  it("leaves a newly opened email open when an earlier swipe lands", async () => {
    holdTrash = true;
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(screen.getByRole("button", { name: "Back to inbox" }));
    await swipe(rowShell("Workshop dates for December"), -140);
    await waitFor(() => expect(releaseTrash).not.toBeNull());
    await openConversation("Employer panel next month");
    await act(async () => releaseTrash?.());
    await screen.findByText('Moved "Workshop dates for December" to Trash');
    expect(screen.getByRole("heading", { name: "Employer panel next month" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Draft reply with AI" })).toBeTruthy();
  });

  it("shows a failed action over the reader, where the list's line is hidden", async () => {
    refuse = "trash";
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Conversation actions" })).getByRole("button", { name: "Move to trash" }));
    const alert = await screen.findByText("Gmail refused the change.", { selector: ".email-phone-alert.is-over span" });
    expect(alert.closest("[inert]")).toBeNull();
    fireEvent.click(within(alert.parentElement!).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(document.querySelector(".email-phone-alert.is-over")).toBeNull());
  });

  it("moves to the next email and back without leaving the reader", async () => {
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    expect((screen.getByRole("button", { name: "Newer message" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Older message" }));
    await screen.findByRole("heading", { name: "Employer panel next month" });
    await readerSays("Tuesday or Thursday");
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({ action: "read", threadId: "t-marcus" })));
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    expect((screen.getByRole("button", { name: "Older message" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Newer message" }));
    await screen.findByRole("heading", { name: "Workshop dates for December" });
    await readerSays("session outline");
  });

  it("turns to the older email with a left swipe, and back with a right one", async () => {
    await openInbox();
    await openConversation("Workshop dates for December");
    // Nothing is newer than the top email: the page only gives.
    await turnPage(140);
    expect(screen.getByRole("heading", { name: "Workshop dates for December" })).toBeTruthy();

    await turnPage(-140);
    await screen.findByRole("heading", { name: "Employer panel next month" });
    await readerSays("Tuesday or Thursday");
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({ action: "read", threadId: "t-marcus" })));

    await turnPage(140);
    await screen.findByRole("heading", { name: "Workshop dates for December" });
    await readerSays("session outline");
  });

  it("goes back to the list from an email a swipe opened, while Newer still adds a step", async () => {
    await openInbox();
    await openConversation("Workshop dates for December");
    await turnPage(-140);
    await screen.findByRole("heading", { name: "Employer panel next month" });
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Newer message" }));
    await screen.findByRole("heading", { name: "Workshop dates for December" });

    await act(async () => window.history.back());
    await screen.findByRole("heading", { name: "Employer panel next month" });
    // As in Gmail, Back skips the email the swipe turned away from.
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Back to inbox" })).toBeNull());
    expect(screen.getByRole("button", { name: /^(Unread\. )?Workshop dates for December/ })).toBeTruthy();
  });

  it("opens the next email after Remind me, and Back returns to the list", async () => {
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Remind me about this conversation" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Remind me" })).getByRole("button", { name: "Tomorrow" }));
    await waitFor(() => expect(snoozes).toHaveLength(1));
    await screen.findByRole("heading", { name: "Employer panel next month" });
    await readerSays("Tuesday or Thursday");
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({ action: "read", threadId: "t-marcus" })));

    // The snoozed email left the list, so Back goes to the list, not to it.
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Back to inbox" })).toBeNull());
    expect(screen.queryByRole("button", { name: /^(Unread\. )?Workshop dates for December/ })).toBeNull();
  });

  it("opens the next email after Move, with a working Undo over it", async () => {
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(screen.getByRole("button", { name: "Move to folder" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Move to folder" })).getByRole("button", { name: "Move to Clients" }));
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({ action: "move", threadId: "t-dana" })));
    await screen.findByRole("heading", { name: "Employer panel next month" });
    await readerSays("Tuesday or Thursday");

    // The list's own Undo sits under the reader; this one is on top and works.
    const toast = await screen.findByText("Moved to Clients");
    expect(toast.closest("[inert]")).toBeNull();
    fireEvent.click(within(toast.parentElement!).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({
      action: "move", threadId: "t-dana", addLabelIds: ["INBOX"], removeLabelIds: ["Label_clients"],
    })));
    expect(screen.getByRole("heading", { name: "Employer panel next month" })).toBeTruthy();
  });

  it("opens the next email after Trash, and Back returns to the list, not the trashed email", async () => {
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(screen.getByRole("button", { name: "Move to trash" }));
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({ action: "trash", threadId: "t-dana" })));
    await screen.findByRole("heading", { name: "Employer panel next month" });
    await readerSays("Tuesday or Thursday");

    await act(async () => window.history.back());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Back to inbox" })).toBeNull());
    expect(screen.getByRole("button", { name: /^(Unread\. )?Employer panel next month/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^(Unread\. )?Workshop dates for December/ })).toBeNull();
  });

  it("goes back to the list once Trash leaves no email to open", async () => {
    await openInbox();
    await openConversation("Workshop dates for December");
    fireEvent.click(screen.getByRole("button", { name: "Move to trash" }));
    await screen.findByRole("heading", { name: "Employer panel next month" });
    fireEvent.click(screen.getByRole("button", { name: "Move to trash" }));
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({ action: "trash", threadId: "t-marcus" })));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Back to inbox" })).toBeNull());
    // Undo is back on the list, where it can be reached again.
    expect(await screen.findByText('Moved "Employer panel next month" to Trash')).toBeTruthy();
  });

  it("waits for a swipe still on its way before moving", async () => {
    holdTrash = true;
    await openInbox();
    await swipe(rowShell("Workshop dates for December"), -140);
    await waitFor(() => expect(releaseTrash).not.toBeNull());
    await swipe(rowShell("Employer panel next month"), 140);
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Move to folder" })).getByRole("button", { name: "Move to Clients" }));
    expect(actions.some((action) => action.action === "move")).toBe(false);
    await act(async () => releaseTrash?.());
    await waitFor(() => expect(actions).toContainEqual(expect.objectContaining({ action: "move", threadId: "t-marcus" })));
    expect(screen.queryByText(/could not be moved/)).toBeNull();
  });

  it("keeps a reply open across a trip to KITT, even after a CRM hand-off", async () => {
    function Shell({ mode, children }: { mode: "visible" | "hidden"; children: ReactNode }) {
      return <Activity mode={mode}>{children}</Activity>;
    }
    const request = { requestId: "crm-1", threadId: "t-marcus" };
    const inboxEl = <EmailInbox compact crmRequest={request} onAskKitt={vi.fn()} onNavigate={vi.fn()} />;
    const { rerender } = render(<Shell mode="visible">{inboxEl}</Shell>);
    await screen.findByText(/Tuesday or Thursday/);
    fireEvent.click(await screen.findByRole("button", { name: "Reply manually" }));
    await screen.findByRole("region", { name: "Reply" });
    rerender(<Shell mode="hidden">{inboxEl}</Shell>);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    rerender(<Shell mode="visible">{inboxEl}</Shell>);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.getByRole("region", { name: "Reply" })).toBeTruthy();
  });
});
