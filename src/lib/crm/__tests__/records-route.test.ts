import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const fns = vi.hoisted(() => ({
  deleteRecords: vi.fn(),
  restoreRecords: vi.fn(),
  createRecord: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ auth }));
// What gets past a refusal stops here: no test in this file reaches a database.
vi.mock("@/lib/crm/store/transaction", () => {
  const none = async () => {
    throw new Error("No database in this test.");
  };
  return { withCrmTransaction: none, withCrmRead: none };
});
vi.mock("@/lib/crm/store/records", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/crm/store/records")>()),
  ...fns,
}));
import { DELETE, PATCH, POST } from "@/app/api/crm/[[...path]]/route";
const real = await vi.importActual<typeof import("@/lib/crm/store/records")>(
  "@/lib/crm/store/records",
);

/* Delete and its Undo. Ticked records go in one request; a record's own
   address deletes just it. Nothing here may reach Add person. */

const owner = "00000000-0000-4000-8000-0000000000aa";
const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const call = (
  handler: typeof POST,
  method: string,
  path: string[],
  body?: unknown,
) =>
  handler(
    new Request(`https://motion.test/api/crm/${path.join("/")}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve({ path }) },
  );
beforeEach(() => {
  auth.mockReset().mockResolvedValue({ user: { id: owner } });
  for (const fn of Object.values(fns)) fn.mockReset();
});
describe("Deleting records", () => {
  it("deletes the ticked records and answers with what was deleted and what stayed", async () => {
    const result = {
      deleted: [{ id: b, name: "tldrnewsletter.com" }],
      kept: [{ id: a, name: "Acme", people: 2, deals: 0 }],
    };
    fns.deleteRecords.mockResolvedValue(result);
    const response = await call(POST, "POST", ["records", "companies", "delete"], {
      ids: [a, b],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(fns.deleteRecords).toHaveBeenCalledWith("companies", { ids: [a, b] });
    expect(fns.createRecord).not.toHaveBeenCalled();
  });
  it("brings them back for Undo", async () => {
    fns.restoreRecords.mockResolvedValue({ restored: [{ id: a, name: "Ann" }] });
    const response = await call(POST, "POST", ["records", "people", "restore"], {
      ids: [a],
    });
    expect(response.status).toBe(200);
    expect(fns.restoreRecords).toHaveBeenCalledWith("people", { ids: [a] });
    expect(fns.createRecord).not.toHaveBeenCalled();
  });
  it("deletes one record from its own address", async () => {
    fns.deleteRecords.mockResolvedValue({ deleted: [], kept: [] });
    const response = await call(DELETE, "DELETE", ["records", "deals", a]);
    expect(response.status).toBe(200);
    expect(fns.deleteRecords).toHaveBeenCalledWith("deals", { ids: [a] });
  });
});
/* A box the server refuses. Add and Edit check what they're sent before
   anything is read or written, so these never reach a database. */
describe("A refused box", () => {
  beforeEach(() => {
    fns.createRecord.mockImplementation(real.createRecord);
  });
  const refused = async (response: Response) => ({
    status: response.status,
    body: await response.json(),
  });
  it("names the box and what to fix, in the forms' words", async () => {
    expect(
      await refused(
        await call(POST, "POST", ["records", "deals"], {
          name: "Acme pilot",
          currency: "US",
        }),
      ),
    ).toEqual({
      status: 400,
      body: {
        error: "Check Currency: use three letters, like USD.",
        fields: ["currency"],
      },
    });
  });
  it("names the first box a form shows, and lists every refusal", async () => {
    expect(
      await refused(
        await call(POST, "POST", ["records", "deals"], {
          name: "",
          company_id: "acme",
        }),
      ),
    ).toEqual({
      status: 400,
      body: {
        error:
          "Check Company: pick a company from the list, or leave it empty.",
        fields: ["name", "company_id"],
      },
    });
    expect(
      (
        await refused(
          await call(POST, "POST", ["records", "deals"], {
            name: "Acme pilot",
            next_step: "x".repeat(3001),
            notes: "x".repeat(30001),
          }),
        )
      ).body.error,
    ).toBe("Check Next step: keep it to 3,000 characters.");
  });
  it("names a person's or a company's box by its own label", async () => {
    expect(
      (
        await refused(
          await call(PATCH, "PATCH", ["records", "companies", a], {
            website: "acme dot com",
          }),
        )
      ).body,
    ).toEqual({
      error: "Check Website: type its whole address, like https://acme.com.",
      fields: ["website"],
    });
    expect(
      (
        await refused(
          await call(POST, "POST", ["records", "people"], {
            name: "Jo Rivera",
            identities: [],
            priority: "urgent",
          }),
        )
      ).body.error,
    ).toBe("Check Priority: choose Top 10, High, Medium or Explore.");
  });
  // Only a window opened before deals lost these dates sends them.
  const reload = {
    status: 400,
    body: {
      error:
        "Motion was updated since this page opened. Reload the page, then save again.",
      fields: [],
    },
  };
  it("refuses a deal's Next step date and Target close date from Add deal and Edit deal, and says to reload the page", async () => {
    for (const key of ["close_on", "next_step_on"]) {
      expect(
        await refused(
          await call(POST, "POST", ["records", "deals"], {
            name: "Acme pilot",
            company_id: a,
            [key]: "2026-11-30",
          }),
        ),
        `Add deal: ${key}`,
      ).toEqual(reload);
      expect(
        await refused(
          await call(PATCH, "PATCH", ["records", "deals", a], {
            next_step: "Send the invite",
            [key]: "2026-11-30",
          }),
        ),
        `Edit deal: ${key}`,
      ).toEqual(reload);
    }
  });
  it("tells a window opened before the dates went to reload, whatever its Add deal and Edit deal send", async () => {
    // What those forms sent before: both dates on every deal, empty or as
    // saved.
    const edit = {
      name: "Acme pilot",
      notes: "",
      company_id: a,
      value_cents: 450000,
      currency: "USD",
      next_step: "Call Bo on Friday",
    };
    const add = {
      name: "Northwind pilot",
      notes: "",
      company_id: null,
      person_ids: [b],
      value_cents: null,
      currency: "USD",
      next_step: null,
      next_step_on: null,
      close_on: null,
    };
    expect(
      await refused(
        await call(PATCH, "PATCH", ["records", "deals", b], {
          ...edit,
          next_step_on: null,
          close_on: null,
        }),
      ),
      "Edit deal, no dates saved",
    ).toEqual(reload);
    expect(
      await refused(
        await call(PATCH, "PATCH", ["records", "deals", b], {
          ...edit,
          next_step_on: "2026-10-30",
          close_on: "2026-11-30",
        }),
      ),
      "Edit deal, dates saved",
    ).toEqual(reload);
    expect(
      await refused(await call(POST, "POST", ["records", "deals"], add)),
      "Add deal from a person's page",
    ).toEqual(reload);
    // Fixing a box there wouldn't help, so the reload comes first.
    expect(
      await refused(
        await call(POST, "POST", ["records", "deals"], {
          ...add,
          currency: "US",
        }),
      ),
      "Add deal with a box to fix",
    ).toEqual(reload);
  });
  it("says only the general line for what no form shows, never what zod or the sender wrote", async () => {
    const unknown = await refused(
      await call(POST, "POST", ["records", "deals"], {
        name: "Acme pilot",
        "<b>value</b>": 5,
      }),
    );
    expect(unknown).toEqual({
      status: 400,
      body: { error: "Check the fields and try again.", fields: [""] },
    });
    // A deal's dates with something no form ever sent, or on a company,
    // aren't an old window's.
    expect(
      await refused(
        await call(POST, "POST", ["records", "deals"], {
          name: "Acme pilot",
          close_on: null,
          "<b>value</b>": 5,
        }),
      ),
    ).toEqual(unknown);
    expect(
      await refused(
        await call(PATCH, "PATCH", ["records", "companies", a], {
          next_step_on: null,
        }),
      ),
    ).toEqual(unknown);
    expect(
      await refused(
        await call(POST, "POST", ["records", "people", a, "snooze"], {
          until: "next Tuesday",
        }),
      ),
    ).toEqual({
      status: 400,
      body: { error: "Check the fields and try again.", fields: ["until"] },
    });
  });
});
