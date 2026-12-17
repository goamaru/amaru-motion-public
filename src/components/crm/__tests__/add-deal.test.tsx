/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { CrmProvider, useCrm } from "../CrmProvider";
import { RecordForm } from "../RecordForm";

/* Add deal and Edit deal, for a deal that is with a person rather than a
   company, and the deal's people and stage. */

const talia = { id: "00000000-0000-4000-8000-0000000000a1", name: "Talia Clark" };
const bo = { id: "00000000-0000-4000-8000-0000000000a2", name: "Bo Chen" };
const cy = { id: "00000000-0000-4000-8000-0000000000a3", name: "Cy Ward" };
const acme = { id: "00000000-0000-4000-8000-0000000000c1", name: "Acme" };
const dealId = "00000000-0000-4000-8000-0000000000d1";
const stages = [
  { key: "exploring", label: "Exploring", kind: "open" },
  { key: "meeting", label: "Meeting", kind: "open" },
  { key: "customer", label: "Customer", kind: "won" },
  { key: "parked", label: "Parked", kind: "parked" },
  { key: "not_a_fit", label: "Not a fit", kind: "lost" },
];
/** The stages Settings has now. */
let settingsStages = stages;
const requests: Array<{
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}> = [];
/** What PATCH answers; null: the deal as edited. */
let refusal: string | null = null;
/** A save the server refuses box by box, as the route answers a refused
 * body; null: saved. */
let refusedBoxes: { error: string; fields: string[] } | null = null;
const writes = () => requests.filter((r) => r.method !== "GET");
function wrap(children: ReactNode) {
  return render(
    <CrmProvider>
      <div id="crm-app">{children}</div>
    </CrmProvider>,
  );
}
/** Reloads the CRM the way the minute timer or window focus does. */
let reload: () => void = () => {};
function ReloadProbe() {
  const { invalidate } = useCrm();
  useEffect(() => {
    reload = invalidate;
  }, [invalidate]);
  return null;
}
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const saveButton = () => screen.getByRole("button", { name: "Save" });
/** Adds someone under People, once the list has them. */
async function addPerson(person: { id: string; name: string }) {
  await screen.findByRole("option", { name: person.name });
  fireEvent.change(screen.getByRole("combobox", { name: "Add a person" }), {
    target: { value: person.id },
  });
  await screen.findByRole("button", { name: `Remove ${person.name}` });
}
const stageBox = () => screen.getByLabelText("Stage");
const stageNames = () =>
  within(stageBox())
    .getAllByRole("option")
    .map((option) => option.textContent);
/** Waits for the stages from Settings. */
const stagesShown = () =>
  waitFor(() => expect(stageNames()).toContain("Meeting"));
