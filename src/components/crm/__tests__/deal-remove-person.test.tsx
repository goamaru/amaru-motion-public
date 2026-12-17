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

/* Remove next to each person on a deal: it asks whether their emails on the
   deal stay on it, and takes them off the deal either way. */

const acme = { id: "00000000-0000-4000-8000-0000000000c1", name: "Acme" };
const pilot = {
  id: "00000000-0000-4000-8000-0000000000d1",
  name: "Pilot",
  stage: "exploring",
  company_id: acme.id,
  company_name: "Acme",
  pricing: "fixed",
  value_cents: null,
  currency: "USD",
  revision: 1,
};
const pat = {
  id: "00000000-0000-4000-8000-0000000000a1",
  name: "Pat Lee",
  title: "Consultant",
};
const quinn = {
  id: "00000000-0000-4000-8000-0000000000a2",
  name: "Quinn Park",
  title: "VP Operations",
};

type Call = { path: string; method: string; body: unknown };
let calls: Call[] = [];
let people = [pat, quinn];
let answer: () => Response;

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
const sent = () =>
  calls
    .filter((c) => c.method === "POST" && c.path === `deals/${pilot.id}/person`)
    .map((c) => c.body);

beforeEach(() => {
  calls = [];
  people = [pat, quinn];
  answer = () => json({ ok: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/api/crm/", "");
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ path, method, body });
      if (method === "POST" && path === `deals/${pilot.id}/person`) {
        const response = answer();
        if (response.ok)
          people = people.filter((p) => p.id !== body.person_id);
        return response;
      }
      if (path === `records/deals/${pilot.id}`)
        return json({ ...pilot, followUps: [], stageEvents: [] });
      if (path === `records/companies/${acme.id}`)
        return json({ ...acme, followUps: [] });
      if (path === "settings")
        return json({
          config: {
            stages: [{ key: "exploring", label: "Exploring", kind: "open" }],
          },
        });
      if (path.startsWith("records/people?")) return json(page(people));
      return json(page([]));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = async (kind: "deals" | "companies", id: string, name: string) => {
  render(
    <CrmProvider>
      <div id="crm-app">
        <RecordLink kind={kind} id={id}>
          Open {name}
        </RecordLink>
      </div>
    </CrmProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: `Open ${name}` }));
  await screen.findByRole("heading", { name });
  await screen.findByRole("button", { name: "Quinn Park" });
};
const removing = async () => {
  await open("deals", pilot.id, "Pilot");
  fireEvent.click(screen.getByRole("button", { name: "Remove Pat Lee" }));
  return screen.getByRole("dialog", { name: "Take Pat Lee off Pilot" });
};

describe("Remove on a deal's people", () => {
  it("asks what happens to their emails, and Keep keeps them on the deal", async () => {
    const dialog = await removing();
    expect(within(dialog).getByText("Pat's new emails won't be added.")).toBeTruthy();
    expect(within(dialog).getByText("Pat's emails already on Pilot:")).toBeTruthy();
    expect(sent()).toEqual([]);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Keep them on Pilot" }),
    );

    await waitFor(() =>
      expect(sent()).toEqual([
        { person_id: pat.id, remove: true, keep_emails: true },
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Pat Lee" })).toBeNull(),
    );
    expect(
      screen.queryByRole("dialog", { name: "Take Pat Lee off Pilot" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Quinn Park" })).toBeTruthy();
  });

  it("Take them off asks the server to take their emails off too", async () => {
    const dialog = await removing();
    fireEvent.click(within(dialog).getByRole("button", { name: "Take them off" }));
    await waitFor(() =>
      expect(sent()).toEqual([
        { person_id: pat.id, remove: true, keep_emails: false },
      ]),
    );
  });

  it("Cancel leaves them on the deal", async () => {
    const dialog = await removing();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("dialog", { name: "Take Pat Lee off Pilot" }),
    ).toBeNull();
    expect(sent()).toEqual([]);
    expect(screen.getByRole("button", { name: "Pat Lee" })).toBeTruthy();
  });

  it("says why when they can't come off, and keeps the question open", async () => {
    answer = () =>
      json(
        {
          error:
            "Add a company or someone else to this deal before taking them off.",
        },
        400,
      );
    const dialog = await removing();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Keep them on Pilot" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Add a company or someone else to this deal before taking them off.",
    );
    expect(screen.getByRole("button", { name: "Pat Lee" })).toBeTruthy();
  });

  it("isn't offered on a company's people", async () => {
    await open("companies", acme.id, "Acme");
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  });
});
