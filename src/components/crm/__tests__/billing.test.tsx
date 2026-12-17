/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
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
import { CrmProvider, RefreshNotice, useCrm } from "../CrmProvider";
import { DealBilling } from "../billing/DealBilling";
import { DealsView } from "../DealsView";
import { RecordForm } from "../RecordForm";
import { RecordsView } from "../RecordsView";
import { SyncSettings } from "../SyncSettings";
import type { UiRecord } from "../types";
import { money, moneyExact } from "../ui/Badges";
import type { WaveStatus } from "@/lib/crm/billing/status";
import { summarizeBilling } from "@/lib/crm/billing/summary";
import type {
  BillingSummary,
  BoardBilling,
  Deal,
  DealBilling as BillingData,
  DealInvoice,
  DealRate,
  DealWork,
  Stage,
  WaveLink,
} from "@/lib/crm/types";

// The harness of workspace.test.tsx: every request goes to `handler` and is
// recorded. A path nobody planned for answers 404 instead of an empty list.
let handler: (
  path: string,
  body: Record<string, unknown> | undefined,
  method: string,
) => unknown;
const requests: Array<{
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}> = [];
const config = {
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
  stages: [
    { key: "exploring", label: "Exploring", kind: "open" },
    { key: "meeting", label: "Meeting", kind: "open" },
  ],
};
const crmSettings = () => ({
  config: { ...config },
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
});
function wrap(children: ReactNode) {
  return render(
    <CrmProvider>
      <div id="crm-app">{children}</div>
    </CrmProvider>,
  );
}

// 10:42 in New York.
const CHECKED = "2026-10-17T14:42:00.000Z";
const amaru = { id: "biz-amaru", name: "Amaru" };
const side = { id: "biz-side", name: "Side Project LLC" };
const waveAnswer = (more: Partial<WaveStatus>): WaveStatus => ({
  connected: false,
  checkedAt: CHECKED,
  business: null,
  businesses: [],
  error: null,
  ...more,
});
/** What GET wave/status answers now. */
let wave: WaveStatus;
const connectedToAmaru = waveAnswer({
  connected: true,
  business: amaru,
  businesses: [amaru],
});

beforeEach(() => {
  requests.length = 0;
  wave = connectedToAmaru;
  handler = (path) => {
    if (path === "settings") return crmSettings();
    if (path === "wave/status") return wave;
    return Response.json(
      { error: `Nothing planned for ${path}` },
      { status: 404 },
    );
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init?: RequestInit) => {
      const path = String(url).replace("/api/crm/", "");
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const method = init?.method ?? "GET";
      requests.push({ method, path, body });
      // Settings' Skipped as sales pitches list has nothing to show here.
      const result = path.startsWith("pitches?")
        ? { items: [], total: 0 }
        : await handler(path, body, method);
      return result instanceof Response ? result : Response.json(result);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pickerName = "Wave business";
const waveRequests = () => requests.filter((r) => r.path === "wave/status");

describe("Wave in the CRM's sync settings", () => {
  it("shows the connected business", async () => {
    wrap(<SyncSettings />);

    expect(
      await screen.findByText("Connected to Amaru · checked 10:42"),
    ).toBeTruthy();
    // One business, picked on its own: nothing to choose.
    expect(screen.queryByRole("combobox", { name: pickerName })).toBeNull();
    expect(waveRequests()).toEqual([
      { method: "GET", path: "wave/status", body: undefined },
    ]);
  });

  it("names the business Wave says it reads, not the first one listed", async () => {
    wave = waveAnswer({
      connected: true,
      business: side,
      businesses: [amaru, side],
    });
    wrap(<SyncSettings />);

    await screen.findByText("Connected to Side Project LLC · checked 10:42");
    expect(screen.queryByText(/Connected to Amaru/)).toBeNull();
    // Chosen already, so no picker even though there are two to choose from.
    expect(screen.queryByRole("combobox", { name: pickerName })).toBeNull();
  });

  it("doesn't hold up the rest of the settings while Wave is being asked", async () => {
    let answer!: (status: WaveStatus) => void;
    const base = handler;
    handler = (path, body, method) =>
      path === "wave/status"
        ? new Promise<WaveStatus>((resolve) => (answer = resolve))
        : base(path, body, method);
    wrap(<SyncSettings />);

    expect(await screen.findByRole("heading", { name: "Sync" })).toBeTruthy();
    expect(await screen.findByText("Loading Wave status…")).toBeTruthy();
    answer(connectedToAmaru);

    await screen.findByText("Connected to Amaru · checked 10:42");
    expect(screen.queryByText("Loading Wave status…")).toBeNull();
  });

  it("shows the plain message when there's no key", async () => {
    wave = waveAnswer({ error: "no_token" });
    wrap(<SyncSettings />);

    expect(
      await screen.findByText("Connect Wave in Settings to bring in invoices."),
    ).toBeTruthy();
    expect(screen.queryByText(/Connected to/)).toBeNull();
    expect(screen.queryByRole("combobox", { name: pickerName })).toBeNull();
  });

  it.each([
    [
      "rejected",
      "Wave turned down the saved key. Paste a new one in Settings.",
    ],
    // The time Wave failed to answer: the check's own time, in New York.
    ["unavailable", "Wave didn't answer at 10:42."],
    [
      "not_found",
      "Wave shows no business for this key. Check the key in Settings.",
    ],
  ] as const)(
    "says what is wrong when Wave answers %s",
    async (error, text) => {
      wave = waveAnswer({ error });
      wrap(<SyncSettings />);

      expect(await screen.findByText(text)).toBeTruthy();
      expect(screen.queryByText(/Connected to/)).toBeNull();
      expect(screen.queryByRole("combobox", { name: pickerName })).toBeNull();
    },
  );

  it("says so when Wave's status can't be loaded at all", async () => {
    handler = (path) =>
      path === "wave/status"
        ? Response.json(
            { error: "CRM could not complete this request. Try again." },
            { status: 500 },
          )
        : crmSettings();
    wrap(<SyncSettings />);

    expect((await screen.findByRole("alert")).textContent).toBe(
      "CRM could not complete this request. Try again.",
    );
    expect(screen.queryByText(/Connected to/)).toBeNull();
    expect(screen.queryByText("Loading Wave status…")).toBeNull();
  });

  it("asks to choose a business when there are several", async () => {
    wave = waveAnswer({ error: "choose_business", businesses: [amaru, side] });
    wrap(<SyncSettings />);

    const picker = await screen.findByRole("combobox", { name: pickerName });
    expect(
      screen.getByText("Choose which Wave business Motion reads."),
    ).toBeTruthy();
    expect(
      within(picker)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Choose a business", "Amaru", "Side Project LLC"]);
    expect(screen.queryByText(/Connected to/)).toBeNull();
  });

  it("sits in its own section right after Sync", async () => {
    wrap(<SyncSettings />);

    await screen.findByText("Connected to Amaru · checked 10:42");
    expect(
      screen
        .getAllByRole("heading", { level: 2 })
        .slice(0, 3)
        .map((heading) => heading.textContent),
    ).toEqual(["Sync", "Wave", "Try it on my email"]);
    expect(
      screen.getByRole("heading", { name: "Wave" }).closest("section")
        ?.className,
    ).toBe("crm-settings-section");
  });

  it("saves the chosen business", async () => {
    wave = waveAnswer({ error: "choose_business", businesses: [amaru, side] });
    const base = handler;
    handler = (path, body, method) => {
      if (path !== "/api/settings") return base(path, body, method);
      // The Settings API answers with every setting; the key's is masked.
      wave = waveAnswer({
        connected: true,
        business: side,
        businesses: [amaru, side],
      });
      return {
        wave: [
          { key: "wave_access_token", value: "••••••••wxyz" },
          { key: "wave_business_id", value: "biz-side" },
        ],
      };
    };
    wrap(<SyncSettings />);

    fireEvent.change(
      await screen.findByRole("combobox", { name: pickerName }),
      { target: { value: "biz-side" } },
    );

    await screen.findByText("Connected to Side Project LLC · checked 10:42");
    const saves = requests.filter((r) => r.path === "/api/settings");
    expect(saves).toEqual([
      {
        method: "PUT",
        path: "/api/settings",
        body: { updates: [{ key: "wave_business_id", value: "biz-side" }] },
      },
    ]);
    // Checked again after the save, and the picker is gone.
    const save = requests.indexOf(saves[0]);
    const checks = waveRequests().map((r) => requests.indexOf(r));
    expect(checks).toHaveLength(2);
    expect(checks[1]).toBeGreaterThan(save);
    expect(screen.queryByRole("combobox", { name: pickerName })).toBeNull();
    // Only the business id was sent: never the key, masked or not.
    expect(JSON.stringify(requests)).not.toContain("wave_access_token");
  });

  it("holds the picker while the choice is being saved", async () => {
    wave = waveAnswer({ error: "choose_business", businesses: [amaru, side] });
    let saved!: () => void;
    const base = handler;
    handler = (path, body, method) =>
      path === "/api/settings"
        ? new Promise<unknown>((resolve) => {
            saved = () => {
              wave = waveAnswer({
                connected: true,
                business: amaru,
                businesses: [amaru, side],
              });
              resolve({});
            };
          })
        : base(path, body, method);
    wrap(<SyncSettings />);

    const picker = (await screen.findByRole("combobox", {
      name: pickerName,
    })) as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: "biz-amaru" } });
    await waitFor(() => expect(picker.disabled).toBe(true));
    // It shows what was chosen, not "Choose a business", while the save runs.
    expect(picker.value).toBe("biz-amaru");
    saved();

    await screen.findByText("Connected to Amaru · checked 10:42");
    expect(requests.filter((r) => r.path === "/api/settings")).toHaveLength(1);
  });

  it("keeps the choice showing while Wave is asked about it again", async () => {
    wave = waveAnswer({ error: "choose_business", businesses: [amaru, side] });
    let answer!: (status: WaveStatus) => void;
    const base = handler;
    handler = (path, body, method) => {
      if (path === "/api/settings") return {};
      // The first question was answered; the second waits for the test.
      if (path === "wave/status" && waveRequests().length > 1)
        return new Promise<WaveStatus>((resolve) => (answer = resolve));
      return base(path, body, method);
    };
    wrap(<SyncSettings />);

    const picker = (await screen.findByRole("combobox", {
      name: pickerName,
    })) as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: "biz-side" } });

    await waitFor(() => expect(waveRequests()).toHaveLength(2));
    // Saved, and Wave not yet heard from: the picker has not snapped back.
    expect(picker.value).toBe("biz-side");
    expect(picker.disabled).toBe(true);
    answer(
      waveAnswer({
        connected: true,
        business: side,
        businesses: [amaru, side],
      }),
    );

    await screen.findByText("Connected to Side Project LLC · checked 10:42");
    expect(screen.queryByRole("combobox", { name: pickerName })).toBeNull();
  });

  it("asks Wave once when it opens, once more after a choice, and not when the CRM reloads", async () => {
    let reload: () => void = () => {};
    let invalidate: () => void = () => {};
    function Probe() {
      const crm = useCrm();
      useEffect(() => {
        reload = crm.refresh;
        invalidate = crm.invalidate;
      }, [crm.refresh, crm.invalidate]);
      return null;
    }
    const settingsLoads = () =>
      requests.filter((r) => r.path === "settings").length;
    wave = waveAnswer({ error: "choose_business", businesses: [amaru, side] });
    const base = handler;
    handler = (path, body, method) => {
      if (path !== "/api/settings") return base(path, body, method);
      wave = waveAnswer({
        connected: true,
        business: amaru,
        businesses: [amaru, side],
      });
      return {};
    };
    wrap(
      <>
        <Probe />
        <SyncSettings />
      </>,
    );

    const picker = await screen.findByRole("combobox", { name: pickerName });
    expect(waveRequests()).toHaveLength(1);
    fireEvent.change(picker, { target: { value: "biz-amaru" } });
    await screen.findByText("Connected to Amaru · checked 10:42");
    expect(waveRequests()).toHaveLength(2);

    // The minute timer and window focus reload the CRM, and so does anything
    // saved. Wave is not asked again, and its line is left as it was.
    const line = screen.getByText("Connected to Amaru · checked 10:42");
    wave = { ...wave, checkedAt: "2026-10-17T14:43:00.000Z" };
    const before = settingsLoads();
    act(() => reload());
    await waitFor(() => expect(settingsLoads()).toBe(before + 1));
    act(() => invalidate());
    await waitFor(() => expect(settingsLoads()).toBe(before + 2));
    expect(waveRequests()).toHaveLength(2);
    expect(screen.getByText("Connected to Amaru · checked 10:42")).toBe(line);
    expect(screen.queryByText(/checked 10:43/)).toBeNull();
  });

  it("keeps the last answer and says so when asking again fails", async () => {
    wave = waveAnswer({ error: "choose_business", businesses: [amaru, side] });
    const base = handler;
    handler = (path, body, method) => {
      if (path === "/api/settings") return {};
      if (path === "wave/status" && waveRequests().length > 1)
        return Response.json(
          { error: "CRM could not complete this request. Try again." },
          { status: 500 },
        );
      return base(path, body, method);
    };
    wrap(<SyncSettings />);

    fireEvent.change(
      await screen.findByRole("combobox", { name: pickerName }),
      { target: { value: "biz-amaru" } },
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "CRM could not complete this request. Try again.",
    );
    // What was known stays, and the choice can be made again.
    expect(
      screen.getByText("Choose which Wave business Motion reads."),
    ).toBeTruthy();
    const picker = screen.getByRole("combobox", {
      name: pickerName,
    }) as HTMLSelectElement;
    await waitFor(() => expect(picker.disabled).toBe(false));
    expect(picker.value).toBe("");
  });

  it("keeps the choice open and says why when the business can't be saved", async () => {
    wave = waveAnswer({ error: "choose_business", businesses: [amaru, side] });
    const base = handler;
    handler = (path, body, method) =>
      path === "/api/settings"
        ? Response.json({ error: "Failed to update settings" }, { status: 500 })
        : base(path, body, method);
    wrap(<SyncSettings />);

    fireEvent.change(
      await screen.findByRole("combobox", { name: pickerName }),
      { target: { value: "biz-amaru" } },
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Failed to update settings",
    );
    // Nothing was saved, so there's nothing to check again, and it can be tried again.
    expect(waveRequests()).toHaveLength(1);
    const picker = screen.getByRole("combobox", {
      name: pickerName,
    }) as HTMLSelectElement;
    await waitFor(() => expect(picker.disabled).toBe(false));
    expect(picker.value).toBe("");
  });
});

