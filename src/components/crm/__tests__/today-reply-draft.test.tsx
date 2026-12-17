/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { FullMessage } from "@/lib/google-gmail";
import type { TodayRow } from "@/lib/crm/types";
import { CrmProvider } from "../CrmProvider";
import { forgetLoadedThreads } from "../TodayEmail";
import { TodayReply, keptReply } from "../TodayReply";

/* A reply saved as a Gmail draft in the conversation opens in Today's reply
   box, by the Email screen's own rules for resuming one. */

const dana = '"Dana Reyes" <dana@brightlab.org>';
const me = "Arturo Natella <arturo@goamaru.com>";

function full(message: Partial<FullMessage> & Pick<FullMessage, "id">): FullMessage {
  return {
    threadId: "thread-1",
    from: dana,
    to: me,
    subject: "Pricing for the toolkit pilot",
    snippet: "",
    date: "Sun, 12 Oct 2026 16:12:00 -0400",
    isRead: true,
    labels: ["INBOX"],
    body: "",
    attachments: [],
    messageId: `<${message.id}@mail.test>`,
    cc: "",
    ...message,
  };
}

const asked = "<p>Could you send pricing for 40 seats? Our board meets on the 22nd.</p>";
/** Gmail's own quote of Dana's message, as it saves it under a reply. */
const danaQuote =
  '<div class="gmail_quote"><div class="gmail_attr">On Sun, Dana wrote:</div>' +
  `<blockquote class="gmail_quote">${asked}</blockquote></div>`;

const thread = [
  full({
    id: "m1",
    snippet: "Thanks, reviewing with Sam",
    body: "<p>Thanks, reviewing with Sam.</p>",
    date: "Wed, 01 Oct 2026 10:00:00 -0400",
  }),
  full({ id: "m2", snippet: "Could you send pricing for 40 seats?", body: asked }),
  full({
    id: "m3",
    draftId: "d-1",
    from: me,
    to: dana,
    subject: "Re: Pricing for the toolkit pilot",
    labels: ["DRAFT"],
    snippet: "Draft words",
    body: `<p>Draft words</p>${danaQuote}`,
    date: "Mon, 13 Oct 2026 09:00:00 -0400",
  }),
];

/** The message id Gmail gives the draft d-1: a new one each time it's saved,
 * here or in Email. */
let draftMessage = "msg-d-1a";
let draftSaves = 0;

/** The draft as GET /api/email/drafts/d-1 returns it. */
const savedDraft = (patch: Record<string, unknown> = {}) => ({
  draftId: "d-1",
  messageId: draftMessage,
  mode: "reply",
  to: dana,
  cc: "",
  bcc: "",
  subject: "Re: Pricing for the toolkit pilot",
  body: `<p>Draft words</p>${danaQuote}`,
  threadId: "thread-1",
  inReplyTo: "<m2@mail.test>",
  references: "<m2@mail.test>",
  attachments: [],
  ...patch,
});

const yourMove: TodayRow = {
  id: "00000000-0000-4000-8000-0000000000aa",
  kind: "conversation",
  title: "Pricing for the toolkit pilot",
  channel: "email",
  external_id: "thread-1",
  last_message_at: "2026-10-12T20:12:00.000Z",
  people: [{ id: "00000000-0000-4000-8000-000000000001", name: "Dana Reyes" }],
  not_sorted: false,
  bucket: "your_move",
  state: "your_move",
  due_on: "2026-10-13",
  nudge_number: 0,
  reason: "A human reply needs your response",
  draft_ids: [],
  deal_id: null,
  replied_at: null,
};

