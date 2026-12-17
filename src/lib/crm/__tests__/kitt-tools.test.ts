import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  withCrmTransaction: vi.fn(),
  withCrmRead: vi.fn(),
}));
vi.mock("../store/transaction", () => db);
// The reads KITT passes on: a record, a list and the pipeline.
const store = vi.hoisted(() => ({
  getRecord: vi.fn(),
  listRecords: vi.fn(),
  board: vi.fn(),
}));
vi.mock("../store/records", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../store/records")>()),
  getRecord: store.getRecord,
  listRecords: store.listRecords,
}));
vi.mock("../store/deals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../store/deals")>()),
  board: store.board,
}));
import { CRM_TOOLS, executeCrmTool } from "../kitt-tools";
import { COMPANY_FIELDS, DEAL_FIELDS, PERSON_FIELDS } from "../fields";

/* KITT's CRM tools: what KITT is told each kind of record takes, and what it
   hears back when a change it asks for can't be prepared. Nothing here
   reaches a model, a database or any other service. */

const change = CRM_TOOLS.find((tool) => tool.name === "crm_request_change")!;
/** A change KITT asks for: by default, a new deal with these fields. */
const ask = (fields: object, more: object = {}) =>
  executeCrmTool(
    "crm_request_change",
    {
      action: "create",
      record_type: "deals",
      record_id: null,
      fields_json: JSON.stringify(fields),
      reason: "Asked for it",
      ...more,
    },
    "kitt",
    "request-1",
  );
/** "company_id (Company", as the forms label it. */
const named = (field: { key: string; label: string }) =>
  `${field.key} (${field.label.replace(" (optional)", "")}`;

beforeEach(() => {
  for (const fn of [...Object.values(db), ...Object.values(store)])
    fn.mockReset().mockRejectedValue(new Error("No database in this test."));
});

describe("KITT's CRM tools", () => {
  it("name each field of a deal by the label its form shows", () => {
    expect(change.description).toContain("value_cents (Value");
    expect(change.description).toContain("next_step (Next step");
    expect(change.description).toContain("stage (Stage");
    // No form has a Next step date or a Target close date now, so KITT
    // isn't told of them.
    expect(change.description).not.toMatch(
      /close_on|next_step_on|Target close date|Next step date/,
    );
    for (const field of DEAL_FIELDS)
      expect(change.description).toContain(named(field));
    // Value is in cents, which its label doesn't say.
    expect(change.description).toContain("$4,500 is 450000");
    // A deal's own boxes only: its billing never goes to KITT.
    expect(change.description).not.toMatch(
      /\brates?\b|\binvoices?\b|\bwork\b|\bwave\b|amount_cents/i,
    );
  });
  it("name a person's and a company's fields by their labels too", () => {
    for (const field of COMPANY_FIELDS)
      expect(change.description).toContain(named(field));
    for (const field of PERSON_FIELDS.filter(
      (f) => !["email", "linkedin", "phone"].includes(f.key),
    ))
      expect(change.description).toContain(named(field));
    // Someone's email, LinkedIn profile and phone go in one list.
    expect(change.description).toContain(
      "identities (Email, LinkedIn profile, Phone",
    );
  });
  it("say what to fix when a change can't be prepared, and save nothing", async () => {
    expect(await ask({ name: "Acme pilot", currency: "US" })).toEqual({
      success: false,
      error:
        "Check currency (Currency): three letters, like USD. No action was taken.",
    });
    // As KITT writes it, not as it's typed in a form's box: told "4500", it
    // would ask for $45.00.
    for (const value_cents of ["$4,500", "450000", 4500.5, -1])
      expect(await ask({ name: "Acme pilot", value_cents })).toEqual({
        success: false,
        error:
          "Check value_cents (Value): in cents, so $4,500 is 450000. No action was taken.",
      });
    expect(
      await ask({ name: "Acme pilot", person_ids: ["Jo Rivera"] }),
    ).toEqual({
      success: false,
      error:
        "Check person_ids (People): up to 20 ids, create only. No action was taken.",
    });
    expect(await ask({ name: "x".repeat(301) })).toEqual({
      success: false,
      error:
        "Check name (Deal name): type a name, up to 300 characters. No action was taken.",
    });
    expect(await ask({ name: "Acme pilot", value: 450000 })).toEqual({
      success: false,
      error:
        "Unknown field: value. Use the fields this tool lists. No action was taken.",
    });
    // The dates no form shows now are fields a deal doesn't have.
    for (const key of ["close_on", "next_step_on"])
      expect(await ask({ name: "Acme pilot", [key]: "2026-11-30" })).toEqual({
        success: false,
        error: `Unknown field: ${key}. Use the fields this tool lists. No action was taken.`,
      });
    expect(
      await ask(
        { name: "Jo Rivera", priority: "urgent" },
        { record_type: "people" },
      ),
    ).toEqual({
      success: false,
      error:
        "Check priority (Priority): top10, high, medium, explore. No action was taken.",
    });
    // The CRM's own refusal, in its words.
    expect(await ask({ name: "Acme pilot" }, { action: "edit" })).toEqual({
      success: false,
      error: "Choose a record. No action was taken.",
    });
    expect(
      await executeCrmTool(
        "crm_request_change",
        {
          action: "create",
          record_type: "deals",
          record_id: null,
          fields_json: "{name: Acme pilot",
          reason: "Asked for it",
        },
        "kitt",
        "request-1",
      ),
    ).toEqual({
      success: false,
      error: "Write fields_json as JSON. No action was taken.",
    });
    expect(db.withCrmTransaction).not.toHaveBeenCalled();
    expect(db.withCrmRead).not.toHaveBeenCalled();
  });
  it("say why a read can't be done, without stopping KITT", async () => {
    expect(
      await executeCrmTool("crm_read", { view: "record" }, "kitt", "request-1"),
    ).toEqual({ success: false, error: "Choose a record." });
    expect(
      await executeCrmTool("crm_read", { view: "board" }, "kitt", "request-1"),
    ).toEqual({ success: false, error: "Check view and try again." });
    expect(db.withCrmRead).not.toHaveBeenCalled();
  });
  it("let anything else stop KITT, as it did", async () => {
    await expect(
      executeCrmTool("crm_read", { view: "pipeline" }, "kitt", "request-1"),
    ).rejects.toThrow("No database in this test.");
  });
});

