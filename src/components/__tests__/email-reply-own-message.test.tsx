/** @vitest-environment jsdom */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailInbox } from "../email-inbox";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { email: "arturo@example.test" } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

/* The conversation from the report: Ana wrote, the user followed up, and
   nobody has answered yet — so the newest message in the thread is the user's
   own. Gmail answers the people that follow-up went to, not its sender. */
const ANA = "Ana Lopez <ana@example.test>";
const BEN = "Ben Ortiz <ben@example.test>";
const ARTURO = "Arturo Natella <arturo@example.test>";
const FOLLOW_UP_ID = "<follow-up-1@example.test>";

const anaMessage = {
  id: "msg-ana",
  threadId: "thread-1",
  from: ANA,
  to: ARTURO,
  subject: "Shoot dates",
  snippet: "Could we look at dates for the shoot?",
  date: "Mon, 5 Oct 2026 09:00:00 -0400",
  isRead: true,
  labels: ["INBOX"],
  body: "<p>Could we look at dates for the shoot?</p>",
  attachments: [],
  messageId: "<ana-1@example.test>",
};

function followUp(to: string) {
  return {
    ...anaMessage,
    id: "msg-follow-up",
    from: ARTURO,
    to,
    subject: "Re: Shoot dates",
    snippet: "Just checking in on this.",
    date: "Tue, 6 Oct 2026 09:00:00 -0400",
    labels: ["SENT"],
    body: "<p>Just checking in on this.</p>",
    messageId: FOLLOW_UP_ID,
  };
}

interface RecordedRequest {
  method: string;
  path: string;
  form?: FormData;
  body?: string;
}

const requests: RecordedRequest[] = [];
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** Outbox as the server keeps it: a reply waits there for its minute. */
let outbox: Array<Record<string, unknown>> = [];
function queue(form: FormData) {
  const now = Date.now();
  const item = {
    id: `outbox-${outbox.length + 1}`,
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
  outbox.push(item);
  return item;
}

/** A small Gmail: Ana's message in the inbox and, after it, `newest` —
 * by default the user's follow-up to her. */
function serveMailbox(newest: Record<string, unknown> = followUp(ANA), holds = false) {
  outbox = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "https://motion.example.test");
      const method = init?.method ?? "GET";
      const form = init?.body instanceof FormData ? init.body : undefined;
      const body = typeof init?.body === "string" ? init.body : undefined;
      requests.push({ method, path: url.pathname, form, body });

      // The follow-up lives in Sent, so the inbox row is still Ana's message.
      if (url.pathname === "/api/email") {
        return json({ messages: [{ ...anaMessage, body: undefined, attachments: undefined }] });
      }
      if (url.pathname === "/api/email/thread/thread-1") {
        return json([anaMessage, newest]);
      }
      if (url.pathname === "/api/email/drafts" && method === "POST") {
        return json({ draftId: "r-new-1", attachments: [] }, 201);
      }
      if (url.pathname === "/api/email/drafts/r-new-1") {
        return json({ draftId: "r-new-1", attachments: [] });
      }
      if (url.pathname === "/api/email/drafts/r-new-1/schedule") return json({ ok: true });
      if (url.pathname === "/api/email/contacts") return json([]);
      if (url.pathname === "/api/holds" && method === "POST") return json({ id: "hold-test" }, 201);
      if (url.pathname === "/api/holds/hold-test" && method === "PATCH") return json({ ok: true });
      if (url.pathname === "/api/email/outbox") {
        return method === "POST" && form ? json(queue(form), 201) : json(outbox);
      }
      if (url.pathname === "/api/draft" && method === "POST") {
        return new Response("Hi Ana,\n\nDo the dates work for you?");
      }
      if (url.pathname === "/api/holds/prepare" && method === "POST") {
        return holds ? json({
          slots: [1, 2, 3].map((day) => ({ start: `2027-03-0${day}T16:00:00Z`, end: `2027-03-0${day}T16:30:00Z` })),
          emailDraft: "Here are three times.", emailOffer: "Here are three times.",
          emailIntro: "Hi team, let's find a new time.",
          timeZone: "America/New_York", durationMinutes: 30, meetingMode: "zoom",
          bookingLink: "https://cal.example.test/intro",
        }) : json({ error: "No open times in this test." }, 409);
      }
      if (url.pathname === "/api/meeting-types") {
        return json([
          {
            id: "intro",
            name: "Intro call",
            durationMinutes: 30,
            meetingMode: "zoom",
            bookingLink: "https://cal.example.test/intro",
            keywords: [],
            isDefault: true,
            enabled: true,
          },
        ]);
      }
      if (url.pathname === "/api/email/labels") return json([]);
      if (url.pathname === "/api/email/unread-counts") return json({ counts: {} });
      if (url.pathname === "/api/integrations/hubspot") return json({ configured: false });
      throw new Error(`Unexpected request: ${method} ${input}`);
    })
  );
}