const queued = () => ({
  id: "out-1",
  to: dana,
  cc: null,
  subject: "Re: Pricing for the toolkit pilot",
  attachments: [],
  status: "queued",
  threadId: "thread-1",
  sendAt: new Date(Date.now() + 60_000).toISOString(),
  attempts: 0,
  lastError: null,
  nextRetryAt: null,
  sentAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];

function stubServer(
  overrides: Record<string, (init?: RequestInit) => Response | Promise<Response>> = {},
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    const key = `${method} ${url}`;
    if (overrides[key]) return overrides[key](init);
    if (url === "/api/email/thread/thread-1") return json(thread);
    if (key === "GET /api/email/drafts/d-1") return json(savedDraft());
    if (key === "PATCH /api/email/drafts/d-1") {
      draftMessage = `msg-d-1-saved-${++draftSaves}`;
      return json(savedDraft());
    }
    if (key === "POST /api/email/drafts/d-1/schedule") return json(queued(), 201);
    if (key === "DELETE /api/email/drafts/d-1") return json({ ok: true });
    if (key === "POST /api/email/drafts") return json({ draftId: "draft-2" }, 201);
    if (key === "POST /api/email/outbox") return json(queued(), 201);
    return json({ items: [], total: 0, nextCursor: null });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderReply(props: Partial<ComponentProps<typeof TodayReply>> = {}) {
  return render(
    <CrmProvider>
      <div id="crm-app">
        <TodayReply
          row={yourMove}
          resumeThreadDraft
          onQueued={() => {}}
          onMinimize={() => {}}
          onOpenInEmail={() => {}}
          onOpenDraft={() => {}}
          {...props}
        />
      </div>
    </CrmProvider>,
  );
}

const notice =
  "This conversation already has a saved draft. Open it in Email to keep working on it.";

/** What the reply box holds. */
function replyText() {
  return document.querySelector(".crm-today-reply [contenteditable]")?.textContent ?? "";
}

/** The editor, once the email it answers has loaded. */
function editor() {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      '.crm-today-reply [contenteditable="true"]',
    );
    if (!found) throw new Error("Reply box not ready");
    return found;
  });
}

async function typeReply(html: string) {
  const box = await editor();
  box.innerHTML = html;
  fireEvent.input(box);
  // The editor commits typing on blur, as when the user tabs to Send.
  fireEvent.blur(box);
}

/** Save draft, once the email it answers has loaded. */
async function saveDraft() {
  const button = await waitFor(() => {
    const found = screen.getByRole<HTMLButtonElement>("button", {
      name: "Save this reply as a draft",
    });
    if (found.disabled) throw new Error("Save draft not ready");
    return found;
  });
  fireEvent.click(button);
}

function formOf(call: Call | undefined): Record<string, string> {
  const form = call?.body as FormData;
  return Object.fromEntries([...form.entries()].map(([key, value]) => [key, String(value)]));
}

const requests = (method: string, url: string) =>
  calls.filter((call) => call.method === method && call.url === url);

beforeEach(() => {
  calls = [];
  draftMessage = "msg-d-1a";
  draftSaves = 0;
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  forgetLoadedThreads();
});

