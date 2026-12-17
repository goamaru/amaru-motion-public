import { beforeEach, describe, expect, it, vi } from "vitest";

const { auth, query, messagesGet } = vi.hoisted(() => ({
  auth: vi.fn(),
  query: vi.fn(),
  messagesGet: vi.fn(),
}));

vi.mock("googleapis", () => {
  class OAuth2 {
    setCredentials() {}
    on() {}
  }

  return {
    google: {
      auth: { OAuth2 },
      gmail: () => ({ users: { messages: { get: messagesGet } } }),
    },
  };
});

vi.mock("@/lib/auth-guard", () => ({ requireAuth: auth }));
vi.mock("../db", () => ({ query }));
vi.mock("../settings", () => ({ getSetting: vi.fn() }));
vi.mock("../acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-test"),
  runAsUser: <T,>(_userId: string, work: () => Promise<T>) => work(),
}));

import { GET } from "@/app/api/email/[messageId]/original/route";
import { invalidateGmailTokenCache } from "../google-gmail";

/* Older mail clients still send 8-bit Latin-1 bodies: the é below is the lone
   byte 0xE9, which is not valid UTF-8, so any text round-trip corrupts it. */
const original = Buffer.from(
  "From: Nara Kim <nara@example.org>\r\n" +
    "Subject: Menu\r\n" +
    "Content-Type: text/plain; charset=ISO-8859-1\r\n" +
    "Content-Transfer-Encoding: 8bit\r\n" +
    "\r\n" +
    "Caf\xe9 at noon?\r\n",
  "latin1"
);

const request = (search = "") =>
  new Request(`http://localhost/api/email/m1/original${search}`);
const params = { params: Promise.resolve({ messageId: "m1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  auth.mockResolvedValue(null);
  query.mockResolvedValue([
    {
      access_token: "access-token",
      refresh_token: "refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    },
  ]);
  messagesGet.mockResolvedValue({ data: { raw: original.toString("base64url") } });
  invalidateGmailTokenCache();
});

describe("GET /api/email/[messageId]/original", () => {
  it("downloads the message's exact bytes as an .eml file", async () => {
    const res = await GET(request("?format=eml"), params);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("message/rfc822");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment\b/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(original);
    expect(messagesGet).toHaveBeenCalledWith({ userId: "me", id: "m1", format: "raw" });
  });

  it("keeps an email spanning many stream pieces intact", async () => {
    // Attachment-sized, with an odd tail so the end lines up with no piece.
    const large = Buffer.concat([original, Buffer.alloc(300 * 1024 + 7, 0xe9)]);
    messagesGet.mockResolvedValue({ data: { raw: large.toString("base64url") } });

    const res = await GET(request("?format=eml"), params);

    expect(Buffer.from(await res.arrayBuffer())).toEqual(large);
  });

  it("still gives the View original dialog the source as text", async () => {
    const res = await GET(request(), params);

    expect(res.status).toBe(200);
    expect((await res.json()).raw).toContain("Subject: Menu");
  });

  it("requires authentication before reading Gmail", async () => {
    auth.mockResolvedValue(new Response(null, { status: 401 }));

    const res = await GET(request("?format=eml"), params);

    expect(res.status).toBe(401);
    expect(messagesGet).not.toHaveBeenCalled();
  });
});
