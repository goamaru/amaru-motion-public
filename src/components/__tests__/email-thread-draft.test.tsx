/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";
import { extractEmail, splitAddressHeader } from "@/lib/email-addresses";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "arturo@example.test" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

/* The conversation from the report: Samir wrote last, and the user's reply to
   him sits in the thread as an unsent Gmail draft, started in Gmail itself. */
const SAMIR = "Samir Farah <samir@example.test>";
const ANA = "Ana Lopez <ana@example.test>";
const DRAFT_ID = "r-draft-1";
const SAMIR_TEXT = "Hi Arturo, thanks for sending that over.";
const WRITING = "I'm so glad. Have you seen the LinkedIn copy I made for you? We now need to";

function gmailDraft(writing: string, quoted = `<div dir="ltr">${SAMIR_TEXT}</div>`) {
  return (
    `<div dir="ltr">${writing}</div><br>` +
    '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Tue, Oct 6, 2026 at 8:00 AM Samir Farah &lt;' +
    '<a href="mailto:samir@example.test">samir@example.test</a>&gt; wrote:<br></div>' +
    `<blockquote class="gmail_quote">${quoted}</blockquote></div>`
  );
}

const samirMessage = {
  id: "msg-samir",
  threadId: "thread-1",
  from: SAMIR,
  to: "Arturo Natella <arturo@example.test>",
  subject: "Re: Follow Up",
  snippet: SAMIR_TEXT,
  date: "Tue, 6 Oct 2026 08:00:00 -0400",
  isRead: true,
  labels: ["INBOX"],
  body: `<p>${SAMIR_TEXT}</p>`,
  attachments: [],
  messageId: "<samir-1@example.test>",
};
const anaMessage = {
  ...samirMessage,
  id: "msg-ana",
  from: ANA,
  snippet: "Looping in.",
  date: "Tue, 6 Oct 2026 11:00:00 -0400",
  body: "<p>Looping in.</p>",
  messageId: "<ana-1@example.test>",
};

interface StoredDraft {
  body: string;
  cc?: string;
  bcc?: string;
}

/** A small Gmail: the open thread, its drafts, and the ways a request can go. */
interface Mailbox {
  inbox: Array<Record<string, unknown>>;
  drafts: Map<string, StoredDraft>;
  /** Draft ids the thread still lists — a cache from before a delete. */
  staleThreadDrafts?: Map<string, StoredDraft>;
  samirCc?: string;
  anaReplied?: boolean;
  scheduleFails?: boolean;
  /** Holds a draft's read until released, to land a sync in the middle. */
  draftReadGate?: Promise<void>;
  samirBody?: string;
  draftSavesFail?: boolean;
  /** The user's own unanswered follow-up, newer than Samir's message. */
  myFollowUp?: boolean;
  /** Replies waiting out their minute, as Outbox lists them. */
  outbox?: Array<Record<string, unknown>>;
}

/* A new email saved as a draft is a conversation of one: the draft itself. */
const LONE_DRAFT = {
  id: "msg-lone",
  threadId: "thread-lone",
  draftId: "r-lone",
  from: "Arturo Natella <arturo@example.test>",
  to: ANA,
  subject: "An idea for the shoot",
  snippet: "What if we shot at golden hour?",
  date: "Tue, 6 Oct 2026 09:00:00 -0400",
  isRead: true,
  labels: ["DRAFT"],
  body: "<p>What if we shot at golden hour?</p>",
  attachments: [],
};

interface RecordedRequest {
  method: string;
  path: string;
  search: string;
  form?: FormData;
}

let mailbox: Mailbox;
let createdDrafts = 0;
const requests: RecordedRequest[] = [];
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function editableDraft(draftId: string, stored: StoredDraft) {
  return {
    draftId,
    messageId: `msg-${draftId}`,
    to: SAMIR,
    cc: stored.cc ?? "",
    bcc: stored.bcc ?? "",
    subject: "Re: Follow Up",
    body: stored.body,
    threadId: "thread-1",
    inReplyTo: "<samir-1@example.test>",
    references: "<samir-1@example.test>",
    mode: "reply",
    attachments: [],
  };
}

