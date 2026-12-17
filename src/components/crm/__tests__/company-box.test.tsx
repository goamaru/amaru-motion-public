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
import { CrmProvider } from "../CrmProvider";
import { RecordForm } from "../RecordForm";

/* The Company box on the deal and person forms: one box that searches as you
   type, and offers to add the company when Motion doesn't have it yet. */

const school = {
  id: "00000000-0000-4000-8000-0000000000c1",
  name: "Stonefield Medical School",
  website: "https://med.stonefield.example",
};
const newId = "00000000-0000-4000-8000-0000000000c2";
const typed = "Stonefield Medical School | Science Program";

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let failDeal = false;
/** What company search answers instead, for a test that needs more matches. */
let found: Array<{ id: string; name: string; website: string | null }> | null =
  null;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function stubServer() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
      calls.push({ url, method, body });
      if (method === "GET" && url.startsWith("/api/crm/records/companies?")) {
        const q = new URL(url, "http://x").searchParams.get("q") ?? "";
        const items =
          found ??
          (q && school.name.toLowerCase().includes(q.toLowerCase().slice(0, 7)) ? [school] : []);
        return json({ items, total: items.length, nextCursor: null });
      }
      if (method === "GET" && url === `/api/crm/records/companies/${school.id}`)
        return json(school);
      if (method === "POST" && url === "/api/crm/records/companies")
        return json({ id: newId, name: body.name, website: null });
      if (method === "POST" && url === "/api/crm/records/deals")
        return failDeal
          ? json({ error: "Configure an open stage before adding a deal." }, 400)
          : json({ id: "deal-1", ...body });
      if (method === "POST" && url === "/api/crm/records/people")
        return json({ id: "person-1", ...body });
      if (method === "PATCH" && url === "/api/crm/records/people/person-1")
        return json({ id: "person-1" });
      return json({ items: [], total: 0, nextCursor: null });
    }),
  );
}

function renderForm(props: Partial<Parameters<typeof RecordForm>[0]> = {}) {
  const onClose = vi.fn();
  render(
    <CrmProvider>
      <div id="crm-app" />
      <RecordForm kind="deals" onClose={onClose} {...props} />
    </CrmProvider>,
  );
  return { onClose };
}

const companyBox = () => screen.getByRole("combobox", { name: /company/i });
const save = () => screen.getByRole("button", { name: "Save" });
const posts = (path: string) =>
  calls.filter((c) => c.method === "POST" && c.url === `/api/crm/${path}`);

function type(value: string) {
  fireEvent.change(companyBox(), { target: { value } });
}

