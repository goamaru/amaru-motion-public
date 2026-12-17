/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AddToPipeline } from "@/components/email/add-to-pipeline";
import {
  DEAL_FIELDS,
  DEAL_SECTION,
  DEAL_SURFACES,
  type DealFieldKey,
} from "@/lib/crm/fields";
import type { EmailPipelinePreview, Stage } from "@/lib/crm/types";
import { CrmProvider } from "../CrmProvider";
import { dealStages, dealValues } from "../DealFields";
import { RecordForm } from "../RecordForm";
import type { UiRecord } from "../types";

/* Add deal, Edit deal and the New deal on an email's Add to pipeline card
   draw a deal's boxes from one field list (src/lib/crm/fields.ts). Each shows
   the boxes its row of DEAL_SURFACES names, with the list's labels, in the
   list's order, and Add deal and the card send the same deal for the same
   typed values. */

const stages: Stage[] = [
  { key: "exploring", label: "Exploring", kind: "open" },
  { key: "meeting", label: "Meeting", kind: "open" },
  { key: "customer", label: "Customer", kind: "won" },
  { key: "parked", label: "Parked", kind: "parked" },
  { key: "not_a_fit", label: "Not a fit", kind: "lost" },
];
const acme = { id: "00000000-0000-4000-8000-0000000000c1", name: "Acme" };
const ada = { email: "ada@acme.org", name: "Ada Lovelace" };
/** A Next step date and a Target close date saved before they left the
 * forms. Motion keeps them, unseen, so a deal's record can still have them. */
const savedDates = { close_on: "2026-11-30", next_step_on: "2026-10-30" };
const pilot: UiRecord = {
  id: "00000000-0000-4000-8000-0000000000d1",
  name: "Acme pilot",
  company_id: acme.id,
  stage: "exploring",
  pricing: "fixed",
  value_cents: 500000,
  currency: "USD",
  next_step: null,
  notes: "",
  ...savedDates,
};
// What the card opens with: the server sends every stage, as a new deal can
// start in any of them.
const preview: EmailPipelinePreview = {
  deal: null,
  people: [{ email: ada.email, person_id: null, name: null }],
  company: acme,
  domain: "acme.org",
  open_deals: [],
  person_deals: [],
  stages,
};

