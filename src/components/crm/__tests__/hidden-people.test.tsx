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
import { CrmProvider, RecordLink } from "../CrmProvider";
import { RecordForm } from "../RecordForm";

/* Ruling 3: the boxes that put someone on a deal find people Motion keeps
   hidden, marked "· hidden", but never anyone on Never track, and a deal's
   People lists everyone on it. */

const pilot = {
  id: "00000000-0000-4000-8000-0000000000d1",
  name: "Pilot",
  stage: "exploring",
  company_id: null,
  company_name: null,
  pricing: "fixed",
  value_cents: null,
  currency: "USD",
  revision: 1,
};
const shown = { hidden: false, hidden_reason: null };
const pat = {
  id: "00000000-0000-4000-8000-0000000000a1",
  name: "Pat Lee",
  ...shown,
};
const rae = {
  id: "00000000-0000-4000-8000-0000000000a2",
  name: "Rae Kim",
  ...shown,
};
// Hidden until the AI sorts her email.
const jane = {
  id: "00000000-0000-4000-8000-0000000000a3",
  name: "Jane Doe",
  hidden: true,
  hidden_reason: "unclassified",
};
// On Never track.
const eve = {
  id: "00000000-0000-4000-8000-0000000000a4",
  name: "Eve Stone",
  hidden: true,
  hidden_reason: "never_track",
};

type Call = { path: string; method: string; body: unknown };
let calls: Call[] = [];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const page = (items: unknown[]) => ({
  items,
  total: items.length,
  nextCursor: null,
});
const posted = (path: string) =>
  calls
    .filter((c) => c.method === "POST" && c.path === path)
    .map((c) => c.body);

beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/api/crm/", "");
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ path, method, body });
      if (method === "POST" && path === `deals/${pilot.id}/person`)
        return json({ ok: true, linked: 0, collects: true });
      if (method === "POST" && path === "records/deals")
        return json({ ...pilot, name: body.name });
      if (path === `records/deals/${pilot.id}`)
        return json({ ...pilot, followUps: [], stageEvents: [] });
      const person = [pat, rae, jane, eve].find(
        (p) => path === `records/people/${p.id}`,
      );
      if (person) return json(person);
      if (path === "settings")
        return json({
          config: {
            stages: [{ key: "exploring", label: "Exploring", kind: "open" }],
          },
        });
      // As the server lists people: hidden ones only when asked for them.
      if (path.startsWith("records/people?")) {
        const hidden = new URLSearchParams(path.split("?")[1]).get("hidden");
        const people = path.includes("dealId=")
          ? [pat, jane, eve]
          : [pat, rae, jane, eve];
        return json(
          page(hidden === "true" ? people : people.filter((p) => !p.hidden)),
        );
      }
      return json(page([]));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const openPilot = async () => {
  render(
    <CrmProvider>
      <div id="crm-app">
        <RecordLink kind="deals" id={pilot.id}>
          Open Pilot
        </RecordLink>
      </div>
    </CrmProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open Pilot" }));
  await screen.findByRole("heading", { name: "Pilot" });
};
/** The names a picker offers, once it has found Jane. */
const offered = async (box: HTMLElement) => {
  await within(box).findByRole("option", { name: "Jane Doe · hidden" });
  return within(box)
    .getAllByRole("option")
    .map((option) => option.textContent);
};

describe("people boxes find hidden people", () => {
  it("Link person's picker lists them, marked hidden, but not anyone on Never track", async () => {
    await openPilot();
    fireEvent.click(screen.getByRole("button", { name: "Link person" }));
    const dialog = screen.getByRole("dialog", {
      name: "Link a person to this deal",
    });
    const box = within(dialog).getByRole("combobox", { name: "Person" });
    expect(await offered(box)).toEqual([
      "Choose…",
      "Pat Lee",
      "Rae Kim",
      "Jane Doe · hidden",
    ]);
    fireEvent.change(box, { target: { value: jane.id } });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Link person" }),
    );
    await waitFor(() =>
      expect(posted(`deals/${pilot.id}/person`)).toEqual([
        { person_id: jane.id },
      ]),
    );
  });

  it("Add deal's People lists them, marked hidden, but not anyone on Never track", async () => {
    const close = vi.fn();
    render(
      <CrmProvider>
        <div id="crm-app">
          <RecordForm kind="deals" onClose={close} />
        </div>
      </CrmProvider>,
    );
    fireEvent.change(screen.getByLabelText("Deal name"), {
      target: { value: "Pilot" },
    });
    const box = screen.getByRole("combobox", { name: "Add a person" });
    expect(await offered(box)).toEqual([
      "Choose…",
      "Pat Lee",
      "Rae Kim",
      "Jane Doe · hidden",
    ]);
    fireEvent.change(box, { target: { value: jane.id } });
    await screen.findByRole("button", { name: "Remove Jane Doe" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(posted("records/deals")).toEqual([
      expect.objectContaining({ person_ids: [jane.id] }),
    ]);
  });

  it("a deal's People lists everyone on it, hidden people marked", async () => {
    await openPilot();
    await screen.findByRole("button", { name: "Jane Doe" });
    const row = (name: string) =>
      screen.getByRole("button", { name }).closest(".crm-related-row")!
        .textContent;
    expect(row("Pat Lee")).not.toContain("hidden");
    expect(row("Jane Doe")).toContain("Jane Doe · hidden");
    // Someone on Never track who is on the deal is listed too, as People
    // lists them with Include hidden.
    expect(row("Eve Stone")).toContain("Eve Stone · hidden");
    expect(
      screen.getByRole("heading", { name: /^People/ }).textContent,
    ).toContain("(3)");
  });
});