describe("A deal's Next step date and Target close date", () => {
  /** A deal as Motion has it: it keeps the dates saved before they left the
   * forms, which nothing shows now. */
  const saved = {
    id: "00000000-0000-4000-8000-0000000000d1",
    name: "Acme pilot",
    company_id: "00000000-0000-4000-8000-0000000000c1",
    stage: "proposal",
    pricing: "fixed",
    value_cents: "450000",
    currency: "USD",
    close_on: "2026-11-30",
    next_step: "Send the invite",
    next_step_on: "2026-10-30",
    notes: "",
    revision: 3,
  };
  const bo = "00000000-0000-4000-8000-0000000000b1";
  const read = (args: object) =>
    executeCrmTool("crm_read", args, "kitt", "request-1");

  it("never reach KITT: not in a deal, a person's deals, the deals list or the pipeline", async () => {
    store.getRecord.mockImplementation(async (kind: string) =>
      kind === "deals"
        ? { ...saved, followUps: [], people_total: 1, stageEvents: [] }
        : { id: bo, name: "Bo Chen", followUps: [], deals: [saved] },
    );
    store.listRecords.mockResolvedValue({
      items: [saved],
      total: 1,
      nextCursor: null,
    });
    store.board.mockResolvedValue({
      stages: [{ key: "proposal", label: "Proposal", kind: "open" }],
      totals: [],
      deals: [saved],
      ongoing: 0,
      billing: {},
    });
    const reads = {
      deal: await read({
        view: "record",
        record_type: "deals",
        record_id: saved.id,
      }),
      person: await read({
        view: "record",
        record_type: "people",
        record_id: bo,
      }),
      list: await read({ view: "deals" }),
      pipeline: await read({ view: "pipeline" }),
    };
    for (const [name, result] of Object.entries(reads)) {
      const text = JSON.stringify(result);
      // The rest of the deal reads as before.
      expect(text, name).toContain("Send the invite");
      expect(text, name).not.toMatch(
        /close_on|next_step_on|2026-11-30|2026-10-30/,
      );
    }
    expect(reads.deal).toMatchObject({
      id: saved.id,
      name: "Acme pilot",
      stage: "proposal",
      next_step: "Send the invite",
      revision: 3,
    });
  });
  it("are fields KITT is told a deal doesn't have when it edits one", async () => {
    store.getRecord.mockResolvedValue({ ...saved, followUps: [] });
    for (const key of ["close_on", "next_step_on"])
      expect(
        await ask(
          { [key]: "2026-12-01" },
          { action: "edit", record_id: saved.id },
        ),
      ).toEqual({
        success: false,
        error: `Unknown field: ${key}. Use the fields this tool lists. No action was taken.`,
      });
    expect(db.withCrmTransaction).not.toHaveBeenCalled();
  });
});
