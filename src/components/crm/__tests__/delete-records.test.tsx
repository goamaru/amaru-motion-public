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
import { CrmProvider, RecordLink } from "../CrmProvider";
import { RecordsView } from "../RecordsView";
import { ReviewList } from "../ReviewList";

/* Delete: from a record, or many ticked on a list. A notice says what went,
   with Undo; a company that still has people or deals stays and says why. */

const greg = { id: "00000000-0000-4000-8000-0000000000a1", name: "Greg Alvarado" };
const junk = {
  id: "00000000-0000-4000-8000-0000000000a2",
  name: "0100019cbe73f611",
  company_name: "amazonses.com",
};
const bounce = {
  id: "00000000-0000-4000-8000-0000000000a3",
  name: "1axc6e679r268",
  company_name: "hubspotemail.net",
};
const acme = { id: "00000000-0000-4000-8000-0000000000c1", name: "Acme" };
const empty = {
  id: "00000000-0000-4000-8000-0000000000c2",
  name: "tldrnewsletter.com",
};
const gone = {
  id: "00000000-0000-4000-8000-0000000000a4",
  name: "Dana Gone",
  archived_at: "2026-10-21T12:00:00.000Z",
};
const review = "00000000-0000-4000-8000-0000000000e1";

type Call = { path: string; method: string; body: unknown };
let calls: Call[] = [];
let people = [junk, bounce, greg];
let companies = [acme, empty];
let deleteAnswer: (kind: string, ids: string[]) => unknown;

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
const posts = (path: string) =>
  calls.filter((c) => c.method === "POST" && c.path === path);

