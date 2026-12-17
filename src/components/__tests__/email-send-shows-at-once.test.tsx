/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "arturo@example.test" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

/* The conversation from the report: the user asked Marianne about next week,
   she answered that Monday is busy, and the user replies. */
const ME = "Arturo Natella <arturo@example.test>";
const MARIANNE = "Marianne Linden-Allen <marianne@example.test>";
const REPLY = "Tuesday afternoon works.";

const asked = {
  id: "msg-asked",
  threadId: "thread-1",
  from: ME,
  to: MARIANNE,
  subject: "Following Up",
  snippet: "Are you free early next week?",
  date: "Wed, 14 Oct 2026 10:00:00 -0400",
  isRead: true,
  labels: ["SENT"],
  body: "<p>Are you free early next week?</p>",
  attachments: [],
  messageId: "<asked@example.test>",
};
const answered = {
  ...asked,
  id: "msg-answered",
  from: MARIANNE,
  to: ME,
  subject: "Re: Following Up",
  snippet: "Monday is a bit busy for me.",
  date: "Thu, 15 Oct 2026 07:04:00 -0400",
  labels: ["INBOX"],
  body: "<p>Monday is a bit busy for me.</p>",
  messageId: "<answered@example.test>",
};

/** A row as `GET /api/email/outbox` returns it. */
interface OutboxRow {
  id: string;
  to: string;
  cc: string | null;
  subject: string;
  htmlBody: string;
  attachments: Array<{ filename: string; mimeType: string; size: number }>;
  status: "queued" | "sending" | "sent" | "cancelled" | "failed";
  threadId: string | null;
  sendAt: string;
  attempts: number;
  lastError: string | null;
  nextRetryAt: string | null;
  sentAt: string | null;
  gmailMessageId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Motion's server and Gmail behind it, as far as sending is concerned. */
const server = {
  thread: [] as Array<Record<string, unknown>>,
  outbox: [] as OutboxRow[],
  sendDelayMs: 60_000,
  /** Gmail's mailbox changed since the screen last listed it. */
  historyChanged: false,
  /** While set, the conversation can't be read until it resolves. */
  threadGate: null as Promise<void> | null,
  /** While set, a due check that has claimed its emails waits before sending. */
  processGate: null as Promise<void> | null,
  /** While set, Send now and Cancel wait before answering. */
  patchGate: null as Promise<void> | null,
  /** Gmail drafts saved, by their form. */
  drafts: [] as FormData[],
  /** Emails Outbox has cancelled; asked again, it answers the same. */
  cancelled: new Set<string>(),
  /** Send now / Cancel calls that never reach Outbox (the network is down). */
  unreachablePatches: 0,
  /** Send now / Cancel calls Outbox carries out, whose answer is then lost. */
  lostPatchAnswers: 0,
  /** Outbox listings that fail. */
  failedListings: 0,
  /** How long the inbox list takes to answer. */
  listDelayMs: 0,
};
const networkDown = () => Promise.reject(new TypeError("Failed to fetch"));
let queuedCount = 0;

function outboxRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
  queuedCount += 1;
  const now = Date.now();
  return {
    id: `outbox-${queuedCount}`,
    to: MARIANNE,
    cc: null,
    subject: "Re: Following Up",
    htmlBody: `<p>${REPLY}</p>`,
    attachments: [],
    status: "queued",
    threadId: "thread-1",
    sendAt: new Date(now + server.sendDelayMs).toISOString(),
    attempts: 0,
    lastError: null,
    nextRetryAt: null,
    sentAt: null,
    gmailMessageId: null,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    ...overrides,
  };
}

function queueRow(form: FormData): OutboxRow {
  return outboxRow({
    to: String(form.get("to")),
    subject: String(form.get("subject")),
    htmlBody: String(form.get("htmlBody")),
    threadId: String(form.get("threadId")),
    attachments: form
      .getAll("attachments")
      .filter((file): file is File => file instanceof File)
      .map((file) => ({ filename: file.name, mimeType: file.type, size: file.size })),
  });
}

/** Gmail accepts the email: it leaves Outbox and joins the conversation. */
function deliver(row: OutboxRow): OutboxRow {
  const gmailMessageId = `gmail-${row.id}`;
  server.outbox = server.outbox.filter((item) => item.id !== row.id);
  server.thread.push({
    ...answered,
    id: gmailMessageId,
    from: ME,
    to: row.to,
    subject: row.subject,
    snippet: REPLY,
    date: new Date().toUTCString(),
    labels: ["SENT"],
    body: row.htmlBody,
    messageId: `<${row.id}@example.test>`,
  });
  server.historyChanged = true;
  return { ...row, status: "sent", sentAt: new Date().toISOString(), gmailMessageId };
}