function threadDraft(draftId: string, stored: StoredDraft) {
  return {
    id: `msg-${draftId}`,
    threadId: "thread-1",
    draftId,
    from: "Arturo Natella <arturo@example.test>",
    to: SAMIR,
    ...(stored.cc ? { cc: stored.cc } : {}),
    subject: "Re: Follow Up",
    snippet: "draft",
    date: "Tue, 6 Oct 2026 10:20:00 -0400",
    isRead: true,
    labels: ["DRAFT"],
    body: stored.body,
    attachments: [],
  };
}

function serveMailbox(initial: Partial<Mailbox> = {}) {
  mailbox = {
    inbox: [{ ...samirMessage, body: undefined, attachments: undefined }],
    drafts: new Map([[DRAFT_ID, { body: gmailDraft(WRITING) }]]),
    ...initial,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "https://motion.example.test");
      const method = init?.method ?? "GET";
      const form = init?.body instanceof FormData ? init.body : undefined;
      requests.push({ method, path: url.pathname, search: url.search, form });

      if (url.pathname === "/api/email") return json({ messages: mailbox.inbox });
      if (url.pathname === "/api/email/thread/thread-1") {
        const listed = mailbox.staleThreadDrafts ?? mailbox.drafts;
        return json([
          {
            ...samirMessage,
            ...(mailbox.samirCc ? { cc: mailbox.samirCc } : {}),
            ...(mailbox.samirBody ? { body: mailbox.samirBody } : {}),
          },
          ...(mailbox.myFollowUp
            ? [
                {
                  ...samirMessage,
                  id: "msg-follow-up",
                  from: "Arturo Natella <arturo@example.test>",
                  to: SAMIR,
                  snippet: "Just checking in.",
                  date: "Tue, 6 Oct 2026 09:00:00 -0400",
                  labels: ["SENT"],
                  body: "<p>Just checking in.</p>",
                  messageId: "<follow-up-1@example.test>",
                },
              ]
            : []),
          ...(mailbox.anaReplied ? [anaMessage] : []),
          ...[...listed].map(([id, stored]) => threadDraft(id, stored)),
        ]);
      }
      if (url.pathname === "/api/email/thread/thread-lone") return json([LONE_DRAFT]);
      if (url.pathname === "/api/email/drafts/r-lone") {
        return json({
          draftId: "r-lone",
          messageId: LONE_DRAFT.id,
          to: ANA,
          cc: "",
          bcc: "",
          subject: LONE_DRAFT.subject,
          body: LONE_DRAFT.body,
          threadId: "thread-lone",
          mode: "new",
          attachments: [],
        });
      }
      if (url.pathname === "/api/email/actions") {
        mailbox.inbox = [];
        return json({ ok: true });
      }
      const schedule = url.pathname.match(/^\/api\/email\/drafts\/([^/]+)\/schedule$/);
      if (schedule) {
        if (mailbox.scheduleFails) return json({ error: "Gmail is down" }, 500);
        const draftId = decodeURIComponent(schedule[1]);
        const stored = mailbox.drafts.get(draftId);
        mailbox.drafts.delete(draftId);
        // Outbox holds the draft's reply for its minute, as the server queues it.
        const now = Date.now();
        const queued = {
          id: "outbox-1",
          to: SAMIR,
          cc: stored?.cc ?? null,
          subject: "Re: Follow Up",
          htmlBody: stored?.body ?? "",
          attachments: [],
          status: "queued",
          threadId: "thread-1",
          sendAt: new Date(now + 60_000).toISOString(),
          attempts: 0,
          lastError: null,
          nextRetryAt: null,
          sentAt: null,
          createdAt: new Date(now).toISOString(),
          updatedAt: new Date(now).toISOString(),
        };
        mailbox.outbox = [...(mailbox.outbox ?? []), queued];
        return json(queued, 201);
      }
      const draft = url.pathname.match(/^\/api\/email\/drafts\/([^/]+)$/);
      if (draft) {
        const id = decodeURIComponent(draft[1]);
        const stored = mailbox.drafts.get(id);
        if (method === "DELETE") {
          mailbox.drafts.delete(id);
          return json({ ok: true });
        }
        if (method === "PATCH") {
          if (mailbox.draftSavesFail) return json({ error: "Gmail is down" }, 500);
          if (notAnAddress(form)) return json({ error: "Invalid To header" }, 400);
          if (!stored) return json({ error: "This draft is no longer in Gmail." }, 404);
          const next = { ...stored, body: String(form?.get("htmlBody")) };
          mailbox.drafts.set(id, next);
          return json(editableDraft(id, next));
        }
        if (mailbox.draftReadGate) await mailbox.draftReadGate;
        return stored ? json(editableDraft(id, stored)) : json({ error: "Not found" }, 500);
      }
      if (url.pathname === "/api/email/drafts" && method === "POST") {
        if (mailbox.draftSavesFail) return json({ error: "Gmail is down" }, 500);
        if (notAnAddress(form)) return json({ error: "Invalid To header" }, 400);
        createdDrafts += 1;
        const id = `r-new-${createdDrafts}`;
        const stored = { body: String(form?.get("htmlBody")) };
        mailbox.drafts.set(id, stored);
        return json(editableDraft(id, stored), 201);
      }
      if (url.pathname === "/api/email/outbox") {
        if (method !== "POST" || !form) return json(mailbox.outbox ?? []);
        const now = Date.now();
        const queued = {
          id: `outbox-${(mailbox.outbox?.length ?? 0) + 1}`,
          to: String(form.get("to")),
          cc: form.get("cc") ? String(form.get("cc")) : null,
          subject: String(form.get("subject")),
          htmlBody: String(form.get("htmlBody")),
          attachments: [],
          status: "queued",
          threadId: form.get("threadId") ? String(form.get("threadId")) : null,
          sendAt: new Date(now + 60_000).toISOString(),
          attempts: 0,
          lastError: null,
          nextRetryAt: null,
          sentAt: null,
          createdAt: new Date(now).toISOString(),
          updatedAt: new Date(now).toISOString(),
        };
        mailbox.outbox = [...(mailbox.outbox ?? []), queued];
        return json(queued, 201);
      }
      if (url.pathname === "/api/email/outbox/process") return json({ processed: 0 });
      if (url.pathname === "/api/email/labels") return json([{ id: "Label_clients", name: "Clients", type: "user" }]);
      if (url.pathname === "/api/email/unread-counts") return json({ counts: {} });
      if (url.pathname === "/api/integrations/hubspot") return json({ configured: false });
      throw new Error(`Unexpected request: ${method} ${input}`);
    })
  );
}