beforeEach(() => {
  calls = [];
  people = [junk, bounce, greg];
  companies = [acme, empty];
  deleteAnswer = (kind, ids) => {
    const list = kind === "people" ? people : companies;
    const deleted = list.filter((r) => ids.includes(r.id));
    if (kind === "people") people = people.filter((r) => !ids.includes(r.id));
    return { deleted: deleted.map(({ id, name }) => ({ id, name })), kept: [] };
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/api/crm/", "");
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ path, method, body });
      const [, kind, action] = path.split("?")[0].split("/");
      if (method === "POST" && action === "delete") {
        const answer = deleteAnswer(kind, body.ids);
        return answer instanceof Error
          ? json({ error: answer.message }, 500)
          : json(answer);
      }
      if (method === "POST" && action === "restore")
        return json({ restored: [] });
      if (path.startsWith("records/people?")) return json(page(people));
      if (path.startsWith("records/companies?")) return json(page(companies));
      if (path === `records/people/${greg.id}`)
        return json({ ...greg, identities: [], deals: [], followUps: [] });
      if (path === `records/companies/${acme.id}`)
        return json({ ...acme, followUps: [], people_total: 2 });
      if (path === `records/people/${gone.id}`)
        return json({ ...gone, identities: [], deals: [], followUps: [] });
      if (path.startsWith("reviews?"))
        return json({
          items: [
            {
              id: review,
              kind: "identity_match",
              payload: {
                reason: "conflicting_or_archived_identity",
                name: "Dana Gone",
                identities: [{ kind: "email", value: "dana@example.org" }],
                candidate_ids: [gone.id],
              },
              deleted_people: [{ id: gone.id, name: gone.name }],
            },
          ],
          total: 1,
        });
      if (method === "POST" && path === `reviews/${review}`)
        return json({ ok: true });
      return json(page([]));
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
const toast = () => screen.findByRole("status");

describe("Deleting from a record", () => {
  it("asks first, closes the record, and offers Undo", async () => {
    wrap(
      <RecordLink kind="people" id={greg.id}>
        Open Greg
      </RecordLink>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Greg" }));
    await screen.findByRole("heading", { name: "Greg Alvarado" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText("Delete Greg Alvarado?")).toBeTruthy();
    expect(posts("records/people/delete")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect((await toast()).textContent).toContain("Deleted Greg Alvarado.");
    expect(posts("records/people/delete")[0]?.body).toEqual({
      ids: [greg.id],
    });
    expect(screen.queryByRole("heading", { name: "Greg Alvarado" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(posts("records/people/restore")[0]?.body).toEqual({
        ids: [greg.id],
      }),
    );
  });

  it("Keep leaves the record as it was", async () => {
    wrap(
      <RecordLink kind="people" id={greg.id}>
        Open Greg
      </RecordLink>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Greg" }));
    await screen.findByRole("heading", { name: "Greg Alvarado" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.queryByText("Delete Greg Alvarado?")).toBeNull();
    expect(posts("records/people/delete")).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "Greg Alvarado" })).toBeTruthy();
  });

  it("says why a company that still has people and deals stays", async () => {
    deleteAnswer = () => ({
      deleted: [],
      kept: [{ id: acme.id, name: "Acme", people: 2, deals: 1 }],
    });
    wrap(
      <RecordLink kind="companies" id={acme.id}>
        Open Acme
      </RecordLink>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Acme" }));
    await screen.findByRole("heading", { name: "Acme" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Acme wasn't deleted because it still has 2 people and 1 deal.",
    );
    expect(screen.getByRole("heading", { name: "Acme" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

describe("A deleted record", () => {
  it("says so and offers Bring back instead of its actions", async () => {
    wrap(
      <RecordLink kind="people" id={gone.id}>
        Open Dana
      </RecordLink>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Dana" }));
    expect(await screen.findByText("Dana Gone was deleted.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Bring back" }));
    await waitFor(() =>
      expect(posts("records/people/restore")[0]?.body).toEqual({
        ids: [gone.id],
      }),
    );
  });

  it("brings someone back from Needs a look when new mail comes from their address", async () => {
    wrap(<ReviewList />);
    expect(
      await screen.findByText("Dana Gone has this address and was deleted."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Create a different person" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Bring back Dana Gone" }));
    await waitFor(() =>
      expect(posts(`reviews/${review}`)[0]?.body).toEqual({
        action: "attach",
        person_id: gone.id,
      }),
    );
    expect(posts("records/people/restore")[0]?.body).toEqual({
      ids: [gone.id],
    });
  });
});

describe("Deleting ticked rows on a list", () => {
  it("deletes the ticked people at once, clears the ticks, and offers Undo", async () => {
    wrap(<RecordsView kind="people" />);
    fireEvent.click(await screen.findByRole("checkbox", { name: `Select ${junk.name}` }));
    fireEvent.click(screen.getByRole("checkbox", { name: `Select ${bounce.name}` }));
    const bar = screen.getByRole("region", { name: "Ticked records" });
    expect(within(bar).getByText("2 selected")).toBeTruthy();

    fireEvent.click(within(bar).getByRole("button", { name: "Delete" }));
    expect(within(bar).getByText("Delete 2 people?")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "Delete" }));

    expect((await toast()).textContent).toContain("Deleted 2 people.");
    expect(posts("records/people/delete")[0]?.body).toEqual({
      ids: [junk.id, bounce.id],
    });
    await waitFor(() =>
      expect(screen.queryByRole("checkbox", { name: `Select ${junk.name}` })).toBeNull(),
    );
    expect(screen.queryByRole("region", { name: "Ticked records" })).toBeNull();
    expect(
      (screen.getByRole("checkbox", { name: `Select ${greg.name}` }) as HTMLInputElement)
        .checked,
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(posts("records/people/restore")[0]?.body).toEqual({
        ids: [junk.id, bounce.id],
      }),
    );
  });

  it("ticks every row on the page at once, and Clear unticks them", async () => {
    wrap(<RecordsView kind="people" />);
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Select all on this page" }),
    );
    expect(screen.getByText("3 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Ticked records" })).toBeNull();
    expect(posts("records/people/delete")).toHaveLength(0);
  });

  it("starts a new search with nothing ticked", async () => {
    wrap(<RecordsView kind="people" />);
    fireEvent.click(await screen.findByRole("checkbox", { name: `Select ${junk.name}` }));
    expect(screen.getByRole("region", { name: "Ticked records" })).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search people" }), {
      target: { value: "0100" },
    });
    expect(screen.queryByRole("region", { name: "Ticked records" })).toBeNull();
  });

  it("shows some-ticked on the select-all box", async () => {
    wrap(<RecordsView kind="people" />);
    fireEvent.click(await screen.findByRole("checkbox", { name: `Select ${junk.name}` }));
    const all = screen.getByRole("checkbox", {
      name: "Select all on this page",
    }) as HTMLInputElement;
    expect([all.checked, all.indeterminate]).toEqual([false, true]);
  });

  it("keeps the ticks when Delete fails, and says why", async () => {
    deleteAnswer = () => new Error("CRM could not complete this request.");
    wrap(<RecordsView kind="people" />);
    fireEvent.click(await screen.findByRole("checkbox", { name: `Select ${junk.name}` }));
    const bar = screen.getByRole("region", { name: "Ticked records" });
    fireEvent.click(within(bar).getByRole("button", { name: "Delete" }));
    fireEvent.click(within(bar).getByRole("button", { name: "Delete" }));
    expect((await toast()).textContent).toContain(
      "CRM could not complete this request.",
    );
    expect(screen.getByText("1 selected")).toBeTruthy();
  });

  it("says so when the ticked rows were already deleted", async () => {
    deleteAnswer = () => ({ deleted: [], kept: [] });
    wrap(<RecordsView kind="people" />);
    fireEvent.click(await screen.findByRole("checkbox", { name: `Select ${junk.name}` }));
    const bar = screen.getByRole("region", { name: "Ticked records" });
    fireEvent.click(within(bar).getByRole("button", { name: "Delete" }));
    fireEvent.click(within(bar).getByRole("button", { name: "Delete" }));
    expect((await toast()).textContent).toContain("Already deleted.");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("deletes the companies it can and says which stayed", async () => {
    deleteAnswer = () => ({
      deleted: [{ id: empty.id, name: empty.name }],
      kept: [{ id: acme.id, name: "Acme", people: 1, deals: 0 }],
    });
    wrap(<RecordsView kind="companies" />);
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Select all on this page" }),
    );
    const bar = screen.getByRole("region", { name: "Ticked records" });
    fireEvent.click(within(bar).getByRole("button", { name: "Delete" }));
    expect(within(bar).getByText("Delete 2 companies?")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "Delete" }));
    expect((await toast()).textContent).toContain(
      "Deleted tldrnewsletter.com. Acme wasn't deleted because it still has 1 person.",
    );
  });
});