beforeEach(() => {
  requests.length = 0;
  settingsStages = stages;
  refusal = null;
  refusedBoxes = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const path = String(url).replace("/api/crm/", "");
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body) : undefined;
      requests.push({ method, path, body });
      if (method === "PATCH" && refusal)
        return Response.json({ error: refusal }, { status: 400 });
      if (method !== "GET" && refusedBoxes)
        return Response.json(refusedBoxes, { status: 400 });
      const person = [talia, bo, cy].find(
        (p) => path === `records/people/${p.id}`,
      );
      const reply =
        method === "POST" && path === "records/deals"
          ? { id: dealId, name: body?.name }
          : method === "PATCH"
            ? { id: dealId, name: "Coaching" }
            : path === "settings"
              ? { config: { stages: settingsStages } }
              : path.startsWith("records/people?")
                ? { items: [talia, bo, cy], total: 3, nextCursor: null }
                : person
                  ? person
                  : path === `records/companies/${acme.id}`
                    ? acme
                    : { items: [], total: 0, nextCursor: null };
      return new Response(JSON.stringify(reply), {
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Add deal", () => {
  it("adds a deal with just a person, in one save", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="deals" onClose={close} />);
    type("Deal name", "Coaching");
    await addPerson(talia);
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({
      method: "POST",
      path: "records/deals",
      body: { name: "Coaching", company_id: null, person_ids: [talia.id] },
    });
  });

  it("waits for a company or a person before it can save", async () => {
    wrap(<RecordForm kind="deals" onClose={() => {}} />);
    type("Deal name", "Coaching");
    expect(saveButton()).toHaveProperty("disabled", true);
    await addPerson(talia);
    expect(saveButton()).toHaveProperty("disabled", false);
    // Taken off again, there's nobody.
    fireEvent.click(screen.getByRole("button", { name: "Remove Talia Clark" }));
    expect(saveButton()).toHaveProperty("disabled", true);
  });

  it("from a person's page, needs no company", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="deals" personId={talia.id} onClose={close} />);
    type("Deal name", "Coaching");
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()).toEqual([
      expect.objectContaining({
        path: "records/deals",
        body: expect.objectContaining({ person_ids: [talia.id] }),
      }),
    ]);
  });

  it("adds several people in one save", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="deals" personId={talia.id} onClose={close} />);
    // The person it was opened from is listed already, and names the deal.
    expect(
      await screen.findByRole("button", { name: "Remove Talia Clark" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByLabelText("Deal name")).toHaveProperty(
        "value",
        "Talia Clark",
      ),
    );
    await addPerson(bo);
    await addPerson(cy);
    fireEvent.click(screen.getByRole("button", { name: "Remove Cy Ward" }));
    expect(screen.queryByRole("button", { name: "Remove Cy Ward" })).toBeNull();
    // Picked twice, someone is listed once.
    await addPerson(bo);
    expect(
      screen.getAllByRole("button", { name: "Remove Bo Chen" }),
    ).toHaveLength(1);
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).toMatchObject({
      name: "Talia Clark",
      company_id: null,
      person_ids: [talia.id, bo.id],
    });
  });

  it("starts in any stage picked, however the deal is priced", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="deals" personId={talia.id} onClose={close} />);
    type("Deal name", "Coaching");
    await stagesShown();
    // Every stage in Settings, the first open one until another is picked.
    const every = ["Exploring", "Meeting", "Customer", "Parked", "Not a fit"];
    expect(stageNames()).toEqual(every);
    expect(stageBox()).toHaveProperty("value", "exploring");
    fireEvent.change(stageBox(), { target: { value: "customer" } });
    // How it's priced changes the Value box, not the stages or the one picked.
    fireEvent.click(
      screen.getByRole("radio", { name: "Ongoing, billed as you go" }),
    );
    expect(stageNames()).toEqual(every);
    expect(stageBox()).toHaveProperty("value", "customer");
    fireEvent.click(screen.getByRole("radio", { name: "One amount" }));
    expect(stageNames()).toEqual(every);
    expect(stageBox()).toHaveProperty("value", "customer");
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
    // One amount, so pricing isn't sent: a customer who paid once.
    expect(writes()[0].body).toMatchObject({ stage: "customer" });
    expect(writes()[0].body).not.toHaveProperty("pricing");
  });

  it("names the deal after the company or person it was opened from", async () => {
    // From a company's page, or a person's at a company: the company's name.
    wrap(<RecordForm kind="deals" companyId={acme.id} onClose={() => {}} />);
    await waitFor(() =>
      expect(screen.getByLabelText("Deal name")).toHaveProperty(
        "value",
        "Acme",
      ),
    );
    cleanup();
    // From the page of a person with no company: theirs, saved as it shows.
    const close = vi.fn();
    wrap(<RecordForm kind="deals" personId={talia.id} onClose={close} />);
    await waitFor(() =>
      expect(screen.getByLabelText("Deal name")).toHaveProperty(
        "value",
        "Talia Clark",
      ),
    );
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()[0].body).toMatchObject({ name: "Talia Clark" });
  });

  it("takes a Value typed like a rate, and waits for one it can read", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="deals" personId={talia.id} onClose={close} />);
    type("Deal name", "Coaching");
    type("Value", "4.500,00");
    expect(screen.getByLabelText("Value").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(
      screen.getByText("Check Value: type an amount, like 4500 or $4,500."),
    ).toBeTruthy();
    expect(saveButton()).toHaveProperty("disabled", true);
    type("Value", "$4,500");
    expect(
      screen.queryByText("Check Value: type an amount, like 4500 or $4,500."),
    ).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()[0].body).toMatchObject({ value_cents: 450000 });
  });

  it("offers four currencies and Other, which takes any three letters", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="deals" personId={talia.id} onClose={close} />);
    type("Deal name", "Coaching");
    const currency = screen.getByLabelText("Currency");
    expect(currency).toHaveProperty("value", "USD");
    expect(
      within(currency)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["USD", "EUR", "GBP", "CAD", "Other"]);
    fireEvent.change(currency, { target: { value: "other" } });
    const code = screen.getByRole("textbox", { name: "Three-letter code" });
    // Until it has three letters, Save waits and says why.
    expect(saveButton()).toHaveProperty("disabled", true);
    expect(
      screen.getByText("Check Currency: use three letters, like USD."),
    ).toBeTruthy();
    fireEvent.change(code, { target: { value: "mxn" } });
    expect(saveButton()).toHaveProperty("disabled", false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
    // The server saves it in capitals.
    expect(writes()[0].body).toMatchObject({ currency: "mxn" });
  });

  it("outlines each box the server refused, until it is changed", async () => {
    refusedBoxes = {
      error: "Check Next step: keep it to 3,000 characters.",
      fields: ["next_step", "notes"],
    };
    const close = vi.fn();
    wrap(<RecordForm kind="deals" personId={talia.id} onClose={close} />);
    type("Deal name", "Coaching");
    type("Next step", "Send the invite");
    type("Notes", "Fixed price");
    fireEvent.click(saveButton());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Check Next step: keep it to 3,000 characters.",
    );
    const outlined = (label: string) =>
      screen.getByLabelText(label).getAttribute("aria-invalid");
    expect(outlined("Next step")).toBe("true");
    expect(outlined("Notes")).toBe("true");
    expect(outlined("Deal name")).toBe("false");
    // Fixed, a box goes back to normal; the other stays outlined.
    type("Next step", "Send it");
    expect(outlined("Next step")).toBe("false");
    expect(outlined("Notes")).toBe("true");
    refusedBoxes = null;
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
  });

  it("won't save a company typed but never picked", async () => {
    wrap(<RecordForm kind="deals" personId={talia.id} onClose={() => {}} />);
    type("Deal name", "Coaching");
    fireEvent.change(
      screen.getByRole("combobox", { name: "Company (optional)" }),
      { target: { value: "Acm" } },
    );
    expect(saveButton()).toHaveProperty("disabled", true);
    // Cleared again, it's a deal with Talia.
    fireEvent.change(
      screen.getByRole("combobox", { name: "Company (optional)" }),
      { target: { value: "" } },
    );
    expect(saveButton()).toHaveProperty("disabled", false);
  });
});

