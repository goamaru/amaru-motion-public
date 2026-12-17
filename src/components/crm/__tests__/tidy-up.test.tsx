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
import type { ReactNode } from "react";
import { CrmProvider } from "../CrmProvider";
import { CrmApp } from "../CrmApp";
import { TidyUp } from "../TidyUp";

/* Settings → Tidy up: the empty boxes past Edits froze, the names that only
   stand in for an address, and the company names read from websites, each
   with its count. One button applies what's ticked; the notice says what
   changed, with Undo. */

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const version = "2026-10-27 18:04:05.123456+00";
const everything = () => ({
  boxes: {
    people: [
      {
        id: id(1),
        name: "Jane Doe",
        boxes: ["title", "category", "notes"],
        version,
      },
      {
        id: id(2),
        name: "Bo Chen",
        boxes: ["relationship", "priority"],
        version,
      },
    ],
    companies: [
      { id: id(3), name: "Northwind Museum", boxes: ["description"], version },
    ],
    deals: [
      {
        id: id(4),
        name: "Training pilot",
        boxes: ["company_id", "value_cents"],
        version,
      },
    ],
  },
  names: [
    { id: id(5), name: "jdoe", email: "jdoe@acme.example", version },
    {
      id: id(6),
      name: "sam@beaconlabs.example",
      email: "sam@beaconlabs.example",
      version,
    },
  ],
  companies: [
    {
      id: id(7),
      name: "goacme.example",
      proposed_name: "Acme",
      version,
      namesake: null as string | null,
      asked: false,
    },
    {
      id: id(8),
      name: "northwind.gov",
      proposed_name: "City of Northwind",
      version,
      namesake: null as string | null,
      asked: false,
    },
  ],
  checking: 3,
  retrying: 0,
  paused: false,
});
const none = () => ({
  boxes: { people: [], companies: [], deals: [] },
  names: [],
  companies: [],
  checking: 0,
  retrying: 0,
  paused: false,
});
/** A name read while the list was shown. */
const beacon = {
  id: id(9),
  name: "beaconlabs.example",
  proposed_name: "Beacon Labs",
  version,
  namesake: null,
  asked: false,
};
type Call = { path: string; method: string; body: unknown };
let calls: Call[] = [];
let list: ReturnType<typeof everything> | ReturnType<typeof none>;
let applied: unknown;
let undone: unknown;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
beforeEach(() => {
  calls = [];
  list = everything();
  applied = {
    undo_id: id(99),
    boxes: 8,
    records: 4,
    names: 2,
    renamed: 1,
    kept: 1,
    skipped: 1,
  };
  undone = { ok: true, skipped: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/api/crm/", "");
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ path, method, body });
      if (path === "tidy-up" && method === "GET") return json(list);
      if (path === "tidy-up") {
        // What's left once it's tidied: a name read since.
        list = { ...none(), companies: [beacon] };
        return json(applied);
      }
      if (path === `tidy-up/${id(99)}/undo`) return json(undone);
      return json({ error: "Not in this test." }, 404);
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
const section = async () =>
  (await screen.findByRole("heading", { name: "Tidy up" })).closest("section")!;
const tick = (name: string | RegExp) =>
  screen.getByRole("checkbox", { name }) as HTMLInputElement;
/** The notice's words, without its buttons. */
const noticeText = (notice: HTMLElement) => notice.firstChild!.textContent;

describe("Settings → Tidy up", () => {
  it("shows each thing to tidy with its count, the empty boxes and every name ticked", async () => {
    wrap(<TidyUp />);
    const shown = within(await section());
    expect(tick("Let Motion fill in 8 empty boxes on 4 records").checked).toBe(
      true,
    );
    // By kind, each with a way to see which.
    const people = shown.getByText("People: 5 boxes on 2 people");
    expect(shown.getByText("Companies: 1 box on 1 company")).toBeTruthy();
    expect(shown.getByText("Deals: 2 boxes on 1 deal")).toBeTruthy();
    fireEvent.click(people);
    const jane = shown.getByRole("button", { name: "Jane Doe" });
    expect(jane.closest("div")!.textContent).toBe(
      "Jane DoeTitle, Category, Notes",
    );
    fireEvent.click(shown.getByText("Deals: 2 boxes on 1 deal"));
    expect(
      shown.getByRole("button", { name: "Training pilot" }).closest("div")!
        .textContent,
    ).toBe("Training pilotCompany, Value");
    // So are the stand-in names.
    expect(tick("Let their next email give 2 people a real name").checked).toBe(
      true,
    );
    fireEvent.click(shown.getByText("Show who"));
    expect(
      shown.getByRole("button", { name: "jdoe" }).closest("div")!.textContent,
    ).toBe("jdoejdoe@acme.example");
    // An address as a name isn't said twice.
    expect(
      shown
        .getByRole("button", { name: "sam@beaconlabs.example" })
        .closest("div")!.textContent,
    ).toBe("sam@beaconlabs.example");
    expect(tick("goacme.example → Acme").checked).toBe(true);
    expect(tick("northwind.gov → City of Northwind").checked).toBe(true);
    expect(
      shown.getByText("Motion is still reading 3 more companies' websites."),
    ).toBeTruthy();
    expect(
      shown.getByText(
        "Anything you leave unticked stays as it is, and isn't offered again.",
      ),
    ).toBeTruthy();
    // Nothing is sent until it's confirmed.
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("applies what's ticked, then says what changed, with Undo, and shows what's left", async () => {
    wrap(<TidyUp />);
    await section();
    fireEvent.click(tick("northwind.gov → City of Northwind"));
    fireEvent.click(screen.getByRole("button", { name: "Tidy up" }));
    const notice = await screen.findByRole("status");
    expect(noticeText(notice)).toBe(
      "Motion can now fill in 8 empty boxes on 4 records. 2 people will take a real name from their next email. Renamed 1 company. Left 1 record as it was. Skipped 1 record changed since this list loaded.",
    );
    expect(calls.filter((c) => c.method === "POST")).toEqual([
      {
        path: "tidy-up",
        method: "POST",
        body: {
          boxes: [
            {
              kind: "people",
              id: id(1),
              version,
              boxes: ["title", "category", "notes"],
            },
            {
              kind: "people",
              id: id(2),
              version,
              boxes: ["relationship", "priority"],
            },
            { kind: "companies", id: id(3), version, boxes: ["description"] },
            {
              kind: "deals",
              id: id(4),
              version,
              boxes: ["company_id", "value_cents"],
            },
          ],
          names: [
            { id: id(5), version },
            { id: id(6), version },
          ],
          companies: [{ id: id(7), version }],
          // The name left unticked is turned down.
          keep: { boxes: [], names: [], companies: [{ id: id(8), version }] },
        },
      },
    ]);
    // What's left: a name read since, ticked.
    const left = within(await section());
    await waitFor(() => expect(left.queryByText(/empty boxes/)).toBeNull());
    expect(tick("beaconlabs.example → Beacon Labs").checked).toBe(true);
    expect(
      screen.queryByRole("checkbox", { name: /City of Northwind/ }),
    ).toBeNull();
    const gets = calls.filter((c) => c.method === "GET").length;
    fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(calls.filter((c) => c.method === "POST").at(-1)).toEqual({
      path: `tidy-up/${id(99)}/undo`,
      method: "POST",
      body: {},
    });
    // Undone, the list loads again.
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "GET").length).toBeGreaterThan(
        gets,
      ),
    );
  });

  it("sends only the companies ticked when nothing else is", async () => {
    list = { ...none(), companies: everything().companies, checking: 0 };
    applied = {
      undo_id: id(99),
      boxes: 0,
      records: 0,
      names: 0,
      renamed: 2,
      skipped: 0,
    };
    wrap(<TidyUp />);
    await section();
    expect(screen.queryByText(/still reading/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tidy up" }));
    expect(noticeText(await screen.findByRole("status"))).toBe(
      "Renamed 2 companies.",
    );
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      boxes: [],
      names: [],
      companies: [
        { id: id(7), version },
        { id: id(8), version },
      ],
      keep: { boxes: [], names: [], companies: [] },
    });
  });

  it("lets the stand-in names go only when ticked: unticked, they're kept", async () => {
    wrap(<TidyUp />);
    await section();
    fireEvent.click(tick("Let their next email give 2 people a real name"));
    fireEvent.click(screen.getByRole("button", { name: "Tidy up" }));
    await screen.findByRole("status");
    const [sent] = calls.filter((c) => c.method === "POST");
    expect(sent.body).toMatchObject({
      names: [],
      keep: {
        names: [
          { id: id(5), version },
          { id: id(6), version },
        ],
      },
    });
    expect((sent.body as { boxes: unknown[] }).boxes).toHaveLength(4);
  });

  it("opens the empty boxes only when ticked: unticked, they're kept", async () => {
    wrap(<TidyUp />);
    await section();
    fireEvent.click(tick("Let Motion fill in 8 empty boxes on 4 records"));
    fireEvent.click(screen.getByRole("button", { name: "Tidy up" }));
    await screen.findByRole("status");
    const [sent] = calls.filter((c) => c.method === "POST");
    expect(sent.body).toMatchObject({
      boxes: [],
      keep: {
        boxes: [
          { kind: "people", id: id(1), version, boxes: ["title", "category", "notes"] },
          { kind: "people", id: id(2), version, boxes: ["relationship", "priority"] },
          { kind: "companies", id: id(3), version, boxes: ["description"] },
          { kind: "deals", id: id(4), version, boxes: ["company_id", "value_cents"] },
        ],
      },
    });
  });

  it("keeps everything as it is when nothing is ticked, so the section can go", async () => {
    applied = {
      undo_id: id(99),
      boxes: 0,
      records: 0,
      names: 0,
      renamed: 0,
      kept: 8,
      skipped: 0,
    };
    wrap(<TidyUp />);
    await section();
    const button = screen.getByRole("button", {
      name: "Tidy up",
    }) as HTMLButtonElement;
    fireEvent.click(tick("Let Motion fill in 8 empty boxes on 4 records"));
    fireEvent.click(tick("Let their next email give 2 people a real name"));
    fireEvent.click(tick("goacme.example → Acme"));
    fireEvent.click(tick("northwind.gov → City of Northwind"));
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(noticeText(await screen.findByRole("status"))).toBe(
      "Left 8 records as they were.",
    );
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
      boxes: [],
      names: [],
      companies: [],
      keep: {
        names: [
          { id: id(5), version },
          { id: id(6), version },
        ],
        companies: [
          { id: id(7), version },
          { id: id(8), version },
        ],
      },
    });
  });

  it("keeps Tidy up off once pressed until the list has loaded again", async () => {
    wrap(<TidyUp />);
    await section();
    // The list loads again only when this says so.
    let reload = () => {};
    const stub = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input).replace("/api/crm/", "");
      if (path === "tidy-up" && (init?.method ?? "GET") === "GET") {
        await new Promise<void>((resolve) => (reload = resolve));
        return json(list);
      }
      return stub(input, init);
    });
    const button = screen.getByRole("button", {
      name: "Tidy up",
    }) as HTMLButtonElement;
    fireEvent.click(button);
    await screen.findByRole("status");
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    reload();
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Tidy up" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
  });

  it("says when another company already has a proposed name, and where to make them one", async () => {
    list = everything();
    list.companies[0].namesake = "ACME";
    wrap(<TidyUp />);
    const shown = within(await section());
    expect(
      shown.getByText(
        "Motion already has a company called ACME. To make them one, use Merge duplicates below.",
      ),
    ).toBeTruthy();
    expect(
      shown.queryAllByText(/Motion already has a company called/),
    ).toHaveLength(1);
    // Still the user's call, ticked like the rest.
    expect(tick("goacme.example → Acme").checked).toBe(true);
  });

  it("sets apart the names Motion's AI gave, where a website gave none", async () => {
    list = everything();
    list.companies.push({
      id: id(9),
      name: "nvb.example",
      proposed_name: "Northwind Valley Bank",
      version,
      namesake: null,
      asked: true,
    });
    wrap(<TidyUp />);
    const shown = within(await section());
    // The websites' names first, under their own line.
    const sites = shown.getByText(
      "Motion read these companies' websites for the name each gives itself.",
    );
    const guessed = shown.getByText(
      "Motion couldn't get a name from this company's website, so its AI named it from the web address. Check it before you tidy up.",
    );
    const order = (a: Element, b: Element) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    const site = tick("goacme.example → Acme"),
      ai = tick("nvb.example → Northwind Valley Bank");
    expect(order(sites, site)).toBeTruthy();
    expect(order(site, guessed)).toBeTruthy();
    expect(order(guessed, ai)).toBeTruthy();
    // Ticked like the rest, and sent the same way.
    expect(ai.checked).toBe(true);
    fireEvent.click(shown.getByRole("button", { name: "Tidy up" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    const sent = calls.find((c) => c.method === "POST")!.body as { companies: unknown[] };
    expect(sent.companies).toContainEqual({
      id: id(9),
      version,
    });
  });

  it("says so of several names the AI gave, and says nothing of websites when it gave them all", async () => {
    list = {
      ...none(),
      companies: [
        { id: id(9), name: "nvb.example", proposed_name: "Northwind Valley Bank", version, namesake: null, asked: true },
        { id: id(10), name: "beaconlabs.example", proposed_name: "Beacon Labs", version, namesake: null, asked: true },
      ],
    };
    wrap(<TidyUp />);
    const shown = within(await section());
    expect(
      shown.getByText(
        "Motion couldn't get a name from these companies' websites, so its AI named them from their web addresses. Check them before you tidy up.",
      ),
    ).toBeTruthy();
    expect(shown.queryByText(/for the name (it|each) gives itself/)).toBeNull();
  });

  it("says Motion will read the websites once sync is on, while it can't", async () => {
    list = { ...none(), checking: 2, retrying: 1, paused: true };
    wrap(<TidyUp />);
    const shown = within(await section());
    expect(
      shown.getByText(
        "Motion will read the websites of 3 companies named after their web address once sync is on.",
      ),
    ).toBeTruthy();
  });

  it("tells the websites Motion couldn't open apart from those it's reading", async () => {
    list = { ...none(), checking: 1, retrying: 2 };
    wrap(<TidyUp />);
    expect(
      within(await section()).getByText(
        "Motion is reading the website of 1 company named after its web address. The name it gives will show here to confirm. Motion couldn't open 2 companies' websites and will try again in a few days.",
      ),
    ).toBeTruthy();
    cleanup();
    list = { ...none(), retrying: 1 };
    wrap(<TidyUp />);
    const shown = within(await section());
    expect(
      shown.getByText(
        "Motion couldn't open 1 company's website and will try again in a few days.",
      ),
    ).toBeTruthy();
    expect(shown.queryByRole("button", { name: "Tidy up" })).toBeNull();
  });

  it("says when everything had changed since the list loaded, with nothing to undo", async () => {
    applied = {
      undo_id: null,
      boxes: 0,
      records: 0,
      names: 0,
      renamed: 0,
      skipped: 2,
    };
    wrap(<TidyUp />);
    await section();
    fireEvent.click(screen.getByRole("button", { name: "Tidy up" }));
    const notice = await screen.findByRole("status");
    expect(noticeText(notice)).toBe(
      "Nothing changed. Skipped 2 records changed since this list loaded.",
    );
    expect(within(notice).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("says what Undo couldn't put back", async () => {
    undone = { ok: true, skipped: 1 };
    wrap(<TidyUp />);
    await section();
    fireEvent.click(screen.getByRole("button", { name: "Tidy up" }));
    const notice = await screen.findByRole("status");
    fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(noticeText(screen.getByRole("status"))).toBe(
        "Put back, but for 1 record changed since.",
      ),
    );
  });

  it("keeps the ticks and says why when the CRM refuses", async () => {
    applied = undefined;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = String(input).replace("/api/crm/", "");
      if (init?.method === "POST")
        return json({ error: "Check the fields and try again." }, 400);
      return path === "tidy-up" ? json(list) : json({}, 404);
    });
    wrap(<TidyUp />);
    await section();
    const gets = () =>
      vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "GET")
        .length;
    const loaded = gets();
    fireEvent.click(tick("goacme.example → Acme"));
    fireEvent.click(screen.getByRole("button", { name: "Tidy up" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Check the fields and try again.",
    );
    expect(tick("goacme.example → Acme").checked).toBe(false);
    expect(tick("northwind.gov → City of Northwind").checked).toBe(true);
    // The list loads again, to show anything changed since.
    await waitFor(() => expect(gets()).toBeGreaterThan(loaded));
  });

  it("only says so while companies are still being checked", async () => {
    list = { ...none(), checking: 1 };
    wrap(<TidyUp />);
    const shown = within(await section());
    expect(
      shown.getByText(
        "Motion is reading the website of 1 company named after its web address. The name it gives will show here to confirm.",
      ),
    ).toBeTruthy();
    expect(shown.queryByRole("button", { name: "Tidy up" })).toBeNull();
  });

  it("isn't there when there's nothing to tidy", async () => {
    list = none();
    wrap(<TidyUp />);
    await waitFor(() =>
      expect(calls.some((c) => c.path === "tidy-up")).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("heading", { name: "Tidy up" })).toBeNull();
  });

  it("comes right under Sync in CRM settings", async () => {
    const settings = {
      config: {
        sync_enabled: false,
        test_drive_done_at: null,
        ai_enabled: true,
        proactive_enabled: false,
        rhythm_days: [4, 7, 14],
        gone_quiet_days: 90,
        backfill_months: 12,
        ai_daily_limit: 3000,
        ai_daily_budget_usd: "1",
        ai_model: "gpt-6-luna",
        stages: [{ key: "exploring", label: "Exploring", kind: "open" }],
      },
      usage: {
        attempts: 0,
        unmeasured: 0,
        measured_usd: 0,
        reserved_usd: 0,
        input_tokens: "0",
        output_tokens: "0",
      },
      excluded: [],
      testDrive: null,
      sync: { state: null, queue: [], channels: [] },
    };
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input).replace("/api/crm/", "");
      if (path === "settings") return json(settings);
      if (path === "tidy-up") return json(list);
      return json({ error: "Not in this test." }, 404);
    });
    render(
      <CrmProvider>
        <CrmApp />
      </CrmProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    // So Today's "Open Settings", about sync, opens on Sync.
    const sync = (await screen.findByRole("heading", { name: "Sync" })).closest(
      "section",
    );
    expect((await section()).previousElementSibling).toBe(sync);
  });
});
