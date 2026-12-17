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
import type { TimelineItem } from "@/lib/crm/store/activity";
import { CrmProvider } from "../CrmProvider";
import { ActivityList } from "../ActivityList";

/* A person's history. An email of a conversation closed for good (D36: No
   action needed, or deleted while their word was last) says No reminders, with
   Remind me again as the way back once the notice's Undo is gone. */

const danaId = "00000000-0000-4000-8000-000000000001";
const quietId = "00000000-0000-4000-8000-0000000000c1";
const liveId = "00000000-0000-4000-8000-0000000000c2";

const email = (patch: Partial<TimelineItem>): TimelineItem => ({
  id: "message:1",
  kind: "email",
  at: "2026-10-03T14:00:00.000Z",
  title: "Updated invitation: Session 5",
  body: null,
  external_id: "m1",
  conversation_id: quietId,
  deal_id: null,
  people: [{ id: danaId, name: "Dana Reyes" }],
  no_reminders: false,
  ...patch,
});

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let items: TimelineItem[] = [];

function stubServer(
  overrides: Record<string, () => Response | Promise<Response>> = {},
) {
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
      calls.push({ url, method, body });
      const key = `${method} ${url}`;
      if (overrides[key]) return overrides[key]();
      if (url.startsWith("/api/crm/activity?"))
        return json({ items, total: items.length, nextCursor: null });
      if (key === "POST /api/crm/followups") {
        // Reopened: the same emails, no longer marked.
        items = items.map((item) => ({ ...item, no_reminders: false }));
        return json({ ok: true, undo_id: "undo-1" });
      }
      if (key === "POST /api/crm/followups/undo-1/undo") return json({ ok: true });
      return json({ items: [], total: 0, nextCursor: null });
    }),
  );
  return json;
}

const renderHistory = () =>
  render(
    <CrmProvider>
      <div id="crm-app">
        <ActivityList kind="people" id={danaId} />
      </div>
    </CrmProvider>,
  );
const rowOf = async (title: string) =>
  (await screen.findByText(title)).closest("li") as HTMLElement;
const posts = (url: string) =>
  calls.filter((call) => call.method === "POST" && call.url === url);

beforeEach(() => {
  calls = [];
  items = [
    email({ no_reminders: true }),
    email({
      id: "message:2",
      title: "Pricing for the pilot",
      external_id: "m2",
      conversation_id: liveId,
    }),
  ];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("No reminders in history", () => {
  it("marks the emails of a conversation closed for good, and no others", async () => {
    stubServer();
    renderHistory();
    const quiet = await rowOf("Updated invitation: Session 5");
    expect(within(quiet).getByText("No reminders")).toBeTruthy();
    expect(within(quiet).getByRole("button", { name: "Remind me again" })).toBeTruthy();

    const live = await rowOf("Pricing for the pilot");
    expect(within(live).queryByText("No reminders")).toBeNull();
    expect(within(live).queryByRole("button", { name: "Remind me again" })).toBeNull();
    // Both still open in Email.
    expect(within(live).getByRole("button", { name: "Open email & reply" })).toBeTruthy();
    expect(within(quiet).getByRole("button", { name: "Open email & reply" })).toBeTruthy();
  });

  it("Remind me again reopens the conversation, says so, and offers Undo", async () => {
    stubServer();
    renderHistory();
    const quiet = await rowOf("Updated invitation: Session 5");
    fireEvent.click(within(quiet).getByRole("button", { name: "Remind me again" }));

    await waitFor(() =>
      expect(posts("/api/crm/followups")[0]?.body).toEqual({
        kind: "conversation",
        id: quietId,
        action: "reopen",
      }),
    );
    const toast = await screen.findByText("Reminders are back on for this email.");
    // The history is read again, and the mark is gone.
    await waitFor(() => expect(screen.queryByText("No reminders")).toBeNull());
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(posts("/api/crm/followups/undo-1/undo")).toHaveLength(1));
  });

  it("keeps the mark and says why when the CRM refuses", async () => {
    const json = stubServer();
    stubServer({
      "POST /api/crm/followups": () => json({ error: "Conversation not found." }, 404),
    });
    renderHistory();
    const quiet = await rowOf("Updated invitation: Session 5");
    fireEvent.click(within(quiet).getByRole("button", { name: "Remind me again" }));
    expect(await screen.findByText("Conversation not found.")).toBeTruthy();
    expect(within(quiet).getByText("No reminders")).toBeTruthy();
  });
});