const posted = (path: string) =>
  requests.filter((request) => request.method === "POST" && request.path === path);

/** Resolves once the whole thread is on screen. Until then the card falls back
 * to the inbox row — Ana's message — and would name her by accident. */
async function openConversation() {
  render(<EmailInbox />);
  await waitFor(() =>
    expect(document.querySelectorAll(".thread-stack-message")).toHaveLength(2)
  );
}

function replyLabel(): string | null | undefined {
  return document.querySelector(".read-reply-label > span")?.textContent;
}

/** The sent reply, waiting in the conversation for its minute in Outbox. */
async function waitingReply(): Promise<HTMLElement> {
  return waitFor(() => {
    const reply = document.querySelector<HTMLElement>(".thread-stack-message.is-pending");
    if (!reply) throw new Error("The reply is not in the conversation");
    return reply;
  });
}

function openReplyCard() {
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
}

function writeReply(html: string) {
  openReplyCard();
  const editor = document.querySelector<HTMLElement>(
    '.read-reply-card [contenteditable="true"]'
  );
  if (!editor) throw new Error("The reply card's editor is not on screen");
  editor.innerHTML = html;
  fireEvent.input(editor);
  fireEvent.blur(editor);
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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the reply card when the user wrote last", () => {
  it("names the person the user wrote to", async () => {
    serveMailbox();

    await openConversation();

    expect(replyLabel()).toBe("Reply to Ana");
  });

  it("sends to that person, threaded on the user's own message", async () => {
    serveMailbox();
    await openConversation();

    writeReply("<p>Any news on the dates?</p>");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(posted("/api/email/outbox")).toHaveLength(1));
    const [send] = posted("/api/email/outbox");
    expect(send.form?.get("to")).toBe(ANA);
    expect(send.form?.get("mode")).toBe("reply");
    expect(send.form?.get("threadId")).toBe("thread-1");
    expect(send.form?.get("inReplyTo")).toBe(FOLLOW_UP_ID);
    expect(send.form?.get("references")).toBe(FOLLOW_UP_ID);
    const reply = await waitingReply();
    expect(reply.textContent).toContain("Any news on the dates?");
    expect(reply.textContent).toContain("to Ana Lopez");
  });

  it("saves the reply as a draft to that person", async () => {
    serveMailbox();
    await openConversation();

    writeReply("<p>Any news on the dates?</p>");
    fireEvent.click(screen.getByRole("button", { name: "Save this reply as a draft" }));

    await waitFor(() => expect(posted("/api/email/drafts")).toHaveLength(1));
    expect(posted("/api/email/drafts")[0].form?.get("to")).toBe(ANA);
  });

  // The holds are made for whoever the dialog names, so naming the user would
  // hold the user's own calendar time for a meeting with themselves.
  it("offers meeting times to that person", async () => {
    serveMailbox();
    await openConversation();

    openReplyCard();
    fireEvent.click(screen.getByRole("button", { name: "Add meeting times" }));
    fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));

    const person = document.querySelector(".meeting-recipient-summary");
    expect(person?.querySelector("strong")?.textContent).toBe("Ana Lopez");
    expect(person?.querySelector("small")?.textContent).toBe("ana@example.test");
  });

  // The AI greets, and loads the contact history of, the people the card
  // sends it — without them it would greet the follow-up's sender, the user.
  it("asks the AI to write to that person", async () => {
    serveMailbox();
    await openConversation();

    writeReply("<p>ask whether the dates work</p>");
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));

    await waitFor(() => expect(posted("/api/draft")).toHaveLength(1));
    const { context } = JSON.parse(posted("/api/draft")[0].body ?? "{}");
    expect(context.recipientHeader).toBe(ANA);
    expect(context.replyingTo.messageId).toBe(FOLLOW_UP_ID);
  });

  it("asks the AI to write the meeting reply to that person", async () => {
    serveMailbox();
    await openConversation();

    openReplyCard();
    fireEvent.click(screen.getByRole("button", { name: "Add meeting times" }));
    fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));
    fireEvent.click(screen.getByRole("button", { name: "Find times & draft reply" }));

    await waitFor(() => expect(posted("/api/holds/prepare")).toHaveLength(1));
    const { draft_context } = JSON.parse(posted("/api/holds/prepare")[0].body ?? "{}");
    expect(draft_context.recipientHeader).toBe(ANA);
  });

  it.each(["quick", "expanded"])("writes an empty %s reply from the conversation without sending", async (composer) => {
    serveMailbox();
    await openConversation();
    openReplyCard();
    if (composer === "expanded") fireEvent.click(screen.getByRole("button", { name: "Edit recipients" }));
    fireEvent.click(screen.getByRole("button", { name: "Write with AI" }));
    await waitFor(() => expect(posted("/api/draft")).toHaveLength(1));
    const payload = JSON.parse(posted("/api/draft")[0].body ?? "{}");
    expect(payload.message).toBe("");
    // "offer": the box can keep holds, so the server checks whether the email asks him for times. Newest words
    // that are his own never do (ai-draft-hold-route.test.ts), so this reply is written without times.
    expect(payload.context).toMatchObject({ recipientHeader: ANA, instructionMode: "thread", schedulingMode: "offer" });
    expect(payload.context.thread).toHaveLength(2);
    expect(payload.context.replyingTo.messageId).toBe(FOLLOW_UP_ID);
    await screen.findByRole("button", { name: "Undo rewrite" });
    expect(posted("/api/email/send")).toHaveLength(0);
    expect(posted("/api/holds")).toHaveLength(0);
  });

  it("answers everyone the follow-up went to, and says so", async () => {
    serveMailbox(followUp(`${ANA}, ${ARTURO}, ${BEN}`));
    await openConversation();

    expect(replyLabel()).toBe("Reply to Ana +1");
    writeReply("<p>Any news on the dates?</p>");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(posted("/api/email/outbox")).toHaveLength(1));
    expect(posted("/api/email/outbox")[0].form?.get("to")).toBe(`${ANA}, ${BEN}`);
    expect((await waitingReply()).textContent).toContain("to Ana Lopez, Ben Ortiz");
  });
});

