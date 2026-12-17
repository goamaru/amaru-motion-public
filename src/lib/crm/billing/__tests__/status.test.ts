import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getSetting } = vi.hoisted(() => ({ getSetting: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSetting }));

import { waveStatus } from "../status";
import businessesOne from "@/lib/wave/__tests__/fixtures/businesses-one.json";
import businessesTwo from "@/lib/wave/__tests__/fixtures/businesses-two.json";
import notFound from "@/lib/wave/__tests__/fixtures/error-not-found.json";

// The real Wave client runs here, with fetch standing in for Wave. Nothing is ever sent.
const KEY = "wave-key-SECRET-4f2a";
// 10:42 in New York.
const CHECKED = "2026-10-17T14:42:00.000Z";
const amaru = { id: "biz-amaru", name: "Amaru" };
const side = { id: "biz-side", name: "Side Project LLC" };
const noBusinesses = {
  data: {
    businesses: { pageInfo: { currentPage: 1, totalPages: 1 }, edges: [] },
  },
};

const fetchMock = vi.fn();
let saved: Record<string, string> = {};

beforeEach(() => {
  saved = {};
  getSetting.mockReset();
  getSetting.mockImplementation(async (key: string) => saved[key] ?? "");
  // A request a test didn't plan for fails like a dead network instead of going out.
  fetchMock.mockReset();
  fetchMock.mockRejectedValue(new TypeError("fetch failed"));
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(CHECKED));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Wave answering every request with this body. */
const waveSays = (body: unknown, status = 200) =>
  fetchMock.mockImplementation(async () => Response.json(body, { status }));

/** With a key saved: the status, checked not to carry the key. */
async function statusWithKey() {
  saved.wave_access_token = KEY;
  const status = await waveStatus();
  expect(JSON.stringify(status)).not.toContain(KEY);
  return status;
}

describe("waveStatus", () => {
  it.each<[string, Record<string, string>]>([
    ["nothing saved", {}],
    ["a key of only spaces", { wave_access_token: "  \n" }],
    // The key comes first: a chosen business doesn't make Wave readable.
    ["a business chosen but no key", { wave_business_id: "biz-amaru" }],
  ])("says no_token and asks Wave nothing with %s", async (_when, settings) => {
    saved = { ...settings };
    expect(await waveStatus()).toEqual({
      connected: false,
      checkedAt: CHECKED,
      business: null,
      businesses: [],
      error: "no_token",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is connected to the only business", async () => {
    waveSays(businessesOne);
    expect(await statusWithKey()).toEqual({
      connected: true,
      checkedAt: CHECKED,
      business: amaru,
      businesses: [amaru],
      error: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is connected to the chosen business when there are several", async () => {
    waveSays(businessesTwo);
    saved.wave_business_id = " biz-side ";
    expect(await statusWithKey()).toEqual({
      connected: true,
      checkedAt: CHECKED,
      business: side,
      businesses: [amaru, side],
      error: null,
    });
  });

  it("asks to choose when there are several and none is chosen", async () => {
    waveSays(businessesTwo);
    expect(await statusWithKey()).toEqual({
      connected: false,
      checkedAt: CHECKED,
      business: null,
      businesses: [amaru, side],
      error: "choose_business",
    });
  });

  // A stale choice must not quietly fall back to the only business: the deal's
  // refreshes would ask Wave for the missing one and fail, under "Connected".
  it.each<[string, unknown, unknown[]]>([
    ["several", businessesTwo, [amaru, side]],
    ["only one", businessesOne, [amaru]],
  ])(
    "asks to choose again when the chosen business is gone and Wave lists %s",
    async (_how, listing, listed) => {
      waveSays(listing);
      saved.wave_business_id = "biz-gone";
      expect(await statusWithKey()).toEqual({
        connected: false,
        checkedAt: CHECKED,
        business: null,
        businesses: listed,
        error: "choose_business",
      });
    },
  );

  // Nothing to choose from, so the picker would be empty: the same answer the
  // refresh gets from resolveBusinessId.
  it.each<[string, Record<string, string>]>([
    ["none chosen", {}],
    ["one chosen", { wave_business_id: "biz-amaru" }],
  ])(
    "says not_found when Wave lists no business and %s",
    async (_how, more) => {
      waveSays(noBusinesses);
      saved = { ...more };
      expect(await statusWithKey()).toEqual({
        connected: false,
        checkedAt: CHECKED,
        business: null,
        businesses: [],
        error: "not_found",
      });
    },
  );

  it("says rejected when Wave turns the key down, and doesn't throw", async () => {
    waveSays({}, 401);
    expect(await statusWithKey()).toEqual({
      connected: false,
      checkedAt: CHECKED,
      business: null,
      businesses: [],
      error: "rejected",
    });
  });

  it.each<[string, () => void]>([
    // fetchMock's default is a dead network.
    ["a dead network", () => {}],
    ["an HTTP 503", () => waveSays({}, 503)],
  ])(
    "says unavailable when Wave doesn't answer (%s), and doesn't throw",
    async (_how, setUp) => {
      setUp();
      expect(await statusWithKey()).toEqual({
        connected: false,
        checkedAt: CHECKED,
        business: null,
        businesses: [],
        error: "unavailable",
      });
    },
  );

  it("says not_found when Wave can't find it, and doesn't throw", async () => {
    waveSays(notFound);
    expect(await statusWithKey()).toEqual({
      connected: false,
      checkedAt: CHECKED,
      business: null,
      businesses: [],
      error: "not_found",
    });
  });

  it("passes on an error that isn't Wave's", async () => {
    getSetting.mockRejectedValue(new Error("database is down"));
    await expect(waveStatus()).rejects.toThrow("database is down");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