/** Like Gmail: a recipient line holding something that isn't an address fails the save. */
function notAnAddress(form: FormData | undefined): boolean {
  return ["to", "cc", "bcc"].some((field) =>
    splitAddressHeader(String(form?.get(field) ?? "")).some((part) => !extractEmail(part).includes("@"))
  );
}

const draftWrites = () =>
  requests.filter(
    (request) =>
      request.path.startsWith("/api/email/drafts") &&
      !request.path.endsWith("/schedule") &&
      (request.method === "POST" || request.method === "PATCH")
  );
const sent = () =>
  requests.filter(
    (request) =>
      request.method === "POST" &&
      (request.path === "/api/email/outbox" || request.path.endsWith("/schedule"))
  );

function replyEditor(): HTMLElement {
  const editor = document.querySelector<HTMLElement>(
    '.read-reply-card [contenteditable="true"]'
  );
  if (!editor) throw new Error("The reply card's editor is not on screen");
  return editor;
}

/** Resolves once the draft's writing is back in the reply card. */
async function resumedDraft(): Promise<HTMLElement> {
  render(<EmailInbox />);
  await waitFor(() => expect(replyEditor().textContent).toContain("We now need to"));
  return replyEditor();
}

function editReply(html: string) {
  const editor = replyEditor();
  editor.innerHTML = html;
  fireEvent.input(editor);
  fireEvent.blur(editor);
}

/** The inbox's own background refresh, which re-reads the open thread. */
async function refreshInBackground() {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
}

