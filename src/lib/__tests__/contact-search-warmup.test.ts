import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.resetModules();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-22T15:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("warmContactSearch", () => {
  it("asks the server to ready contact search, then not again for five minutes", async () => {
    const { warmContactSearch } = await import("@/lib/contact-search-warmup");

    await warmContactSearch();
    vi.setSystemTime(new Date("2026-10-22T15:04:59Z"));
    await warmContactSearch();
    vi.setSystemTime(new Date("2026-10-22T15:05:00Z"));
    await warmContactSearch();

    expect(fetchMock.mock.calls).toEqual([
      ["/api/email/search-warmup", { method: "POST" }],
      ["/api/email/search-warmup", { method: "POST" }],
    ]);
  });

  it("keeps quiet when the request fails", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { warmContactSearch } = await import("@/lib/contact-search-warmup");

    await expect(warmContactSearch()).resolves.toBeUndefined();
  });
});
