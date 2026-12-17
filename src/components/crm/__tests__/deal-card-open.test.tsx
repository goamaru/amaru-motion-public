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
import { useEffect } from "react";
import type { BoardBilling, Deal, Stage } from "@/lib/crm/types";
import { CrmProvider, useCrm, type RecordTarget } from "../CrmProvider";
import { DealsView } from "../DealsView";

/* A deal's board card opens the deal from anywhere on it, as its name does.
   Its links and its Stage list keep their own action, a drag only moves the
   deal, and a press that selects text in the card opens nothing. */

const ACME = "00000000-0000-4000-8000-0000000000c1",
  BEACON = "00000000-0000-4000-8000-0000000000c2",
  BO = "00000000-0000-4000-8000-0000000000a1",
  PILOT = "00000000-0000-4000-8000-0000000000d1",
  TRAINING = "00000000-0000-4000-8000-0000000000d2",
  RETAINER = "00000000-0000-4000-8000-0000000000d3";
const stages: Stage[] = [
  { key: "exploring", label: "Exploring", kind: "open" },
  { key: "meeting", label: "Meeting", kind: "open" },
];
// Left without its two dates, so it fits Deal both with and without them.
const deal = (more: Partial<Deal>) =>
  ({
    id: PILOT,
    name: "Acme pilot",
    company_id: ACME,
    company_name: "Acme",
    people: null,
    stage: "exploring",
    pricing: "fixed",
    value_cents: 450000,
    currency: "USD",
    next_step: "Send the proposal",
    notes: "",
    ai_summary: null,
    revision: 3,
    stage_user_changed_at: null,
    stage_evidence_at: null,
    archived_at: null,
    ...more,
  }) as Deal;
// One deal with a company, one with a person and no company, one ongoing.
const pilot = deal({});
const training = deal({
  id: TRAINING,
  name: "Team training",
  company_id: null,
  company_name: null,
  people: [{ id: BO, name: "Bo Chen" }],
  value_cents: 120000,
});
const retainer = deal({
  id: RETAINER,
  name: "Beacon Labs retainer",
  company_id: BEACON,
  company_name: "Beacon Labs",
  stage: "meeting",
  pricing: "ongoing",
  value_cents: null,
  next_step: "Agree the rates",
});
const retainerBilling: BoardBilling = {
  linked: true,
  summary: {
    stillOwedCents: 120000,
    overdueCount: 0,
    notBilledCents: 0,
    notBilledCount: 0,
    averageMonthlyCents: 160000,
    averageSince: "2026-08",
    billedSoFarCents: 480000,
    years: [],
    otherCurrencyIds: [],
  },
};
const board = {
  stages,
  totals: [
    { stage: "exploring", currency: "USD", count: 2, value_cents: "570000" },
    { stage: "meeting", currency: "USD", count: 1, value_cents: "0" },
  ],
  deals: [pilot, training, retainer],
  ongoing: 1,
  billing: { [RETAINER]: retainerBilling },
};
/** What a record opened from the board loads. */
const records: Record<string, unknown> = {
  [`records/deals/${PILOT}`]: { ...pilot, stageEvents: [] },
  [`records/deals/${TRAINING}`]: { ...training, stageEvents: [] },
  [`records/deals/${RETAINER}`]: { ...retainer, stageEvents: [] },
  [`records/companies/${ACME}`]: {
    id: ACME,
    name: "Acme",
    notes: "",
    website: null,
  },
  [`records/people/${BO}`]: {
    id: BO,
    name: "Bo Chen",
    identities: [],
    notes: "",
    draft_ids: [],
    deals: [],
  },
};

let requests: Array<{ path: string; body: unknown }> = [];
/** What the CRM has open, oldest first: each open adds one. */
let opened: RecordTarget[] = [];
function Opened() {
  const { history } = useCrm();
  useEffect(() => {
    opened = history;
  }, [history]);
  return null;
}
const showBoard = () =>
  render(
    <CrmProvider>
      <Opened />
      <div id="crm-app">
        <DealsView />
      </div>
    </CrmProvider>,
  );
const cardOf = async (name: string) =>
  (await screen.findByRole("button", { name })).closest(
    "article",
  ) as HTMLElement;
/** Closes the open record, as Escape does, and so gives back the board. */
async function closeRecord() {
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

beforeEach(() => {
  requests = [];
  opened = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/api/crm/", "");
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ path, body });
      const answer =
        path === "board"
          ? board
          : path === "settings"
            ? { config: { stages } }
            : path.endsWith("/stage")
              ? { ok: true }
              : path.includes("?")
                ? { items: [], total: 0, nextCursor: null }
                : records[path];
      // Anything else, such as an ongoing deal's billing, isn't asked about here.
      return answer === undefined
        ? Response.json({ error: "Not in this test." }, { status: 404 })
        : Response.json(answer);
    }),
  );
});
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
  document.body.style.overflow = "";
});

