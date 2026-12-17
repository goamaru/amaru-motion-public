/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { CrmProvider, RecordLink } from "../CrmProvider";
import { RecordsView } from "../RecordsView";

/* A company Motion renamed from its website still shows the domain it was
   named after, in small text under its name. */

const acme = {
  id: "00000000-0000-4000-8000-0000000000c1",
  name: "Acme",
  domains: ["goacme.example"],
  notes: "",
  website: "https://goacme.example",
  people_count: 1,
};
const companies = [
  acme,
  // Still named after its domain: nothing to repeat under it.
  {
    id: "00000000-0000-4000-8000-0000000000c2",
    name: "northwind.gov",
    domains: ["northwind.gov"],
    notes: "",
    people_count: 1,
  },
  {
    id: "00000000-0000-4000-8000-0000000000c3",
    name: "Beacon Labs",
    domains: ["beaconlabs.example", "beaconlabs.org"],
    notes: "",
    people_count: 2,
  },
];

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace("/api/crm/", "");
      if (path === `records/companies/${acme.id}`) return json(acme);
      if (path.startsWith("records/companies?"))
        return json({ items: companies, total: 3, nextCursor: null });
      return json({ items: [], total: 0, nextCursor: null });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const wrap = (children: ReactNode) =>
  render(
    <CrmProvider>
      <div id="crm-app">{children}</div>
    </CrmProvider>,
  );

describe("a company's domain under its name", () => {
  it("shows in the Companies list, unless the company is named after it", async () => {
    wrap(<RecordsView kind="companies" />);
    const line = async (name: string) =>
      [
        ...(await screen.findByRole("button", { name })).closest("td")!
          .querySelectorAll("small"),
      ].map((small) => small.textContent);
    expect(await line("Acme")).toEqual(["goacme.example"]);
    expect(await line("northwind.gov")).toEqual([]);
    expect(await line("Beacon Labs")).toEqual([
      "beaconlabs.example · beaconlabs.org",
    ]);
  });

  it("shows on the company's page, under its name", async () => {
    wrap(
      <RecordLink kind="companies" id={acme.id}>
        Open it
      </RecordLink>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open it" }));
    const page = await screen.findByRole("dialog", { name: "CRM record" });
    const heading = await within(page).findByRole("heading", { name: "Acme" });
    expect(heading.nextElementSibling?.textContent).toBe("goacme.example");
  });
});
