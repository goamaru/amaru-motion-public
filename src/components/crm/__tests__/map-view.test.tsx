/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { MapData, MapLink, MapPerson } from "@/lib/crm/store/links";
import { effectiveStage } from "@/lib/crm/intro-status";
import { CrmProvider } from "../CrmProvider";
import { CrmApp } from "../CrmApp";
import { MapView } from "../map/MapView";
import { todayBuckets } from "@/lib/crm/types";

const P = (id: string, name: string, company_name: string | null = null): MapPerson => ({
  id,
  name,
  company_name,
  name_only: false,
});
const base = {
  stage: null,
  offered_on: null,
  introduced_on: null,
  met_on: null,
  thanked: null,
  note: null,
  source: "user",
  thread_id: null,
  effective_stage: null,
} as const;
/** An introduction as the server sends it: `effective_stage` is the stage its status implies. */
const intro = (
  id: string,
  from: string,
  to: string,
  created: string,
  status: NonNullable<MapLink["status"]>,
  extra: Partial<MapLink> = {},
): MapLink => ({
  ...base,
  id,
  kind: "intro",
  from,
  to,
  created_at: created,
  status,
  effective_stage: effectiveStage(extra.stage ?? "offered", status),
  ...extra,
});
const knows = (id: string, from: string, to: string, created: string): MapLink => ({
  ...base,
  id,
  kind: "knows",
  from,
  to,
  created_at: created,
  status: null,
});

const people = [
  P("toni", "Toni Merriman", "Crestmoor Medical School"),
  P("cole", "Cole Ashby", "Genvia"),
  P("jerry", "Jerry Rourke"),
  P("wendy", "Wendy Ortiz"),
  P("jon", "Jon Park"),
  P("lauren", "Lauren Fry"),
];
const links = [
  intro("l1", "toni", "cole", "2026-10-01T12:00:00Z", { key: "thank_owed", date: "2026-10-15" }, { stage: "met" }),
  intro("l2", "toni", "jerry", "2026-10-20T12:00:00Z", { key: "offered", date: "2026-10-20" }, {
    stage: "offered",
    offered_on: "2026-10-20",
  }),
  intro("l3", "wendy", "jon", "2026-10-05T12:00:00Z", { key: "introduced", date: null }, { stage: "introduced" }),
  knows("k1", "toni", "lauren", "2026-10-07T12:00:00Z"),
];

