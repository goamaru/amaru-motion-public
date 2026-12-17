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

/* Link person on a deal: once they are on it, the notice says how many of
   their earlier conversations came with them, or that the deal's stage takes
   no email on its own. */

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
const pat = {
  id: "00000000-0000-4000-8000-0000000000a1",
  name: "Pat Lee",
  title: "Consultant",
};
const rae = {
  id: "00000000-0000-4000-8000-0000000000a3",
  name: "Rae Kim",
  title: "Director",
};

type Call = { path: string; method: string; body: unknown };
let calls: Call[] = [];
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
  answer = () => json({ ok: true, linked: 0, collects: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/api/crm/", "");
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ path, method, body });
      if (method === "POST" && path === `deals/${pilot.id}/person`)
        return answer();
      if (path === `records/deals/${pilot.id}`)
        return json({ ...pilot, followUps: [], stageEvents: [] });
      if (path === `records/people/${rae.id}`) return json(rae);
      if (path === "settings")
        return json({
          config: {
            stages: [{ key: "exploring", label: "Exploring", kind: "open" }],
          },
        });
      // The deal's people, and everyone the picker can find.
      if (path.startsWith("records/people?"))
        return json(page(path.includes("dealId=") ? [pat] : [pat, rae]));
      return json(page([]));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Opens Pilot and links Rae Kim to it. */
const linkRae = async () => {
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
  fireEvent.click(screen.getByRole("button", { name: "Link person" }));
  const dialog = screen.getByRole("dialog", {
    name: "Link a person to this deal",
  });
  await within(dialog).findByRole("option", { name: "Rae Kim" });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "Person" }), {
    target: { value: rae.id },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Link person" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Link a person to this deal" }),
    ).toBeNull(),
  );
  expect(sent()).toEqual([{ person_id: rae.id }]);
};

describe("Link person on a deal", () => {
  it.each([
    [{ linked: 2, collects: true }, "Linked. 2 earlier conversations joined the deal."],
    [{ linked: 1, collects: true }, "Linked. 1 earlier conversation joined the deal."],
    [{ linked: 0, collects: true }, "Linked. No earlier conversations joined the deal."],
    [
      { linked: 0, collects: false },
      "Linked. This deal's stage doesn't take email on its own, so add their emails with Add to pipeline.",
    ],
  ])("says what came with them: %j", async (result, said) => {
    answer = () => json({ ok: true, ...result });
    await linkRae();
    expect((await screen.findByRole("status")).firstChild!.textContent).toBe(
      said,
    );
  });

  it("closes without a notice when the server doesn't say", async () => {
    answer = () => json({ ok: true });
    await linkRae();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
