import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const {
  listPendingHoldOwners,
  reconcileConfirmedHolds,
  releaseElapsedHoldSlots,
  runAsUser,
} = vi.hoisted(() => ({
  listPendingHoldOwners: vi.fn(),
  reconcileConfirmedHolds: vi.fn(),
  releaseElapsedHoldSlots: vi.fn(),
  runAsUser: vi.fn(),
}));

vi.mock("@/lib/hold-ownership", () => ({ listPendingHoldOwners }));
vi.mock("@/lib/hold-reconcile", () => ({ reconcileConfirmedHolds }));
vi.mock("@/lib/hold-expiry", () => ({ releaseElapsedHoldSlots }));
vi.mock("@/lib/acting-user", () => ({ runAsUser }));

import { GET } from "@/app/api/cron/holds-expiry/route";

function request(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("https://motion.test/api/cron/holds-expiry", { headers });
}

beforeEach(() => {
  process.env.CRON_SECRET = "secret-value";
  listPendingHoldOwners.mockReset().mockResolvedValue({
    ownerIds: ["user-a", "user-b"],
    unowned: 0,
  });
  reconcileConfirmedHolds
    .mockReset()
    .mockResolvedValue({ scanned: 0, adopted: 0, failures: [] });
  releaseElapsedHoldSlots
    .mockReset()
    .mockResolvedValue({
      scanned: 0,
      slotsReleased: 0,
      holdsExpired: 0,
      failures: [],
    });
  runAsUser.mockReset().mockImplementation(
    async (_ownerId: string, work: () => Promise<unknown>) => work()
  );
});

describe("holds expiry cron", () => {
  it("runs Calendar cleanup inside every hold owner's context", async () => {
    reconcileConfirmedHolds
      .mockResolvedValueOnce({ scanned: 2, adopted: 1, failures: [] })
      .mockResolvedValueOnce({ scanned: 1, adopted: 0, failures: [] });
    releaseElapsedHoldSlots
      .mockResolvedValueOnce({
        scanned: 1,
        slotsReleased: 2,
        holdsExpired: 0,
        failures: [],
      })
      .mockResolvedValueOnce({
        scanned: 1,
        slotsReleased: 1,
        holdsExpired: 1,
        failures: [],
      });

    const response = await GET(
      request({ authorization: "Bearer secret-value" })
    );

    expect(response.status).toBe(200);
    expect(runAsUser.mock.calls.map(([ownerId]) => ownerId)).toEqual([
      "user-a",
      "user-b",
    ]);
    expect(await response.json()).toMatchObject({
      scanned: 2,
      slotsReleased: 3,
      holdsExpired: 1,
      adopted: 1,
      unowned: 0,
    });
  });

  it("does not expose the Calendar-deleting worker without its secret", async () => {
    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(runAsUser).not.toHaveBeenCalled();
  });
});
