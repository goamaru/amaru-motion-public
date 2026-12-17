import { beforeEach, describe, expect, it, vi } from "vitest";

const { auth, getAttachment } = vi.hoisted(() => ({
  auth: vi.fn(),
  getAttachment: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({ requireAuth: auth }));
vi.mock("@/lib/google-gmail", () => ({ getAttachment }));

import { GET } from "@/app/api/email/[messageId]/attachments/[attachmentId]/route";

const request = (search = "") =>
  new Request(`http://localhost/api/email/m1/attachments/a1${search}`);
const params = {
  params: Promise.resolve({ messageId: "m1", attachmentId: "a1" }),
};

beforeEach(() => {
  vi.clearAllMocks();
  auth.mockResolvedValue(null);
});

describe("GET /api/email/[messageId]/attachments/[attachmentId]", () => {
  it("hands over a file bigger than Vercel's 4.5 MB buffered limit intact", async () => {
    // A slide deck: past 4.5 MB, with an odd tail so the end lines up with no piece.
    const deck = Buffer.alloc(5 * 1024 * 1024 + 7);
    for (let i = 0; i < deck.length; i++) deck[i] = i % 251;
    getAttachment.mockResolvedValue(deck);

    const res = await GET(request(), params);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(deck)).toBe(true);
    expect(getAttachment).toHaveBeenCalledWith("m1", "a1");
  });

  it("serves a safe image inline when the email body draws it", async () => {
    getAttachment.mockResolvedValue(Buffer.from("png"));

    const res = await GET(request("?inline=1&mimeType=image/png"), params);

    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toBe("inline");
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("png");
  });

  it("requires authentication before reading Gmail", async () => {
    auth.mockResolvedValue(new Response(null, { status: 401 }));

    const res = await GET(request(), params);

    expect(res.status).toBe(401);
    expect(getAttachment).not.toHaveBeenCalled();
  });
});