async function openStarred() {
  fireEvent.click(screen.getByRole("button", { name: /^More folders and mail options:/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Starred" }));
  await waitFor(() =>
    expect(
      requests.some((request) => request.path === "/api/email" && request.search.includes("starred"))
    ).toBe(true)
  );
}

/** Files the open conversation in a folder, which takes it, and its card, out of the inbox. */
async function chooseFolderForOpenConversation() {
  fireEvent.click(screen.getByRole("button", { name: "Move to folder" }));
  const dialog = await screen.findByRole("dialog", { name: "Move Email" });
  fireEvent.click(within(dialog).getByRole("button", { name: /Clients Gmail label/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Move to Clients" }));
}

async function moveOpenConversation() {
  await chooseFolderForOpenConversation();
  await waitFor(() => expect(document.querySelector(".read-reply-card")).toBeNull());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

// jsdom has no element scrolling; opening the first row uses it in the browser.
const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
afterAll(() => {
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

beforeEach(() => {
  requests.length = 0;
  createdDrafts = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("an unsent Gmail draft in an open conversation", () => {
  it("comes back into the reply card, answering the other person", async () => {
    serveMailbox();

    const editor = await resumedDraft();

    expect(document.querySelector(".read-reply-label")?.textContent).toContain("Reply to Samir");
    // Only the user's writing: the quote rides along out of sight.
    expect(editor.textContent).not.toContain("wrote:");
    // It lives in the card now, not as a second, read-only copy above it.
    expect(screen.queryByText("Draft · Not sent")).toBeNull();
  });

  it("saves edits back into the same Gmail draft, quote untouched", async () => {
    serveMailbox();
    await resumedDraft();

    editReply("<p>I'm so glad. We now need to book the shoot.</p>");
    fireEvent.click(screen.getByRole("button", { name: "Save this reply as a draft" }));

    await waitFor(() => expect(draftWrites()).toHaveLength(1));
    const [save] = draftWrites();
    expect(save.method).toBe("PATCH");
    expect(save.path).toBe(`/api/email/drafts/${DRAFT_ID}`);
    expect(save.form?.get("to")).toBe(SAMIR);
    expect(save.form?.get("inReplyTo")).toBe("<samir-1@example.test>");
    const html = String(save.form?.get("htmlBody"));
    expect(html).toContain("book the shoot");
    // Gmail's own quote goes back exactly as it was, once.
    expect(html).toContain('<blockquote class="gmail_quote">');
    expect(html.match(/wrote:/g)).toHaveLength(1);
    // Saving keeps the reply in front of the user, as Gmail does.
    expect(replyEditor().textContent).toContain("book the shoot");
  });

  /* The server queues the reply and deletes the draft together, or neither:
     a reply can never be sent while its draft lingers to be sent again. */
  it("sends from the draft itself, which the server then removes", async () => {
    serveMailbox();
    await resumedDraft();

    editReply("<p>I'm so glad. We now need to book the shoot.</p>");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(mailbox.drafts.has(DRAFT_ID)).toBe(false));
    expect(draftWrites().map((request) => request.method)).toEqual(["PATCH"]);
    expect(sent().map((request) => request.path)).toEqual([`/api/email/drafts/${DRAFT_ID}/schedule`]);
    await waitFor(() => expect(replyEditor().textContent).toBe(""));
    // The reply waits in the conversation for its minute, no longer a draft.
    const waiting = document.querySelector(".thread-stack-message.is-pending");
    expect(waiting?.textContent).toContain("book the shoot");
    expect(waiting?.textContent).toContain("to Samir Farah");
    expect(document.querySelector(".thread-stack-message.is-draft")).toBeNull();
  });

  it("keeps the reply and its draft when sending fails", async () => {
    serveMailbox({ scheduleFails: true });
    await resumedDraft();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(screen.getByText("Gmail is down")).toBeTruthy());
    expect(replyEditor().textContent).toContain("We now need to");
    expect(mailbox.drafts.has(DRAFT_ID)).toBe(true);
  });

  it("stays gone once sent, even when a stale thread still lists it", async () => {
    serveMailbox();
    await resumedDraft();
    const stale = new Map(mailbox.drafts);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mailbox.drafts.has(DRAFT_ID)).toBe(false));
    mailbox.staleThreadDrafts = stale;
    await refreshInBackground();

    expect(replyEditor().textContent).toBe("");
    expect(screen.queryByText("Draft · Not sent")).toBeNull();
    expect(sent()).toHaveLength(1);
  });

  it("discarding the reply deletes its Gmail draft", async () => {
    serveMailbox();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await resumedDraft();

    fireEvent.click(screen.getByRole("button", { name: "Discard this reply" }));

    await waitFor(() => expect(mailbox.drafts.has(DRAFT_ID)).toBe(false));
    expect(confirm).toHaveBeenCalled();
    await waitFor(() => expect(replyEditor().textContent).not.toContain("We now need to"));
  });

  /* Opening a conversation to read it must not rewrite the draft (which would
     also bump it to the top of Drafts) or file a second copy of it. */
  it("is left alone when the reader moves on without changing it", async () => {
    serveMailbox();
    await resumedDraft();

    await openStarred();

    expect(draftWrites()).toHaveLength(0);
  });

  it("opens a draft the reply card cannot hold in the full composer", async () => {
    serveMailbox({ drafts: new Map([[DRAFT_ID, { body: gmailDraft(WRITING), cc: ANA }]]) });
    render(<EmailInbox />);

    const edit = await screen.findByRole("button", { name: "Edit draft" });
    // The card has no Cc field, so it never took this draft.
    expect(replyEditor().textContent).not.toContain("We now need to");

    fireEvent.click(edit);

    await waitFor(() =>
      expect(document.querySelector(".composer")?.textContent).toContain("We now need to")
    );
    expect(screen.getByDisplayValue(ANA)).toBeTruthy();
  });

  /* Answers typed inside Gmail's quote cannot be shown by the card; taking the
     draft would hide them, and Send would mail the rest without them. */
  it("leaves a draft answered inline to the full composer, whole", async () => {
    const inline = gmailDraft(
      "Answers inline below.",
      `<div dir="ltr">${SAMIR_TEXT}</div><div>Yes, Tuesday works.</div>`
    );
    serveMailbox({ drafts: new Map([[DRAFT_ID, { body: inline }]]) });
    render(<EmailInbox />);

    await screen.findByRole("button", { name: "Edit draft" });
    await refreshInBackground();

    expect(replyEditor().textContent).toBe("");
    expect(screen.getByText("Draft · Not sent")).toBeTruthy();
    expect(draftWrites()).toHaveLength(0);
    expect(mailbox.drafts.get(DRAFT_ID)?.body).toBe(inline);
  });

  it("can be left after its conversation is moved to a folder", async () => {
    serveMailbox();
    await resumedDraft();

    await moveOpenConversation();

    await openStarred();
    expect(draftWrites()).toHaveLength(0);
  });

  it("can be left after Save draft and moving its conversation to a folder", async () => {
    serveMailbox({ drafts: new Map() });
    render(<EmailInbox />);
    await waitFor(() => expect(replyEditor()).toBeTruthy());
    editReply("<p>Typed by hand.</p>");
    fireEvent.click(screen.getByRole("button", { name: "Save this reply as a draft" }));
    await waitFor(() => expect(screen.getByText("Draft saved to Gmail.")).toBeTruthy());

    await moveOpenConversation();

    await openStarred();
    expect(draftWrites()).toHaveLength(1);
  });

  /* A reply that lands while the draft is still loading moves the card to
     answer its sender. The draft, addressed to Samir, must not follow. */
  it("is not put into a card that has moved on to someone else", async () => {
    let release!: () => void;
    serveMailbox({ draftReadGate: new Promise<void>((resolve) => (release = resolve)) });
    render(<EmailInbox />);
    await waitFor(() =>
      expect(requests.some((request) => request.path === `/api/email/drafts/${DRAFT_ID}`)).toBe(true)
    );

    mailbox.anaReplied = true;
    await refreshInBackground();
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    expect(document.querySelector(".read-reply-label")?.textContent).toContain("Reply to Ana");
    expect(replyEditor().textContent).toBe("");
    expect(screen.getByRole("button", { name: "Edit draft" })).toBeTruthy();
  });

  it("edits recipients in the same saved draft without losing its writing", async () => {
    serveMailbox();
    await resumedDraft();
    fireEvent.click(screen.getByRole("button", { name: "Edit recipients" }));
    const to = screen.getByLabelText("To") as HTMLInputElement;
    fireEvent.change(to, { target: { value: `${to.value}, new@example.test` } });
    await waitFor(() => expect(draftWrites().length).toBeGreaterThan(0), { timeout: 4000 });
    expect(draftWrites().every((request) => request.path === `/api/email/drafts/${DRAFT_ID}`)).toBe(true);
    expect(document.querySelector(".composer [contenteditable]")?.textContent).toContain(WRITING);
    expect(screen.queryByRole("button", { name: "Edit draft" })).toBeNull();
  });

  it("saves while a name is still being typed, leaving the half-typed name out", async () => {
    serveMailbox();
    await resumedDraft();
    fireEvent.click(screen.getByRole("button", { name: "Edit recipients" }));
    const to = screen.getByLabelText("To") as HTMLInputElement;
    const before = to.value;
    fireEvent.change(to, { target: { value: `${before}, brian` } });
    await waitFor(() => expect(draftWrites().length).toBeGreaterThan(0), { timeout: 4000 });
    expect(draftWrites().at(-1)?.form?.get("to")).toBe(before);
    expect(screen.queryByText("Invalid To header")).toBeNull();
    expect(to.value).toBe(`${before}, brian`);
  });

  it("won't send while a recipient is half-typed, and says why", async () => {
    serveMailbox();
    await resumedDraft();
    fireEvent.click(screen.getByRole("button", { name: "Edit recipients" }));
    const to = screen.getByLabelText("To") as HTMLInputElement;
    fireEvent.change(to, { target: { value: `${to.value}, brian` } });
    // The quiet save leaves "brian" out of Gmail's copy; Send must not go out without him.
    await waitFor(() => expect(draftWrites().length).toBeGreaterThan(0), { timeout: 4000 });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/"brian" isn't a complete email address/)).toBeTruthy();
    expect(sent()).toHaveLength(0);
    expect(mailbox.drafts.has(DRAFT_ID)).toBe(true);
  });

  it("won't send to a half-typed name alone", async () => {
    serveMailbox();
    await resumedDraft();
    fireEvent.click(screen.getByRole("button", { name: "Edit recipients" }));
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "brian" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/"brian" isn't a complete email address/)).toBeTruthy();
    expect(sent()).toHaveLength(0);
  });

  it("won't save a draft without a half-typed recipient and call it saved", async () => {
    serveMailbox();
    await resumedDraft();
    fireEvent.click(screen.getByRole("button", { name: "Edit recipients" }));
    const to = screen.getByLabelText("To") as HTMLInputElement;
    fireEvent.change(to, { target: { value: `${to.value}, brian` } });
    fireEvent.click(screen.getByRole("button", { name: /Save draft/ }));
    expect(await screen.findByText(/"brian" isn't a complete email address/)).toBeTruthy();
    expect(screen.queryByText("Draft saved to Gmail.")).toBeNull();
  });

  it("goes on into the full composer for Reply all, as the same draft", async () => {
    serveMailbox({ samirCc: ANA });
    await resumedDraft();

    fireEvent.click(screen.getAllByRole("button", { name: /Reply all/ })[0]);

    await waitFor(() => expect(draftWrites().length).toBeGreaterThan(0), { timeout: 4000 });
    expect(draftWrites().every((request) => request.path === `/api/email/drafts/${DRAFT_ID}`)).toBe(true);
    // Shown once, in the composer, not again in the thread above it.
    expect(screen.queryByRole("button", { name: "Edit draft" })).toBeNull();
  });


  /* The second review's finding: the draft check read other senders' mail in
     the live page, where its markup runs on assignment. */
  it("never puts a sender's markup into the live page while resuming", async () => {
    const hostile = `<p>${SAMIR_TEXT}</p><img src="https://tracker.example/p.png" onerror="window.__pwned = 1">`;
    serveMailbox({ samirBody: hostile, drafts: new Map([[DRAFT_ID, { body: gmailDraft(WRITING, hostile) }]]) });
    const live: string[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")!;
    vi.spyOn(Element.prototype, "innerHTML", "set").mockImplementation(function (this: Element, value: string) {
      if (this.ownerDocument === document) live.push(value);
      descriptor.set!.call(this, value);
    });

    await resumedDraft();

    expect(live.filter((value) => value.includes("window.__pwned"))).toEqual([]);
  });

  it("does not take focus from the reader when a draft comes back", async () => {
    serveMailbox();

    const editor = await resumedDraft();

    expect(document.activeElement).not.toBe(editor);
  });

  /* Cleared, it is still the draft to Samir: a reply from someone else must
     not relabel the card while Send would still answer Samir. */
  it("keeps answering the draft's recipient after its text is cleared", async () => {
    serveMailbox();
    await resumedDraft();

    editReply("");
    mailbox.anaReplied = true;
    await refreshInBackground();

    expect(document.querySelector(".read-reply-label")?.textContent).toContain("Reply to Samir");
    // Still open, and its Gmail draft can still be discarded.
    expect(screen.getByRole("button", { name: "Discard this reply" }).hasAttribute("disabled")).toBe(false);
  });

  /* Moving it to a folder takes the conversation — and the card — off screen;
     a reply that could not be saved first must keep it there, error and all. */
  it("keeps its conversation open when the reply cannot be saved before moving it to a folder", async () => {
    serveMailbox();
    await resumedDraft();
    editReply("<p>I'm so glad. We now need to book the shoot.</p>");
    mailbox.draftSavesFail = true;

    await chooseFolderForOpenConversation();

    await waitFor(() => expect(screen.getAllByText("Gmail is down").length).toBeGreaterThan(0));
    expect(requests.some((request) => request.path === "/api/email/actions")).toBe(false);
    expect(replyEditor().textContent).toContain("book the shoot");
  });

  it("does not pull an older draft into the card once one is sent", async () => {
    serveMailbox({
      drafts: new Map([
        ["r-older", { body: gmailDraft("An older thought.") }],
        [DRAFT_ID, { body: gmailDraft(WRITING) }],
      ]),
    });
    await resumedDraft();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mailbox.drafts.has(DRAFT_ID)).toBe(false));
    await refreshInBackground();

    expect(replyEditor().textContent).toBe("");
    expect(screen.getByRole("button", { name: "Edit draft" })).toBeTruthy();
  });

  /* The inline composer has no Bcc field: a draft with one opens where
     every recipient can be seen. */
  it("opens a draft with hidden recipients where they can be seen", async () => {
    serveMailbox({ drafts: new Map([[DRAFT_ID, { body: gmailDraft(WRITING), bcc: ANA }]]) });
    render(<EmailInbox />);

    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));

    await waitFor(() => expect(screen.getByDisplayValue(ANA)).toBeTruthy());
  });

  /* A new email saved as a draft is a conversation of one; opened from
     anywhere but Drafts it was just as read-only. */
  it("can edit a draft that is a conversation of its own", async () => {
    serveMailbox({ inbox: [{ ...LONE_DRAFT, draftId: undefined, body: undefined, attachments: undefined }], drafts: new Map() });
    render(<EmailInbox />);

    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));

    await waitFor(() => expect(screen.getByDisplayValue(ANA)).toBeTruthy());
    expect(document.body.textContent).toContain("golden hour");
  });

  /* Send queues the Gmail draft as it was last saved, so a blind copy added
     just before Send has to be saved into it first, like any other edit. */
  it("sends a Bcc added just before Send", async () => {
    serveMailbox({ inbox: [{ ...LONE_DRAFT, draftId: undefined, body: undefined, attachments: undefined }], drafts: new Map() });
    render(<EmailInbox />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cc / Bcc" }));

    fireEvent.change(screen.getByLabelText("Bcc"), { target: { value: SAMIR } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(draftWrites().map((request) => request.form?.get("bcc"))).toEqual([SAMIR]);
  });

  /* With the user's own follow-up newest, the card answers the people it
     went to (buildReplyRecipients) — Samir — so his draft still resumes. */
  it("resumes after the user's own follow-up, still answering Samir", async () => {
    serveMailbox({ myFollowUp: true });

    await resumedDraft();

    expect(document.querySelector(".read-reply-label")?.textContent).toContain("Reply to Samir");
  });

  /* Sent or deleted in another Gmail window while open here. */
  it("is saved as a new draft when Gmail no longer has it", async () => {
    serveMailbox();
    await resumedDraft();
    mailbox.drafts.delete(DRAFT_ID);

    editReply("<p>I'm so glad. We now need to book the shoot.</p>");
    fireEvent.click(screen.getByRole("button", { name: "Save this reply as a draft" }));

    await waitFor(() => expect(screen.getByText("Draft saved to Gmail.")).toBeTruthy());
    expect(draftWrites().map((request) => request.method)).toEqual(["PATCH", "POST"]);
    expect(mailbox.drafts.get("r-new-1")?.body).toContain("book the shoot");
  });

  it("is not sent a second time when it was already sent from Gmail", async () => {
    serveMailbox();
    await resumedDraft();
    mailbox.drafts.delete(DRAFT_ID);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(screen.getByText(/may already have been sent/)).toBeTruthy());
    expect(sent()).toHaveLength(0);
    expect(replyEditor().textContent).toContain("We now need to");
  });
});