beforeEach(() => {
  calls = [];
  failDeal = false;
  found = null;
  stubServer();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Company box", () => {
  it("offers to add a company Motion doesn't have, and adds it when the deal is saved", async () => {
    const { onClose } = renderForm();
    fireEvent.change(screen.getByLabelText("Deal name"), {
      target: { value: "Career Coaching" },
    });
    type(typed);
    fireEvent.click(
      await screen.findByRole("option", { name: `Add “${typed}”` }),
    );
    expect(posts("records/companies")).toHaveLength(0);
    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // It goes by name with the deal, which adds it only if the deal saves.
    expect(posts("records/companies")).toHaveLength(0);
    const deal = posts("records/deals")[0]?.body;
    expect(deal).toMatchObject({
      name: "Career Coaching",
      company: { name: typed },
    });
    expect(deal).not.toHaveProperty("company_id");
  });

  it("lists matching companies with their website, and saves the one picked", async () => {
    const { onClose } = renderForm();
    fireEvent.change(screen.getByLabelText("Deal name"), {
      target: { value: "Career Coaching" },
    });
    type("Stonefield");
    const match = await screen.findByRole("option", {
      name: /Stonefield Medical School.*med\.stonefield\.example/,
    });
    fireEvent.click(match);
    expect(companyBox()).toHaveProperty("value", "Stonefield Medical School");
    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(posts("records/companies")).toHaveLength(0);
    expect(posts("records/deals")[0]?.body).toMatchObject({
      company_id: school.id,
    });
  });

  it("searches companies the sync found too, so it doesn't add a second copy", async () => {
    renderForm();
    type("Stonefield");
    await screen.findByRole("option", { name: /Stonefield Medical School/ });
    const search = calls.find((c) =>
      c.url.startsWith("/api/crm/records/companies?q=Stonefield"),
    );
    expect(search?.url).toContain("hidden=true");
  });

  it("doesn't offer to add a name that's already there", async () => {
    renderForm();
    type("stonefield medical school");
    await screen.findByRole("option", { name: /Stonefield Medical School/ });
    expect(screen.queryByRole("option", { name: /^Add “/ })).toBeNull();
  });

  it("doesn't offer to add a name listed spaced or punctuated another way, which the save would use", async () => {
    renderForm();
    type("Stonefield  Medical-School.");
    await screen.findByRole("option", { name: /Stonefield Medical School/ });
    expect(screen.queryByRole("option", { name: /^Add “/ })).toBeNull();
  });

  // Search also finds a name in notes and domains, A to Z, so eight others
  // can come before the company with the very name typed.
  const others = [
    "Acme",
    "Beacon Labs",
    "Cedar Health",
    "Delta Bio",
    "Echo Labs",
    "Fern Capital",
    "Granite Partners",
    "Northwind",
  ].map((name, i) => ({
    id: `00000000-0000-4000-8000-0000000001${i}0`,
    name,
    website: null,
  }));
  const options = () =>
    within(screen.getByRole("listbox"))
      .getAllByRole("option")
      .map((option) => option.textContent);

  it("lists the company with the name typed first, past eight others the search found, and picks it rather than add it", async () => {
    const stonefield = {
      id: "00000000-0000-4000-8000-0000000000c3",
      name: "Stonefield",
      website: null,
    };
    found = [...others, stonefield];
    const { onClose } = renderForm();
    fireEvent.change(screen.getByLabelText("Deal name"), {
      target: { value: "Career Coaching" },
    });
    type("stonefield");
    await screen.findByRole("option", { name: "Acme" });

    expect(options()).toEqual([
      "Stonefield",
      "Acme",
      "Beacon Labs",
      "Cedar Health",
      "Delta Bio",
      "Echo Labs",
      "Fern Capital",
      "Granite Partners",
    ]);
    fireEvent.click(screen.getByRole("option", { name: "Stonefield" }));
    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const deal = posts("records/deals")[0]?.body;
    expect(deal).toMatchObject({ company_id: stonefield.id });
    expect(deal).not.toHaveProperty("company");
  });

  it("lists both companies Motion has by the name typed, so the one meant can be picked", async () => {
    const copies = [
      { id: "00000000-0000-4000-8000-0000000000c3", name: "Stonefield" },
      { id: "00000000-0000-4000-8000-0000000000c4", name: "STONEFIELD" },
    ].map((company) => ({ ...company, website: null }));
    found = [...others, ...copies];
    const { onClose } = renderForm();
    fireEvent.change(screen.getByLabelText("Deal name"), {
      target: { value: "Career Coaching" },
    });
    type("Stonefield");
    await screen.findByRole("option", { name: "Acme" });

    expect(options()).toEqual([
      "Stonefield",
      "STONEFIELD",
      "Acme",
      "Beacon Labs",
      "Cedar Health",
      "Delta Bio",
      "Echo Labs",
      "Fern Capital",
    ]);
    fireEvent.click(screen.getByRole("option", { name: "STONEFIELD" }));
    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(posts("records/deals")[0]?.body).toMatchObject({
      company_id: copies[1].id,
    });
  });

  it("adds nothing when the form is cancelled", async () => {
    renderForm();
    type(typed);
    fireEvent.click(
      await screen.findByRole("option", { name: `Add “${typed}”` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(posts("records/companies")).toHaveLength(0);
  });

  it("keeps Save off until a company is picked, not just typed", async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText("Deal name"), {
      target: { value: "Career Coaching" },
    });
    type(typed);
    await screen.findByRole("option", { name: `Add “${typed}”` });
    expect(save()).toHaveProperty("disabled", true);
  });

  it("says to pick a row when a name is typed but not picked", async () => {
    renderForm({ kind: "people" });
    type(typed);
    await screen.findByRole("option", { name: `Add “${typed}”` });
    fireEvent.blur(companyBox());
    expect(
      screen.getByText("Pick a company from the list, or add it as new."),
    ).toBeTruthy();
    fireEvent.change(companyBox(), { target: { value: "" } });
    expect(
      screen.queryByText("Pick a company from the list, or add it as new."),
    ).toBeNull();
  });

  it("doesn't add the company twice when the deal fails and Save is pressed again", async () => {
    failDeal = true;
    renderForm();
    fireEvent.change(screen.getByLabelText("Deal name"), {
      target: { value: "Career Coaching" },
    });
    type(typed);
    fireEvent.click(
      await screen.findByRole("option", { name: `Add “${typed}”` }),
    );
    fireEvent.click(save());
    await screen.findByText("Configure an open stage before adding a deal.");
    fireEvent.click(save());
    await waitFor(() => expect(posts("records/deals")).toHaveLength(2));
    // Each try sends the name, and only a deal that saves adds the company.
    expect(posts("records/companies")).toHaveLength(0);
    for (const deal of posts("records/deals"))
      expect(deal.body).toMatchObject({ company: { name: typed } });
  });

  it("shows the company already on the deal by name", async () => {
    renderForm({ companyId: school.id });
    await waitFor(() =>
      expect(companyBox()).toHaveProperty("value", "Stonefield Medical School"),
    );
  });

  it("adds a new company from the Add person form too", async () => {
    const { onClose } = renderForm({ kind: "people" });
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Dana Reyes" },
    });
    type(typed);
    fireEvent.click(
      await screen.findByRole("option", { name: `Add “${typed}”` }),
    );
    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(posts("records/companies")).toHaveLength(0);
    expect(posts("records/people")[0]?.body).toMatchObject({
      company: { name: typed },
    });
  });

  it("sends a company typed in Edit with the record's own save too", async () => {
    const { onClose } = renderForm({
      kind: "people",
      record: { id: "person-1", name: "Dana Reyes" },
    });
    type(typed);
    fireEvent.click(
      await screen.findByRole("option", { name: `Add “${typed}”` }),
    );
    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(posts("records/companies")).toHaveLength(0);
    const edit = calls.find((c) => c.method === "PATCH")?.body;
    expect(edit).toMatchObject({
      name: "Dana Reyes",
      company: { name: typed },
    });
    expect(edit).not.toHaveProperty("company_id");
  });
});
