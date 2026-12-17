import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const fns = vi.hoisted(() => ({
  emailPipelinePreview: vi.fn(),
  addEmailToPipeline: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/crm/store/email-pipeline", () => ({
  emailPipelinePreview: fns.emailPipelinePreview,
  addEmailToPipeline: fns.addEmailToPipeline,
}));
// What gets past a refusal stops here: no test in this file reaches a database.
vi.mock("@/lib/crm/store/transaction", () => {
  const none = async () => {
    throw new Error("No database in this test.");
  };
  return { withCrmTransaction: none, withCrmRead: none };
});
import { z } from "zod";
import { GET, POST } from "@/app/api/crm/[[...path]]/route";
import { pipelineNewDeal } from "@/lib/crm/store/records";
import {
  CrmError,
  type EmailPipelinePreview,
  type EmailPipelineResult,
} from "@/lib/crm/types";

/* Add to pipeline's two requests: the preview the form opens with, and the
   save. The route passes each on whole and answers with what the store says. */

const owner = "00000000-0000-4000-8000-0000000000aa";
const company = "11111111-1111-4111-8111-111111111111";
const preview: EmailPipelinePreview = {
  deal: null,
  people: [{ email: "a@x.org", person_id: null, name: null }],
  company: { id: company, name: "Acme" },
  domain: "x.org",
  open_deals: [],
  person_deals: [],
  stages: [{ key: "exploring", label: "Exploring", kind: "open" }],
};
const saved: EmailPipelineResult = {
  deal_id: "22222222-2222-4222-8222-222222222222",
  created_deal: true,
  attached: true,
  next_sync: false,
  earlier: 2,
  skipped: [],
};
const body = {
  action_key: "33333333-3333-4333-8333-333333333333",
  thread_id: "t1",
  people: [{ email: "a@x.org", name: "Ada" }],
  company: { id: company },
  deal: { name: "Acme pilot", stage: "exploring", pricing: "fixed" },
};

function send(method: "GET" | "POST", path: string, sent?: unknown) {
  const request = new Request(`https://motion.test/api/crm/${path}`, {
    method,
    headers:
      sent === undefined ? undefined : { "Content-Type": "application/json" },
    body: sent === undefined ? undefined : JSON.stringify(sent),
  });
  return (method === "GET" ? GET : POST)(request, {
    params: Promise.resolve({ path: path.split("?")[0].split("/") }),
  });
}

beforeEach(() => {
  auth.mockReset().mockResolvedValue({ user: { id: owner } });
  fns.emailPipelinePreview.mockReset().mockResolvedValue(preview);
  fns.addEmailToPipeline.mockReset().mockResolvedValue(saved);
});

describe("Add to pipeline requests", () => {
  it("asks for the preview of one email's people, and the company picked", async () => {
    const response = await send(
      "GET",
      `pipeline/email?thread=t1&emails=a%40x.org,b%40y.org&company=${company}`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(preview);
    expect(fns.emailPipelinePreview.mock.calls).toEqual([
      [{ thread: "t1", emails: ["a@x.org", "b@y.org"], company }],
    ]);
  });
  it("asks without a company before one is picked", async () => {
    await send("GET", "pipeline/email?thread=t1&emails=a%40x.org");
    expect(fns.emailPipelinePreview.mock.calls).toEqual([
      [{ thread: "t1", emails: ["a@x.org"], company: null }],
    ]);
  });
  it("saves what the form sent, and answers with the result", async () => {
    const response = await send("POST", "pipeline/email", body);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(saved);
    expect(fns.addEmailToPipeline.mock.calls).toEqual([[body]]);
  });
  it("answers a refusal with its status and message", async () => {
    fns.addEmailToPipeline.mockRejectedValue(
      new CrmError(
        "Motion isn't sure who Ada (a@x.org) is yet. Sort it out in Today → Needs a look, then add them again.",
        409,
      ),
    );
    const response = await send("POST", "pipeline/email", body);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error:
        "Motion isn't sure who Ada (a@x.org) is yet. Sort it out in Today → Needs a look, then add them again.",
    });
  });
  it("names a new deal's box it refused, as Add deal's are named", async () => {
    // The save checks the card with Add deal's own rule, under `deal`.
    const card = z.strictObject({
      people: z.array(z.strictObject({ name: z.string().max(300) })),
      deal: pipelineNewDeal,
    });
    fns.addEmailToPipeline.mockImplementation(async (sent) => card.parse(sent));
    const refused = async (sent: object) => {
      const response = await send("POST", "pipeline/email", sent);
      return { status: response.status, body: await response.json() };
    };
    expect(
      await refused({
        people: [{ name: "Ada" }],
        deal: { name: "Acme pilot", currency: "US" },
      }),
    ).toEqual({
      status: 400,
      body: {
        error: "Check Currency: use three letters, like USD.",
        fields: ["deal.currency"],
      },
    });
    // A person's name on the card isn't the deal's.
    expect(
      await refused({
        people: [{ name: "A".repeat(301) }],
        deal: { name: "Acme pilot" },
      }),
    ).toEqual({
      status: 400,
      body: {
        error: "Check the fields and try again.",
        fields: ["people.0.name"],
      },
    });
  });
  it("refuses a new deal's Next step date and Target close date, as fields the card doesn't show", async () => {
    // The card's own save, which checks what it's sent before it reads the
    // email or anything in Motion.
    const { addEmailToPipeline } = await vi.importActual<
      typeof import("@/lib/crm/store/email-pipeline")
    >("@/lib/crm/store/email-pipeline");
    const thread = vi.fn(async () => []);
    fns.addEmailToPipeline.mockImplementation((sent) =>
      addEmailToPipeline(sent, { thread }),
    );
    for (const key of ["close_on", "next_step_on"]) {
      const response = await send("POST", "pipeline/email", {
        ...body,
        deal: { ...body.deal, [key]: "2026-11-30" },
      });
      expect(
        { status: response.status, body: await response.json() },
        key,
      ).toEqual({
        status: 400,
        body: { error: "Check the fields and try again.", fields: ["deal"] },
      });
    }
    expect(thread).not.toHaveBeenCalled();
  });
  it("refuses a signed-out request", async () => {
    auth.mockResolvedValue(null);
    expect((await send("GET", "pipeline/email?thread=t1&emails=a%40x.org")).status).toBe(401);
    expect((await send("POST", "pipeline/email", body)).status).toBe(401);
    expect(fns.emailPipelinePreview).not.toHaveBeenCalled();
    expect(fns.addEmailToPipeline).not.toHaveBeenCalled();
  });
});