interface RecordedRequest {
  method: string;
  path: string;
  search: string;
}
const requests: RecordedRequest[] = [];
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function serve(options: { sendDelayMs?: number; outbox?: OutboxRow[] } = {}) {
  server.thread = [asked, answered];
  server.outbox = options.outbox ?? [];
  server.sendDelayMs = options.sendDelayMs ?? 60_000;
  server.historyChanged = false;
  server.threadGate = null;
  server.processGate = null;
  server.patchGate = null;
  server.drafts = [];
  server.cancelled = new Set();
  server.unreachablePatches = 0;
  server.lostPatchAnswers = 0;
  server.failedListings = 0;
  server.listDelayMs = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "https://motion.example.test");
      const method = init?.method ?? "GET";
      requests.push({ method, path: url.pathname, search: url.search });

      if (url.pathname === "/api/email") {
        if (server.listDelayMs) await new Promise((resolve) => setTimeout(resolve, server.listDelayMs));
        return json({
          messages: [{ ...answered, body: undefined, attachments: undefined }],
          historyId: "100",
        });
      }
      if (url.pathname === "/api/email/thread/thread-1") {
        if (server.threadGate) await server.threadGate;
        return json(server.thread);
      }
      if (url.pathname === "/api/email/outbox") {
        if (method !== "POST") {
          if (server.failedListings > 0) {
            server.failedListings -= 1;
            return networkDown();
          }
          return json(server.outbox);
        }
        const row = queueRow(init?.body as FormData);
        server.outbox.push(row);
        return json(row, 201);
      }
      if (url.pathname === "/api/email/outbox/process") {
        // Claimed first, as the server does, then handed to Gmail.
        const due = server.outbox.filter(
          (row) => row.status === "queued" && Date.parse(row.sendAt) <= Date.now()
        );
        due.forEach((row) => (row.status = "sending"));
        if (server.processGate) await server.processGate;
        return json({ processed: due.length, items: due.map(deliver) });
      }
      const outboxAction = url.pathname.match(/^\/api\/email\/outbox\/([^/]+)$/);
      if (outboxAction && method === "PATCH") {
        const { action } = JSON.parse(String(init?.body ?? "{}")) as { action: string };
        if (server.patchGate) await server.patchGate;
        if (server.unreachablePatches > 0) {
          server.unreachablePatches -= 1;
          return networkDown();
        }
        const answer = (response: Response) => {
          if (server.lostPatchAnswers === 0) return response;
          server.lostPatchAnswers -= 1;
          return networkDown();
        };
        const id = outboxAction[1];
        if (action === "cancel" && server.cancelled.has(id)) {
          return answer(json({ id, status: "cancelled" }));
        }
        const row = server.outbox.find((item) => item.id === id);
        // Only a queued or failed email can still be stopped or sent now.
        if (!row || row.status === "sending") {
          return answer(json({ error: "Email can no longer be cancelled", status: "sent" }, 409));
        }
        if (action === "send_now") return answer(json(deliver(row)));
        server.outbox = server.outbox.filter((item) => item.id !== row.id);
        server.cancelled.add(id);
        return answer(json({ ...row, status: "cancelled" }));
      }
      if (url.pathname === "/api/email/drafts" && method === "POST") {
        server.drafts.push(init?.body as FormData);
        return json({ draftId: `r-saved-${server.drafts.length}`, attachments: [] }, 201);
      }
      if (url.pathname === "/api/email/changes") return json({ changed: server.historyChanged });
      if (url.pathname === "/api/email/contacts") return json([]);
      if (url.pathname === "/api/email/labels") return json([]);
      if (url.pathname === "/api/email/unread-counts") return json({ counts: {} });
      if (url.pathname === "/api/integrations/hubspot") return json({ configured: false });
      throw new Error(`Unexpected request: ${method} ${input}`);
    })
  );
}

const posted = (path: string) =>
  requests.filter((request) => request.method === "POST" && request.path === path);
const threadReads = () =>
  requests.filter((request) => request.path === "/api/email/thread/thread-1");
const rows = () => Array.from(document.querySelectorAll<HTMLElement>(".thread-stack-message"));
const pendingReply = () =>
  document.querySelector<HTMLElement>(".thread-stack-message.is-pending");