let map: MapData;
const empty = { items: [], total: 0, nextCursor: null };
beforeEach(() => {
  map = { people, links, reading: { state: "done", left: 0 } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = String(url).replace("/api/crm/", "");
      const today = { ...empty, counts: { your_move: 0, follow_up: 0, coming_up: 0, not_contacted: 0 }, nextOffset: null };
      const result =
        path === "map"
          ? map
          : path === "today?view=overview"
            ? { buckets: Object.fromEntries(todayBuckets.map((b) => [b, today])) }
            : path.startsWith("today?")
              ? today
              : path === "settings"
                ? {
                    config: { sync_enabled: false, test_drive_done_at: null, ai_enabled: true, stages: [] },
                    usage: {},
                    excluded: [],
                    testDrive: null,
                    sync: { state: null, queue: [], channels: [] },
                  }
                : empty;
      return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function wrap(children: ReactNode) {
  return render(
    <CrmProvider>
      <div id="crm-app">{children}</div>
    </CrmProvider>,
  );
}
const filter = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

describe("Map tab", () => {
  it("draws each person once with their status", async () => {
    wrap(<MapView />);
    expect(await screen.findByRole("button", { name: /Cole Ashby, Met · thank Toni/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Jerry Rourke, Offered Oct 20/ })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Toni Merriman/ })).toHaveLength(1);
  });

  it("shows the thank-you owed on someone two people introduced, even when the other introduction came first", async () => {
    map = {
      people,
      links: [
        intro("a", "toni", "cole", "2026-10-01T12:00:00Z", { key: "introduced", date: "2026-10-02" }, { stage: "introduced" }),
        intro("b", "wendy", "cole", "2026-10-20T12:00:00Z", { key: "thank_owed", date: "2026-11-05" }, { stage: "met" }),
        // Two with nothing owed: the earlier one, naming its introducer.
        intro("c", "wendy", "jon", "2026-10-20T12:00:00Z", { key: "thanked", date: "2026-11-01" }, { stage: "met" }),
        intro("d", "toni", "jon", "2026-10-05T12:00:00Z", { key: "introduced", date: "2026-10-06" }, { stage: "introduced" }),
      ],
      reading: { state: "done", left: 0 },
    };
    wrap(<MapView />);
    expect(await screen.findByRole("button", { name: "Cole Ashby, Met · thank Wendy" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Jon Park, Introduced Oct 6 · Toni" })).toBeTruthy();
    // The legend's dashed line covers offered, asked and asking alike.
    const legend = within(screen.getByRole("list", { name: "Lines" }));
    expect(legend.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Introduced", "Not introduced yet", "Knows"]);
  });

  it("calls an introducer saved last name first by their first name", async () => {
    map = {
      people: [P("sam", "Corbin, Sam", "HMS MEDstudy"), P("alexis", "Alexis García")],
      links: [intro("s1", "sam", "alexis", "2026-11-05T12:00:00Z", { key: "thank_owed", date: "2026-11-17" }, { stage: "met" })],
      reading: { state: "done", left: 0 },
    };
    wrap(<MapView />);
    expect(await screen.findByRole("button", { name: "Alexis García, Met · thank Sam" })).toBeTruthy();
  });

  it("counts and applies the filters", async () => {
    wrap(<MapView />);
    await screen.findByRole("button", { name: /Jerry Rourke/ });
    const count = (name: string) => filter(name).querySelector(".crm-queue-count")?.textContent;
    expect([count("All"), count("Open offers"), count("Thank-you owed")]).toEqual(["4", "1", "1"]);
    expect(filter("All").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(filter("Thank-you owed"));
    expect(filter("Thank-you owed").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: /Jerry Rourke/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Cole Ashby/ })).toBeTruthy();
  });

  it("selects a person with the keyboard", async () => {
    wrap(<MapView />);
    const cole = await screen.findByRole("button", { name: /Cole Ashby/ });
    expect(cole.getAttribute("aria-pressed")).toBe("false");
    cole.focus();
    fireEvent.keyDown(cole, { key: "Enter" });
    expect(screen.getByRole("button", { name: /Cole Ashby/ }).getAttribute("aria-pressed")).toBe("true");
    const jerry = screen.getByRole("button", { name: /Jerry Rourke/ });
    fireEvent.keyDown(jerry, { key: " " });
    expect(jerry.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /Cole Ashby/ }).getAttribute("aria-pressed")).toBe("false");
  });

  it("says so when there is nothing yet", async () => {
    map = { people: [], links: [], reading: { state: "done", left: 0 } };
    wrap(<MapView />);
    expect(
      await screen.findByText("No introductions yet. Add one, or they'll appear here as they come in by email."),
    ).toBeTruthy();
  });

  it("has a Map tab after Deals", async () => {
    wrap(<CrmApp />);
    await screen.findByText("You're caught up on replies.");
    const nav = screen.getByRole("navigation", { name: "CRM sections" });
    expect(within(nav).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Today",
      "People",
      "Companies",
      "Deals",
      "Map",
      "Activity",
      "Settings",
    ]);
    fireEvent.click(within(nav).getByRole("button", { name: "Map" }));
    expect(await screen.findByRole("heading", { name: "Map" })).toBeTruthy();
    await screen.findByRole("button", { name: /Cole Ashby/ });
  });
});

describe("Filling the map from email", () => {
  let requests: { path: string; body: unknown }[];
  let refuse: Record<string, string>; // POST path → what the server says
  let sample: unknown;
  const INVITE =
    "Motion can fill this map from your email since August 1. It reads each conversation between people, adds the introductions and offers it finds, and links each one to its email.";
  beforeEach(() => {
    requests = [];
    refuse = {};
    sample = {
      rows: [
        {
          subject: "Intros",
          day: "2026-11-02",
          found: [
            {
              introducer: "Toni Merriman",
              introduced: "Cole Ashby",
              company: null,
              stage: "introduced",
              adds: true,
              new_person: false,
            },
            {
              introducer: "jerry@example.org",
              introduced: "Pat Doe",
              company: null,
              stage: "offered",
              adds: false,
              new_person: false,
              reason: "not_in_thread",
            },
            {
              introducer: "Wendy Ortiz",
              introduced: "Jon Park",
              company: "Genvia",
              stage: "asking",
              adds: true,
              new_person: true,
            },
          ],
        },
        { subject: "Lunch", day: "2026-10-30", found: [] },
      ],
    };
    const read = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const path = String(url).replace("/api/crm/", "");
        if (init?.method !== "POST") return read(url, init);
        requests.push({ path, body: JSON.parse(String(init.body)) });
        const body = refuse[path] ? { error: refuse[path] } : path === "links/sample" ? sample : { ok: true };
        return new Response(JSON.stringify(body), {
          status: refuse[path] ? 429 : 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
  });
  const posts = (path: string) => requests.filter((r) => r.path === path);

  it("offers a sample and Start before anything is read", async () => {
    map = { people: [], links: [], reading: { state: "off", left: 0 } };
    wrap(<MapView />);
    expect(await screen.findByText(INVITE)).toBeTruthy();
    expect(
      screen.getByText("No introductions yet. Add one here, or press Start to fill the map from your email."),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "A name to look for" }), { target: { value: "  Toni " } });
    fireEvent.click(screen.getByRole("button", { name: "Show me a sample first" }));
    expect(screen.getByText("Reading up to 10 conversations…")).toBeTruthy();
    expect(await screen.findByText("Toni Merriman → Cole Ashby · Introduced · from “Intros” (Nov 2)")).toBeTruthy();
    expect(screen.getByText("Wouldn't add: jerry@example.org → Pat Doe (the introducer isn't in this conversation)")).toBeTruthy();
    // Someone Motion doesn't have yet is marked, so a duplicate can be seen before Start.
    expect(screen.getByText("Wendy Ortiz → Jon Park (new person) · Is asking · from “Intros” (Nov 2)")).toBeTruthy();
    expect(screen.getByText("Nothing found in “Lunch”")).toBeTruthy();
    expect(screen.queryByText("Reading up to 10 conversations…")).toBeNull();
    expect(requests).toEqual([{ path: "links/sample", body: { q: "Toni" } }]);
    // Once Start is pressed the map reloads, reading: nothing is queued until
    // the next mail check runs the look-back.
    map = { people: [], links: [], reading: { state: "running", left: 0 } };
    const start = screen.getByRole("button", { name: "Start" });
    fireEvent.click(start);
    fireEvent.click(start);
    expect(
      await screen.findByText(
        /^Reading your email since August 1 for introductions\. Starting with the next mail check\./,
      ),
    ).toBeTruthy();
    expect(posts("links/start")).toEqual([{ path: "links/start", body: {} }]);
    expect(screen.queryByText(INVITE)).toBeNull();
    expect(
      screen.getByText("No introductions yet. Add one, or they'll appear here as they come in by email."),
    ).toBeTruthy();
  });

  it("says in plain words why the sample wouldn't add a line", async () => {
    const why: Record<string, string> = {
      not_in_thread: "the introducer isn't in this conversation",
      is_user: "that's you",
      machine: "not a person's address",
      same_person: "same person on both ends",
      no_name: "no name given",
      introducer_unknown: "the introducer isn't in the CRM",
      never_track: "on Never track",
      hidden_by_user: "hidden or deleted by you",
      removed: "you removed this line",
      not_in_text: "the name isn't in the email",
    };
    map = { people, links, reading: { state: "off", left: 0 } };
    sample = {
      rows: [
        {
          subject: "Intros",
          day: "2026-11-02",
          found: Object.keys(why).map((reason, i) => ({
            introducer: "Toni Merriman",
            introduced: `Person ${i}`,
            company: null,
            stage: "offered",
            adds: false,
            new_person: false,
            reason,
          })),
        },
      ],
    };
    wrap(<MapView />);
    fireEvent.click(await screen.findByRole("button", { name: "Show me a sample first" }));
    const list = within(await screen.findByRole("list", { name: "Sample" }));
    expect(list.getAllByRole("listitem").map((li) => li.textContent)).toEqual(
      Object.values(why).map((words, i) => `Wouldn't add: Toni Merriman → Person ${i} (${words})`),
    );
    // A line that wouldn't be added never says "new person".
    expect(list.queryByText(/new person/)).toBeNull();
  });

  it("says when the sample stopped early, and which conversations it couldn't read", async () => {
    map = { people, links, reading: { state: "off", left: 0 } };
    sample = {
      rows: [
        {
          subject: "Intros",
          day: "2026-11-02",
          found: [
            {
              introducer: "Toni Merriman",
              introduced: "Cole Ashby",
              company: null,
              stage: "offered",
              adds: true,
              new_person: false,
            },
          ],
        },
        { subject: "Lunch", day: "2026-10-30", found: [], unread: true },
      ],
      stopped: "gmail",
    };
    wrap(<MapView />);
    fireEvent.click(await screen.findByRole("button", { name: "Show me a sample first" }));
    const result = await screen.findByRole("status");
    expect(await within(result).findByText("Toni Merriman → Cole Ashby · Offered · from “Intros” (Nov 2)")).toBeTruthy();
    expect(within(result).getByText("Couldn't read “Lunch”")).toBeTruthy();
    expect(within(result).queryByText(/Nothing found/)).toBeNull();
    expect(within(result).getByText("Stopped early: Gmail isn't answering right now.")).toBeTruthy();
    for (const [stopped, line] of [
      ["budget", "Stopped early: today's AI budget is used up."],
      ["ai", "Stopped early: the AI isn't answering right now."],
      ["time", "Stopped early: it took too long."],
    ]) {
      sample = { rows: [{ subject: "Intros", day: "2026-11-02", found: [] }], stopped };
      fireEvent.click(screen.getByRole("button", { name: "Show me a sample first" }));
      expect(await within(result).findByText(line)).toBeTruthy();
      expect(within(result).getByText("Nothing found in “Intros”")).toBeTruthy();
    }
  });

  it("sends no name when the box is empty, and says when nothing matched or what went wrong", async () => {
    map = { people, links, reading: { state: "off", left: 0 } };
    sample = { rows: [] };
    wrap(<MapView />);
    fireEvent.change(await screen.findByRole("textbox", { name: "A name to look for" }), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Show me a sample first" }));
    expect(await screen.findByText("No conversations matched. Try a name.")).toBeTruthy();
    expect(requests).toEqual([{ path: "links/sample", body: {} }]);
    refuse = { "links/sample": "Today's CRM AI budget is reached.", "links/start": "CRM AI is disabled." };
    fireEvent.click(screen.getByRole("button", { name: "Show me a sample first" }));
    expect(await screen.findByText("Today's CRM AI budget is reached.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByText("CRM AI is disabled.")).toBeTruthy();
    // With links on the map the empty sentence isn't shown.
    expect(screen.queryByText(/No introductions yet/)).toBeNull();
  });

  it("stops reading from the quiet line, and offers Start again", async () => {
    map = { people, links, reading: { state: "running", left: 212 } };
    wrap(<MapView />);
    const line = await screen.findByText(/^Reading your email since August 1 for introductions\. 212 conversations left\./);
    const stop = within(line).getByRole("button", { name: "Stop" });
    // Refused: it says why, and reading goes on.
    refuse = { "links/stop": "Motion is busy. Try again." };
    fireEvent.click(stop);
    expect(await screen.findByText("Motion is busy. Try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    // Stopped: the map reloads as off, and the start panel is back.
    refuse = {};
    map = { people, links, reading: { state: "off", left: 0 } };
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(await screen.findByText(INVITE)).toBeTruthy();
    expect(posts("links/stop")).toEqual([
      { path: "links/stop", body: {} },
      { path: "links/stop", body: {} },
    ]);
    expect(screen.queryByText(/Reading your email/)).toBeNull();
    expect(screen.queryByText("Motion is busy. Try again.")).toBeNull();
    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
    // Between Start and the first mail check there is a Stop too.
    cleanup();
    map = { people, links, reading: { state: "running", left: 0 } };
    wrap(<MapView />);
    expect(await screen.findByRole("button", { name: "Stop" })).toBeTruthy();
  });

  it("says how much is left while it reads, and nothing once done", async () => {
    map = { people, links, reading: { state: "running", left: 212 } };
    wrap(<MapView />);
    expect(
      await screen.findByText(/^Reading your email since August 1 for introductions\. 212 conversations left\./),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    cleanup();
    map = { people, links, reading: { state: "done", left: 0 } };
    wrap(<MapView />);
    await screen.findByRole("button", { name: /Cole Ashby/ });
    expect(screen.queryByText(/Reading your email/)).toBeNull();
    expect(screen.queryByText(INVITE)).toBeNull();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    await waitFor(() => expect(requests).toEqual([]));
  });
});