describe("a draft saved in the conversation", () => {
  it("puts the conversation's saved draft in the reply box", async () => {
    stubServer();
    renderReply();
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    expect(requests("GET", "/api/email/drafts/d-1")).toHaveLength(1);
    expect(screen.queryByText(notice)).toBeNull();
  });

  it("saves back to that draft and sends it once", async () => {
    stubServer();
    const onQueued = vi.fn();
    renderReply({ onQueued });
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    await typeReply("<p>Draft words, with pricing for 40 seats.</p>");

    await saveDraft();
    await screen.findByText("Draft saved to Gmail.");
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(1);
    expect(formOf(requests("PATCH", "/api/email/drafts/d-1")[0])).toMatchObject({
      to: dana,
      subject: "Re: Pricing for the toolkit pilot",
      threadId: "thread-1",
      inReplyTo: "<m2@mail.test>",
      references: "<m2@mail.test>",
      mode: "reply",
    });
    expect(requests("POST", "/api/email/drafts")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onQueued).toHaveBeenCalledTimes(1));
    // Queued from the draft, which the server deletes with it: never twice.
    expect(requests("POST", "/api/email/drafts/d-1/schedule")).toHaveLength(1);
    expect(requests("POST", "/api/email/outbox")).toHaveLength(0);
    const sent = formOf(requests("PATCH", "/api/email/drafts/d-1").at(-1));
    expect(sent.htmlBody).toMatch(/^<p>Draft words, with pricing for 40 seats\.<\/p>/);
    expect(sent.htmlBody.endsWith(danaQuote)).toBe(true);
  });

  it("leaves a draft with Cc in Email and says where it is", async () => {
    stubServer({
      "GET /api/email/drafts/d-1": () => json(savedDraft({ cc: "sam@brightlab.org" })),
    });
    const onOpenDraft = vi.fn();
    renderReply({ onOpenDraft });
    await screen.findByText(notice);
    expect(replyText()).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Open draft in Email" }));
    expect(onOpenDraft).toHaveBeenCalledWith("d-1");

    // A reply written here instead is a draft of its own: the one with Cc is
    // never written over.
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    await saveDraft();
    await screen.findByText("Draft saved to Gmail.");
    expect(requests("POST", "/api/email/drafts")).toHaveLength(1);
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(0);
  });

  // Red is for what is due and for Send.
  it("shows Open draft in Email as ink text, not the red link", async () => {
    stubServer({
      "GET /api/email/drafts/d-1": () => json(savedDraft({ cc: "sam@brightlab.org" })),
    });
    renderReply({ onOpenDraft: vi.fn() });
    await screen.findByText(notice);
    const open = screen.getByRole("button", { name: "Open draft in Email" });
    expect(open.classList.contains("crm-ink-link")).toBe(true);
    expect([...open.classList].filter((name) => /heat|accent|red|rose/.test(name))).toEqual([]);
  });

  it("opens the other draft in Email and leaves the typed words alone", async () => {
    stubServer({
      "GET /api/email/drafts/d-1": () => json(savedDraft({ cc: "sam@brightlab.org" })),
    });
    const onOpenDraft = vi.fn();
    renderReply({ onOpenDraft });
    await screen.findByText(notice);
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    fireEvent.click(screen.getByRole("button", { name: "Open draft in Email" }));

    expect(onOpenDraft).toHaveBeenCalledWith("d-1");
    await new Promise((resolve) => setTimeout(resolve, 20));
    // No second Gmail draft in the conversation, and the saved one untouched.
    expect(
      calls.filter(
        (call) =>
          (call.method === "POST" || call.method === "PATCH") &&
          call.url.startsWith("/api/email/drafts"),
      ),
    ).toHaveLength(0);
    // The words stay in the box, kept and bound to no draft.
    expect(replyText()).toBe("Pricing for 40 seats is attached.");
    expect(keptReply("thread-1")).toMatchObject({
      html: "<p>Pricing for 40 seats is attached.</p>",
      savedDraftId: null,
      envelope: null,
    });
  });

  it("says where the draft is when Gmail can't give it", async () => {
    stubServer({
      "GET /api/email/drafts/d-1": () => json({ error: "Gmail is busy" }, 500),
    });
    renderReply();
    await screen.findByText(notice);
    expect(replyText()).toBe("");
    expect(screen.getByRole("button", { name: "Open draft in Email" })).toBeTruthy();
  });

  it("says where the draft is when it can't be put in the box", async () => {
    // A draft Gmail returns without its body can't be split.
    stubServer({ "GET /api/email/drafts/d-1": () => json(savedDraft({ body: null })) });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderReply();
    await screen.findByText(notice);
    expect(replyText()).toBe("");
    expect(warn).toHaveBeenCalled();
  });

  it("lets a draft Gmail no longer has go without a word", async () => {
    stubServer({
      "GET /api/email/drafts/d-1": () =>
        json({ error: "Requested entity was not found." }, 404),
    });
    renderReply();
    await waitFor(() => expect(requests("GET", "/api/email/drafts/d-1")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(notice)).toBeNull();
    expect(replyText()).toBe("");

    // Nothing is bound to it: a reply written here is a draft of its own.
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    await saveDraft();
    await screen.findByText("Draft saved to Gmail.");
    expect(requests("POST", "/api/email/drafts")).toHaveLength(1);
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(0);
  });

  it("doesn't rewrite a draft that hasn't changed", async () => {
    stubServer();
    const onOpenInEmail = vi.fn();
    renderReply({ onOpenInEmail });
    await waitFor(() => expect(replyText()).toBe("Draft words"));

    // Only looked at, it goes to Email as Gmail has it, keeping its place in Drafts.
    fireEvent.click(screen.getByRole("button", { name: "Open in Email" }));
    await waitFor(() => expect(onOpenInEmail).toHaveBeenCalledTimes(1));
    await saveDraft();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(0);

    // Changed, it's saved before Email opens, and not again until it changes.
    await typeReply("<p>Draft words, with pricing for 40 seats.</p>");
    fireEvent.click(screen.getByRole("button", { name: "Open in Email" }));
    await waitFor(() => expect(onOpenInEmail).toHaveBeenCalledTimes(2));
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(1);
    await saveDraft();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(1);
  });

  it("deletes a resumed draft on Discard, and the next reply starts afresh", async () => {
    stubServer();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderReply();
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    fireEvent.click(screen.getByRole("button", { name: "Discard this reply" }));
    await waitFor(() => expect(requests("DELETE", "/api/email/drafts/d-1")).toHaveLength(1));
    expect(confirm).toHaveBeenCalledWith("Discard this draft permanently?");
    await waitFor(() => expect(replyText()).toBe(""));

    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    await saveDraft();
    await screen.findByText("Draft saved to Gmail.");
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(0);
    // The box's own signature and quote, not the deleted draft's.
    const created = formOf(requests("POST", "/api/email/drafts")[0]);
    expect(created.htmlBody).toContain("Arturo Natella");
    expect(created.htmlBody).not.toContain("gmail_attr");
  });

  it("answers afresh once Send finds the draft gone from Gmail", async () => {
    stubServer({
      "PATCH /api/email/drafts/d-1": () =>
        json({ error: "This draft is no longer in Gmail." }, 404),
    });
    renderReply();
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/This draft is no longer in Gmail/);
    expect(requests("POST", "/api/email/drafts/d-1/schedule")).toHaveLength(0);

    await saveDraft();
    await screen.findByText("Draft saved to Gmail.");
    const created = formOf(requests("POST", "/api/email/drafts")[0]);
    expect(created.htmlBody).toMatch(/^<p>Draft words<\/p>/);
    expect(created.htmlBody).toContain("Arturo Natella");
    expect(created.htmlBody).not.toContain("gmail_attr");
  });

  it("keeps words already typed instead of the draft", async () => {
    stubServer();
    renderReply({ initialHtml: "<p>Mine</p>" });
    await editor();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requests("GET", "/api/email/drafts/d-1")).toHaveLength(0);
    expect(replyText()).toBe("Mine");
    expect(screen.queryByText(notice)).toBeNull();
  });

  it("keeps words typed while the draft loads", async () => {
    let release = () => {};
    const loaded = new Promise<void>((resolve) => (release = resolve));
    stubServer({
      "GET /api/email/drafts/d-1": async () => {
        await loaded;
        return json(savedDraft());
      },
    });
    renderReply();
    await waitFor(() => expect(requests("GET", "/api/email/drafts/d-1")).toHaveLength(1));
    // Typed just as the draft arrives: the editor hasn't handed it over yet.
    const box = await editor();
    box.innerHTML = "<p>Mine</p>";
    fireEvent.input(box);
    release();

    await screen.findByText(notice);
    expect(replyText()).toBe("Mine");
    fireEvent.blur(box);
    await saveDraft();
    await screen.findByText("Draft saved to Gmail.");
    expect(requests("POST", "/api/email/drafts")).toHaveLength(1);
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(0);
  });

  it("keeps answering through the draft after the card comes back", async () => {
    // Begun before Dana's second message, so it answers her first.
    const earlier =
      '<div class="gmail_quote"><div class="gmail_attr">On Wed, Dana wrote:</div>' +
      '<blockquote class="gmail_quote"><p>Thanks, reviewing with Sam.</p></blockquote></div>';
    stubServer({
      "GET /api/email/drafts/d-1": () =>
        json(
          savedDraft({
            body: `<p>Draft words</p>${earlier}`,
            inReplyTo: "<m1@mail.test>",
            references: "<m1@mail.test>",
          }),
        ),
    });
    const first = renderReply();
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    first.unmount();

    const kept = keptReply("thread-1")!;
    expect(kept).toMatchObject({ savedDraftId: "d-1", draftVersion: "msg-d-1a" });
    expect(kept.envelope).toMatchObject({ inReplyTo: "<m1@mail.test>", tail: earlier });
    renderReply({
      initialHtml: kept.html,
      initialAttachments: kept.attachments,
      initialSavedDraftId: kept.savedDraftId,
      initialEnvelope: kept.envelope,
      initialDraftVersion: kept.draftVersion,
      initialHold: kept.hold,
    });
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    // A box that opens with its draft doesn't go looking for it again.
    expect(requests("GET", "/api/email/drafts/d-1")).toHaveLength(1);
    await saveDraft();
    await screen.findByText("Draft saved to Gmail.");

    // The card would answer Dana's newest message; the draft answers her first.
    expect(formOf(requests("PATCH", "/api/email/drafts/d-1")[0])).toMatchObject({
      inReplyTo: "<m1@mail.test>",
      references: "<m1@mail.test>",
    });
    expect(formOf(requests("PATCH", "/api/email/drafts/d-1")[0]).htmlBody.endsWith(earlier)).toBe(true);
    // Before writing over it, one read to see it's as the box left it.
    expect(requests("GET", "/api/email/drafts/d-1")).toHaveLength(2);
  });

  it("reads a reply kept before drafts carried their envelope as a fresh one", () => {
    window.localStorage.setItem(
      "amaru-motion-crm-reply:thread-1",
      JSON.stringify({
        html: "<p>Mine</p>",
        open: true,
        savedDraftId: null,
        hold: null,
        outboxId: null,
        updatedAt: Date.now(),
      }),
    );
    expect(keptReply("thread-1")).toMatchObject({
      html: "<p>Mine</p>",
      envelope: null,
      draftVersion: null,
    });
  });

  it("reads a kept draft version that isn't Gmail's id as unknown", () => {
    const keep = (draftVersion: unknown) =>
      window.localStorage.setItem(
        "amaru-motion-crm-reply:thread-1",
        JSON.stringify({
          html: "<p>Mine</p>",
          open: true,
          savedDraftId: "d-1",
          draftVersion,
          hold: null,
          outboxId: null,
          updatedAt: Date.now(),
        }),
      );
    keep("msg-d-1a");
    expect(keptReply("thread-1")?.draftVersion).toBe("msg-d-1a");
    for (const damaged of [42, "", { id: "msg-d-1a" }]) {
      keep(damaged);
      expect(keptReply("thread-1")?.draftVersion).toBeNull();
    }
  });

  it("reads a damaged kept envelope as a fresh one", () => {
    const keep = (envelope: unknown) =>
      window.localStorage.setItem(
        "amaru-motion-crm-reply:thread-1",
        JSON.stringify({
          html: "<p>Mine</p>",
          open: true,
          savedDraftId: "d-1",
          envelope,
          hold: null,
          outboxId: null,
          updatedAt: Date.now(),
        }),
      );
    const whole = {
      threadId: "thread-1",
      to: dana,
      subject: "Re: Pricing for the toolkit pilot",
      inReplyTo: "<m2@mail.test>",
      references: "<m2@mail.test>",
      tail: danaQuote,
    };
    keep(whole);
    expect(keptReply("thread-1")?.envelope).toEqual(whole);
    for (const field of ["threadId", "to", "subject", "tail"] as const) {
      keep({ ...whole, [field]: 42 });
      expect(keptReply("thread-1")?.envelope).toBeNull();
    }
    keep("not an envelope");
    expect(keptReply("thread-1")?.envelope).toBeNull();
  });

  it("drops a kept reply once the conversation has been answered since", () => {
    window.localStorage.setItem(
      "amaru-motion-crm-reply:thread-1",
      JSON.stringify({
        html: "<p>Mine</p>",
        open: true,
        savedDraftId: null,
        hold: null,
        outboxId: null,
        updatedAt: Date.parse("2026-10-13T12:00:00.000Z"),
      }),
    );
    // Answered before it was kept: still theirs to finish.
    expect(keptReply("thread-1", "2026-10-13T11:00:00.000Z")).toMatchObject({
      html: "<p>Mine</p>",
    });
    expect(keptReply("thread-1", "2026-10-13T13:00:00.000Z")).toBeNull();
    expect(window.localStorage.getItem("amaru-motion-crm-reply:thread-1")).toBeNull();
    expect(keptReply("thread-1")).toBeNull();
  });
});