function replyEditor(): HTMLElement {
  const editor = document.querySelector<HTMLElement>('.read-reply-card [contenteditable="true"]');
  if (!editor) throw new Error("The reply card's editor is not on screen");
  return editor;
}

async function openConversation() {
  render(<EmailInbox />);
  await waitFor(() => expect(rows()).toHaveLength(2));
}

async function sendReply() {
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  const editor = replyEditor();
  editor.innerHTML = `<p>${REPLY}</p>`;
  fireEvent.input(editor);
  fireEvent.blur(editor);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(posted("/api/email/outbox")).toHaveLength(1));
}

/** The reply as it waits in the conversation for its minute in Outbox. */
async function waitingReply(): Promise<HTMLElement> {
  return waitFor(() => {
    const pending = pendingReply();
    if (!pending) throw new Error("The reply is not in the conversation");
    return pending;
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
  queuedCount = 0;
  // A window in front of the user: focus runs the screen's mail check.
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a sent reply shows at once", () => {
  it("joins the conversation as soon as Outbox takes it, counting down", async () => {
    serve();
    await openConversation();

    await sendReply();

    const pending = await waitingReply();
    expect(pending.textContent).toContain(REPLY);
    expect(within(pending).getByText(/^Sending in \d+s$/)).toBeTruthy();
    // Newest last, after the messages already there.
    expect(rows()).toHaveLength(3);
    expect(rows()[2]).toBe(pending);
    // No frozen "sending in 60s" line is left under the reply box.
    expect(screen.queryByText(/scheduled/)).toBeNull();
  });

  it("becomes the sent email as soon as Send now sends it", async () => {
    serve();
    await openConversation();
    await sendReply();

    fireEvent.click(within(await waitingReply()).getByRole("button", { name: "Send now" }));

    await waitFor(() => expect(pendingReply()).toBeNull());
    expect(rows()).toHaveLength(3);
    expect(rows()[2].textContent).toContain(REPLY);
    expect(rows()[2].classList.contains("expanded")).toBe(true);
    // Read past every cache, or the email Gmail now has could be missing.
    expect(threadReads().at(-1)?.search).toContain("fresh=1");
  });

  it("shows a reply that the server's own worker sent", async () => {
    serve({ sendDelayMs: 400 });
    await openConversation();
    await sendReply();
    await waitingReply();

    // The scheduled worker gets to it first; this screen never sends it.
    deliver(server.outbox[0]);

    await waitFor(
      () => {
        expect(pendingReply()).toBeNull();
        expect(rows()).toHaveLength(3);
        expect(rows()[2].textContent).toContain(REPLY);
      },
      { timeout: 4000 }
    );
  });

  it("keeps the reply on screen until the conversation has the sent email", async () => {
    serve();
    await openConversation();
    await sendReply();
    const pending = await waitingReply();
    let release = () => {};
    server.threadGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const readsBefore = threadReads().length;

    fireEvent.click(within(pending).getByRole("button", { name: "Send now" }));

    await waitFor(() => expect(threadReads().length).toBeGreaterThan(readsBefore));
    expect(pendingReply()?.textContent).toContain(REPLY);
    server.threadGate = null;
    release();
    await waitFor(() => expect(pendingReply()).toBeNull());
    expect(rows()).toHaveLength(3);
  });

  it("Undo stops the send and puts the reply back in the box", async () => {
    serve();
    await openConversation();
    await sendReply();

    fireEvent.click(within(await waitingReply()).getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(pendingReply()).toBeNull());
    expect(server.outbox).toHaveLength(0);
    await waitFor(() => expect(replyEditor().textContent).toBe(REPLY));
    expect(rows()).toHaveLength(2);
  });

  // The toolbar's clock used to start from whenever it last ticked.
  it("counts down in the toolbar from the same minute as the reply", async () => {
    serve();
    await openConversation();
    await new Promise((resolve) => setTimeout(resolve, 1500));

    await sendReply();
    await waitingReply();

    const seconds = (text: string | null | undefined) => Number(text?.match(/Sending in (\d+)s/)?.[1]);
    const toolbar = await waitFor(() => {
      const chip = document.querySelector(".email-outbox-summary");
      if (!chip) throw new Error("No Outbox status in the toolbar");
      return chip;
    });
    expect(seconds(toolbar.textContent)).toBeLessThanOrEqual(60);
    expect(seconds(document.querySelector(".thread-stack-pending-status")?.textContent)).toBeLessThanOrEqual(60);
  });

  it("Retry sends a failed reply and shows the sent email", async () => {
    serve({
      outbox: [
        outboxRow({
          status: "failed",
          attempts: 8,
          lastError: "Gmail is down",
          sendAt: new Date(Date.now() - 3_600_000).toISOString(),
        }),
      ],
    });
    render(<EmailInbox />);
    const failed = await waitingReply();
    expect(failed.textContent).toContain("Send failed");

    fireEvent.click(within(failed).getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(pendingReply()).toBeNull();
      expect(rows()).toHaveLength(3);
      expect(rows()[2].textContent).toContain(REPLY);
    });
  });

  /* The thread can be re-read after Gmail has the email but before this screen
     hears it left Outbox. The reply must then show once, and not linger. */
  it("shows a reply once when the conversation has it before Outbox says so", async () => {
    serve({ sendDelayMs: 2_500 });
    await openConversation();
    await sendReply();
    await waitingReply();

    // The scheduled worker sends it; a mail check re-reads the thread first.
    deliver(server.outbox[0]);
    window.dispatchEvent(new Event("focus"));

    await waitFor(
      () => {
        expect(pendingReply()).toBeNull();
        expect(rows()).toHaveLength(3);
        expect(rows()[2].textContent).toContain(REPLY);
      },
      { timeout: 2000 }
    );
    // Still once after this screen's own check comes round at the send time.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(pendingReply()).toBeNull();
    expect(rows()).toHaveLength(3);
  }, 10_000);

  it("shows the sent reply when Undo comes too late", async () => {
    serve({ sendDelayMs: 1_000 });
    await openConversation();
    await sendReply();
    const pending = await waitingReply();
    let releaseProcess = () => {};
    server.processGate = new Promise<void>((resolve) => (releaseProcess = resolve));
    let releasePatch = () => {};
    server.patchGate = new Promise<void>((resolve) => (releasePatch = resolve));

    // Undo in the last moment; the due check claims the email meanwhile.
    fireEvent.click(within(pending).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(requests.some((request) => request.method === "PATCH")).toBe(true));
    await waitFor(() => expect(posted("/api/email/outbox/process").length).toBeGreaterThan(0), {
      timeout: 3000,
    });
    // Gmail finishes first; then Outbox answers the Undo: too late.
    server.processGate = null;
    releaseProcess();
    await new Promise((resolve) => setTimeout(resolve, 100));
    server.patchGate = null;
    releasePatch();

    await waitFor(
      () => {
        expect(pendingReply()).toBeNull();
        expect(rows()).toHaveLength(3);
        expect(rows()[2].textContent).toContain(REPLY);
      },
      { timeout: 2500 }
    );
    // Nothing went back in the box: it was sent.
    expect(replyEditor().textContent).toBe("");
  }, 10_000);

  it("keeps a reply Undo can't put back, as a draft in its conversation", async () => {
    serve();
    await openConversation();
    await sendReply();
    const pending = await waitingReply();
    // Something new is already being written in the box.
    const editor = replyEditor();
    editor.innerHTML = "<p>Also, here is the agenda.</p>";
    fireEvent.input(editor);
    fireEvent.blur(editor);

    fireEvent.click(within(pending).getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(server.drafts).toHaveLength(1));
    expect(String(server.drafts[0].get("htmlBody"))).toContain(REPLY);
    expect(server.drafts[0].get("threadId")).toBe("thread-1");
    expect(server.outbox).toHaveLength(0);
    // What was being written stays as it was.
    expect(replyEditor().textContent).toBe("Also, here is the agenda.");
    expect(await screen.findByText(/saved as a draft/)).toBeTruthy();
  });

  /* Another server instance can hold a copy of the thread cached from before
     the send for 15 s: reads in that time must not land on it. */
  it("keeps reading the conversation fresh for a while after the reply lands", async () => {
    serve();
    await openConversation();
    await sendReply();
    fireEvent.click(within(await waitingReply()).getByRole("button", { name: "Send now" }));
    await waitFor(() => expect(pendingReply()).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 300));
    const readsBefore = threadReads().length;

    // The next mail check re-reads the thread, seconds later.
    window.dispatchEvent(new Event("focus"));

    await waitFor(() => expect(threadReads().length).toBeGreaterThan(readsBefore));
    expect(threadReads().slice(readsBefore).every((read) => read.search.includes("fresh=1"))).toBe(true);
  });

  /* An Undo whose answer is lost is decided by asking Outbox again — never by
     guessing from whether the reply has turned up in its conversation. */
  it("asks Outbox again when an Undo's answer is lost, and believes it: sent", async () => {
    serve();
    await openConversation();
    await sendReply();
    const pending = await waitingReply();
    // The worker sends it just as Undo is pressed, and Undo's answer is lost.
    deliver(server.outbox[0]);
    server.lostPatchAnswers = 1;

    fireEvent.click(within(pending).getByRole("button", { name: "Undo" }));

    await waitFor(
      () => {
        expect(pendingReply()).toBeNull();
        expect(rows()).toHaveLength(3);
        expect(rows()[2].textContent).toContain(REPLY);
      },
      { timeout: 5000 }
    );
    expect(requests.filter((request) => request.method === "PATCH")).toHaveLength(2);
    // It went, so it isn't offered back as unsent.
    expect(replyEditor().textContent).toBe("");
    expect(server.drafts).toHaveLength(0);
  }, 10_000);

  it("asks Outbox again when an Undo's answer is lost, and believes it: cancelled", async () => {
    serve();
    await openConversation();
    await sendReply();
    const pending = await waitingReply();
    // The cancel goes through, but its answer is lost, and so is a listing.
    server.lostPatchAnswers = 1;
    server.failedListings = 1;

    fireEvent.click(within(pending).getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(replyEditor().textContent).toBe(REPLY), { timeout: 5000 });
    expect(pendingReply()).toBeNull();
    expect(rows()).toHaveLength(2);
    expect(server.drafts).toHaveLength(0);
  }, 10_000);

  it("keeps the reply as a draft, and says to check Sent, when Outbox can't be asked", async () => {
    serve();
    await openConversation();
    await sendReply();
    const pending = await waitingReply();
    server.unreachablePatches = 10;
    server.failedListings = 10;

    fireEvent.click(within(pending).getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(server.drafts).toHaveLength(1), { timeout: 8000 });
    expect(String(server.drafts[0].get("htmlBody"))).toContain(REPLY);
    // Not offered back as unsent: it may still go out.
    expect(replyEditor().textContent).toBe("");
    expect(await screen.findByText(/Check Sent/)).toBeTruthy();
  }, 12_000);

  // The fresh read after a send is shared, not repeated by the list's refresh.
  it("reads the conversation once for a Send now", async () => {
    serve();
    await openConversation();
    await sendReply();
    const pending = await waitingReply();
    server.listDelayMs = 300;
    const readsBefore = threadReads().length;

    fireEvent.click(within(pending).getByRole("button", { name: "Send now" }));

    await waitFor(() => expect(pendingReply()).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(threadReads().length - readsBefore).toBe(1);
  });

  it("shows the files going with a waiting reply", async () => {
    serve();
    await openConversation();
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    const attach = vi.spyOn(HTMLInputElement.prototype, "click");
    fireEvent.click(screen.getByRole("button", { name: "Attach files" }));
    const picker = attach.mock.instances.find(
      (input): input is HTMLInputElement => input instanceof HTMLInputElement && input.type === "file"
    );
    if (!picker) throw new Error("No attachment picker opened");
    fireEvent.change(picker, {
      target: { files: [new File(["agenda"], "agenda.txt", { type: "text/plain" })] },
    });
    const editor = replyEditor();
    editor.innerHTML = `<p>${REPLY}</p>`;
    fireEvent.input(editor);
    fireEvent.blur(editor);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const pending = await waitingReply();
    expect(within(pending).getByLabelText("1 attachment")).toBeTruthy();
  });

  it("takes away Send now and Undo once the minute is up", async () => {
    serve({ sendDelayMs: 1_000 });
    await openConversation();
    server.processGate = new Promise<void>(() => {}); // Gmail is still working on it.
    await sendReply();
    const pending = await waitingReply();
    expect(within(pending).getByRole("button", { name: "Undo" })).toBeTruthy();

    await waitFor(
      () => {
        expect(within(pending).queryByRole("button", { name: "Undo" })).toBeNull();
        expect(within(pending).queryByRole("button", { name: "Send now" })).toBeNull();
      },
      { timeout: 2500 }
    );
  });

  it("waits out the minute instead of asking Outbox every second", async () => {
    serve();
    await openConversation();
    await sendReply();
    await waitingReply();

    await new Promise((resolve) => setTimeout(resolve, 1500));

    expect(posted("/api/email/outbox/process")).toHaveLength(0);
  });
});