describe("A deal's board card", () => {
  it("opens the deal once from its padding, its value, its next step and the company line beside the link", async () => {
    showBoard();
    const card = await cardOf("Acme pilot");
    const spots = [
      card,
      within(card).getByText("$4,500"),
      within(card).getByText("Send the proposal"),
      card.querySelector(".crm-deal-who")!,
    ];
    for (const spot of spots) {
      fireEvent.click(spot);
      expect(opened).toEqual([{ kind: "deals", id: PILOT }]);
      await closeRecord();
    }
  });

  it("opens an ongoing deal from its billing lines", async () => {
    showBoard();
    const card = await cardOf("Beacon Labs retainer");
    fireEvent.click(within(card).getByText("Ongoing · avg $1,600 / mo"));
    expect(opened).toEqual([{ kind: "deals", id: RETAINER }]);
    await closeRecord();
    fireEvent.click(within(card).getByText("$1,200 still owed"));
    expect(opened).toEqual([{ kind: "deals", id: RETAINER }]);
  });

  it("opens the deal once from its name, still the card's one way in from the keyboard", async () => {
    showBoard();
    const name = await screen.findByRole("button", { name: "Acme pilot" });
    const card = name.closest("article")!;
    // The card itself takes no role and no tab stop: no control inside another.
    expect(card.getAttribute("role")).toBeNull();
    expect(card.getAttribute("tabindex")).toBeNull();
    fireEvent.click(name);
    expect(opened).toEqual([{ kind: "deals", id: PILOT }]);
    await screen.findByRole("heading", { name: "Acme pilot" });
    expect(screen.queryByRole("button", { name: "← Back" })).toBeNull();
  });

  it("leaves the company and people links to open only their own records", async () => {
    showBoard();
    const card = await cardOf("Acme pilot");
    fireEvent.click(within(card).getByRole("button", { name: "Acme" }));
    expect(opened).toEqual([{ kind: "companies", id: ACME }]);
    await screen.findByRole("heading", { name: "Acme" });
    await closeRecord();
    const other = await cardOf("Team training");
    fireEvent.click(within(other).getByRole("button", { name: "Bo Chen" }));
    expect(opened).toEqual([{ kind: "people", id: BO }]);
  });

  it("moves the deal from its Stage list without opening it", async () => {
    showBoard();
    const stage = await screen.findByLabelText("Stage for Acme pilot");
    // A browser clicks the list open before a choice changes it.
    fireEvent.click(stage);
    fireEvent.change(stage, { target: { value: "meeting" } });
    await waitFor(() =>
      expect(requests).toContainEqual({
        path: `deals/${PILOT}/stage`,
        body: { stage: "meeting", revision: 3 },
      }),
    );
    expect(opened).toEqual([]);
  });

  it("opens nothing when the press selects the card's text, and opens on the next click", async () => {
    showBoard();
    const card = await cardOf("Acme pilot");
    const value = within(card).getByText("$4,500");
    // The press starts with nothing selected and lets go with the value selected.
    fireEvent.pointerDown(value);
    const range = document.createRange();
    range.selectNodeContents(value);
    window.getSelection()!.addRange(range);
    fireEvent.click(value);
    expect(opened).toEqual([]);
    // Firefox and Chrome keep that selection through a click on a draggable
    // card, so the next click finds it still there, and opens the deal.
    fireEvent.pointerDown(value);
    fireEvent.click(value);
    expect(opened).toEqual([{ kind: "deals", id: PILOT }]);
  });

  it("moves the deal when it is dragged to another stage, and opens nothing", async () => {
    showBoard();
    const card = await cardOf("Acme pilot");
    const meeting = screen
      .getByRole("heading", { name: /^Meeting/ })
      .closest("section")!;
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
    };
    // The events Chrome, Firefox and Safari send for a drag: no mouseup and
    // no click after dragstart, wherever the drag lets go.
    fireEvent.pointerDown(card);
    fireEvent.mouseDown(card);
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.pointerCancel(card);
    fireEvent.drop(meeting, { dataTransfer });
    fireEvent.dragEnd(card, { dataTransfer });
    await waitFor(() =>
      expect(requests).toContainEqual({
        path: `deals/${PILOT}/stage`,
        body: { stage: "meeting", revision: 3 },
      }),
    );
    expect(opened).toEqual([]);
  });

  it("keeps the deal open after a double-click, whose second press lands on the backdrop", async () => {
    showBoard();
    const card = await cardOf("Acme pilot");
    fireEvent.click(card, { detail: 1 });
    await screen.findByRole("heading", { name: "Acme pilot" });
    // The record opens under the pointer, so the second press of the
    // double-click lands on its backdrop.
    const backdrop = document.querySelector("[data-crm-overlay]")!;
    fireEvent.mouseDown(backdrop, { detail: 2 });
    fireEvent.click(backdrop, { detail: 2 });
    expect(screen.getByRole("dialog")).toBeTruthy();
    // A press of its own on the backdrop still closes it.
    fireEvent.mouseDown(backdrop, { detail: 1 });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