describe("the reply card when someone else wrote last", () => {
  // A From line is one sender, even when a bare comma sits in its name.
  const COMPANY = "Anthropic, PBC <billing@example.test>";

  it("still answers the sender, named whole", async () => {
    serveMailbox({
      ...anaMessage,
      id: "msg-company",
      from: COMPANY,
      subject: "Re: Shoot dates",
      snippet: "Your invoice for the shoot is attached.",
      date: "Tue, 6 Oct 2026 09:00:00 -0400",
      body: "<p>Your invoice for the shoot is attached.</p>",
      messageId: "<company-1@example.test>",
    });
    await openConversation();

    expect(replyLabel()).toBe("Reply to Anthropic");
    writeReply("<p>Thanks for the details.</p>");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(posted("/api/email/outbox")).toHaveLength(1));
    expect(posted("/api/email/outbox")[0].form?.get("to")).toBe(COMPANY);
    expect(posted("/api/email/outbox")[0].form?.get("inReplyTo")).toBe("<company-1@example.test>");
    expect((await waitingReply()).textContent).toContain("to Anthropic, PBC");
  });
});


describe("editing reply recipients and forwarding meeting times", () => {
  it("adds To, Cc and Bcc to a single-person reply while preserving text, attachments and threading", async () => {
    serveMailbox();
    await openConversation();
    writeReply("<p>Keep <strong>these details</strong> for the team.</p>");
    const file = new File(["agenda"], "agenda.txt", { type: "text/plain" });
    const attach = vi.spyOn(HTMLInputElement.prototype, "click");
    fireEvent.click(screen.getByRole("button", { name: "Attach files" }));
    const picker = attach.mock.instances.find((input): input is HTMLInputElement => input instanceof HTMLInputElement && input.type === "file");
    if (!picker) throw new Error("No attachment picker opened");
    fireEvent.change(picker, { target: { files: [file] } });

    fireEvent.click(screen.getByRole("button", { name: "Edit recipients" }));
    expect(screen.getByLabelText("To")).toHaveProperty("value", ANA);
    fireEvent.change(screen.getByLabelText("To"), { target: { value: `${ANA}, ${BEN}` } });
    fireEvent.click(screen.getByRole("button", { name: "Cc / Bcc" }));
    fireEvent.change(screen.getByLabelText("Cc"), { target: { value: "team@example.test" } });
    fireEvent.change(screen.getByLabelText("Bcc"), { target: { value: "private@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(posted("/api/email/drafts/r-new-1/schedule")).toHaveLength(1));
    const send = posted("/api/email/drafts")[0].form;
    expect(send?.get("to")).toBe(`${ANA}, ${BEN}`);
    expect(send?.get("cc")).toBe("team@example.test");
    expect(send?.get("bcc")).toBe("private@example.test");
    expect(send?.get("htmlBody")).toContain("<strong>these details</strong>");
    expect(send?.get("threadId")).toBe("thread-1");
    expect(send?.get("inReplyTo")).toBe(FOLLOW_UP_ID);
    expect(send?.get("mode")).toBe("reply");
    expect(send?.getAll("attachments")).toHaveLength(1);
    expect((send?.get("attachments") as File).name).toBe("agenda.txt");
  });

  it("keeps existing Reply all recipients and lets another person join", async () => {
    serveMailbox({ ...anaMessage, id: "msg-new", cc: BEN });
    await openConversation();
    writeReply("<p>Looping in our colleague.</p>");
    fireEvent.click(screen.getByRole("button", { name: "Reply all" }));
    expect(screen.getByLabelText("To")).toHaveProperty("value", ANA);
    expect(screen.getByLabelText("Cc")).toHaveProperty("value", BEN);
    fireEvent.change(screen.getByLabelText("To"), { target: { value: `${ANA}, new@example.test` } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(posted("/api/email/drafts/r-new-1/schedule")).toHaveLength(1));
    const form = posted("/api/email/drafts")[0].form;
    expect(form?.get("to")).toBe(`${ANA}, new@example.test`);
    expect(form?.get("cc")).toBe(BEN);
    expect(form?.get("mode")).toBe("reply-all");
    expect(form?.get("htmlBody")).toContain("Looping in our colleague.");
  });

  it("previews and adds holds in a forward, retains its quote, and releases them on discard", async () => {
    serveMailbox(followUp(ANA), true);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await openConversation();
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    fireEvent.change(await screen.findByLabelText("To"), { target: { value: `${ANA}, ${BEN}` } });
    fireEvent.click(screen.getByRole("button", { name: "Add meeting times" }));
    fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));
    fireEvent.click(screen.getByRole("button", { name: "Find times & draft reply" }));
    await screen.findByText("Review your reply and times");
    expect(posted("/api/holds")).toHaveLength(0);
    const context = JSON.parse(posted("/api/holds/prepare")[0].body ?? "{}").draft_context;
    expect(context.mode).toBe("forward");
    expect(context.recipientHeader).toBe(`${ANA}, ${BEN}`);
    fireEvent.click(screen.getByRole("button", { name: "Use reply & hold times" }));
    await waitFor(() => expect(document.querySelector(".composer [data-motion-hold]")).toBeTruthy());
    expect(document.querySelector(".composer [contenteditable]")?.textContent).toContain("Just checking in on this.");
    expect(document.querySelector(".composer [contenteditable]")?.textContent).toContain("Hi team, let's find a new time.");
    expect(posted("/api/email/drafts/r-new-1/schedule")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(document.querySelector(".composer")).toBeNull());
    expect(requests.find((r) => r.path === "/api/holds/hold-test" && r.method === "PATCH")?.body).toBe(JSON.stringify({ status: "declined" }));
  });

  it("carries existing holds into recipient editing and still releases them on discard", async () => {
    serveMailbox(followUp(ANA), true);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await openConversation();
    openReplyCard();
    fireEvent.click(screen.getByRole("button", { name: "Add meeting times" }));
    fireEvent.click(await screen.findByRole("button", { name: /Intro call/ }));
    fireEvent.click(screen.getByRole("button", { name: "Find times & draft reply" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use reply & hold times" }));
    await waitFor(() => expect(document.querySelector(".read-reply-card [data-motion-hold]")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Edit recipients" }));
    expect(document.querySelector(".composer [data-motion-hold]")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add meeting times" })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("To"), { target: { value: `${ANA}, ${BEN}` } });
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(document.querySelector(".composer")).toBeNull());
    expect(requests.filter((r) => r.path === "/api/holds/hold-test" && r.method === "PATCH")).toHaveLength(1);
  });

  it("closes an empty reply and clears a written reply using visible Discard", async () => {
    serveMailbox();
    await openConversation();
    openReplyCard();
    const discard = screen.getByRole("button", { name: "Discard this reply" });
    expect(discard.textContent).toBe("Discard");
    expect(discard).toHaveProperty("disabled", false);
    fireEvent.click(discard);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Send" })).toBeNull());
    writeReply("<p>Throw this away.</p>");
    fireEvent.click(screen.getByRole("button", { name: "Discard this reply" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Send" })).toBeNull());
    openReplyCard();
    expect(document.querySelector(".read-reply-card [contenteditable]")?.textContent).toBe("");
    expect(posted("/api/email/drafts")).toHaveLength(0);
  });
});
