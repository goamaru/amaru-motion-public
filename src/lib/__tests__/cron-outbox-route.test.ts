import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { processDueEmailOutboxItems, reclaimStalledOutboxItems } = vi.hoisted(() => ({
  processDueEmailOutboxItems: vi.fn(),
  reclaimStalledOutboxItems: vi.fn(),
}));

vi.mock("@/lib/email-outbox", () => ({
  processDueEmailOutboxItems,
  reclaimStalledOutboxItems,
}));

import { GET } from "@/app/api/cron/email-outbox/route";

function request(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("https://motion.test/api/cron/email-outbox", { headers });
}

beforeEach(() => {
  processDueEmailOutboxItems.mockReset().mockResolvedValue({ processed: 0, items: [] });
  reclaimStalledOutboxItems.mockReset().mockResolvedValue(0);
  process.env.CRON_SECRET = "secret-value";
});

describe("outbox cron authorization", () => {
  it("runs the worker for a caller carrying the scheduler's secret", async () => {
    const response = await GET(request({ authorization: "Bearer secret-value" }));

    expect(response.status).toBe(200);
    expect(processDueEmailOutboxItems).toHaveBeenCalled();
  });

  it("turns away a caller with no credentials", async () => {
    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(processDueEmailOutboxItems).not.toHaveBeenCalled();
  });

  it("turns away a caller presenting the wrong secret", async () => {
    const response = await GET(request({ authorization: "Bearer wrong-value" }));

    expect(response.status).toBe(401);
    expect(processDueEmailOutboxItems).not.toHaveBeenCalled();
  });

  /* An unset secret must not degrade into an open endpoint: this one sends
     mail, so the safe reading of "no secret configured" is "nobody may call
     it", never "anybody may". */
  it("refuses to run at all when no secret is configured", async () => {
    delete process.env.CRON_SECRET;

    const response = await GET(request({ authorization: "Bearer secret-value" }));

    expect(response.status).toBe(503);
    expect(processDueEmailOutboxItems).not.toHaveBeenCalled();
  });

  it("does not accept an empty secret as a match for an empty header", async () => {
    process.env.CRON_SECRET = "";

    const response = await GET(request({ authorization: "Bearer " }));

    expect(response.status).toBe(503);
    expect(processDueEmailOutboxItems).not.toHaveBeenCalled();
  });
});

describe("outbox cron behaviour", () => {
  it("drains every mailbox rather than one signed-in user's", async () => {
    await GET(request({ authorization: "Bearer secret-value" }));

    const [options] = processDueEmailOutboxItems.mock.calls[0] ?? [];
    expect(options?.ownerId).toBeUndefined();
  });

  it("recovers messages stranded by an interrupted worker before claiming more", async () => {
    const order: string[] = [];
    reclaimStalledOutboxItems.mockImplementation(async () => {
      order.push("reclaim");
      return 1;
    });
    processDueEmailOutboxItems.mockImplementation(async () => {
      order.push("process");
      return { processed: 0, items: [] };
    });

    await GET(request({ authorization: "Bearer secret-value" }));

    expect(order).toEqual(["reclaim", "process"]);
  });

  it("reports what it did so a failing schedule is visible in the logs", async () => {
    processDueEmailOutboxItems.mockResolvedValue({ processed: 2, items: [] });
    reclaimStalledOutboxItems.mockResolvedValue(1);

    const response = await GET(request({ authorization: "Bearer secret-value" }));

    expect(await response.json()).toMatchObject({ processed: 2, reclaimed: 1 });
  });

  it("answers with an error status when the queue cannot be drained", async () => {
    processDueEmailOutboxItems.mockRejectedValue(new Error("Postgres is down"));

    const response = await GET(request({ authorization: "Bearer secret-value" }));

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: "Postgres is down" });
  });
});