describe("The deal form's pricing choice", () => {
  const crestmoor = {
    id: "00000000-0000-4000-8000-0000000000c1",
    name: "Crestmoor Medical School",
  };
  /** A deal as the record page hands it to the Edit form. */
  const deal = (more: Partial<UiRecord> = {}): UiRecord => ({
    id: "00000000-0000-4000-8000-0000000000d1",
    name: "MEDstudy partnership",
    company_id: crestmoor.id,
    stage: "exploring",
    pricing: "fixed",
    value_cents: 500000,
    currency: "USD",
    next_step: "Send the proposal",
    notes: "Met at the Learning Hub event.",
    ...more,
  });
  /** What the form sends about a deal, as the form builds it. */
  const sentAbout = (d: UiRecord) => ({
    name: d.name,
    notes: d.notes,
    company_id: d.company_id,
    currency: d.currency,
    next_step: d.next_step,
  });

  beforeEach(() => {
    const base = handler;
    handler = (path, body, method) => {
      if (method === "GET" && path === `records/companies/${crestmoor.id}`)
        return crestmoor;
      if (method === "POST" && path === "records/deals")
        return { id: "new-deal", ...body };
      if (method === "PATCH" && path.startsWith("records/deals/"))
        return { id: path.slice("records/deals/".length), ...body };
      return base(path, body, method);
    };
  });

  function openForm(props: Partial<Parameters<typeof RecordForm>[0]> = {}) {
    const onClose = vi.fn();
    wrap(<RecordForm kind="deals" onClose={onClose} {...props} />);
    return { onClose };
  }
  // The company's name and the stages arrive from their own requests; wait
  // for both so nothing lands after the test is done.
  const companyShown = () =>
    waitFor(() => {
      expect(screen.getByRole("combobox", { name: /company/i })).toHaveProperty(
        "value",
        crestmoor.name,
      );
      expect(
        within(screen.getByLabelText("Stage")).getAllByRole("option"),
      ).toHaveLength(2);
    });
  const oneAmount = () => screen.getByRole("radio", { name: "One amount" });
  const ongoing = () =>
    screen.getByRole("radio", { name: "Ongoing, billed as you go" });
  const save = () => screen.getByRole("button", { name: "Save" });
  const dealRequests = () =>
    requests.filter((r) => r.path.startsWith("records/deals"));
  const type = (label: string | RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("offers the two prices as one group of radios, One amount first", async () => {
    openForm({ companyId: crestmoor.id });
    await companyShown();

    const group = screen.getByRole("group", { name: "How it's priced" });
    const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => [r.labels?.[0]?.textContent, r.checked])).toEqual([
      ["One amount", true],
      ["Ongoing, billed as you go", false],
    ]);
    // One name, so the browser treats them as a single choice with arrow keys.
    expect(new Set(radios.map((r) => r.name)).size).toBe(1);
    expect(radios[0].name).not.toBe("");
  });

  it("a new ongoing deal sends no value", async () => {
    const { onClose } = openForm({ companyId: crestmoor.id });
    await companyShown();
    type("Deal name", "Learning Hub partnership");
    // Typed under One amount first, as someone might before changing their mind.
    type("Value", "5000");
    fireEvent.click(ongoing());

    // Value goes. Currency stays: rates and work are in the deal's currency.
    expect(screen.queryByLabelText("Value")).toBeNull();
    type(/^Currency/, "CAD");
    fireEvent.click(save());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(dealRequests()).toEqual([
      {
        method: "POST",
        path: "records/deals",
        body: {
          name: "Learning Hub partnership",
          notes: "",
          company_id: crestmoor.id,
          pricing: "ongoing",
          value_cents: null,
          currency: "CAD",
          next_step: null,
          stage: "exploring",
        },
      },
    ]);
  });

  it("switching an existing deal to ongoing sends pricing only", async () => {
    const before = deal();
    const { onClose } = openForm({ record: before });
    await companyShown();
    fireEvent.click(ongoing());
    fireEvent.click(save());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // The server turns the Value the deal has saved into its first rate, so the
    // form sends the usual fields and the new pricing, and no Value.
    expect(dealRequests()).toEqual([
      {
        method: "PATCH",
        path: `records/deals/${before.id}`,
        body: { ...sentAbout(before), pricing: "ongoing" },
      },
    ]);
    expect(dealRequests()[0].body).not.toHaveProperty("value_cents");
  });

  it("opens a one-amount deal on One amount, with its Value", async () => {
    openForm({ record: deal() });
    await companyShown();

    expect(oneAmount()).toHaveProperty("checked", true);
    expect(ongoing()).toHaveProperty("checked", false);
    expect(screen.getByLabelText("Value")).toHaveProperty("value", "5000");
  });

  it("opens an ongoing deal on Ongoing, with no Value but its Currency", async () => {
    openForm({
      record: deal({ pricing: "ongoing", value_cents: null, currency: "CAD" }),
    });
    await companyShown();

    expect(ongoing()).toHaveProperty("checked", true);
    expect(oneAmount()).toHaveProperty("checked", false);
    expect(screen.queryByLabelText("Value")).toBeNull();
    expect(screen.getByLabelText(/^Currency/)).toHaveProperty("value", "CAD");
  });

  it("never sends a value when an ongoing deal is edited", async () => {
    const before = deal({ pricing: "ongoing", value_cents: null });
    const { onClose } = openForm({ record: before });
    await companyShown();
    type("Next step", "Agree the rates");
    fireEvent.click(save());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // It is still ongoing, so there is no pricing change to send either.
    expect(dealRequests()).toEqual([
      {
        method: "PATCH",
        path: `records/deals/${before.id}`,
        body: { ...sentAbout(before), next_step: "Agree the rates" },
      },
    ]);
  });

  it("sends the Value, and no pricing, for a deal that stays one amount", async () => {
    const before = deal();
    const { onClose } = openForm({ record: before });
    await companyShown();
    type("Value", "6000.50");
    fireEvent.click(save());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(dealRequests()).toEqual([
      {
        method: "PATCH",
        path: `records/deals/${before.id}`,
        body: { ...sentAbout(before), value_cents: 600050 },
      },
    ]);
  });

  it("sends the Value, and no pricing, for a new one-amount deal", async () => {
    const { onClose } = openForm({ companyId: crestmoor.id });
    await companyShown();
    type("Deal name", "Career Coaching");
    type("Value", "1200");
    fireEvent.click(save());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(dealRequests()[0].body).toEqual({
      name: "Career Coaching",
      notes: "",
      company_id: crestmoor.id,
      value_cents: 120000,
      currency: "USD",
      next_step: null,
      stage: "exploring",
    });
  });

  it("keeps a typed Value while Ongoing is chosen, in case it is changed back", async () => {
    const { onClose } = openForm({ companyId: crestmoor.id });
    await companyShown();
    type("Deal name", "Career Coaching");
    type("Value", "7500");
    fireEvent.click(ongoing());
    fireEvent.click(oneAmount());

    expect(screen.getByLabelText("Value")).toHaveProperty("value", "7500");
    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(dealRequests()[0].body).toMatchObject({ value_cents: 750000 });
    expect(dealRequests()[0].body).not.toHaveProperty("pricing");
  });

  it("changing an ongoing deal back to one amount sends its Value", async () => {
    const before = deal({ pricing: "ongoing", value_cents: null });
    const { onClose } = openForm({ record: before });
    await companyShown();
    fireEvent.click(oneAmount());
    type("Value", "1200");
    fireEvent.click(save());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(dealRequests()).toEqual([
      {
        method: "PATCH",
        path: `records/deals/${before.id}`,
        body: { ...sentAbout(before), pricing: "fixed", value_cents: 120000 },
      },
    ]);
  });

  it("shows the server's own words when it refuses, and stays open", async () => {
    const refusal =
      "This deal already has billing in USD. Its currency can't change.";
    const base = handler;
    handler = (path, body, method) =>
      method === "PATCH"
        ? Response.json({ error: refusal }, { status: 409 })
        : base(path, body, method);
    const { onClose } = openForm({
      record: deal({ pricing: "ongoing", value_cents: null }),
    });
    await companyShown();
    type(/^Currency/, "EUR");
    fireEvent.click(save());

    expect((await screen.findByRole("alert")).textContent).toBe(refusal);
    expect(onClose).not.toHaveBeenCalled();
    // Nothing is lost: the choice is still there and it can be tried again.
    expect(ongoing()).toHaveProperty("checked", true);
    expect(save()).toHaveProperty("disabled", false);
  });

  it("asks before closing when only the price was changed", async () => {
    const { onClose } = openForm({ record: deal() });
    await companyShown();
    fireEvent.click(ongoing());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByText("You have not saved this yet.")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("Amounts that keep their cents", () => {
  it("reads whole dollars as money() does, and keeps cents money() rounds away", () => {
    for (const cents of [0, 15000, 120000, 100000000])
      expect(moneyExact(cents)).toBe(money(cents));
    expect(moneyExact(11250)).toBe("$112.50");
    expect(money(11250)).toBe("$113");
    expect(moneyExact(5)).toBe("$0.05");
    expect(moneyExact(123456)).toBe("$1,234.56");
    expect(moneyExact("11250")).toBe("$112.50");
  });

  it("uses the currency it is given, and says nothing for no amount", () => {
    expect(moneyExact(50000, "CAD")).toBe("CA$500");
    expect(moneyExact(50050, "CAD")).toBe("CA$500.50");
    expect(moneyExact(null)).toBe("—");
    expect(moneyExact(undefined)).toBe("—");
  });
});

describe("The deal page's billing section", () => {
  const DEAL = "00000000-0000-4000-8000-0000000000d1";
  // 10:50 in New York: eight minutes after the link was last read.
  const NOW = "2026-10-17T14:50:00.000Z";
  const READ = "2026-10-17T14:42:00.000Z";

  let seq = 0;
  const rate = (
    name: string,
    dollars: number,
    unit: DealRate["unit"] = "hour",
  ): DealRate => ({
    id: `rate-${name.toLowerCase()}`,
    deal_id: DEAL,
    name,
    amount_cents: dollars * 100,
    unit,
  });
  const work = (
    description: string,
    dollars: number,
    more: Partial<DealWork> = {},
  ): DealWork => {
    seq += 1;
    return {
      id: `work-${seq}`,
      deal_id: DEAL,
      worked_on: "2026-10-14",
      description,
      amount_cents: Math.round(dollars * 100),
      currency: "USD",
      rate_name: null,
      quantity: null,
      invoice_id: null,
      copied_at: null,
      ...more,
    };
  };
  const invoice = (
    number: string,
    date: string,
    dollars: number,
    owed: number,
    status = "PAID",
    more: Partial<DealInvoice> = {},
  ): DealInvoice => ({
    id: `inv-${number}`,
    deal_id: DEAL,
    wave_invoice_id: `wave-${number}`,
    wave_customer_id: "cust-1",
    customer_name: "Crestmoor Medical School",
    invoice_number: number,
    invoice_date: date,
    due_date: null,
    status,
    currency: "USD",
    total_cents: dollars * 100,
    paid_cents: (dollars - owed) * 100,
    due_cents: owed * 100,
    view_url: `https://next.waveapps.com/invoices/${number}`,
    lines: [],
    left_out: false,
    removed_at: null,
    ...more,
  });
  const link = (more: Partial<WaveLink> = {}): WaveLink => ({
    customer_id: "cust-1",
    customer_name: "Crestmoor Medical School",
    last_good_at: READ,
    last_error: null,
    last_error_at: null,
    ...more,
  });
  /** What the server sends for a deal. The summary is the real one, for today. */
  const billingOf = (
    parts: Partial<
      Pick<BillingData, "rates" | "work" | "invoices" | "links">
    > = {},
  ): BillingData => {
    const { rates = [], invoices = [], links = [link()] } = parts;
    const lines = parts.work ?? [];
    return {
      rates,
      work: lines,
      invoices,
      links,
      summary: summarizeBilling({
        currency: "USD",
        invoices,
        work: lines,
        today: "2026-10-17",
      }),
    };
  };
  // The Task 2 example: August and September paid, October sent and unpaid.
  const aug = () => invoice("1021", "2026-08-29", 1200, 0);
  const sep = () => invoice("1022", "2026-09-30", 2400, 0);
  const oct = () => invoice("1023", "2026-10-09", 1200, 1200, "VIEWED");
  // Three lines to bill: $150 + $200 + $100.
  const threeLines = () => [
    work("Coaching, J. Smith, 1 hr", 150),
    work("Workshop prep", 200, { worked_on: "2026-10-15" }),
    work("Intro call", 100, { worked_on: "2026-10-16" }),
  ];

  /** What GET deals/:id/billing answers now. */
  let current: BillingData;
  let reload: () => void = () => {};
  function ReloadProbe() {
    const { invalidate } = useCrm();
    useEffect(() => {
      reload = invalidate;
    }, [invalidate]);
    return null;
  }
  function mount(props: Partial<Parameters<typeof DealBilling>[0]> = {}) {
    return wrap(
      <>
        <ReloadProbe />
        <DealBilling
          dealId={DEAL}
          currency="USD"
          companyName="MEDstudy"
          {...props}
        />
      </>,
    );
  }
  /** Lets a test play the server: `serve` answers first, anything else falls through. */
  function serve(
    answer: (
      path: string,
      body: Record<string, unknown> | undefined,
      method: string,
    ) => unknown,
  ) {
    const base = handler;
    handler = (path, body, method) => {
      const result = answer(path, body, method);
      return result === undefined ? base(path, body, method) : result;
    };
  }
  beforeEach(() => {
    seq = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
    current = billingOf();
    const base = handler;
    handler = (path, body, method) =>
      method === "GET" && path === `deals/${DEAL}/billing`
        ? current
        : base(path, body, method);
  });
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(navigator, "clipboard");
  });

  const posts = () => requests.filter((r) => r.method !== "GET");
  const statusChecks = () => requests.filter((r) => r.path === "wave/status");
  const billingLoads = () =>
    requests.filter((r) => r.path === `deals/${DEAL}/billing`);
  const rowOf = (el: HTMLElement) => el.closest("li") as HTMLElement;
  const formNamed = (name: string) => screen.getByRole("form", { name });
  const press = (name: string | RegExp, scope?: HTMLElement) =>
    fireEvent.click(
      (scope ? within(scope) : screen).getByRole("button", { name }),
    );
  const fill = (scope: HTMLElement, label: string, value: string) =>
    fireEvent.change(within(scope).getByLabelText(label), {
      target: { value },
    });
  const field = (scope: HTMLElement, label: string) =>
    within(scope).getByLabelText(label) as HTMLInputElement;

  describe("Rates", () => {
    it("shows rates and leaves past work alone when one changes", async () => {
      current = billingOf({
        rates: [rate("Coaching", 150), rate("Workshop", 800, "flat")],
        work: [
          work("Coaching, J. Smith, 1 hr", 150, {
            rate_name: "Coaching",
            quantity: "1.00",
          }),
        ],
      });
      serve((path, body, method) => {
        if (method !== "POST" || path !== `deals/${DEAL}/rates`) return;
        current = {
          ...current,
          rates: current.rates.map((r) =>
            r.id === body?.id ? ({ ...r, ...body } as DealRate) : r,
          ),
        };
        return current.rates.find((r) => r.id === body?.id);
      });
      mount();

      expect(await screen.findByText("Coaching · $150 per hour")).toBeTruthy();
      expect(screen.getByText("Workshop · $800 flat")).toBeTruthy();
      press("Edit", rowOf(screen.getByText("Coaching · $150 per hour")));
      const form = formNamed("Edit rate");
      fill(form, "Amount", "175");
      press("Save", form);

      expect(await screen.findByText("Coaching · $175 per hour")).toBeTruthy();
      // The line entered at $150 keeps its amount, and no work was touched.
      const line = rowOf(screen.getByText("Coaching, J. Smith, 1 hr"));
      expect(within(line).getByText("$150")).toBeTruthy();
      expect(posts()).toEqual([
        {
          method: "POST",
          path: `deals/${DEAL}/rates`,
          body: {
            id: "rate-coaching",
            name: "Coaching",
            amount_cents: 17500,
            unit: "hour",
          },
        },
      ]);
    });

    it("adds a rate and removes one", async () => {
      current = billingOf({ rates: [rate("Coaching", 150)] });
      serve((path, body, method) => {
        if (method === "POST" && path === `deals/${DEAL}/rates`) {
          const added = { id: "rate-workshop", deal_id: DEAL, ...body };
          current = billingOf({
            rates: [...current.rates, added as DealRate],
          });
          return added;
        }
        if (method === "DELETE" && path === "rates/rate-coaching") {
          current = billingOf({
            rates: current.rates.filter((r) => r.id !== "rate-coaching"),
          });
          return { ok: true };
        }
      });
      mount();
      await screen.findByText("Coaching · $150 per hour");

      // With a rate on the list, the form waits until it is asked for.
      expect(screen.queryByRole("form", { name: "Add rate" })).toBeNull();
      press("Add a rate");
      const form = formNamed("Add rate");
      fill(form, "Name", "Workshop");
      fill(form, "Amount", "800");
      fill(form, "Charged", "flat");
      press("Add rate", form);

      expect(await screen.findByText("Workshop · $800 flat")).toBeTruthy();
      expect(screen.queryByRole("form", { name: "Add rate" })).toBeNull();
      expect(posts()).toEqual([
        {
          method: "POST",
          path: `deals/${DEAL}/rates`,
          body: { name: "Workshop", amount_cents: 80000, unit: "flat" },
        },
      ]);

      press("Remove", rowOf(screen.getByText("Coaching · $150 per hour")));
      await waitFor(() =>
        expect(screen.queryByText("Coaching · $150 per hour")).toBeNull(),
      );
      expect(posts().at(-1)).toEqual({
        method: "DELETE",
        path: "rates/rate-coaching",
        body: undefined,
      });
    });

    it("says there are no rates yet and offers the form straight away", async () => {
      current = billingOf({ work: threeLines() });
      serve((path, body, method) => {
        if (method === "POST" && path === `deals/${DEAL}/rates`) {
          const added = { id: "rate-coaching", deal_id: DEAL, ...body };
          current = { ...current, rates: [added as DealRate] };
          return added;
        }
      });
      mount();

      expect(
        await screen.findByText(
          "No rates yet. Add what you charge and the amount can fill in when you add work.",
        ),
      ).toBeTruthy();
      // To bill works without rates: no quick fill to offer.
      const addWork = formNamed("Add work");
      expect(within(addWork).queryByLabelText("Rate")).toBeNull();
      expect(within(addWork).queryByLabelText("Quantity")).toBeNull();

      const form = formNamed("Add rate");
      fill(form, "Name", "Coaching");
      fill(form, "Amount", "150");
      press("Add rate", form);

      expect(await screen.findByText("Coaching · $150 per hour")).toBeTruthy();
      expect(
        screen.queryByText(/^No rates yet\./),
      ).toBeNull();
      expect(posts()[0].body).toEqual({
        name: "Coaching",
        amount_cents: 15000,
        unit: "hour",
      });
      // Quick fill turns up once there is a rate to fill from.
      expect(within(formNamed("Add work")).getByLabelText("Rate")).toBeTruthy();
    });

    it("only takes a real name and amount", async () => {
      mount();
      const form = await screen.findByRole("form", { name: "Add rate" });
      const add = within(form).getByRole("button", { name: "Add rate" });
      expect(add).toHaveProperty("disabled", true);
      fill(form, "Name", "Coaching");
      fill(form, "Amount", "a lot");
      expect(add).toHaveProperty("disabled", true);
      // The field says it is the one that's wrong, and stops saying so once it's right.
      expect(field(form, "Amount").getAttribute("aria-invalid")).toBe("true");
      fill(form, "Amount", "150.555");
      expect(add).toHaveProperty("disabled", true);
      // A comma is a thousands separator, never a decimal point: 1,5 isn't 15.
      fill(form, "Amount", "1,5");
      expect(add).toHaveProperty("disabled", true);
      fill(form, "Amount", "$1,150.50");
      expect(add).toHaveProperty("disabled", false);
      expect(field(form, "Amount").getAttribute("aria-invalid")).toBe("false");
      fireEvent.click(add);
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0].body).toEqual({
        name: "Coaching",
        amount_cents: 115050,
        unit: "hour",
      });
    });
  });

  describe("To bill", () => {
    it("heads the list with what is not billed yet", async () => {
      current = billingOf({
        work: [
          ...threeLines(),
          work("Coaching, A. Lee, 1 hr", 150, { invoice_id: "inv-1023" }),
        ],
        invoices: [oct()],
      });
      mount();

      expect(
        await screen.findByText("$450 not billed yet · 3 lines"),
      ).toBeTruthy();
      // The line an invoice covers is not part of it, and says where it went.
      const billed = rowOf(screen.getByText("Coaching, A. Lee, 1 hr"));
      expect(within(billed).getByText("Billed on #1023")).toBeTruthy();
      expect(within(billed).queryByRole("button")).toBeNull();
    });

    it("counts one line, and says when nothing is waiting", async () => {
      current = billingOf({ work: [work("Intro call", 100)] });
      mount();
      expect(
        await screen.findByText("$100 not billed yet · 1 line"),
      ).toBeTruthy();
      cleanup();

      current = billingOf();
      mount();
      expect(await screen.findByText("Nothing to bill yet")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Copy for Wave" })).toBeNull();
    });

    it("adds work for today, with the amount typed in", async () => {
      serve((path, body, method) => {
        if (method === "POST" && path === `deals/${DEAL}/work`)
          return { id: "work-new", ...body };
      });
      mount();
      const form = await screen.findByRole("form", { name: "Add work" });

      expect(field(form, "Date").value).toBe("2026-10-17");
      fill(form, "What it was", "Strategy call, S. Rao");
      fill(form, "Amount", "37.5");
      press("Add work", form);

      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]).toEqual({
        method: "POST",
        path: `deals/${DEAL}/work`,
        body: {
          worked_on: "2026-10-17",
          description: "Strategy call, S. Rao",
          amount_cents: 3750,
        },
      });
      // What was typed goes once it is saved, ready for the next line.
      await waitFor(() => expect(field(form, "What it was").value).toBe(""));
      expect(field(form, "Amount").value).toBe("");
    });

    it("keeps what was typed when the line can't be added", async () => {
      serve((path, _body, method) => {
        if (method === "POST" && path === `deals/${DEAL}/work`)
          return Response.json(
            { error: "Make this deal ongoing first." },
            { status: 409 },
          );
      });
      mount();
      const form = await screen.findByRole("form", { name: "Add work" });
      fill(form, "What it was", "Strategy call");
      fill(form, "Amount", "100");
      press("Add work", form);

      expect((await screen.findByRole("alert")).textContent).toBe(
        "Make this deal ongoing first.",
      );
      expect(field(form, "What it was").value).toBe("Strategy call");
      expect(field(form, "Amount").value).toBe("100");
    });

    it("quick fill multiplies the rate", async () => {
      current = billingOf({
        rates: [rate("Coaching", 150), rate("Workshop", 800, "flat")],
      });
      serve((path, body, method) => {
        if (method === "POST" && path === `deals/${DEAL}/work`)
          return { id: "work-new", ...body };
      });
      mount();
      const form = await screen.findByRole("form", { name: "Add work" });

      // Picking a rate fills one unit of it; the quantity then scales it.
      fill(form, "Rate", "rate-coaching");
      expect(field(form, "Quantity").value).toBe("1");
      expect(field(form, "Amount").value).toBe("150");
      fill(form, "Quantity", "1.5");
      expect(field(form, "Amount").value).toBe("225");

      // The amount stays the line's own: it can be typed over.
      fill(form, "Amount", "230");
      fill(form, "What it was", "Coaching, J. Smith, 1.5 hr");
      press("Add work", form);

      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0].body).toEqual({
        worked_on: "2026-10-17",
        description: "Coaching, J. Smith, 1.5 hr",
        amount_cents: 23000,
        rate_name: "Coaching",
        quantity: 1.5,
      });
    });

    it("quick fill keeps cents exact", async () => {
      current = billingOf({
        rates: [rate("Coaching", 150), rate("Workshop", 800, "flat")],
      });
      mount();
      const form = await screen.findByRole("form", { name: "Add work" });

      fill(form, "Rate", "rate-coaching");
      fill(form, "Quantity", "0.75");
      expect(field(form, "Amount").value).toBe("112.50");
      fill(form, "Quantity", "1.15");
      expect(field(form, "Amount").value).toBe("172.50");
      // A flat rate by the unit it names.
      fill(form, "Rate", "rate-workshop");
      expect(field(form, "Amount").value).toBe("920");
      // A quantity typed with a decimal comma is refused, not read as 115.
      fill(form, "Quantity", "1,15");
      expect(field(form, "Amount").value).toBe("920");
      expect(field(form, "Quantity").getAttribute("aria-invalid")).toBe("true");
      fill(form, "Quantity", "1.15");
      fill(form, "Quantity", "");
      fill(form, "Amount", "800");
      expect(field(form, "Amount").value).toBe("800");
    });

    it("only adds a line with a description and a real amount", async () => {
      mount();
      const form = await screen.findByRole("form", { name: "Add work" });
      const add = within(form).getByRole("button", { name: "Add work" });
      expect(add).toHaveProperty("disabled", true);
      fill(form, "What it was", "Strategy call");
      expect(add).toHaveProperty("disabled", true);
      fill(form, "Amount", "12.345");
      expect(add).toHaveProperty("disabled", true);
      fill(form, "Amount", "12.34");
      expect(add).toHaveProperty("disabled", false);
      fill(form, "What it was", "   ");
      expect(add).toHaveProperty("disabled", true);
    });

    it("changes a line and deletes another", async () => {
      current = billingOf({ work: threeLines() });
      serve((path, body, method) => {
        if (method === "PATCH" && path.startsWith("work/"))
          return { id: path.slice(5), ...body };
        if (method === "DELETE" && path.startsWith("work/"))
          return { ok: true };
      });
      mount();
      const [first, second] = current.work;

      press("Edit", rowOf(await screen.findByText(first.description)));
      const form = formNamed("Edit work line");
      fill(form, "What it was", "Coaching, J. Smith, 90 min");
      fill(form, "Amount", "225");
      press("Save", form);
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]).toEqual({
        method: "PATCH",
        path: `work/${first.id}`,
        body: {
          worked_on: "2026-10-14",
          description: "Coaching, J. Smith, 90 min",
          amount_cents: 22500,
        },
      });
      await waitFor(() =>
        expect(screen.queryByRole("form", { name: "Edit work line" })).toBeNull(),
      );

      press("Delete", rowOf(screen.getByText(second.description)));
      await waitFor(() => expect(posts()).toHaveLength(2));
      expect(posts()[1]).toEqual({
        method: "DELETE",
        path: `work/${second.id}`,
        body: undefined,
      });
    });

    it("lets a change of mind about a line go without saving", async () => {
      current = billingOf({ work: threeLines() });
      mount();
      press("Edit", rowOf(await screen.findByText("Intro call")));
      fill(formNamed("Edit work line"), "What it was", "Something else");
      press("Cancel", formNamed("Edit work line"));

      expect(screen.queryByRole("form", { name: "Edit work line" })).toBeNull();
      expect(screen.getByText("Intro call")).toBeTruthy();
      expect(screen.queryByText("Something else")).toBeNull();
      expect(posts()).toEqual([]);
    });

    it("Copy for Wave copies the open lines and marks them", async () => {
      current = billingOf({
        work: [
          ...threeLines(),
          work("Coaching, A. Lee, 1 hr", 150, { invoice_id: "inv-1023" }),
        ],
        invoices: [oct()],
      });
      const order: string[] = [],
        written: string[] = [];
      const writeText = vi.fn(async (text: string) => {
        written.push(text);
        order.push("clipboard");
      });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      serve((path, _body, method) => {
        if (method === "POST" && path === `deals/${DEAL}/copied`) {
          order.push("marked");
          return { ok: true };
        }
      });
      mount();
      await screen.findByText("$450 not billed yet · 3 lines");

      press("Copy for Wave");

      expect(
        await screen.findByText(
          "Copied 3 lines. Paste them into a new Wave invoice.",
        ),
      ).toBeTruthy();
      // Only the open lines, one to a line, as date — what it was — amount.
      expect(written).toEqual([
        [
          "Oct 14 — Coaching, J. Smith, 1 hr — $150",
          "Oct 15 — Workshop prep — $200",
          "Oct 16 — Intro call — $100",
        ].join("\n"),
      ]);
      expect(posts()).toEqual([
        {
          method: "POST",
          path: `deals/${DEAL}/copied`,
          body: { work_ids: current.work.slice(0, 3).map((w) => w.id) },
        },
      ]);
      expect(order).toEqual(["clipboard", "marked"]);
    });

    it("writes cents into the copied lines, not rounded dollars", async () => {
      current = billingOf({
        work: [work("Coaching, S. Rao, 45 min", 112.5)],
      });
      const written: string[] = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            written.push(text);
          },
        },
      });
      serve((path, _body, method) => {
        if (method === "POST" && path === `deals/${DEAL}/copied`)
          return { ok: true };
      });
      mount();
      expect(
        await screen.findByText("$112.50 not billed yet · 1 line"),
      ).toBeTruthy();
      press("Copy for Wave");

      await screen.findByText(
        "Copied 1 line. Paste it into a new Wave invoice.",
      );
      expect(written).toEqual(["Oct 14 — Coaching, S. Rao, 45 min — $112.50"]);
    });

    it("says so, and marks nothing, when the clipboard won't take it", async () => {
      current = billingOf({ work: threeLines() });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: vi.fn(async () => {
            throw new DOMException("Blocked", "NotAllowedError");
          }),
        },
      });
      mount();
      await screen.findByText("$450 not billed yet · 3 lines");
      press("Copy for Wave");

      expect((await screen.findByRole("alert")).textContent).toBe(
        "Motion couldn't copy to the clipboard, so nothing was marked as copied.",
      );
      expect(posts()).toEqual([]);
    });

    it("says so when the browser has no clipboard at all", async () => {
      current = billingOf({ work: threeLines() });
      mount();
      await screen.findByText("$450 not billed yet · 3 lines");
      press("Copy for Wave");

      expect((await screen.findByRole("alert")).textContent).toBe(
        "Motion couldn't copy to the clipboard, so nothing was marked as copied.",
      );
      expect(posts()).toEqual([]);
    });

    it("tags the lines that were copied", async () => {
      current = billingOf({
        work: [
          work("Coaching, J. Smith, 1 hr", 150, { copied_at: READ }),
          work("Intro call", 100),
        ],
      });
      mount();
      const copied = rowOf(await screen.findByText("Coaching, J. Smith, 1 hr"));
      expect(within(copied).getByText("Copied for Wave")).toBeTruthy();
      expect(
        within(rowOf(screen.getByText("Intro call"))).queryByText(
          "Copied for Wave",
        ),
      ).toBeNull();
    });

    it("shows which rate and quantity a line was filled from", async () => {
      current = billingOf({
        rates: [rate("Coaching", 150)],
        work: [
          work("Coaching, J. Smith", 225, {
            rate_name: "Coaching",
            quantity: "1.50",
          }),
        ],
      });
      mount();
      const line = rowOf(await screen.findByText("Coaching, J. Smith"));
      expect(within(line).getByText("Coaching × 1.5")).toBeTruthy();
      expect(within(line).getByText("$225")).toBeTruthy();
    });
  });

  describe("Invoices", () => {
    it("groups invoices by year and month with the spec's copy", async () => {
      current = billingOf({ invoices: [oct(), sep(), aug()] });
      mount();

      expect(
        await screen.findByText("From Wave · synced 8 min ago"),
      ).toBeTruthy();
      expect(screen.getByText("$1,200 still owed")).toBeTruthy();
      expect(
        screen.getByText("2026 · $4,800 billed · $1,200 still owed"),
      ).toBeTruthy();
      expect(
        screen.getByText("Averaging $1,800 a month since August"),
      ).toBeTruthy();
      // Months with invoices, newest first, each with its total.
      expect(
        screen
          .getAllByRole("heading", { level: 4 })
          .map((heading) => heading.textContent),
      ).toEqual(["October · $1,200", "September · $2,400", "August · $1,200"]);
      // Each invoice: number, date, who it went to, status, amount, a link to it.
      const october = rowOf(screen.getByText("#1023"));
      expect(within(october).getByText("Oct 9")).toBeTruthy();
      expect(within(october).getByText("Crestmoor Medical School")).toBeTruthy();
      expect(within(october).getByText("Viewed")).toBeTruthy();
      expect(within(october).getByText("$1,200")).toBeTruthy();
      expect(
        within(october)
          .getByRole("link", { name: "View in Wave" })
          .getAttribute("href"),
      ).toBe("https://next.waveapps.com/invoices/1023");
      expect(
        within(rowOf(screen.getByText("#1021"))).getByText("Paid"),
      ).toBeTruthy();
    });

    it("counts the overdue invoices beside what is owed", async () => {
      current = billingOf({
        invoices: [
          invoice("1023", "2026-10-09", 1200, 1200, "OVERDUE"),
          sep(),
        ],
      });
      mount();
      expect(
        await screen.findByText("$1,200 still owed · 1 overdue"),
      ).toBeTruthy();
      expect(
        within(rowOf(screen.getByText("#1023"))).getByText("Overdue"),
      ).toBeTruthy();
    });

    it("puts the year in the average once the first invoice is from an earlier one", async () => {
      current = billingOf({
        invoices: [
          invoice("1030", "2026-09-05", 1400, 0),
          invoice("1001", "2025-08-12", 1400, 0),
        ],
      });
      mount();

      // 14 complete months, August 2025 to September 2026: $2,800 / 14.
      expect(
        await screen.findByText("Averaging $200 a month since August 2025"),
      ).toBeTruthy();
      expect(
        screen
          .getAllByRole("heading", { level: 3 })
          .map((heading) => heading.textContent),
      ).toEqual([
        "2026 · $1,400 billed · $0 still owed",
        "2025 · $1,400 billed · $0 still owed",
      ]);
    });

    it("says what is billed so far before there is a complete month", async () => {
      current = billingOf({
        invoices: [invoice("1023", "2026-10-09", 600, 600, "SENT")],
      });
      mount();
      expect(await screen.findByText("$600 billed so far")).toBeTruthy();
      expect(screen.queryByText(/Averaging/)).toBeNull();
    });

    it("files invoices by the date's own text, not by a time zone", async () => {
      // As a Date, "2026-10-01" is the evening of September 30 in Los Angeles
      // (and New York), and "2025-12-31" is a day earlier than it reads.
      const zone = process.env.TZ;
      process.env.TZ = "America/Los_Angeles";
      try {
        expect(new Date("2026-10-01").getMonth()).toBe(8);
        current = billingOf({
          invoices: [
            invoice("1050", "2026-10-01", 300, 300, "SENT"),
            invoice("1049", "2025-12-31", 400, 0),
          ],
        });
        mount();

        expect(
          await screen.findByText("2026 · $300 billed · $300 still owed"),
        ).toBeTruthy();
        expect(
          screen.getByText("2025 · $400 billed · $0 still owed"),
        ).toBeTruthy();
        // Each lands in its own month, under its own year.
        const october = screen.getByRole("heading", {
          name: "October · $300",
        }).parentElement as HTMLElement;
        const december = screen.getByRole("heading", {
          name: "December · $400",
        }).parentElement as HTMLElement;
        expect(within(october).getByText("#1050")).toBeTruthy();
        expect(within(october).getByText("Oct 1")).toBeTruthy();
        expect(within(december).getByText("#1049")).toBeTruthy();
        expect(within(december).getByText("Dec 31, 2025")).toBeTruthy();
        expect(
          screen
            .getAllByRole("heading", { level: 4 })
            .map((heading) => heading.textContent),
        ).toEqual(["October · $300", "December · $400"]);
        expect(
          screen.getByText("Averaging $40 a month since December 2025"),
        ).toBeTruthy();
      } finally {
        if (zone === undefined) delete process.env.TZ;
        else process.env.TZ = zone;
      }
    });

    it("shows no average and no billed-so-far line when no invoice counts", async () => {
      current = billingOf({
        invoices: [
          invoice("1024", "2026-10-14", 300, 300, "DRAFT"),
          invoice("1019", "2026-09-03", 500, 500, "OVERDUE", {
            left_out: true,
          }),
        ],
      });
      mount();

      // Both are listed, and neither is billed.
      const draft = rowOf(await screen.findByText("#1024"));
      expect(within(draft).getByText("Draft")).toBeTruthy();
      expect(
        within(rowOf(screen.getByText("#1019"))).getByText("Left out"),
      ).toBeTruthy();
      expect(screen.getByText("$0 still owed")).toBeTruthy();
      expect(
        screen.getByText("2026 · $0 billed · $0 still owed"),
      ).toBeTruthy();
      // So there is nothing to average, and nothing billed so far.
      expect(screen.queryByText(/Averaging/)).toBeNull();
      expect(screen.queryByText(/billed so far/)).toBeNull();
    });

    it("shows Not sent for a saved invoice", async () => {
      current = billingOf({
        invoices: [invoice("1024", "2026-10-12", 600, 600, "SAVED")],
      });
      mount();

      const row = rowOf(await screen.findByText("#1024"));
      expect(within(row).getByText("Not sent")).toBeTruthy();
      expect(within(row).queryByText("Saved")).toBeNull();
      // An approved invoice is billed and owed, even though it hasn't gone out.
      expect(screen.getByText("$600 still owed")).toBeTruthy();
      expect(
        screen.getByText("2026 · $600 billed · $600 still owed"),
      ).toBeTruthy();
    });

    it.each([
      ["SENT", "Sent"],
      ["VIEWED", "Viewed"],
      ["PARTIAL", "Partly paid"],
      ["PAID", "Paid"],
      ["OVERPAID", "Overpaid"],
      ["OVERDUE", "Overdue"],
      ["UNPAID", "Unpaid"],
    ])("calls %s %s", async (status, chip) => {
      current = billingOf({
        invoices: [invoice("1023", "2026-10-09", 600, 0, status)],
      });
      mount();
      const row = rowOf(await screen.findByText("#1023"));
      expect(within(row).getByText(chip)).toBeTruthy();
    });

    it("lists a draft without counting it or offering Match work", async () => {
      current = billingOf({
        invoices: [
          invoice("1024", "2026-10-14", 300, 300, "DRAFT"),
          invoice("1023", "2026-10-09", 1200, 0),
        ],
        work: threeLines(),
      });
      mount();

      const draft = rowOf(await screen.findByText("#1024"));
      expect(within(draft).getByText("Draft")).toBeTruthy();
      expect(
        within(draft).queryByRole("button", { name: "Match work" }),
      ).toBeNull();
      // Not in any total.
      expect(screen.getByText("$0 still owed")).toBeTruthy();
      expect(
        screen.getByText("2026 · $1,200 billed · $0 still owed"),
      ).toBeTruthy();
      expect(
        within(rowOf(screen.getByText("#1023"))).getByRole("button", {
          name: "Match work",
        }),
      ).toBeTruthy();
    });

    it("expands an invoice to show its lines", async () => {
      current = billingOf({
        invoices: [
          invoice("1023", "2026-10-09", 1200, 0, "PAID", {
            lines: [
              {
                description: "Coaching, J. Smith, 1 hr",
                quantity: "1",
                total_cents: 15000,
              },
              {
                description: "Workshop prep",
                quantity: "2.5",
                total_cents: 25000,
              },
            ],
          }),
        ],
      });
      mount();
      const row = rowOf(await screen.findByText("#1023"));
      const lines = within(row).getByText("2 lines");
      expect(lines.tagName).toBe("SUMMARY");
      expect(within(row).getByText("Coaching, J. Smith, 1 hr")).toBeTruthy();
      expect(within(row).getByText("Workshop prep × 2.5")).toBeTruthy();
      expect(within(row).getByText("$250")).toBeTruthy();
    });

    it("leave out and count it toggle", async () => {
      current = billingOf({ invoices: [oct(), sep(), aug()] });
      serve((path, body, method) => {
        if (method !== "POST" || path !== "invoices/inv-1023/left-out") return;
        current = billingOf({
          invoices: [
            invoice("1023", "2026-10-09", 1200, 1200, "VIEWED", {
              left_out: body?.left_out === true,
            }),
            sep(),
            aug(),
          ],
        });
        return { ok: true };
      });
      mount();
      await screen.findByText("$1,200 still owed");

      press("Leave out", rowOf(screen.getByText("#1023")));

      // Still listed, marked, and out of every total.
      await screen.findByRole("button", { name: "Count it" });
      const row = rowOf(screen.getByText("#1023"));
      expect(within(row).getByText("Left out")).toBeTruthy();
      expect(within(row).queryByRole("button", { name: "Leave out" })).toBeNull();
      expect(
        within(row).queryByRole("button", { name: "Match work" }),
      ).toBeNull();
      expect(screen.getByText("$0 still owed")).toBeTruthy();
      expect(
        screen.getByText("2026 · $3,600 billed · $0 still owed"),
      ).toBeTruthy();
      expect(
        screen.getByText("Averaging $1,800 a month since August"),
      ).toBeTruthy();

      press("Count it", row);
      await waitFor(() =>
        expect(
          within(rowOf(screen.getByText("#1023"))).getByRole("button", {
            name: "Leave out",
          }),
        ).toBeTruthy(),
      );
      expect(screen.getByText("$1,200 still owed")).toBeTruthy();
      expect(
        screen.getByText("2026 · $4,800 billed · $1,200 still owed"),
      ).toBeTruthy();
      expect(posts().map((r) => [r.path, r.body])).toEqual([
        ["invoices/inv-1023/left-out", { left_out: true }],
        ["invoices/inv-1023/left-out", { left_out: false }],
      ]);
    });

    it("lists invoices in another currency apart and never adds them in", async () => {
      current = billingOf({
        invoices: [
          invoice("1040", "2026-09-03", 500, 500, "SENT", { currency: "CAD" }),
          invoice("1023", "2026-10-09", 1200, 1200, "VIEWED"),
        ],
      });
      mount();

      const apart = await screen.findByRole("heading", {
        name: "In other currencies",
      });
      const row = rowOf(screen.getByText("#1040"));
      expect(within(row).getByText("CA$500")).toBeTruthy();
      expect(apart.compareDocumentPosition(row)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      // The totals are the deal's own currency alone.
      expect(screen.getByText("$1,200 still owed")).toBeTruthy();
      expect(
        screen.getByText("2026 · $1,200 billed · $1,200 still owed"),
      ).toBeTruthy();
      expect(
        within(row).queryByRole("button", { name: "Match work" }),
      ).toBeNull();
    });

    it("reads its own currency from the deal's work when it isn't told", async () => {
      current = billingOf({
        invoices: [
          invoice("1040", "2026-09-03", 500, 500, "SENT", { currency: "CAD" }),
        ],
        work: [work("Intro call", 100, { currency: "CAD" })],
      });
      current = {
        ...current,
        summary: summarizeBilling({
          currency: "CAD",
          invoices: current.invoices,
          work: current.work,
          today: "2026-10-17",
        }),
      };
      mount({ currency: undefined });

      const row = rowOf(await screen.findByText("#1040"));
      expect(screen.queryByRole("heading", { name: "In other currencies" })).toBeNull();
      expect(
        within(row).getByRole("button", { name: "Match work" }),
      ).toBeTruthy();
    });

    it("says it hasn't synced yet when it never has", async () => {
      current = billingOf({ links: [link({ last_good_at: null })] });
      mount();
      expect(
        await screen.findByText("From Wave · not synced yet"),
      ).toBeTruthy();
      expect(
        screen.getByText(
          "No invoices yet. They arrive within the hour, or press Refresh.",
        ),
      ).toBeTruthy();
    });

    it("uses the newest time any customer was read, in hours and days too", async () => {
      current = billingOf({
        links: [
          link({ last_good_at: "2026-10-16T14:50:00.000Z" }),
          link({
            customer_id: "cust-2",
            customer_name: "MEDstudy",
            last_good_at: "2026-10-17T11:50:00.000Z",
          }),
        ],
      });
      mount();
      expect(
        await screen.findByText("From Wave · synced 3 hr ago"),
      ).toBeTruthy();
      cleanup();

      current = billingOf({
        links: [link({ last_good_at: "2026-10-15T14:00:00.000Z" })],
      });
      mount();
      expect(
        await screen.findByText("From Wave · synced 2 days ago"),
      ).toBeTruthy();
      cleanup();

      current = billingOf({
        links: [link({ last_good_at: "2026-10-17T14:49:40.000Z" })],
      });
      mount();
      expect(
        await screen.findByText("From Wave · synced just now"),
      ).toBeTruthy();
    });

    it("keeps the stored invoices on screen, under the connect line, when no key is saved", async () => {
      wave = waveAnswer({ error: "no_token" });
      current = billingOf({
        invoices: [oct(), sep(), aug()],
        work: threeLines(),
        rates: [rate("Coaching", 150)],
      });
      mount();

      const line = await screen.findByText(
        "Connect Wave in Settings to bring in invoices.",
      );
      // Everything stored is still there: the invoices, what is owed, the years
      // and months, and the average.
      expect(screen.getByText("#1021")).toBeTruthy();
      expect(screen.getByText("#1022")).toBeTruthy();
      expect(screen.getByText("#1023")).toBeTruthy();
      expect(screen.getByText("$1,200 still owed")).toBeTruthy();
      expect(
        screen.getByText("2026 · $4,800 billed · $1,200 still owed"),
      ).toBeTruthy();
      expect(
        screen
          .getAllByRole("heading", { level: 4 })
          .map((heading) => heading.textContent),
      ).toEqual(["October · $1,200", "September · $2,400", "August · $1,200"]);
      expect(
        screen.getByText("Averaging $1,800 a month since August"),
      ).toBeTruthy();
      // So do the actions on them. Wave isn't needed to leave one out or match work.
      const row = rowOf(screen.getByText("#1023"));
      for (const name of ["Match work", "Leave out"])
        expect(within(row).getByRole("button", { name })).toHaveProperty(
          "disabled",
          false,
        );
      expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Connect Wave customers" }),
      ).toBeTruthy();
      // The line stands above the list, and says it once.
      for (const below of [
        screen.getByText("From Wave · synced 8 min ago"),
        screen.getByText("$1,200 still owed"),
        screen.getByText("#1021"),
      ])
        expect(
          line.compareDocumentPosition(below) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      expect(
        screen.getAllByText("Connect Wave in Settings to bring in invoices."),
      ).toHaveLength(1);
      // Rates and To bill work without Wave.
      expect(screen.getByText("Coaching · $150 per hour")).toBeTruthy();
      expect(screen.getByText("$450 not billed yet · 3 lines")).toBeTruthy();
    });

    it("says it in place of the list when no key is saved and nothing is stored", async () => {
      wave = waveAnswer({ error: "no_token" });
      // A customer is connected, but no invoice has ever come in.
      current = billingOf({
        work: threeLines(),
        rates: [rate("Coaching", 150)],
      });
      mount();

      expect(
        await screen.findByText(
          "Connect Wave in Settings to bring in invoices.",
        ),
      ).toBeTruthy();
      // Nothing to keep on screen, and nothing that would ask Wave.
      expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Connect Wave customers" }),
      ).toBeNull();
      expect(screen.queryByText(/^From Wave/)).toBeNull();
      expect(screen.queryByText(/still owed/)).toBeNull();
      // Rates and To bill work without Wave.
      expect(screen.getByText("Coaching · $150 per hour")).toBeTruthy();
      expect(screen.getByText("$450 not billed yet · 3 lines")).toBeTruthy();
    });

    it("asks to connect customers when none are connected yet", async () => {
      current = billingOf({ links: [] });
      mount();

      expect(
        await screen.findByText(
          "No Wave customers are connected to this deal yet.",
        ),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Connect Wave customers" }),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
      expect(screen.queryByText(/^From Wave/)).toBeNull();
    });

    it("keeps the list and shows the outage message when Wave fails", async () => {
      current = billingOf({ invoices: [oct(), sep(), aug()] });
      serve((path, _body, method) => {
        if (method !== "POST" || path !== `deals/${DEAL}/wave-refresh`) return;
        // The refresh records the failure on the link and hands back the old list.
        current = billingOf({
          invoices: [oct(), sep(), aug()],
          links: [
            link({
              last_good_at: "2026-10-17T13:42:00.000Z",
              last_error: "unavailable",
              last_error_at: READ,
            }),
          ],
        });
        return current;
      });
      mount();
      await screen.findByText("#1023");
      expect(screen.queryByText(/Wave didn't answer/)).toBeNull();

      press("Refresh");

      expect(
        await screen.findByText(
          "Wave didn't answer at 10:42. Showing invoices as of 9:42.",
        ),
      ).toBeTruthy();
      // Nothing blanked: every invoice and total is still there.
      expect(screen.getByText("#1021")).toBeTruthy();
      expect(screen.getByText("#1022")).toBeTruthy();
      expect(screen.getByText("#1023")).toBeTruthy();
      expect(
        screen.getByText("2026 · $4,800 billed · $1,200 still owed"),
      ).toBeTruthy();
      expect(screen.getByText("$1,200 still owed")).toBeTruthy();
      expect(
        screen.getByText("Averaging $1,800 a month since August"),
      ).toBeTruthy();
      expect(screen.getByText("From Wave · synced 1 hr ago")).toBeTruthy();
    });

    it.each([
      [
        "rejected",
        "Wave turned down the saved key. Paste a new one in Settings.",
      ],
      [
        "not_found",
        "One Wave customer no longer exists. Review the connected customers.",
      ],
    ] as const)(
      "says what is wrong above the list when a customer is %s",
      async (kind, message) => {
        current = billingOf({
          invoices: [oct()],
          links: [link({ last_error: kind, last_error_at: READ })],
        });
        mount();
        expect(await screen.findByText(message)).toBeTruthy();
        expect(screen.getByText("#1023")).toBeTruthy();
      },
    );

    it("says it once when several customers fail the same way", async () => {
      current = billingOf({
        invoices: [oct()],
        links: [
          link({ last_error: "rejected", last_error_at: READ }),
          link({
            customer_id: "cust-2",
            customer_name: "MEDstudy",
            last_error: "rejected",
            last_error_at: READ,
          }),
        ],
      });
      mount();
      await screen.findByText("#1023");
      expect(
        screen.getAllByText(
          "Wave turned down the saved key. Paste a new one in Settings.",
        ),
      ).toHaveLength(1);
    });

    it("gives the newest failure and the oldest good read when several customers didn't answer", async () => {
      current = billingOf({
        invoices: [oct()],
        links: [
          link({
            last_good_at: "2026-10-17T13:42:00.000Z",
            last_error: "unavailable",
            last_error_at: "2026-10-17T14:12:00.000Z",
          }),
          link({
            customer_id: "cust-2",
            customer_name: "MEDstudy",
            last_good_at: "2026-10-17T12:30:00.000Z",
            last_error: "unavailable",
            last_error_at: READ,
          }),
        ],
      });
      mount();
      expect(
        await screen.findByText(
          "Wave didn't answer at 10:42. Showing invoices as of 8:30.",
        ),
      ).toBeTruthy();
    });

    it("leaves out 'as of' when the customer was never read", async () => {
      current = billingOf({
        links: [
          link({
            last_good_at: null,
            last_error: "unavailable",
            last_error_at: READ,
          }),
        ],
      });
      mount();
      expect(
        await screen.findByText("Wave didn't answer at 10:42."),
      ).toBeTruthy();
    });

    it("refreshes, and asks Wave's status again", async () => {
      current = billingOf({ invoices: [oct()] });
      serve((path, _body, method) => {
        if (method === "POST" && path === `deals/${DEAL}/wave-refresh`) {
          current = billingOf({ invoices: [oct(), sep()] });
          return current;
        }
      });
      mount();
      await screen.findByText("#1023");
      // Asked once when the page opened; reloading the CRM doesn't ask again.
      await waitFor(() => expect(statusChecks()).toHaveLength(1));
      act(() => reload());
      await waitFor(() => expect(billingLoads()).toHaveLength(2));
      expect(statusChecks()).toHaveLength(1);

      press("Refresh");

      expect(await screen.findByText("#1022")).toBeTruthy();
      expect(posts()).toEqual([
        { method: "POST", path: `deals/${DEAL}/wave-refresh`, body: {} },
      ]);
      await waitFor(() => expect(statusChecks()).toHaveLength(2));
    });

    it("keeps the stored list and says why when Refresh can't start", async () => {
      current = billingOf({ invoices: [oct()] });
      serve((path, _body, method) => {
        if (method === "POST" && path === `deals/${DEAL}/wave-refresh`)
          return Response.json(
            {
              error: "Choose your Wave business in CRM Settings.",
              kind: "choose_business",
            },
            { status: 502 },
          );
      });
      mount();
      await screen.findByText("#1023");
      await waitFor(() => expect(statusChecks()).toHaveLength(1));
      press("Refresh");

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        "Choose your Wave business in CRM Settings.",
      );
      expect(screen.getByText("#1023")).toBeTruthy();
      // Nothing was refreshed, so nothing is asked again.
      expect(statusChecks()).toHaveLength(1);
    });

    it("keeps working with the list it has when Wave's status can't be read", async () => {
      current = billingOf({ invoices: [oct()] });
      serve((path) =>
        path === "wave/status"
          ? Response.json({ error: "CRM could not complete this request." }, { status: 500 })
          : undefined,
      );
      mount();
      expect(await screen.findByText("#1023")).toBeTruthy();
      await waitFor(() => expect(statusChecks()).toHaveLength(1));
      expect(screen.queryByText(/Connect Wave in Settings/)).toBeNull();
      expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    });
  });

  describe("Match work", () => {
    const open = async (number: string) => {
      press("Match work", rowOf(await screen.findByText(`#${number}`)));
      return screen.findByRole("dialog", {
        name: `Match work to invoice #${number}`,
      });
    };
    const lineBox = (dialog: HTMLElement, description: RegExp) =>
      within(dialog).getByRole("checkbox", {
        name: description,
      }) as HTMLInputElement;

    it("match pre-ticks copied lines only on an exact total", async () => {
      const copied = threeLines().map((w) => ({ ...w, copied_at: READ }));
      // Added after the copy, so it isn't part of it.
      const later = work("Late addition", 75, { worked_on: "2026-10-17" });
      current = billingOf({
        work: [...copied, later],
        invoices: [
          invoice("1024", "2026-10-16", 600, 600, "SENT"),
          invoice("1023", "2026-10-09", 450, 450, "SENT"),
        ],
      });
      mount();

      // $450 of lines were copied and the invoice is $450: they arrive ticked.
      let dialog = await open("1023");
      expect(lineBox(dialog, /Coaching, J\. Smith/).checked).toBe(true);
      expect(lineBox(dialog, /Workshop prep/).checked).toBe(true);
      expect(lineBox(dialog, /Intro call/).checked).toBe(true);
      expect(lineBox(dialog, /Late addition/).checked).toBe(false);
      expect(within(dialog).getByText("Ticked $450 of $450")).toBeTruthy();
      expect(within(dialog).queryByText(/^Lines /)).toBeNull();
      press("Cancel", dialog);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      // The other invoice is $600, which isn't what was copied: nothing is guessed.
      dialog = await open("1024");
      for (const box of within(dialog).getAllByRole("checkbox"))
        expect((box as HTMLInputElement).checked).toBe(false);
      expect(within(dialog).getByText("Ticked $0 of $600")).toBeTruthy();
      expect(
        within(dialog).getByText("Lines $0, invoice $600"),
      ).toBeTruthy();
      expect(posts()).toEqual([]);
    });

    it("doesn't pre-tick copied lines when a Copy was edited out of step", async () => {
      // Only two of the three lines are still marked copied: $350, not $450.
      const [a, b, c] = threeLines();
      current = billingOf({
        work: [{ ...a, copied_at: READ }, { ...b, copied_at: READ }, c],
        invoices: [invoice("1023", "2026-10-09", 450, 450, "SENT")],
      });
      mount();
      const dialog = await open("1023");
      for (const box of within(dialog).getAllByRole("checkbox"))
        expect((box as HTMLInputElement).checked).toBe(false);
    });

    it("match warns when lines and invoice differ but still saves", async () => {
      const lines = threeLines();
      current = billingOf({
        work: lines,
        invoices: [invoice("1023", "2026-10-09", 600, 600, "SENT")],
      });
      serve((path, body, method) => {
        if (method === "POST" && path === "invoices/inv-1023/match") {
          current = billingOf({
            work: current.work.map((w) => ({ ...w, invoice_id: "inv-1023" })),
            invoices: current.invoices,
          });
          return { ok: true, ...body };
        }
      });
      mount();
      const dialog = await open("1023");

      for (const box of within(dialog).getAllByRole("checkbox"))
        fireEvent.click(box);
      expect(within(dialog).getByText("Ticked $450 of $600")).toBeTruthy();
      expect(
        within(dialog).getByText("Lines $450, invoice $600"),
      ).toBeTruthy();
      press("Save", dialog);

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(posts()).toEqual([
        {
          method: "POST",
          path: "invoices/inv-1023/match",
          body: { work_ids: lines.map((w) => w.id) },
        },
      ]);
      // The lines moved under the invoice, and nothing is left to bill.
      expect(await screen.findByText("Nothing to bill yet")).toBeTruthy();
      expect(
        within(rowOf(screen.getByText("Workshop prep"))).getByText(
          "Billed on #1023",
        ),
      ).toBeTruthy();
    });

    it("shows lines already on the invoice ticked, and unticking frees them", async () => {
      const [a, b, c] = threeLines();
      current = billingOf({
        work: [
          { ...a, invoice_id: "inv-1023" },
          { ...b, invoice_id: "inv-1023" },
          c,
        ],
        invoices: [invoice("1023", "2026-10-09", 350, 350, "SENT")],
      });
      serve((path, body, method) => {
        if (method === "POST" && path === "invoices/inv-1023/match")
          return { ok: true, ...body };
      });
      mount();
      const dialog = await open("1023");

      expect(lineBox(dialog, /Coaching, J\. Smith/).checked).toBe(true);
      expect(lineBox(dialog, /Workshop prep/).checked).toBe(true);
      expect(lineBox(dialog, /Intro call/).checked).toBe(false);
      // Equal to the invoice: no warning.
      expect(within(dialog).getByText("Ticked $350 of $350")).toBeTruthy();
      expect(within(dialog).queryByText(/^Lines /)).toBeNull();

      fireEvent.click(lineBox(dialog, /Workshop prep/));
      expect(within(dialog).getByText("Ticked $150 of $350")).toBeTruthy();
      expect(
        within(dialog).getByText("Lines $150, invoice $350"),
      ).toBeTruthy();
      press("Save", dialog);

      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0].body).toEqual({ work_ids: [a.id] });
    });

    it("saves an empty set when everything is unticked", async () => {
      const [a] = threeLines();
      current = billingOf({
        work: [{ ...a, invoice_id: "inv-1023" }],
        invoices: [invoice("1023", "2026-10-09", 150, 150, "SENT")],
      });
      serve((path, body, method) => {
        if (method === "POST" && path === "invoices/inv-1023/match")
          return { ok: true, ...body };
      });
      mount();
      const dialog = await open("1023");
      fireEvent.click(lineBox(dialog, /Coaching, J\. Smith/));
      press("Save", dialog);

      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0].body).toEqual({ work_ids: [] });
    });

    it("keeps the dialog open and shows the server's words when it refuses", async () => {
      current = billingOf({
        work: threeLines(),
        invoices: [invoice("1023", "2026-10-09", 450, 450, "SENT")],
      });
      serve((path, _body, method) => {
        if (method === "POST" && path === "invoices/inv-1023/match")
          return Response.json(
            {
              error:
                "This work is already on invoice #1022. Untick it there first.",
            },
            { status: 409 },
          );
      });
      mount();
      const dialog = await open("1023");
      fireEvent.click(lineBox(dialog, /Intro call/));
      press("Save", dialog);

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        "This work is already on invoice #1022. Untick it there first.",
      );
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(lineBox(dialog, /Intro call/).checked).toBe(true);
    });

    it("says there is nothing to match when no work is waiting", async () => {
      current = billingOf({
        invoices: [invoice("1023", "2026-10-09", 450, 450, "SENT")],
      });
      mount();
      const dialog = await open("1023");
      expect(
        within(dialog).getByText(
          "No lines to match yet. Add work in To bill first.",
        ),
      ).toBeTruthy();
      // Nothing to save, and no totals to compare.
      expect(within(dialog).getByRole("button", { name: "Save" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(within(dialog).queryByText(/^Ticked /)).toBeNull();
    });

    it("is offered only on counted invoices in the deal's currency", async () => {
      current = billingOf({
        work: threeLines(),
        invoices: [
          invoice("1026", "2026-10-16", 500, 500, "SENT", { currency: "CAD" }),
          invoice("1025", "2026-10-15", 450, 450, "SENT", { left_out: true }),
          invoice("1024", "2026-10-14", 450, 450, "DRAFT"),
          invoice("1023", "2026-10-09", 450, 450, "SENT"),
        ],
      });
      mount();
      await screen.findByText("#1023");

      const offered = screen
        .getAllByRole("button", { name: "Match work" })
        .map((b) => within(rowOf(b)).getByText(/^#\d+$/).textContent);
      expect(offered).toEqual(["#1023"]);
    });
  });

  describe("While Wave refreshes", () => {
    /** Makes the Refresh stay open until the returned `finish` is called. */
    const holdRefresh = () => {
      const held: { finish: (billing: BillingData) => void } = {
        finish: () => {},
      };
      serve((path, body, method) => {
        if (method !== "POST") return;
        if (path === `deals/${DEAL}/wave-refresh`)
          return new Promise<BillingData>((resolve) => (held.finish = resolve));
        if (path === `deals/${DEAL}/work`) return { id: "work-new", ...body };
      });
      return held;
    };
    const button = (name: string, scope?: HTMLElement) =>
      (scope ? within(scope) : screen).getByRole("button", {
        name,
      }) as HTMLButtonElement;

    it("keeps Rates and To bill usable, and holds only the invoice actions", async () => {
      current = billingOf({
        rates: [rate("Coaching", 150)],
        work: threeLines(),
        invoices: [oct()],
      });
      const held = holdRefresh();
      mount();
      await screen.findByText("#1023");
      press("Refresh");

      // The invoice actions wait for the Refresh.
      expect(await screen.findByRole("button", { name: "Refreshing…" })).toHaveProperty(
        "disabled",
        true,
      );
      const invoiceRow = rowOf(screen.getByText("#1023"));
      for (const name of ["Match work", "Leave out"])
        expect(button(name, invoiceRow).disabled).toBe(true);
      expect(button("Connect Wave customers").disabled).toBe(true);
      // Rates and To bill don't.
      const rateRow = rowOf(screen.getByText("Coaching · $150 per hour"));
      const lineRow = rowOf(screen.getByText("Intro call"));
      for (const [name, scope] of [
        ["Edit", rateRow],
        ["Remove", rateRow],
        ["Edit", lineRow],
        ["Delete", lineRow],
      ] as const)
        expect(button(name, scope).disabled).toBe(false);
      expect(button("Add a rate").disabled).toBe(false);
      expect(button("Copy for Wave").disabled).toBe(false);

      // Work can be added, and goes through, while the Refresh is still open.
      const form = formNamed("Add work");
      fill(form, "What it was", "Strategy call");
      fill(form, "Amount", "75");
      expect(button("Add work", form).disabled).toBe(false);
      fireEvent.click(button("Add work", form));
      await waitFor(() => expect(field(form, "What it was").value).toBe(""));
      expect(posts().map((r) => r.path)).toEqual([
        `deals/${DEAL}/wave-refresh`,
        `deals/${DEAL}/work`,
      ]);
      expect(posts()[1].body).toEqual({
        worked_on: "2026-10-17",
        description: "Strategy call",
        amount_cents: 7500,
      });
      // The Refresh carries on, and the invoice actions still wait for it.
      expect(button("Refreshing…").disabled).toBe(true);
      expect(button("Leave out", invoiceRow).disabled).toBe(true);

      held.finish(current);
      await waitFor(() => expect(button("Refresh").disabled).toBe(false));
      expect(button("Leave out", invoiceRow).disabled).toBe(false);
      expect(button("Match work", invoiceRow).disabled).toBe(false);
      expect(button("Connect Wave customers").disabled).toBe(false);
    });

    it("a change being saved still holds every billing button", async () => {
      current = billingOf({
        rates: [rate("Coaching", 150)],
        work: threeLines(),
        invoices: [oct()],
      });
      let finish!: (answer: unknown) => void;
      serve((path, _body, method) =>
        method === "POST" && path === `deals/${DEAL}/work`
          ? new Promise((resolve) => (finish = resolve))
          : undefined,
      );
      mount();
      await screen.findByText("#1023");
      const form = formNamed("Add work");
      fill(form, "What it was", "Strategy call");
      fill(form, "Amount", "75");
      fireEvent.click(button("Add work", form));

      await waitFor(() => expect(button("Refresh").disabled).toBe(true));
      const invoiceRow = rowOf(screen.getByText("#1023"));
      const rateRow = rowOf(screen.getByText("Coaching · $150 per hour"));
      const lineRow = rowOf(screen.getByText("Intro call"));
      for (const [name, scope] of [
        ["Match work", invoiceRow],
        ["Leave out", invoiceRow],
        ["Edit", rateRow],
        ["Remove", rateRow],
        ["Edit", lineRow],
        ["Delete", lineRow],
      ] as const)
        expect(button(name, scope).disabled).toBe(true);
      for (const name of [
        "Add a rate",
        "Copy for Wave",
        "Connect Wave customers",
        "Add work",
      ])
        expect(button(name).disabled).toBe(true);

      finish({ id: "work-new" });
      await waitFor(() => expect(button("Refresh").disabled).toBe(false));
      expect(button("Leave out", invoiceRow).disabled).toBe(false);
    });
  });

  describe("Connect Wave customers", () => {
    const customers = [
      { id: "cust-z", name: "Zeta Corp", email: "ap@zeta.example" },
      { id: "cust-1", name: "Crestmoor Medical School", email: "bills@hms.example" },
      { id: "cust-2", name: "MEDstudy Program", email: "ms@crestmoor.example" },
      { id: "cust-a", name: "Acme Ltd", email: null },
      { id: "cust-3", name: "Sam Example", email: "sam@example.org" },
    ];
    const people = {
      items: [
        {
          id: "person-1",
          name: "Sam Example",
          identities: [{ kind: "email", value: "Sam@Example.org" }],
        },
        { id: "person-2", name: "No Email", identities: null },
      ],
      total: 2,
      nextCursor: null,
    };
    beforeEach(() => {
      current = billingOf();
      serve((path, _body, method) => {
        if (method !== "GET") return;
        if (path === "wave/customers") return customers;
        if (path === `records/people?dealId=${DEAL}`) return people;
      });
    });
    const openList = async () => {
      await screen.findByText("From Wave · synced 8 min ago");
      press("Connect Wave customers");
      return screen.findByRole("dialog", { name: "Connect Wave customers" });
    };
    const boxes = (dialog: HTMLElement) =>
      within(dialog)
        .getAllByRole("checkbox")
        .map((box) => [
          box.closest("label")?.querySelector("strong")?.textContent,
          (box as HTMLInputElement).checked,
        ]);

    it("lists customers with email matches first, then name matches, then the rest", async () => {
      mount();
      const dialog = await openList();
      await within(dialog).findAllByRole("checkbox");

      expect(boxes(dialog)).toEqual([
        ["Sam Example", false],
        ["MEDstudy Program", false],
        ["Acme Ltd", false],
        ["Crestmoor Medical School", true],
        ["Zeta Corp", false],
      ]);
      expect(within(dialog).getByText("Same email as someone on this deal")).toBeTruthy();
      expect(within(dialog).getByText("Same name as the company")).toBeTruthy();
      expect(within(dialog).getByText("sam@example.org")).toBeTruthy();
      // Asked for once, when the list opens.
      expect(
        requests.filter((r) => r.path === "wave/customers"),
      ).toHaveLength(1);
    });

    it("saves the ticked customers and asks Wave's status again", async () => {
      serve((path, _body, method) => {
        if (method !== "POST") return;
        if (path === `deals/${DEAL}/wave-customers`) return { ok: true };
        if (path === `deals/${DEAL}/wave-refresh`) return current;
      });
      mount();
      const dialog = await openList();
      await within(dialog).findAllByRole("checkbox");
      await waitFor(() => expect(statusChecks()).toHaveLength(1));

      fireEvent.click(within(dialog).getByRole("checkbox", { name: /MEDstudy Program/ }));
      press("Save", dialog);

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      // The save, then the deal's Refresh that brings the customers' invoices in.
      await waitFor(() => expect(posts()).toHaveLength(2));
      expect(posts()[0]).toEqual({
        method: "POST",
        path: `deals/${DEAL}/wave-customers`,
        body: {
          customers: [
            { id: "cust-2", name: "MEDstudy Program" },
            { id: "cust-1", name: "Crestmoor Medical School" },
          ],
        },
      });
      // Asked again once, after all of it, as after a Refresh.
      await waitFor(() => expect(statusChecks()).toHaveLength(2));
    });

    // R23: connecting customers brings their invoices in at once.
    describe("then brings their invoices in", () => {
      const refreshes = () =>
        requests.filter((r) => r.path === `deals/${DEAL}/wave-refresh`);
      const savedPath = `deals/${DEAL}/wave-customers`;
      /** Opens the list on a deal with nothing connected and ticks Crestmoor. */
      const connectCrestmoor = async () => {
        current = billingOf({ links: [] });
        mount();
        fireEvent.click(
          await screen.findByRole("button", { name: "Connect Wave customers" }),
        );
        const dialog = await screen.findByRole("dialog", {
          name: "Connect Wave customers",
        });
        await within(dialog).findAllByRole("checkbox");
        fireEvent.click(
          within(dialog).getByRole("checkbox", { name: /Crestmoor Medical School/ }),
        );
        return dialog;
      };

      it("a successful save is followed by one Refresh, and the new invoices render", async () => {
        const order: string[] = [];
        serve((path, _body, method) => {
          if (method !== "POST") return;
          if (path === savedPath) {
            order.push("saved");
            current = billingOf({ links: [link()] });
            return { ok: true };
          }
          if (path === `deals/${DEAL}/wave-refresh`) {
            order.push("refreshed");
            current = billingOf({
              links: [link()],
              invoices: [oct(), sep(), aug()],
            });
            return current;
          }
        });
        const dialog = await connectCrestmoor();
        await waitFor(() => expect(statusChecks()).toHaveLength(1));
        press("Save", dialog);

        // Nobody pressed Refresh, and the invoices are there.
        expect(await screen.findByText("#1023")).toBeTruthy();
        expect(
          screen.getByText("2026 · $4,800 billed · $1,200 still owed"),
        ).toBeTruthy();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(posts()).toEqual([
          {
            method: "POST",
            path: savedPath,
            body: {
              customers: [{ id: "cust-1", name: "Crestmoor Medical School" }],
            },
          },
          { method: "POST", path: `deals/${DEAL}/wave-refresh`, body: {} },
        ]);
        expect(refreshes()).toHaveLength(1);
        expect(order).toEqual(["saved", "refreshed"]);
        // As for the button, Wave's status is asked again once it is done.
        await waitFor(() => expect(statusChecks()).toHaveLength(2));
      });

      it("a save that fails sends no Refresh", async () => {
        serve((path, _body, method) => {
          if (method === "POST" && path === savedPath)
            return Response.json(
              {
                error:
                  "That Wave customer is already connected to Learning Hub partnership.",
              },
              { status: 409 },
            );
        });
        const dialog = await connectCrestmoor();
        press("Save", dialog);

        expect((await within(dialog).findByRole("alert")).textContent).toBe(
          "That Wave customer is already connected to Learning Hub partnership.",
        );
        expect(screen.getByRole("dialog")).toBeTruthy();
        expect(refreshes()).toEqual([]);
        expect(posts().map((r) => r.path)).toEqual([savedPath]);
        expect(statusChecks()).toHaveLength(1);
      });

      it("shows Refresh running, and holds the buttons, while the invoices come in", async () => {
        let finish!: (billing: BillingData) => void;
        serve((path, _body, method) => {
          if (method !== "POST") return;
          if (path === savedPath) {
            current = billingOf({ links: [link()] });
            return { ok: true };
          }
          if (path === `deals/${DEAL}/wave-refresh`)
            return new Promise<BillingData>((resolve) => (finish = resolve));
        });
        const dialog = await connectCrestmoor();
        press("Save", dialog);

        const running = await screen.findByRole("button", {
          name: "Refreshing…",
        });
        expect(running).toHaveProperty("disabled", true);
        expect(
          screen.getByRole("button", { name: "Connect Wave customers" }),
        ).toHaveProperty("disabled", true);
        expect(refreshes()).toHaveLength(1);

        current = billingOf({ links: [link()], invoices: [oct()] });
        finish(current);
        expect(await screen.findByText("#1023")).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Refresh" }),
        ).toHaveProperty("disabled", false);
      });

      it("says why by Refresh, and keeps the list, when Wave's setup blocks it", async () => {
        serve((path, _body, method) => {
          if (method !== "POST") return;
          if (path === savedPath) return { ok: true };
          if (path === `deals/${DEAL}/wave-refresh`)
            return Response.json(
              {
                error: "Choose your Wave business in CRM Settings.",
                kind: "choose_business",
              },
              { status: 502 },
            );
        });
        // The list stored from before is what stays on screen.
        const dialog = await connectCrestmoor();
        current = billingOf({ invoices: [oct()] });
        press("Save", dialog);

        expect((await screen.findByRole("alert")).textContent).toBe(
          "Choose your Wave business in CRM Settings.",
        );
        // The save went through, so the dialog is gone, and the list isn't.
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(await screen.findByText("#1023")).toBeTruthy();
        expect(refreshes()).toHaveLength(1);
        // Nothing was refreshed, so Wave's status isn't asked again.
        expect(statusChecks()).toHaveLength(1);
      });
    });

    it("warns that unticking a customer takes its invoices off the deal", async () => {
      mount();
      const dialog = await openList();
      await within(dialog).findAllByRole("checkbox");
      const warning =
        "Invoices from customers you untick leave this deal, and any work matched to them goes back to To bill.";
      expect(within(dialog).queryByText(warning)).toBeNull();

      fireEvent.click(within(dialog).getByRole("checkbox", { name: /Crestmoor Medical School/ }));
      expect(within(dialog).getByText(warning)).toBeTruthy();
    });

    it("shows a connected customer Wave no longer lists, so it can be unticked", async () => {
      current = billingOf({
        links: [
          link({ customer_id: "gone-1", customer_name: "Old Customer Inc" }),
        ],
      });
      mount();
      const dialog = await openList();
      await within(dialog).findAllByRole("checkbox");

      expect(boxes(dialog)[0]).toEqual(["Old Customer Inc", true]);
      expect(within(dialog).getByText("No longer in Wave")).toBeTruthy();
    });

    it("lists first, and names, the customers whose invoices a deal brought back still has, so saving can't take them off unsaid", async () => {
      // Delete lets a deal's Wave customers go, and Undo brings it back with
      // its invoices, one of them matched to work.
      const northwind = invoice("1031", "2026-10-09", 300, 0, "PAID", {
        wave_customer_id: "cust-n",
        customer_name: "Northwind",
      });
      const stonefield = invoice("1032", "2026-10-12", 200, 200, "SENT", {
        wave_customer_id: "cust-s",
        customer_name: "Stonefield",
      });
      current = billingOf({
        links: [],
        invoices: [northwind, stonefield],
        work: [work("Coaching, 2 hr", 300, { invoice_id: northwind.id })],
      });
      // Wave still lists Northwind, but not Stonefield.
      serve((path, _body, method) => {
        if (method === "GET" && path === "wave/customers")
          return [
            ...customers,
            { id: "cust-n", name: "Northwind", email: "ap@northwind.example" },
          ];
        if (method === "POST" && path === `deals/${DEAL}/wave-customers`)
          return { ok: true };
        if (method === "POST" && path === `deals/${DEAL}/wave-refresh`)
          return current;
      });
      mount();
      await screen.findByText("#1031");
      press("Connect Wave customers");
      const dialog = await screen.findByRole("dialog", {
        name: "Connect Wave customers",
      });
      await within(dialog).findAllByRole("checkbox");
      const note = (who: string, whose: string) =>
        `Tick ${who} to keep ${whose} invoices on this deal. Otherwise they leave it, and any work matched to them goes back to To bill.`;

      expect(boxes(dialog).slice(0, 2)).toEqual([
        ["Northwind", false],
        ["Stonefield", false],
      ]);
      expect(
        within(dialog).getAllByText("Has invoices on this deal"),
      ).toHaveLength(2);
      expect(
        within(dialog).getByText(note("Northwind and Stonefield", "their")),
      ).toBeTruthy();

      fireEvent.click(within(dialog).getByRole("checkbox", { name: /Northwind/ }));
      expect(within(dialog).getByText(note("Stonefield", "its"))).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("checkbox", { name: /Stonefield/ }));
      expect(within(dialog).queryByText(/to keep/)).toBeNull();

      press("Save", dialog);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(posts()[0]).toEqual({
        method: "POST",
        path: `deals/${DEAL}/wave-customers`,
        body: {
          customers: [
            { id: "cust-n", name: "Northwind" },
            { id: "cust-s", name: "Stonefield" },
          ],
        },
      });
    });

    it("shows the server's words when a customer belongs to another deal", async () => {
      serve((path, _body, method) => {
        if (method === "POST" && path === `deals/${DEAL}/wave-customers`)
          return Response.json(
            {
              error:
                "That Wave customer is already connected to Learning Hub partnership.",
            },
            { status: 409 },
          );
      });
      mount();
      const dialog = await openList();
      await within(dialog).findAllByRole("checkbox");
      fireEvent.click(within(dialog).getByRole("checkbox", { name: /Zeta Corp/ }));
      press("Save", dialog);

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        "That Wave customer is already connected to Learning Hub partnership.",
      );
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(statusChecks()).toHaveLength(1);
      expect(posts().map((r) => r.path)).toEqual([
        `deals/${DEAL}/wave-customers`,
      ]);
    });

    it("says why when Wave's customers can't be listed", async () => {
      serve((path) =>
        path === "wave/customers"
          ? Response.json(
              { error: "Wave didn't answer at 10:42.", kind: "unavailable" },
              { status: 502 },
            )
          : undefined,
      );
      mount();
      const dialog = await openList();

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        "Wave didn't answer at 10:42.",
      );
      expect(within(dialog).queryByRole("checkbox")).toBeNull();
      expect(within(dialog).getByRole("button", { name: "Save" })).toHaveProperty(
        "disabled",
        true,
      );
    });

    it("still lists the customers when the deal's people can't be read", async () => {
      serve((path) =>
        path === `records/people?dealId=${DEAL}`
          ? Response.json({ error: "No." }, { status: 500 })
          : undefined,
      );
      mount();
      const dialog = await openList();
      await within(dialog).findAllByRole("checkbox");

      // No email matches to go on; the company's name still puts MEDstudy first.
      expect(boxes(dialog).map(([name]) => name)).toEqual([
        "MEDstudy Program",
        "Acme Ltd",
        "Crestmoor Medical School",
        "Sam Example",
        "Zeta Corp",
      ]);
    });
  });

  describe("When the CRM reloads", () => {
    it("keeps what is typed in the forms", async () => {
      current = billingOf({ rates: [rate("Coaching", 150)] });
      mount();
      const form = await screen.findByRole("form", { name: "Add work" });
      fill(form, "What it was", "Strategy call");
      fill(form, "Amount", "75");

      act(() => reload());
      await waitFor(() => expect(billingLoads()).toHaveLength(2));

      expect(screen.getByRole("form", { name: "Add work" })).toBe(form);
      expect(field(form, "What it was").value).toBe("Strategy call");
      expect(field(form, "Amount").value).toBe("75");
    });

    it("keeps the billing on screen when the reload fails", async () => {
      current = billingOf({ invoices: [oct()], work: threeLines() });
      wrap(
        <>
          <ReloadProbe />
          <RefreshNotice />
          <DealBilling dealId={DEAL} currency="USD" />
        </>,
      );
      await screen.findByText("#1023");
      serve((path, _body, method) =>
        method === "GET" && path === `deals/${DEAL}/billing`
          ? Response.json(
              { error: "CRM could not complete this request." },
              { status: 500 },
            )
          : undefined,
      );

      act(() => reload());

      // The CRM says its data is older, and nothing is blanked or turned into an error.
      await screen.findByText(
        /^Couldn't refresh — showing what loaded at \d{1,2}:\d{2} [AP]M\. Trying again\.$/,
      );
      expect(screen.getByText("#1023")).toBeTruthy();
      expect(screen.getByText("$450 not billed yet · 3 lines")).toBeTruthy();
      expect(screen.queryByText("CRM could not complete this request.")).toBeNull();
    });

    it("says why when the billing has never loaded", async () => {
      serve((path, _body, method) =>
        method === "GET" && path === `deals/${DEAL}/billing`
          ? Response.json(
              { error: "Make this deal ongoing first." },
              { status: 409 },
            )
          : undefined,
      );
      mount();
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Make this deal ongoing first.",
      );
      expect(screen.queryByRole("heading", { name: "Rates" })).toBeNull();
    });
  });

  describe("On the deal's page", () => {
    let pricing: "fixed" | "ongoing";
    const record = () => ({
      id: DEAL,
      name: "MEDstudy partnership",
      company_id: "00000000-0000-4000-8000-0000000000c1",
      company_name: "MEDstudy",
      stage: "exploring",
      pricing,
      value_cents: pricing === "fixed" ? 500000 : null,
      currency: "USD",
      close_on: null,
      next_step: "Agree the rates",
      next_step_on: null,
      notes: "",
      ai_summary: null,
      revision: 1,
      followUps: [],
      stageEvents: [],
      people_total: 0,
    });
    function OpenDeal() {
      const { open } = useCrm();
      useEffect(() => {
        open({ kind: "deals", id: DEAL });
      }, [open]);
      return null;
    }
    beforeEach(() => {
      pricing = "ongoing";
      const none = { items: [], total: 0, nextCursor: null };
      serve((path, _body, method) => {
        if (method !== "GET") return;
        if (path === `records/deals/${DEAL}`) return record();
        if (path.startsWith("records/people?")) return none;
        if (path.startsWith("activity?")) return none;
      });
    });
    const openPage = async () => {
      wrap(<OpenDeal />);
      return screen.findByRole("dialog", { name: "CRM record" });
    };

    it("reads Ongoing for the value and puts billing after the facts", async () => {
      current = billingOf({
        rates: [rate("Coaching", 150)],
        invoices: [oct()],
        work: threeLines(),
      });
      const page = await openPage();

      expect(await within(page).findByText("#1023")).toBeTruthy();
      const facts = page.querySelector(".crm-record-facts") as HTMLElement;
      expect(within(facts).getByText("Value")).toBeTruthy();
      expect(within(facts).getByText("Ongoing")).toBeTruthy();
      expect(within(facts).queryByText("—")).toBeNull();
      // Rates, To bill and Invoices follow the facts, in that order, ahead of the summary.
      const order = ["Rates", "To bill", "Invoices", "Where things stand"].map(
        (name) => within(page).getByRole("heading", { name }),
      );
      for (const [before, after] of order.slice(1).map(
        (h, i) => [order[i], h] as const,
      ))
        expect(before.compareDocumentPosition(after)).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
      expect(
        facts.compareDocumentPosition(order[0]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("passes the deal's currency and company on", async () => {
      current = billingOf({
        invoices: [
          invoice("1040", "2026-09-03", 500, 500, "SENT", { currency: "CAD" }),
        ],
      });
      serve((path, _body, method) =>
        method === "GET" && path === `records/deals/${DEAL}`
          ? { ...record(), currency: "CAD" }
          : undefined,
      );
      serve((path, _body, method) => {
        if (method === "GET" && path === "wave/customers")
          return [{ id: "cust-2", name: "MEDstudy Program", email: null }];
      });
      const page = await openPage();

      // CAD is the deal's own currency here, so this invoice is not set apart.
      const row = rowOf(await within(page).findByText("#1040"));
      expect(within(row).getByText("CA$500")).toBeTruthy();
      expect(
        within(page).queryByRole("heading", { name: "In other currencies" }),
      ).toBeNull();
      press("Connect Wave customers", page);
      const dialog = await screen.findByRole("dialog", {
        name: "Connect Wave customers",
      });
      expect(
        (await within(dialog).findByText("Same name as the company")).textContent,
      ).toBe("Same name as the company");
    });

    it("leaves a one-amount deal exactly as it was", async () => {
      pricing = "fixed";
      const page = await openPage();

      const facts = await waitFor(() => {
        const el = page.querySelector(".crm-record-facts");
        if (!el) throw new Error("facts not shown yet");
        return el as HTMLElement;
      });
      expect(within(facts).getByText("$5,000")).toBeTruthy();
      expect(within(page).queryByRole("heading", { name: "Rates" })).toBeNull();
      expect(within(page).queryByRole("heading", { name: "To bill" })).toBeNull();
      expect(requests.some((r) => r.path.includes("/billing"))).toBe(false);
      expect(statusChecks()).toHaveLength(0);
    });
  });

  describe("On the board and in the list", () => {
    const PILOT = "00000000-0000-4000-8000-0000000000e1";
    const SCOPING = "00000000-0000-4000-8000-0000000000e2";
    const stages: Stage[] = [
      { key: "exploring", label: "Exploring", kind: "open" },
      { key: "customer", label: "Customer", kind: "won" },
    ];
    const deal = (more: Partial<Deal>): Deal => ({
      id: PILOT,
      name: "Career readiness pilot",
      company_id: "00000000-0000-4000-8000-0000000000c1",
      stage: "exploring",
      pricing: "fixed",
      value_cents: 1000000,
      currency: "USD",
      next_step: "Share program outline",
      notes: "",
      ai_summary: null,
      revision: 1,
      stage_user_changed_at: null,
      stage_evidence_at: null,
      archived_at: null,
      ...more,
    });
    // A one-amount deal in an open stage, and the partnership, ongoing, in a won one.
    const pilot = deal({});
    const partnership = deal({
      id: DEAL,
      name: "MEDstudy partnership",
      stage: "customer",
      pricing: "ongoing",
      value_cents: null,
      next_step: "Agree the rates",
    });
    // As the server sums them: an ongoing deal has no value, so its stage adds 0.
    const totals = [
      { stage: "exploring", currency: "USD", count: 1, value_cents: "1000000" },
      { stage: "customer", currency: "USD", count: 1, value_cents: "0" },
    ];
    const summaryOf = (more: Partial<BillingSummary>): BillingSummary => ({
      stillOwedCents: 0,
      overdueCount: 0,
      notBilledCents: 0,
      notBilledCount: 0,
      averageMonthlyCents: null,
      averageSince: null,
      billedSoFarCents: 0,
      years: [],
      otherCurrencyIds: [],
      ...more,
    });
    const entry = (
      more: Partial<BillingSummary>,
      linked = true,
    ): BoardBilling => ({ summary: summaryOf(more), linked });
    // $1,200 owed, $450 still to bill and $1,600 a month: money for a total to leave out.
    const busy = () =>
      entry({
        stillOwedCents: 120000,
        overdueCount: 1,
        notBilledCents: 45000,
        notBilledCount: 3,
        averageMonthlyCents: 160000,
        averageSince: "2026-08",
        billedSoFarCents: 480000,
      });
    /**
     * What GET board answers. The default leaves out `ongoing` and `billing`, as
     * an older server does; a test adds them.
     */
    function serveBoard(payload: Record<string, unknown> = {}) {
      serve((path, _body, method) =>
        method === "GET" && path === "board"
          ? { stages, totals, deals: [pilot, partnership], ...payload }
          : undefined,
      );
    }
    const cardOf = async (name: string) =>
      (await screen.findByText(name)).closest("article") as HTMLElement;
    /** The line under "Pipeline", once the board has loaded. */
    const pipelineLine = () =>
      screen
        .getByRole("heading", { name: "Pipeline" })
        .parentElement!.querySelector("p")!.textContent;
    /** Draws the board with the partnership's billing and answers its card. */
    const partnershipCard = async (billing: BoardBilling) => {
      serveBoard({ ongoing: 1, billing: { [DEAL]: billing } });
      wrap(<DealsView />);
      return cardOf("MEDstudy partnership");
    };

    it("the board card shows average, owed and not billed", async () => {
      const card = await partnershipCard(busy());

      expect(within(card).getByText("Ongoing · avg $1,600 / mo")).toBeTruthy();
      expect(
        within(card).getByText("$1,200 still owed · $450 not billed yet"),
      ).toBeTruthy();
      // The next step stays under the money, and there's no empty Value line.
      expect(within(card).getByText("Agree the rates")).toBeTruthy();
      expect(within(card).queryByText("—")).toBeNull();
      // A one-amount deal's card is as it was.
      const fixed = await cardOf("Career readiness pilot");
      expect(within(fixed).getByText("$10,000")).toBeTruthy();
      expect(within(fixed).queryByText(/ongoing/i)).toBeNull();
    });

    it("leaves the average off until a month is complete", async () => {
      const card = await partnershipCard(
        entry({ notBilledCents: 45000, notBilledCount: 3 }),
      );

      expect(within(card).getByText("Ongoing")).toBeTruthy();
      expect(within(card).queryByText(/avg/)).toBeNull();
    });

    it.each<[string, Partial<BillingSummary>, string]>([
      [
        "what is owed",
        { stillOwedCents: 120000, overdueCount: 1, billedSoFarCents: 120000 },
        "$1,200 still owed",
      ],
      [
        "what is not billed yet",
        { notBilledCents: 45000, notBilledCount: 3 },
        "$450 not billed yet",
      ],
    ])(
      "shows only %s when the other part is zero",
      async (_part, summary, line) => {
        const card = await partnershipCard(entry(summary));

        expect(within(card).getByText(line)).toBeTruthy();
        expect(within(card).queryByText(/ · /)).toBeNull();
        expect(
          within(card).queryByText(/Connect Wave|Nothing billed yet/),
        ).toBeNull();
      },
    );

    it("keeps the cents the deal page keeps and rounds the average as it does", async () => {
      const card = await partnershipCard(
        entry({
          stillOwedCents: 120050,
          notBilledCents: 11250,
          notBilledCount: 1,
          averageMonthlyCents: 156667,
          averageSince: "2026-08",
          billedSoFarCents: 470000,
        }),
      );

      expect(within(card).getByText("Ongoing · avg $1,567 / mo")).toBeTruthy();
      expect(
        within(card).getByText("$1,200.50 still owed · $112.50 not billed yet"),
      ).toBeTruthy();
    });

    it("reads the same money as the deal page", async () => {
      current = billingOf({
        work: [work("Coaching, J. Smith, 45 min", 112.5)],
        invoices: [
          invoice("1021", "2026-08-29", 1200.5, 0),
          invoice("1030", "2026-10-09", 1200.5, 1200.5, "OVERDUE"),
        ],
      });
      mount();
      await screen.findByText("$112.50 not billed yet · 1 line");
      screen.getByText("$1,200.50 still owed · 1 overdue");
      screen.getByText("Averaging $600 a month since August");
      cleanup();

      const card = await partnershipCard({
        summary: current.summary,
        linked: true,
      });

      expect(within(card).getByText("Ongoing · avg $600 / mo")).toBeTruthy();
      expect(
        within(card).getByText("$1,200.50 still owed · $112.50 not billed yet"),
      ).toBeTruthy();
    });

    it("uses the deal's own currency", async () => {
      serveBoard({
        deals: [{ ...partnership, currency: "CAD" }],
        ongoing: 1,
        billing: { [DEAL]: busy() },
      });
      wrap(<DealsView />);

      const card = await cardOf("MEDstudy partnership");
      expect(
        within(card).getByText("Ongoing · avg CA$1,600 / mo"),
      ).toBeTruthy();
      expect(
        within(card).getByText("CA$1,200 still owed · CA$450 not billed yet"),
      ).toBeTruthy();
    });

    it("the card says Connect Wave before any link", async () => {
      const card = await partnershipCard(entry({}, false));

      expect(within(card).getByText("Ongoing")).toBeTruthy();
      expect(within(card).getByText("Connect Wave")).toBeTruthy();
      expect(within(card).queryByText("Nothing billed yet")).toBeNull();
    });

    it("the card says Nothing billed yet once a customer is connected", async () => {
      const card = await partnershipCard(entry({}, true));

      expect(within(card).getByText("Nothing billed yet")).toBeTruthy();
      expect(within(card).queryByText("Connect Wave")).toBeNull();
    });

    it("doesn't say nothing was billed when what was billed is all paid", async () => {
      // $4,800 billed, none of it owed, nothing waiting: not "before anything exists".
      const card = await partnershipCard(
        entry({
          averageMonthlyCents: 180000,
          averageSince: "2026-08",
          billedSoFarCents: 480000,
        }),
      );

      expect(within(card).getByText("Ongoing · avg $1,800 / mo")).toBeTruthy();
      expect(
        within(card).queryByText(/Connect Wave|Nothing billed yet/),
      ).toBeNull();
    });

    it.each([true, false])(
      "doesn't say nothing was billed when what was billed is in another currency (connected: %s)",
      async (linked) => {
        // A USD deal whose only counted invoice is in CAD: something has been
        // billed, just not in the deal's currency.
        const card = await partnershipCard(
          entry({ otherCurrencyIds: ["inv-cad"] }, linked),
        );

        expect(within(card).getByText("Ongoing")).toBeTruthy();
        expect(
          within(card).queryByText(/Connect Wave|Nothing billed yet/),
        ).toBeNull();
      },
    );

    it("the pipeline header counts ongoing deals and leaves them out of the total", async () => {
      await partnershipCard(busy());

      // The $10,000 is the pilot alone: the partnership's column sums to 0.
      expect(pipelineLine()).toBe("$10,000 · Open opportunities · 1 ongoing");
    });

    it("counts every ongoing deal on the board, open stages too, and adds nothing to their column", async () => {
      const scoping = deal({
        id: SCOPING,
        name: "Workshop series",
        pricing: "ongoing",
        value_cents: null,
      });
      serveBoard({
        deals: [pilot, scoping, partnership],
        totals: [
          {
            stage: "exploring",
            currency: "USD",
            count: 2,
            value_cents: "1000000",
          },
          totals[1],
        ],
        // Two are on the page; the others are further down their stages.
        ongoing: 4,
        billing: { [SCOPING]: busy(), [DEAL]: busy() },
      });
      wrap(<DealsView />);

      const column = (
        await screen.findByRole("heading", { name: "Exploring2" })
      ).closest("section") as HTMLElement;
      expect(column.querySelector("header p")!.textContent).toBe("$10,000");
      expect(within(column).getByText("Workshop series")).toBeTruthy();
      expect(pipelineLine()).toBe("$10,000 · Open opportunities · 4 ongoing");
    });

    it.each<[string, Record<string, unknown>]>([
      ["is 0", { ongoing: 0, billing: {} }],
      ["is missing, as from an older server", {}],
    ])("leaves the count off when it %s", async (_case, payload) => {
      serveBoard({ deals: [pilot], totals: [totals[0]], ...payload });
      wrap(<DealsView />);

      await cardOf("Career readiness pilot");
      expect(pipelineLine()).toBe("$10,000 · Open opportunities");
    });

    it("draws a board from an older server as it always was", async () => {
      // No `ongoing`, no `billing`, and deals that carry no `pricing`.
      serveBoard({
        deals: [{ ...pilot, pricing: undefined }],
        totals: [totals[0]],
      });
      wrap(<DealsView />);

      const card = await cardOf("Career readiness pilot");
      expect(within(card).getByText("$10,000")).toBeTruthy();
      expect(within(card).getByText("Share program outline")).toBeTruthy();
      expect(screen.queryByText(/ongoing/i)).toBeNull();
    });

    it("shows an ongoing deal that has no billing entry as just Ongoing", async () => {
      // `ongoing` arrived but `billing` did not.
      serveBoard({ ongoing: 1 });
      wrap(<DealsView />);

      const card = await cardOf("MEDstudy partnership");
      expect(within(card).getByText("Ongoing")).toBeTruthy();
      expect(within(card).queryByText("—")).toBeNull();
      expect(
        within(card).queryByText(/Connect Wave|Nothing billed yet/),
      ).toBeNull();
    });

    it("the exported spreadsheet says Ongoing for value, as the list does", async () => {
      // jsdom has neither object URLs nor the download a link click starts.
      const files: Blob[] = [];
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        value: vi.fn((file: Blob) => {
          files.push(file);
          return "blob:deals";
        }),
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        value: vi.fn(),
      });
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
        () => {},
      );
      try {
        serve((path, _body, method) =>
          method === "GET" && path.startsWith("records/deals?")
            ? { items: [pilot, partnership], total: 2, nextCursor: null }
            : undefined,
        );
        wrap(<RecordsView kind="deals" />);
        await screen.findByText("Career readiness pilot");

        fireEvent.click(
          screen.getByRole("button", { name: "Export spreadsheet" }),
        );

        await waitFor(() => expect(files).toHaveLength(1));
        const text = new TextDecoder().decode(await files[0].arrayBuffer());
        const [header, ...rows] = text
          .split("\r\n")
          .map((line) => line.slice(1, -1).split('","'));
        const cell = (deal: string, column: string) =>
          rows.find((row) => row[header.indexOf("name")] === deal)?.[
            header.indexOf(column)
          ];
        expect(rows).toHaveLength(2);
        // The list's wording, not the text "null" an ongoing deal's cell had.
        expect(cell("MEDstudy partnership", "value")).toBe("Ongoing");
        expect(cell("MEDstudy partnership", "currency")).toBe("USD");
        // A one-amount deal's value is still the number, in dollars.
        expect(cell("Career readiness pilot", "value")).toBe("10000");
      } finally {
        Reflect.deleteProperty(URL, "createObjectURL");
        Reflect.deleteProperty(URL, "revokeObjectURL");
      }
    });

    it("the list shows Ongoing for value", async () => {
      serve((path, _body, method) =>
        method === "GET" && path.startsWith("records/deals?")
          ? { items: [pilot, partnership], total: 2, nextCursor: null }
          : undefined,
      );
      wrap(<RecordsView kind="deals" />);

      const valueOf = async (name: string) => {
        const row = (await screen.findByText(name)).closest("tr")!,
          column = [
            ...row.closest("table")!.querySelectorAll("th"),
          ].findIndex((th) => th.textContent === "Value");
        return row.querySelectorAll("td")[column].textContent;
      };
      expect(await valueOf("MEDstudy partnership")).toBe("Ongoing");
      expect(await valueOf("Career readiness pilot")).toBe("$10,000");
      // The Stage dropdown has loaded too, so nothing is left to settle.
      await screen.findByLabelText("Stage for MEDstudy partnership");
    });
  });
});
