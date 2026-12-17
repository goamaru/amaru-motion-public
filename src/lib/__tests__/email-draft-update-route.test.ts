import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireAuth, updateDraft, getDraft } = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  updateDraft: vi.fn(),
  getDraft: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({ requireAuth }));
vi.mock("@/lib/google-gmail", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google-gmail")>()),
  updateDraft,
  getDraft,
}));

import { GET, PATCH } from "@/app/api/email/drafts/[id]/route";

function patchRequest() {
  const form = new FormData();
  form.set("to", "Samir Farah <samir@example.test>");
  form.set("subject", "Re: Follow Up");
  form.set("body", "We now need to book the shoot.");
  form.set("mode", "reply");
  return new Request("https://motion.example.test/api/email/drafts/r-draft-1", {
    method: "PATCH",
    body: form,
  });
}

const params = { params: Promise.resolve({ id: "r-draft-1" }) };

beforeEach(() => {
  requireAuth.mockReset();
  updateDraft.mockReset();
  getDraft.mockReset();
  requireAuth.mockResolvedValue(null);
});

describe("update Gmail draft route", () => {
  /* A draft sent or deleted in another Gmail window is gone, not broken: the
     reply card answers that by filing the reply as a new draft. */
  it("reports a draft Gmail no longer has as not found", async () => {
    updateDraft.mockRejectedValue({
      response: { status: 404 },
      message: "Requested entity was not found.",
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await PATCH(patchRequest() as never, params);

    expect(res.status).toBe(404);
  });

  it("still reports other Gmail failures as server errors", async () => {
    updateDraft.mockRejectedValue({ response: { status: 403 }, message: "Insufficient permission" });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await PATCH(patchRequest() as never, params);

    expect(res.status).toBe(500);
  });
});

describe("get Gmail draft route", () => {
  const getRequest = () =>
    new Request("https://motion.example.test/api/email/drafts/r-draft-1");

  /* A draft sent or deleted since its conversation was read is gone, not
     broken: Today's reply box then lets it go without pointing to it. */
  it("reports a draft Gmail no longer has as not found, in Gmail's words", async () => {
    getDraft.mockRejectedValue(
      Object.assign(new Error("Requested entity was not found."), { response: { status: 404 } }),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await GET(getRequest() as never, params);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Requested entity was not found." });
  });

  it("still reports other Gmail failures as server errors", async () => {
    getDraft.mockRejectedValue({ response: { status: 403 }, message: "Insufficient permission" });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await GET(getRequest() as never, params);

    expect(res.status).toBe(500);
  });
});
