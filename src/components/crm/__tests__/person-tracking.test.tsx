/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { CrmProvider } from "../CrmProvider";
import { RecordDetail } from "../RecordBubble";

/* A person's page: Stop tracking takes them out of the CRM, and Track again
   brings them back (D36 renamed Hide from CRM and Show in CRM). What the two
   do didn't change. */

const person = "00000000-0000-4000-8000-000000000001";
const empty = { items: [], total: 0, nextCursor: null };
let hidden = false;
const writes: Array<{ method: string; path: string; body: unknown }> = [];

beforeEach(() => {
  hidden = false;
  writes.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const path = String(url).replace("/api/crm/", "");
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body) : undefined;
      if (method !== "GET") writes.push({ method, path, body });
      let result: unknown = method === "GET" ? empty : { ok: true };
      if (path === `records/people/${person}`) {
        if (method === "PATCH") hidden = body.hidden;
        result = {
          id: person,
          name: "Sam Example",
          title: "Director",
          company_id: null,
          notes: "",
          hidden,
          identities: [{ kind: "email", value: "sam@example.org" }],
          draft_ids: [],
          deals: [],
        };
      }
      return new Response(JSON.stringify(result), {
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderSam = () =>
  render(
    <CrmProvider>
      <div id="crm-app">
        <RecordDetail kind="people" id={person} />
      </div>
    </CrmProvider>,
  );

describe("Stop tracking, on a person's page", () => {
  it("is what Hide from CRM is called now, and hides them as it did", async () => {
    renderSam();
    const stop = await screen.findByRole("button", { name: "Stop tracking" });
    expect(screen.queryByRole("button", { name: "Hide from CRM" })).toBeNull();
    fireEvent.click(stop);
    await waitFor(() =>
      expect(writes).toEqual([
        { method: "PATCH", path: `records/people/${person}`, body: { hidden: true } },
      ]),
    );
    // Hidden now, the same button brings them back.
    expect(await screen.findByRole("button", { name: "Track again" })).toBeTruthy();
  });

  it("reads Track again for someone hidden, and shows them as Show in CRM did", async () => {
    hidden = true;
    renderSam();
    const again = await screen.findByRole("button", { name: "Track again" });
    expect(screen.queryByRole("button", { name: "Show in CRM" })).toBeNull();
    fireEvent.click(again);
    await waitFor(() =>
      expect(writes).toEqual([
        { method: "PATCH", path: `records/people/${person}`, body: { hidden: false } },
      ]),
    );
    expect(await screen.findByRole("button", { name: "Stop tracking" })).toBeTruthy();
  });
});