let writes: Array<{ path: string; body: Record<string, unknown> }>;
beforeEach(() => {
  writes = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = String(url).replace("/api/crm/", "");
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method !== "GET") writes.push({ path, body });
      if (path === "settings") return Response.json({ config: { stages } });
      if (path.startsWith("pipeline/email?")) return Response.json(preview);
      if (path === `records/companies/${acme.id}`) return Response.json(acme);
      if (method === "POST" && path === "records/deals")
        return Response.json({ id: "new-deal", ...body });
      if (method === "PATCH") return Response.json({ ...pilot, ...body });
      if (method === "POST" && path === "pipeline/email")
        return Response.json({
          deal_id: "new-deal",
          created_deal: true,
          attached: true,
          next_sync: false,
          earlier: 0,
          skipped: [],
        });
      return Response.json({ items: [], total: 0, nextCursor: null });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Surface = keyof typeof DEAL_SURFACES;
/** Opens a surface, once its stages have loaded, and gives its dialog. */
async function open(surface: Surface) {
  if (surface === "card") {
    render(
      <CrmProvider>
        <AddToPipeline threadId="t1" participants={[ada]} place="row" />
      </CrmProvider>,
    );
    const button = await screen.findByRole("button", {
      name: "Add to pipeline",
    });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
  } else
    render(
      <CrmProvider>
        <div id="crm-app" />
        <RecordForm
          kind="deals"
          {...(surface === "add" ? { companyId: acme.id } : { record: pilot })}
          onClose={() => {}}
        />
      </CrmProvider>,
    );
  const dialog = await screen.findByRole("dialog", {
    name: { add: "Add deal", edit: "Edit deal", card: "Add to pipeline" }[
      surface
    ],
  });
  await waitFor(() => expect(stageNames(dialog)).toContain("Meeting"));
  return dialog;
}
/** The boxes a form shows, by their labels, in order: each box's label and
 * each group's legend, but not the choices inside a group. */
const boxes = (form: HTMLElement) =>
  [...form.querySelectorAll("label, legend")]
    .filter((el) => el.tagName === "LEGEND" || !el.closest("fieldset"))
    .map((el) => el.textContent);
const label = (key: DealFieldKey) =>
  DEAL_FIELDS.find((field) => field.key === key)!.label;
const stageNames = (form: HTMLElement) =>
  within(within(form).getByLabelText("Stage"))
    .getAllByRole("option")
    .map((option) => option.textContent);
const ongoing = (form: HTMLElement) =>
  fireEvent.click(
    within(form).getByRole("radio", { name: "Ongoing, billed as you go" }),
  );

describe("one set of deal boxes", () => {
  it.each(["add", "edit", "card"] as const)(
    "%s shows the boxes its row of the surface table names, labelled and ordered as the field list says",
    async (surface) => {
      const dialog = await open(surface);
      const expected = DEAL_SURFACES[surface].fields.map(label);
      // The card's choice of deal is its own: it sits between People and the
      // new deal's boxes, which show while New deal is chosen.
      if (surface === "card") expected.splice(2, 0, "Deal");
      expect(boxes(dialog)).toEqual(expected);
      // Company's hint is the field list's on each.
      expect(
        within(dialog).getByText(
          DEAL_FIELDS.find((f) => f.key === "company_id")!.hint!,
        ),
      ).toBeTruthy();
    },
  );

  it.each(["add", "edit", "card"] as const)(
    "%s has no Next step date or Target close date, for a One amount or an Ongoing deal",
    async (surface) => {
      const dialog = await open(surface);
      for (const pricing of ["fixed", "ongoing"]) {
        if (pricing === "ongoing") ongoing(dialog);
        expect(boxes(dialog), pricing).not.toContain("Next step date");
        expect(boxes(dialog), pricing).not.toContain("Target close date");
        // Nor a box for any date: a deal's saved dates stay unseen.
        expect(dialog.querySelector('input[type="date"]'), pricing).toBeNull();
      }
    },
  );

  it.each(["add", "card"] as const)(
    "%s offers every stage for a new deal, however it's priced, and Ongoing hides Value",
    async (surface) => {
      const every = ["Exploring", "Meeting", "Customer", "Parked", "Not a fit"];
      const dialog = await open(surface);
      expect(stageNames(dialog)).toEqual(every);
      expect(within(dialog).getByLabelText("Stage")).toHaveProperty(
        "value",
        "exploring",
      );
      ongoing(dialog);
      expect(boxes(dialog)).not.toContain("Value");
      expect(
        within(dialog).getByText(
          "Ongoing deals use rates. Add them on the deal's page.",
        ),
      ).toBeTruthy();
      expect(stageNames(dialog)).toEqual(every);
    },
  );

  it("starts a new deal in the first open stage until another is picked, wherever Settings lists it", () => {
    // Settings takes stages in any order, so the first isn't always open.
    const parkedFirst: Stage[] = [
      { key: "parked", label: "Parked", kind: "parked" },
      ...stages.filter((s) => s.key !== "parked"),
    ];
    const start = dealStages(dealValues(), parkedFirst, "start");
    expect(start.offered.map((s) => s.key)).toEqual(
      parkedFirst.map((s) => s.key),
    );
    expect(start.chosen).toBe("exploring");
    expect(
      dealStages({ ...dealValues(), stage: "parked" }, parkedFirst, "start")
        .chosen,
    ).toBe("parked");
  });

  it("edit offers every stage, as moving a deal by hand does, and Ongoing hides Value there too", async () => {
    const dialog = await open("edit");
    expect(stageNames(dialog)).toEqual([
      "Exploring",
      "Meeting",
      "Customer",
      "Parked",
      "Not a fit",
    ]);
    expect(within(dialog).getByLabelText("Stage")).toHaveProperty(
      "value",
      "exploring",
    );
    ongoing(dialog);
    expect(boxes(dialog)).not.toContain("Value");
    expect(
      within(dialog).getByText(
        "Ongoing deals use rates. Add them on the deal's page.",
      ),
    ).toBeTruthy();
    expect(stageNames(dialog)).toContain("Customer");
  });

  /** Types the same deal into a form's boxes. */
  function typeDeal(form: HTMLElement, pricing: "fixed" | "ongoing") {
    const type = (box: string, value: string) =>
      fireEvent.change(within(form).getByLabelText(box), {
        target: { value },
      });
    if (pricing === "ongoing") ongoing(form);
    type("Deal name", "Acme training");
    type("Stage", pricing === "ongoing" ? "customer" : "meeting");
    if (pricing === "fixed") type("Value", "$4,500");
    type("Currency", "EUR");
    type("Next step", "Send the invite");
    type("Notes", "Training in November");
  }
  async function saved(form: HTMLElement, path: string) {
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(writes.filter((w) => w.path === path)).toHaveLength(1),
    );
    return writes.find((w) => w.path === path)!.body;
  }

  it.each([
    [
      "fixed",
      {
        name: "Acme training",
        stage: "meeting",
        value_cents: 450000,
        currency: "EUR",
        next_step: "Send the invite",
        notes: "Training in November",
      },
    ],
    [
      "ongoing",
      {
        name: "Acme training",
        pricing: "ongoing",
        stage: "customer",
        value_cents: null,
        currency: "EUR",
        next_step: "Send the invite",
        notes: "Training in November",
      },
    ],
  ] as const)(
    "Add deal and the card send the same %s deal for the same typed values",
    async (pricing, deal) => {
      const added = await open("add");
      typeDeal(added, pricing);
      const fromAdd = await saved(added, "records/deals");
      cleanup();

      const card = await open("card");
      typeDeal(card, pricing);
      const fromCard = (await saved(card, "pipeline/email")).deal;

      expect(fromCard).toEqual(deal);
      // Add deal sends the same deal, and who it is with besides.
      expect(fromAdd).toEqual({ ...deal, company_id: acme.id });
      expect(
        Object.keys(fromCard as object).every((key) =>
          DEAL_SECTION.includes(key as DealFieldKey),
        ),
      ).toBe(true);
    },
  );

  it("edit sends neither date back for a deal that has them saved", async () => {
    const dialog = await open("edit");
    fireEvent.change(within(dialog).getByLabelText("Next step"), {
      target: { value: "Send the invite" },
    });
    const sent = await saved(dialog, `records/deals/${pilot.id}`);
    expect(sent).toMatchObject({ next_step: "Send the invite" });
    expect(sent).not.toHaveProperty("close_on");
    expect(sent).not.toHaveProperty("next_step_on");
  });
});