/* The card hides its own Open in Email while the box is bound to a Gmail
   draft, so the draft is only ever handed to Email through the box, which
   saves it first. */
describe("the draft the box is bound to", () => {
  it("tells the card which Gmail draft it is bound to, and when it lets go", async () => {
    stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const onBindingChange = vi.fn();
    renderReply({ onBindingChange });
    // Opened empty: bound to nothing, until the conversation's draft goes in.
    expect(onBindingChange.mock.calls[0]).toEqual([null]);
    await waitFor(() => expect(onBindingChange).toHaveBeenLastCalledWith("d-1"));

    fireEvent.click(screen.getByRole("button", { name: "Discard this reply" }));
    await waitFor(() => expect(requests("DELETE", "/api/email/drafts/d-1")).toHaveLength(1));
    await waitFor(() => expect(onBindingChange).toHaveBeenLastCalledWith(null));

    // Saved as a draft of its own, it is bound to that one.
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    await saveDraft();
    await waitFor(() => expect(onBindingChange).toHaveBeenLastCalledWith("draft-2"));
  });

  it("lets go of the draft once Send finds it gone from Gmail", async () => {
    stubServer({
      "PATCH /api/email/drafts/d-1": () =>
        json({ error: "This draft is no longer in Gmail." }, 404),
    });
    const onBindingChange = vi.fn();
    renderReply({ onBindingChange });
    await waitFor(() => expect(onBindingChange).toHaveBeenLastCalledWith("d-1"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/This draft is no longer in Gmail/);
    expect(onBindingChange).toHaveBeenLastCalledWith(null);
  });

  it("says at once when it opens bound to a kept draft", () => {
    stubServer();
    const onBindingChange = vi.fn();
    renderReply({
      initialHtml: "<p>Mine</p>",
      initialSavedDraftId: "d-7",
      onBindingChange,
    });
    expect(onBindingChange).toHaveBeenCalledWith("d-7");
  });
});

/* Email (or Gmail itself) can change the draft the box is bound to while the
   box still holds its words. Gmail gives a draft a new message id each time
   it is saved, so the box reads the draft once before writing over it, and
   leaves one that changed elsewhere alone. */
describe("a draft changed in Email after it opened here", () => {
  const changed =
    "This draft was changed in Email after it opened here. Open it there to finish it.";
  let ccInGmail = "";
  beforeEach(() => {
    ccInGmail = "";
  });
  const gmail = () => ({
    "GET /api/email/drafts/d-1": () => json(savedDraft({ cc: ccInGmail })),
  });
  /** In Email, Sam goes on Cc and the draft is saved. */
  function addCcInEmail() {
    ccInGmail = "sam@brightlab.org";
    draftMessage = "msg-d-1-email";
  }
  const send = () => fireEvent.click(screen.getByRole("button", { name: "Send" }));

  it("won't send over it, and says where to finish it", async () => {
    stubServer(gmail());
    const onQueued = vi.fn();
    const onOpenDraft = vi.fn();
    renderReply({ onQueued, onOpenDraft });
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    addCcInEmail();

    send();
    await screen.findByText("Not sent. This draft was changed in Email.");
    expect(screen.getByText(changed)).toBeTruthy();
    // Asked again, the answer is the same: Email's version is never written
    // over. Gmail's ids only move on, so the box needn't ask Gmail again.
    send();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("Not sent. This draft was changed in Email.")).toBeTruthy();
    expect(requests("GET", "/api/email/drafts/d-1")).toHaveLength(2);
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(0);
    expect(requests("POST", "/api/email/drafts/d-1/schedule")).toHaveLength(0);
    expect(requests("POST", "/api/email/outbox")).toHaveLength(0);
    expect(onQueued).not.toHaveBeenCalled();

    // The words stay in the box, and the draft opens in Email, where it changed.
    expect(replyText()).toBe("Draft words");
    fireEvent.click(screen.getByRole("button", { name: "Open draft in Email" }));
    expect(onOpenDraft).toHaveBeenCalledWith("d-1");
  });

  it("won't save over it, or hand the box's words to Email over it", async () => {
    stubServer(gmail());
    const onOpenInEmail = vi.fn();
    const onOpenDraft = vi.fn();
    renderReply({ onOpenInEmail, onOpenDraft });
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    await typeReply("<p>Draft words, with pricing for 40 seats.</p>");
    addCcInEmail();

    await saveDraft();
    await screen.findByText("Not saved. This draft was changed in Email.");
    expect(screen.getByText(changed)).toBeTruthy();
    // The box's own Open in Email has nothing to save into it now: it opens
    // the draft in Email as Email left it, and the box keeps its words.
    fireEvent.click(screen.getByRole("button", { name: "Open in Email" }));
    await waitFor(() => expect(onOpenDraft).toHaveBeenCalledWith("d-1"));
    expect(onOpenInEmail).not.toHaveBeenCalled();
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(0);
    expect(requests("POST", "/api/email/drafts")).toHaveLength(0);
    expect(replyText()).toBe("Draft words, with pricing for 40 seats.");
  });

  it("lets go of it on Discard, and deletes nothing in Gmail", async () => {
    stubServer(gmail());
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const onBindingChange = vi.fn();
    renderReply({ onBindingChange });
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    addCcInEmail();
    send();
    await screen.findByText("Not sent. This draft was changed in Email.");

    fireEvent.click(screen.getByRole("button", { name: "Discard this reply" }));
    await waitFor(() => expect(replyText()).toBe(""));
    // Email's version is the one to keep: no DELETE, and nothing to confirm.
    expect(requests("DELETE", "/api/email/drafts/d-1")).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(onBindingChange).toHaveBeenLastCalledWith(null));
    expect(keptReply("thread-1")).toBeNull();
    // The draft is still in the conversation, in Email.
    expect(screen.queryByText(changed)).toBeNull();
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open draft in Email" })).toBeTruthy();

    // A reply written next is a draft of its own.
    await typeReply("<p>Pricing for 40 seats is attached.</p>");
    await saveDraft();
    await screen.findByText("Draft saved to Gmail.");
    expect(requests("POST", "/api/email/drafts")).toHaveLength(1);
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(0);
  });

  it("won't delete it on Discard after Today opens again, either", async () => {
    stubServer(gmail());
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const first = renderReply();
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    first.unmount();
    // Changed in Email while Today was closed: the new box hasn't been told.
    addCcInEmail();

    const kept = keptReply("thread-1")!;
    renderReply({
      initialHtml: kept.html,
      initialAttachments: kept.attachments,
      initialSavedDraftId: kept.savedDraftId,
      initialEnvelope: kept.envelope,
      initialDraftVersion: kept.draftVersion,
      initialHold: kept.hold,
    });
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    fireEvent.click(screen.getByRole("button", { name: "Discard this reply" }));
    await waitFor(() => expect(replyText()).toBe(""));
    expect(requests("DELETE", "/api/email/drafts/d-1")).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByText(notice)).toBeTruthy();
  });

  it("lets go of a draft Gmail no longer has on Discard", async () => {
    let gone = false;
    stubServer({
      "GET /api/email/drafts/d-1": () =>
        gone ? json({ error: "Requested entity was not found." }, 404) : json(savedDraft()),
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderReply();
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    // Sent from Gmail meanwhile: there is nothing left to delete.
    gone = true;
    fireEvent.click(screen.getByRole("button", { name: "Discard this reply" }));
    await waitFor(() => expect(replyText()).toBe(""));
    expect(requests("DELETE", "/api/email/drafts/d-1")).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByText(notice)).toBeNull();
  });

  it("keeps the box on Discard while Gmail can't say whether the draft changed", async () => {
    let busy = false;
    stubServer({
      "GET /api/email/drafts/d-1": () =>
        busy ? json({ error: "Gmail is busy" }, 500) : json(savedDraft()),
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderReply();
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    busy = true;
    fireEvent.click(screen.getByRole("button", { name: "Discard this reply" }));
    await screen.findByText(
      "Couldn't check this draft in Gmail, so it wasn't discarded. Try again.",
    );
    expect(replyText()).toBe("Draft words");
    expect(requests("DELETE", "/api/email/drafts/d-1")).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("still won't after the card comes back", async () => {
    stubServer(gmail());
    const first = renderReply();
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    first.unmount();
    // Changed in Email while Today was closed.
    addCcInEmail();

    const kept = keptReply("thread-1")!;
    renderReply({
      initialHtml: kept.html,
      initialAttachments: kept.attachments,
      initialSavedDraftId: kept.savedDraftId,
      initialEnvelope: kept.envelope,
      initialDraftVersion: kept.draftVersion,
      initialHold: kept.hold,
    });
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    send();
    await screen.findByText("Not sent. This draft was changed in Email.");
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(0);
    expect(requests("POST", "/api/email/drafts/d-1/schedule")).toHaveLength(0);
  });

  it("reads it once before each write, and writes when it is as the box left it", async () => {
    stubServer(gmail());
    const onQueued = vi.fn();
    renderReply({ onQueued });
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    await typeReply("<p>Draft words, with pricing for 40 seats.</p>");
    await saveDraft();
    await screen.findByText("Draft saved to Gmail.");
    // Its own save gave the draft a new message id, which the box knows.
    send();
    await waitFor(() => expect(onQueued).toHaveBeenCalledTimes(1));
    expect(
      calls
        .filter((call) => call.url.startsWith("/api/email/drafts/d-1"))
        .map((call) => `${call.method} ${call.url}`),
    ).toEqual([
      "GET /api/email/drafts/d-1", // found in the conversation
      "GET /api/email/drafts/d-1", // as the box left it?
      "PATCH /api/email/drafts/d-1", // Save draft
      "GET /api/email/drafts/d-1", // as the box left it?
      "PATCH /api/email/drafts/d-1", // Send saves the words into it,
      "POST /api/email/drafts/d-1/schedule", // then queues it, once
    ]);
    expect(screen.queryByText(changed)).toBeNull();
  });

  it("lets Send say so when Gmail no longer has the draft", async () => {
    let gone = false;
    stubServer({
      "GET /api/email/drafts/d-1": () =>
        gone ? json({ error: "Requested entity was not found." }, 404) : json(savedDraft()),
      "PATCH /api/email/drafts/d-1": () =>
        json({ error: "This draft is no longer in Gmail." }, 404),
    });
    renderReply();
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    // Sent from Gmail meanwhile.
    gone = true;
    send();
    await screen.findByText(/This draft is no longer in Gmail/);
    expect(requests("POST", "/api/email/drafts/d-1/schedule")).toHaveLength(0);
    expect(screen.queryByText(changed)).toBeNull();
  });

  it("writes nothing while Gmail can't say whether it changed", async () => {
    let busy = false;
    stubServer({
      "GET /api/email/drafts/d-1": () =>
        busy ? json({ error: "Gmail is busy" }, 500) : json(savedDraft()),
    });
    const onQueued = vi.fn();
    renderReply({ onQueued });
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    busy = true;
    send();
    await screen.findByText("Couldn't check this draft in Gmail, so it wasn't sent. Try again.");
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(0);

    // Once Gmail answers again, Send goes.
    busy = false;
    send();
    await waitFor(() => expect(onQueued).toHaveBeenCalledTimes(1));
    expect(requests("POST", "/api/email/drafts/d-1/schedule")).toHaveLength(1);
  });

  it("knows its own words when Send saved them into the draft but couldn't queue it", async () => {
    let tries = 0;
    stubServer({
      ...gmail(),
      "POST /api/email/drafts/d-1/schedule": () =>
        ++tries === 1 ? json({ error: "Outbox is busy. Try again." }, 500) : json(queued(), 201),
    });
    const onQueued = vi.fn();
    renderReply({ onQueued });
    await waitFor(() => expect(replyText()).toBe("Draft words"));
    send();
    await screen.findByText("Outbox is busy. Try again.");
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(1);

    // Gmail holds these words already: Save has nothing to write.
    await saveDraft();
    await screen.findByText("Draft saved to Gmail.");
    expect(requests("PATCH", "/api/email/drafts/d-1")).toHaveLength(1);
    // And the draft's new message id is the box's own, not a change in Email.
    send();
    await waitFor(() => expect(onQueued).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(changed)).toBeNull();
  });
});
