/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CrmProvider } from "../CrmProvider";
import { PersonBox, type PersonChoice } from "../map/PersonBox";

/* The Who box on the Add introduction line: search the people Motion has as
   you type, pick one, or add the typed name as a new person. */

type Row = {
  id: string;
  name: string;
  company_name?: string | null;
  hidden?: boolean;
  hidden_reason?: string | null;
};
let items: Row[] = [];
let urls: string[] = [];

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  items = [];
  urls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return json({ items, total: items.length, nextCursor: null });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  const onChange = vi.fn<(choice: PersonChoice | null) => void>();
  render(
    <CrmProvider>
      <div id="crm-app">
        <PersonBox label="Who" value={null} onChange={onChange} />
      </div>
    </CrmProvider>,
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Who" }), {
    target: { value: "ton" },
  });
  return onChange;
}

describe("PersonBox", () => {
  it("offers people that match and picks one", async () => {
    items = [
      {
        id: "p1",
        name: "Toni Merriman",
        company_name: "Mass. Business Roundtable",
      },
    ];
    const onChange = mount();
    fireEvent.click(await screen.findByRole("option", { name: /Toni Merriman/ }));
    expect(onChange).toHaveBeenLastCalledWith({
      id: "p1",
      name: "Toni Merriman",
    });
    expect(urls.some((u) => u.includes("hidden=true"))).toBe(true);
  });

  it("offers to add a name nobody has", async () => {
    const onChange = mount();
    fireEvent.change(screen.getByRole("combobox", { name: "Who" }), {
      target: { value: "Jerry Rourke" },
    });
    fireEvent.click(await screen.findByRole("option", { name: "Add “Jerry Rourke”" }));
    expect(onChange).toHaveBeenLastCalledWith({ name: "Jerry Rourke" });
  });

  it("doesn't offer to add a name someone already has", async () => {
    items = [{ id: "p2", name: "Jerry Rourke" }];
    mount();
    fireEvent.change(screen.getByRole("combobox", { name: "Who" }), {
      target: { value: "jerry rourke" },
    });
    await screen.findByRole("option", { name: /Jerry Rourke/ });
    expect(screen.queryByRole("option", { name: /^Add/ })).toBeNull();
  });

  it("leaves out people on Never track", async () => {
    items = [
      { id: "p3", name: "Tony Hidden", hidden: true, hidden_reason: "never_track" },
      { id: "p4", name: "Tony Shown" },
    ];
    mount();
    await screen.findByRole("option", { name: /Tony Shown/ });
    expect(screen.queryByRole("option", { name: /Tony Hidden/ })).toBeNull();
  });
});
