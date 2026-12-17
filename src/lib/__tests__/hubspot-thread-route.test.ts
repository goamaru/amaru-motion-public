import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { requireAuth, getThread, logThreadToHubSpot } = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getThread: vi.fn(),
  logThreadToHubSpot: vi.fn(),
}));

vi.mock("@/lib/auth-guard", () => ({ requireAuth }));
vi.mock("@/lib/google-gmail", () => ({ getThread }));
vi.mock("@/lib/hubspot-thread-log", () => ({ logThreadToHubSpot }));

import { POST } from "@/app/api/integrations/hubspot/thread/route";

const THREAD = [{ id: "m1", threadId: "thread-brightlab" }];
const LOGGED = {
  logged: [{ messageId: "m1", emailId: "email-1" }],
  alreadyLogged: [],
  failed: [],
  associationErrors: [],
};

function post(body: unknown) {
  return POST(
    new NextRequest("http://localhost/api/integrations/hubspot/thread", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

beforeEach(() => {
  requireAuth.mockReset();
  requireAuth.mockResolvedValue(null);
  getThread.mockReset();
  getThread.mockResolvedValue(THREAD);
  logThreadToHubSpot.mockReset();
  logThreadToHubSpot.mockResolvedValue(LOGGED);
});

describe("HubSpot thread logging route", () => {
  it("logs the Gmail thread with the popover's choices", async () => {
    const response = await post({
      threadId: "thread-brightlab",
      myEmail: "arturo@goamaru.com",
      counterpartyEmail: "nmiller@brightlab.org",
      associations: [{ objectType: "company", objectId: "9876543210" }],
      newContacts: [{ email: "bortiz@brightlab.org", name: "Ben Ortiz" }],
      skipMessageIds: ["m0"],
    });

    expect(response.status).toBe(200);
    expect(getThread).toHaveBeenCalledWith("thread-brightlab");
    expect(logThreadToHubSpot).toHaveBeenCalledWith({
      messages: THREAD,
      myEmail: "arturo@goamaru.com",
      fallbackCounterpartyEmail: "nmiller@brightlab.org",
      associations: [{ objectType: "company", objectId: "9876543210" }],
      newContacts: [{ email: "bortiz@brightlab.org", name: "Ben Ortiz" }],
      skipMessageIds: ["m0"],
    });
    expect(await response.json()).toEqual(LOGGED);
  });

  it("requires a thread id", async () => {
    const response = await post({ myEmail: "arturo@goamaru.com" });

    expect(response.status).toBe(400);
    expect(getThread).not.toHaveBeenCalled();
  });

  it("reports why nothing was logged", async () => {
    logThreadToHubSpot.mockResolvedValue({
      error: "Couldn't check which emails are already in HubSpot: HubSpot email search failed: 500",
    });

    const response = await post({ threadId: "thread-brightlab", myEmail: "arturo@goamaru.com" });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Couldn't check which emails are already in HubSpot: HubSpot email search failed: 500",
    });
  });

  it("requires myEmail", async () => {
    const response = await post({ threadId: "thread-brightlab" });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "myEmail is required" });
    expect(getThread).not.toHaveBeenCalled();
  });

  it("rejects an association with an unknown objectType", async () => {
    const response = await post({
      threadId: "thread-brightlab",
      myEmail: "arturo@goamaru.com",
      associations: [{ objectType: "person", objectId: "9876543210" }],
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid associations" });
    expect(getThread).not.toHaveBeenCalled();
  });

  it("rejects an association with a non-numeric objectId", async () => {
    const response = await post({
      threadId: "thread-brightlab",
      myEmail: "arturo@goamaru.com",
      associations: [{ objectType: "contact", objectId: "1/../contacts/2" }],
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid associations" });
    expect(getThread).not.toHaveBeenCalled();
  });
});