describe("Edit deal", () => {
  const coaching = {
    id: dealId,
    name: "Coaching",
    company_id: acme.id,
    stage: "exploring",
  };

  it("can clear the company", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="deals" record={coaching} onClose={close} />);
    const company = screen.getByRole("combobox", {
      name: "Company (optional)",
    });
    await waitFor(() => expect(company).toHaveProperty("value", "Acme"));
    fireEvent.change(company, { target: { value: "" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()).toEqual([
      expect.objectContaining({
        method: "PATCH",
        path: `records/deals/${dealId}`,
        body: expect.objectContaining({ company_id: null }),
      }),
    ]);
  });

  it("moves the deal to the stage picked, and sends no stage when it stays", async () => {
    const close = vi.fn();
    wrap(<RecordForm kind="deals" record={coaching} onClose={close} />);
    await stagesShown();
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()[0].body).not.toHaveProperty("stage");
    cleanup();

    wrap(<RecordForm kind="deals" record={coaching} onClose={close} />);
    await stagesShown();
    // Any stage, as moving it by hand.
    fireEvent.change(stageBox(), { target: { value: "not_a_fit" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toMatchObject({
      method: "PATCH",
      path: `records/deals/${dealId}`,
      body: { stage: "not_a_fit" },
    });
  });

  it("outlines the Value and the Next step the server refused", async () => {
    refusedBoxes = {
      error: "Check Value: type an amount, like 4500 or $4,500.",
      fields: ["value_cents", "next_step"],
    };
    wrap(<RecordForm kind="deals" record={coaching} onClose={() => {}} />);
    type("Value", "$90,000,000,000");
    type("Next step", "x".repeat(3001));
    fireEvent.click(saveButton());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Check Value: type an amount, like 4500 or $4,500.",
    );
    expect(screen.getByLabelText("Value").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(
      screen.getByLabelText("Next step").getAttribute("aria-invalid"),
    ).toBe("true");
    type("Value", "$90,000");
    expect(screen.getByLabelText("Value").getAttribute("aria-invalid")).toBe(
      "false",
    );
  });

  it("doesn't undo a move made while it's open", async () => {
    // The deal's page brings its record up to date under the open form: every
    // minute, and on coming back to the window.
    const close = vi.fn();
    const form = (stage: string) => (
      <CrmProvider>
        <div id="crm-app">
          <RecordForm
            kind="deals"
            record={{ ...coaching, stage }}
            onClose={close}
          />
        </div>
      </CrmProvider>
    );
    const view = render(form("exploring"));
    await stagesShown();
    // The AI, or the board in another tab, moves it to Meeting meanwhile.
    view.rerender(form("meeting"));
    type("Next step", "Send the invite");
    fireEvent.click(saveButton());
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(writes()[0].body).toMatchObject({ next_step: "Send the invite" });
    expect(writes()[0].body).not.toHaveProperty("stage");
    cleanup();

    // A stage picked in the form still moves it, from wherever it is now.
    const moved = render(form("exploring"));
    await stagesShown();
    moved.rerender(form("meeting"));
    fireEvent.change(stageBox(), { target: { value: "customer" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1].body).toMatchObject({ stage: "customer" });
  });

  it("keeps its stage under its code once Settings no longer has it", async () => {
    wrap(
      <RecordForm
        kind="deals"
        record={{ ...coaching, stage: "pilot" }}
        onClose={() => {}}
      />,
    );
    await stagesShown();
    expect(stageBox()).toHaveProperty("value", "pilot");
    expect(stageNames()).toContain("pilot");
  });

  it("keeps what was typed when the stage picked has gone from Settings", async () => {
    refusal = "Choose one of your configured stages.";
    const close = vi.fn();
    wrap(<RecordForm kind="deals" record={coaching} onClose={close} />);
    await stagesShown();
    fireEvent.change(stageBox(), { target: { value: "meeting" } });
    type("Next step", "Send the proposal");
    fireEvent.click(saveButton());
    expect((await screen.findByRole("alert")).textContent).toBe(refusal);
    expect(close).not.toHaveBeenCalled();
    expect(stageBox()).toHaveProperty("value", "meeting");
    expect(screen.getByLabelText("Next step")).toHaveProperty(
      "value",
      "Send the proposal",
    );
    expect(saveButton()).toHaveProperty("disabled", false);
  });

  it("keeps the stage picked once a reload shows Settings no longer has it, rather than move the deal to another", async () => {
    refusal = "Choose one of your configured stages.";
    const close = vi.fn();
    wrap(
      <>
        <ReloadProbe />
        <RecordForm kind="deals" record={coaching} onClose={close} />
      </>,
    );
    await stagesShown();
    fireEvent.change(stageBox(), { target: { value: "meeting" } });
    // In another tab, Meeting is removed from Settings, as no deal is at it.
    settingsStages = stages.filter((s) => s.key !== "meeting");
    act(() => reload());
    await waitFor(() => expect(stageNames()).not.toContain("Meeting"));
    // Still picked, under its code, and Save is refused as the form says.
    expect(stageBox()).toHaveProperty("value", "meeting");
    fireEvent.click(saveButton());
    expect((await screen.findByRole("alert")).textContent).toBe(refusal);
    expect(writes()[0].body).toMatchObject({ stage: "meeting" });
    expect(close).not.toHaveBeenCalled();
  });
});
