import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { failedTokenRefresh } from "./fixtures/google-refresh-error";

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  create: vi.fn(),
  list: vi.fn(),
  Exists: class GmailLabelExistsError extends Error {},
  Refused: class GmailLabelNameRefusedError extends Error {},
}));
vi.mock("@/lib/auth-guard", () => ({ requireAuth: m.auth }));
vi.mock("@/lib/google-gmail", () => ({
  createLabel: m.create,
  listLabels: m.list,
  GmailLabelExistsError: m.Exists,
  GmailLabelNameRefusedError: m.Refused,
}));
import { GET, POST } from "@/app/api/email/labels/route";

const request = (body: unknown) =>
  new NextRequest("http://localhost/api/email/labels", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
/** Each console.error line as the server log shows it. */
const logged = () => vi.mocked(console.error).mock.calls.map((args) => format(...args));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.auth.mockResolvedValue(null);
  m.create.mockImplementation(async (name: string) => ({ id: "Label_9", name, type: "user" }));
});
afterEach(() => vi.restoreAllMocks());

describe("POST /api/email/labels", () => {
  it("makes the folder and answers 201 with it, under the name with its spaces trimmed", async () => {
    const res = await POST(request({ name: " Grants " }));

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "Label_9", name: "Grants", type: "user" });
    expect(m.create).toHaveBeenCalledExactlyOnceWith("Grants");
  });

  it("requires a sign-in before it touches Gmail", async () => {
    m.auth.mockResolvedValue(new Response(null, { status: 401 }));

    expect((await POST(request({ name: "Grants" }))).status).toBe(401);
    expect(m.create).not.toHaveBeenCalled();
  });

  it.each([
    ["only spaces", { name: "  " }],
    ["an empty name", { name: "" }],
    ["no name", {}],
    ["a name that isn't text", { name: 7 }],
    ["a body that isn't JSON", "not json"],
  ])("asks for a name when it gets %s", async (_label, body) => {
    const res = await POST(request(body));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Name the folder." });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("takes a name of 225 characters and turns down 226", async () => {
    expect((await POST(request({ name: "a".repeat(225) }))).status).toBe(201);

    const res = await POST(request({ name: "a".repeat(226) }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "That folder name is too long." });
    expect(m.create).toHaveBeenCalledTimes(1);
  });

  it("counts the length of the trimmed name", async () => {
    expect((await POST(request({ name: `  ${"a".repeat(225)}  ` }))).status).toBe(201);
  });

  it("answers 400 in plain words when Gmail won't take the name", async () => {
    m.create.mockRejectedValue(new m.Refused("Invalid label name"));

    const res = await POST(request({ name: "Trash" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Gmail doesn't allow that folder name. Try another." });
  });

  it("answers 409 when Gmail already has a folder by that name", async () => {
    m.create.mockRejectedValue(new m.Exists("Label name exists or conflicts"));

    const res = await POST(request({ name: "Clients" }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "A folder with that name already exists." });
  });

  it("sends the person to reconnect Google when Google wants a new sign-in", async () => {
    m.create.mockRejectedValue(Object.assign(new Error("invalid_grant"), { code: 400 }));

    const res = await POST(request({ name: "Grants" }));

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "GOOGLE_REAUTH_REQUIRED" });
  });

  it("answers a missing Gmail write permission as the actions route does", async () => {
    m.create.mockRejectedValue(new Error("Request had insufficient authentication scopes."));

    const res = await POST(request({ name: "Grants" }));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "Google permissions are out of date. Reconnect Google to grant Gmail write access.",
      code: "GOOGLE_REAUTH_REQUIRED",
    });
  });

  // How long to wait is gmail-quota.ts's call (and its own tests'); the route
  // has to answer 429 with that wait, the same in the header and the body.
  it("answers Gmail's rate limit with how long to wait", async () => {
    m.create.mockRejectedValue({ response: { status: 429 } });

    const res = await POST(request({ name: "Grants" }));

    expect(res.status).toBe(429);
    const wait = res.headers.get("Retry-After");
    expect(wait).toMatch(/^[1-9]\d*$/);
    expect(await res.json()).toMatchObject({ code: "GMAIL_QUOTA_EXCEEDED", retryAfterSeconds: Number(wait) });
  });

  // 30 is longer than the shortest wait gmail-quota.ts ever gives, so it can
  // only be the one Gmail named.
  it("passes on the wait Gmail names", async () => {
    m.create.mockRejectedValue({
      response: { status: 429, headers: new Headers({ "Retry-After": "30" }) },
    });

    const res = await POST(request({ name: "Grants" }));

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(await res.json()).toMatchObject({ code: "GMAIL_QUOTA_EXCEEDED", retryAfterSeconds: 30 });
  });

  it("gives any other failure as Gmail's own words, and logs it", async () => {
    m.create.mockRejectedValue(new Error("Invalid label name"));

    const res = await POST(request({ name: "Grants" }));

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Invalid label name" });
    expect(logged()).toEqual([expect.stringContaining("Invalid label name")]);
  });

  it("logs a failure by what went wrong, without the refresh token Google's error carries", async () => {
    const token = "1//refresh-token-that-must-stay-out-of-logs";
    m.create.mockRejectedValue(failedTokenRefresh(token));

    const res = await POST(request({ name: "Grants" }));

    expect(res.status).toBe(500);
    expect(logged()).toEqual([expect.stringContaining("backendError")]);
    expect(logged().join("\n")).not.toContain(token);
  });

  it("doesn't log a name that was already taken as a failure", async () => {
    m.create.mockRejectedValue(new m.Exists("Label name exists or conflicts"));

    await POST(request({ name: "Clients" }));

    expect(logged()).toEqual([]);
  });
});

describe("GET /api/email/labels", () => {
  it("still lists the labels", async () => {
    m.list.mockResolvedValue([{ id: "INBOX", name: "INBOX", type: "system" }]);

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: "INBOX", name: "INBOX", type: "system" }]);
  });
});
