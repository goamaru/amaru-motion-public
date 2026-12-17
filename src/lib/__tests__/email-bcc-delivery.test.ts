import { beforeEach, describe, expect, it, vi } from "vitest";

const { auth, query, queryOne, getProfile, messagesSend, recordSentInCrm } =
  vi.hoisted(() => ({
    auth: vi.fn(),
    query: vi.fn(),
    queryOne: vi.fn(),
    getProfile: vi.fn(),
    messagesSend: vi.fn(),
    recordSentInCrm: vi.fn(),
  }));

vi.mock("googleapis", () => {
  class OAuth2 {
    setCredentials() {}
    on() {}
  }

  return {
    google: {
      auth: { OAuth2 },
      gmail: () => ({ users: { getProfile, messages: { send: messagesSend } } }),
    },
  };
});

vi.mock("@/lib/auth-guard", () => ({ requireAuth: auth }));
vi.mock("../db", () => ({ query, queryOne }));
vi.mock("../settings", () => ({
  getSetting: async (_key: string, defaultValue = "") => defaultValue,
}));
vi.mock("../acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-test"),
  runAsUser: <T,>(_userId: string, work: () => Promise<T>) => work(),
}));
vi.mock("../email-contacts", () => ({ rememberEmailRecipients: vi.fn() }));
vi.mock("../email-crm", () => ({ recordSentInCrm }));

import { POST as sendNow } from "@/app/api/email/route";
import { POST as queueSend } from "@/app/api/email/outbox/route";
import { invalidateGmailTokenCache, sendEmail } from "../google-gmail";

const CLIENT = "client@example.test";
const LEDGER = "ledger@example.test";

/** The header lines of the message last handed to Gmail. */
function sentHeaders(): string[] {
  const [{ requestBody }] = messagesSend.mock.calls.at(-1) as [
    { requestBody: { raw: string } },
  ];
  const raw = Buffer.from(requestBody.raw, "base64url").toString("utf8");
  return raw.split("\r\n\r\n")[0].split("\r\n");
}

/** A send as the composer posts it: multipart form fields. */
function composerRequest(path: string, fields: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return new Request(`https://motion.example.test${path}`, { method: "POST", body: form });
}

function queuedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "row-1",
    user_id: "user-test",
    to_address: CLIENT,
    cc: null,
    bcc: LEDGER,
    subject: "Contract",
    body: "Signed copy attached.",
    html_body: null,
    attachments_json: null,
    thread_id: null,
    in_reply_to: null,
    references_header: null,
    mode: "new",
    status: "queued",
    send_at: "2026-10-06T12:01:00.000Z",
    attempts: 0,
    last_error: null,
    next_retry_at: null,
    gmail_message_id: null,
    gmail_thread_id: null,
    sent_at: null,
    cancelled_at: null,
    created_at: "2026-10-06T12:00:00.000Z",
    updated_at: "2026-10-06T12:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.mockResolvedValue(null);
  query.mockResolvedValue([
    {
      access_token: "access-token",
      refresh_token: "refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    },
  ]);
  queryOne.mockResolvedValue(queuedRow());
  getProfile.mockResolvedValue({ data: { emailAddress: "arturo@example.test" } });
  messagesSend.mockResolvedValue({ data: { id: "sent-1", threadId: "thread-1" } });
  invalidateGmailTokenCache();
});

/* Gmail delivers a blind copy only to the addresses in the raw message's Bcc
   header, which it strips from what everyone receives: a Bcc that never
   reaches that header silently reaches no one. */
describe("sendEmail", () => {
  it("hands Gmail the Bcc recipients", async () => {
    await sendEmail({
      to: CLIENT,
      bcc: LEDGER,
      subject: "Contract",
      body: "Signed copy attached.",
    });

    expect(sentHeaders()).toContain(`Bcc: ${LEDGER}`);
  });

  it("writes no Bcc header when nobody is blind-copied", async () => {
    await sendEmail({ to: CLIENT, subject: "Contract", body: "Signed copy attached." });

    expect(sentHeaders().filter((line) => /^bcc:/i.test(line))).toEqual([]);
  });
});

describe("POST /api/email", () => {
  it("sends to the Bcc recipients in the request", async () => {
    const res = await sendNow(
      composerRequest("/api/email", {
        to: CLIENT,
        bcc: LEDGER,
        subject: "Contract",
        body: "Signed copy attached.",
        mode: "new",
      }) as never
    );

    expect(res.status).toBe(201);
    expect(sentHeaders()).toContain(`Bcc: ${LEDGER}`);
    // The CRM hears about the email at once, not at its next sync.
    expect(recordSentInCrm).toHaveBeenCalledWith({
      threadId: "thread-1",
      messageId: "sent-1",
      mode: "new",
    });
  });
});

describe("POST /api/email/outbox", () => {
  it("queues the Bcc recipients with the message", async () => {
    const res = await queueSend(
      composerRequest("/api/email/outbox", {
        to: CLIENT,
        bcc: LEDGER,
        subject: "Contract",
        body: "Signed copy attached.",
        mode: "new",
      }) as never
    );

    expect(res.status).toBe(201);
    const insert = queryOne.mock.calls.find(([sql]) =>
      /INSERT INTO email_outbox/i.test(String(sql))
    );
    expect(insert?.[1]).toContain(LEDGER);
  });
});
