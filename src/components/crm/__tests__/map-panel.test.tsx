/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { MapData, MapLink, MapPerson } from "@/lib/crm/store/links";
import { effectiveStage } from "@/lib/crm/intro-status";
import { CrmProvider } from "../CrmProvider";
import { MapView } from "../map/MapView";
import { introSentence } from "../map/MapPanel";

/* The panel under the map for the person picked on it, and the one-line Add
   introduction form above the drawing. */

const P = (id: string, name: string, company_name: string | null = null, name_only = false): MapPerson => ({
  id,
  name,
  company_name,
  name_only,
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
  status: null,
} as const;
/** A line as the server sends it: an introduction's `effective_stage` is the stage its status implies. */
const link = (id: string, kind: MapLink["kind"], from: string, to: string, extra: Partial<MapLink> = {}): MapLink => ({
  ...base,
  id,
  kind,
  from,
  to,
  created_at: "2026-10-01T12:00:00Z",
  effective_stage: extra.stage && extra.status ? effectiveStage(extra.stage, extra.status) : null,
  ...extra,
});

const people = [
  P("p1", "Toni Merriman", "Mass. Business Roundtable"),
  P("p2", "Cole Ashby", "Genvia"),
  P("p3", "Jerry Rourke", null, true),
  P("p4", "Lauren Jones"),
];
const links = [
  link("l1", "intro", "p1", "p2", {
    stage: "met",
    introduced_on: "2026-11-02",
    source: "ai",
    thread_id: "t1",
    status: { key: "thank_owed", date: "2026-11-09" },
  }),
  link("l2", "intro", "p1", "p3", {
    stage: "offered",
    offered_on: "2026-10-20",
    status: { key: "offered", date: "2026-10-20" },
  }),
  link("k1", "knows", "p1", "p4", { note: "MassSkills co-chairs" }),
];
// What the People search finds: someone off the map, and Lauren.
const found = [
  { id: "p1", name: "Toni Merriman", company_name: "Mass. Business Roundtable" },
  { id: "p4", name: "Lauren Jones", company_name: null },
  { id: "p9", name: "Paul Silva", company_name: null },
];

let map: MapData;
let requests: { path: string; body: unknown }[];
let refuse: string | null; // a POST path the server says no to
let gate: Promise<void> | null; // the next POST waits for this before it answers
let added: string; // the line the server says Add made, or found already there
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  map = { people, links, reading: { state: "done", left: 0 } };
  requests = [];
  refuse = null;
  gate = null;
  added = "l-new";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url).replace("/api/crm/", "");
      if (init?.method === "POST") {
        requests.push({ path, body: JSON.parse(String(init.body)) });
        const waiting = gate;
        gate = null;
        if (waiting) await waiting;
        if (path === refuse) return new Response(JSON.stringify({ error: "That date can't be saved." }), { status: 400 });
        if (path === "links") return json({ link_id: added });
        return json(path === "links/remove" ? { undo_id: "u1", removed: 1 } : { ok: true });
      }
      if (path === "map") return json(map);
      if (path.startsWith("records/people?")) {
        const q = new URL(`http://x/${path}`).searchParams.get("q")!.toLowerCase();
        const items = found.filter((r) => r.name.toLowerCase().includes(q));
        return json({ items, total: items.length, nextCursor: null });
      }
      return json({ items: [], total: 0, nextCursor: null });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount() {
  render(
    <CrmProvider>
      <div id="crm-app">
        <MapView />
      </div>
    </CrmProvider>,
  );
  await screen.findByRole("group", { name: "Introductions map" });
}
/** Picks someone on the drawing and answers their panel. */
async function select(name: string) {
  const drawing = screen.getByRole("group", { name: "Introductions map" });
  fireEvent.click(within(drawing).getByRole("button", { name: new RegExp(`^${name}`) }));
  return within(await screen.findByRole("region", { name }));
}
/** Types into a person box and picks the option that matches. */
async function pick(box: HTMLElement, typed: string, option: string | RegExp) {
  fireEvent.change(box, { target: { value: typed } });
  fireEvent.click(await screen.findByRole("option", { name: option }));
}
const whoBox = () => screen.getByRole("combobox", { name: "Who" });
const whomBox = () => screen.getByRole("combobox", { name: "Whom" });
const verbBox = () => screen.getByRole("combobox", { name: "What happened" }) as HTMLSelectElement;
const posted = () => waitFor(() => expect(requests.length).toBeGreaterThan(0));

describe("Map panel and Add line", () => {
  it("adds an offer from the one line", async () => {
    await mount();
    await pick(whoBox(), "Ton", /Toni Merriman/);
    fireEvent.change(verbBox(), { target: { value: "offered" } });
    await pick(whomBox(), "Jerry Rourke", "Add “Jerry Rourke”");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await posted();
    expect(requests.at(-1)).toEqual({
      path: "links",
      body: { kind: "intro", stage: "offered", from: { id: "p1" }, to: { name: "Jerry Rourke" } },
    });
    // Both boxes empty again; the verb stays for the next one.
    await waitFor(() => expect((whoBox() as HTMLInputElement).value).toBe(""));
    expect((whomBox() as HTMLInputElement).value).toBe("");
    expect(verbBox().value).toBe("offered");
  });

  describe("after Add", () => {
    const add = async (who: [string, RegExp], whom: [string, string | RegExp]) => {
      await pick(whoBox(), ...who);
      await pick(whomBox(), ...whom);
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      await posted();
    };

    it("opens the person introduced once the map has the new line", async () => {
      await mount();
      // The reload after Add brings the new line: Toni → Paul Silva.
      added = "l9";
      map = {
        ...map,
        people: [...people, P("p9", "Paul Silva")],
        links: [
          ...links,
          link("l9", "intro", "p1", "p9", { stage: "introduced", status: { key: "introduced", date: "2026-11-19" } }),
        ],
      };
      await add(["Ton", /Toni Merriman/], ["Paul", /Paul Silva/]);
      const panel = within(await screen.findByRole("region", { name: "Paul Silva" }));
      expect(panel.getByText("Toni Merriman introduced you.")).toBeTruthy();
    });

    it("opens them for a line that was on the map already, showing everyone if the filter hid it", async () => {
      await mount();
      fireEvent.click(screen.getByRole("button", { name: /^Thank-you owed/ }));
      expect(within(screen.getByRole("group", { name: "Introductions map" })).queryByRole("button", { name: /^Jerry Rourke/ })).toBeNull();
      // The server answers with the offer to Jerry that is already there.
      added = "l2";
      fireEvent.change(verbBox(), { target: { value: "offered" } });
      await add(["Ton", /Toni Merriman/], ["Jerry Rourke", "Add “Jerry Rourke”"]);
      expect(await screen.findByRole("region", { name: "Jerry Rourke" })).toBeTruthy();
      expect(screen.getByRole("button", { name: /^All/ }).getAttribute("aria-pressed")).toBe("true");
    });

    it("opens one of the two for a knows line", async () => {
      await mount();
      added = "k1";
      fireEvent.change(verbBox(), { target: { value: "knows" } });
      await add(["Ton", /Toni Merriman/], ["Lau", /Lauren Jones/]);
      expect(await screen.findByRole("region", { name: "Lauren Jones" })).toBeTruthy();
    });

    it("picks nobody when the map comes back without the line, then or later", async () => {
      await mount();
      await select("Cole Ashby");
      await add(["Ton", /Toni Merriman/], ["Paul", /Paul Silva/]);
      await waitFor(() => expect((whoBox() as HTMLInputElement).value).toBe(""));
      // Cole stays picked; a line by that id turning up later picks nobody.
      map = {
        ...map,
        people: [...people, P("p9", "Paul Silva")],
        links: [...links, link("l-new", "intro", "p1", "p9", { stage: "offered", status: { key: "offered", date: null } })],
      };
      fireEvent.click(screen.getByRole("button", { name: "Toni thanked" }));
      await screen.findByRole("button", { name: /^Paul Silva/ });
      expect(screen.getByRole("region", { name: "Cole Ashby" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Paul Silva" })).toBeNull();
    });
  });

  it("sends a knows line with its note", async () => {
    await mount();
    await pick(whoBox(), "Ton", /Toni Merriman/);
    fireEvent.change(verbBox(), { target: { value: "knows" } });
    await pick(whomBox(), "Lau", /Lauren Jones/);
    const note = screen.getByPlaceholderText("How they know each other") as HTMLInputElement;
    expect(note.maxLength).toBe(140);
    fireEvent.change(note, { target: { value: "MassSkills co-chairs" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await posted();
    expect(requests.at(-1)).toEqual({
      path: "links",
      body: { kind: "knows", from: { id: "p1" }, to: { id: "p4" }, note: "MassSkills co-chairs" },
    });
    await waitFor(() => expect(note.value).toBe(""));
  });

  it("brings the panel into view when someone is picked, once each", async () => {
    // jsdom has no scrollIntoView: stand one in.
    const scrolled = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, writable: true, value: scrolled });
    try {
      await mount();
      await select("Cole Ashby");
      expect(scrolled.mock.calls).toEqual([[{ block: "nearest", behavior: "smooth" }]]);
      expect((scrolled.mock.contexts[0] as Element).getAttribute("aria-label")).toBe("Cole Ashby");
      // A change that reloads the map doesn't scroll again; picking someone else does.
      fireEvent.click(screen.getByRole("button", { name: "Toni thanked" }));
      await posted();
      await waitFor(() => expect(screen.getByRole("button", { name: "Toni thanked" }).getAttribute("aria-disabled")).toBe("false"));
      expect(scrolled).toHaveBeenCalledTimes(1);
      await select("Jerry Rourke");
      expect(scrolled).toHaveBeenCalledTimes(2);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("tells the introduction's story in the panel", async () => {
    await mount();
    const panel = await select("Cole Ashby");
    expect(panel.getByText("Genvia")).toBeTruthy();
    expect(
      await screen.findByText("Toni Merriman introduced you Nov 2. You met Nov 9. Toni hasn't been thanked."),
    ).toBeTruthy();
    const toni = await select("Toni Merriman");
    expect(toni.getByText("Knows Lauren Jones · MassSkills co-chairs")).toBeTruthy();
    expect(toni.getByRole("list", { name: "Offered or asked" })).toBeTruthy();
    const jerry = await select("Jerry Rourke");
    expect(jerry.getByText("Toni Merriman offered Oct 20.")).toBeTruthy();
  });

  it("calls an introducer saved last name first by their first name", () => {
    const owed = link("s1", "intro", "p1", "p2", {
      stage: "met",
      introduced_on: "2026-11-02",
      status: { key: "thank_owed", date: "2026-11-09" },
    });
    expect(introSentence(owed, "Corbin, Sam")).toBe(
      "Corbin, Sam introduced you Nov 2. You met Nov 9. Sam hasn't been thanked.",
    );
  });

  it("marks thanked and not thanked yet", async () => {
    await mount();
    const panel = await select("Cole Ashby");
    expect(panel.queryByRole("button", { name: "Not thanked yet" })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Toni thanked" }));
    await posted();
    expect(requests.at(-1)).toEqual({ path: "links/l1/edit", body: { thanked: "yes" } });
    fireEvent.change(panel.getByRole("combobox", { name: "Stage" }), { target: { value: "introduced" } });
    await waitFor(() => expect(requests.at(-1)).toEqual({ path: "links/l1/edit", body: { stage: "introduced" } }));
  });

  it("offers the thanked buttons only on a line that has met", async () => {
    const withStatus = (status: NonNullable<MapLink["status"]>, stage: NonNullable<MapLink["stage"]>) => ({
      ...map,
      links: map.links.map((l) =>
        l.id === "l1" ? { ...l, stage, status, effective_stage: effectiveStage(stage, status) } : l,
      ),
    });
    // Introduced, not met: neither would be true to say.
    map = withStatus({ key: "introduced", date: "2026-11-02" }, "introduced");
    await mount();
    const cole = await select("Cole Ashby");
    expect(cole.getByText("Toni Merriman introduced you Nov 2.")).toBeTruthy();
    expect(cole.queryByRole("button", { name: "Toni thanked" })).toBeNull();
    expect(cole.queryByRole("button", { name: "Not thanked yet" })).toBeNull();
    // An offer never had them.
    const jerry = await select("Jerry Rourke");
    expect(jerry.queryByRole("button", { name: /thanked/i })).toBeNull();
    cleanup();
    // Thanked: only the way back.
    map = withStatus({ key: "thanked", date: "2026-11-12" }, "met");
    await mount();
    const thanked = await select("Cole Ashby");
    expect(thanked.queryByRole("button", { name: "Toni thanked" })).toBeNull();
    fireEvent.click(thanked.getByRole("button", { name: "Not thanked yet" }));
    await posted();
    expect(requests.at(-1)).toEqual({ path: "links/l1/edit", body: { thanked: "no" } });
  });

  it("shows the stage the line reads as, whatever stage is saved", async () => {
    // Motion found the meeting: the stage saved is still Offered.
    map = {
      ...map,
      links: map.links.map((l) => (l.id === "l1" ? { ...l, stage: "offered", effective_stage: "met" } : l)),
    };
    await mount();
    const panel = await select("Cole Ashby");
    expect((panel.getByRole("combobox", { name: "Stage" }) as HTMLSelectElement).value).toBe("met");
    // The date boxes follow it too.
    expect(panel.getByLabelText("Introduced")).toBeTruthy();
    expect((panel.getByLabelText("Met") as HTMLInputElement).value).toBe("");
    const jerry = await select("Jerry Rourke");
    expect((jerry.getByRole("combobox", { name: "Stage" }) as HTMLSelectElement).value).toBe("offered");
    expect(jerry.queryByLabelText("Met")).toBeNull();
  });

  it("saves a date when it's finished, not on every keystroke", async () => {
    await mount();
    const panel = await select("Cole Ashby");
    const box = panel.getByLabelText("Introduced") as HTMLInputElement;
    expect(box.value).toBe("2026-11-02");
    fireEvent.change(box, { target: { value: "2026-11-03" } });
    expect(requests).toEqual([]);
    fireEvent.blur(box);
    await waitFor(() => expect(requests).toEqual([{ path: "links/l1/edit", body: { introduced_on: "2026-11-03" } }]));
    fireEvent.change(box, { target: { value: "" } });
    expect(requests).toHaveLength(1);
    fireEvent.blur(box);
    await waitFor(() => expect(requests.at(-1)).toEqual({ path: "links/l1/edit", body: { introduced_on: null } }));
    expect(requests).toHaveLength(2);
  });

  it("sends a date typed while another change was on its way, once that change is done", async () => {
    await mount();
    const panel = await select("Cole Ashby");
    let finish!: () => void;
    gate = new Promise<void>((done) => (finish = done));
    fireEvent.click(panel.getByRole("button", { name: "Toni thanked" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    const box = panel.getByLabelText("Introduced") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "2026-11-03" } });
    fireEvent.blur(box);
    // The first change hasn't come back: the date waits in the box, unsent.
    await new Promise((r) => setTimeout(r, 20));
    expect(requests).toHaveLength(1);
    expect(box.value).toBe("2026-11-03");
    finish();
    await waitFor(() =>
      expect(requests).toEqual([
        { path: "links/l1/edit", body: { thanked: "yes" } },
        { path: "links/l1/edit", body: { introduced_on: "2026-11-03" } },
      ]),
    );
    // Sent once.
    await new Promise((r) => setTimeout(r, 30));
    expect(requests).toHaveLength(2);
  });

  it("sends a date again when the saved one changed in between", async () => {
    const introduced = (day: string) => ({
      ...map,
      links: map.links.map((l) => (l.id === "l1" ? { ...l, introduced_on: day } : l)),
    });
    await mount();
    const panel = await select("Cole Ashby");
    const box = panel.getByLabelText("Introduced") as HTMLInputElement;
    // He saves Nov 3, and the map comes back with it.
    map = introduced("2026-11-03");
    fireEvent.change(box, { target: { value: "2026-11-03" } });
    fireEvent.blur(box);
    await waitFor(() => expect(requests).toHaveLength(1));
    // It then changes to Nov 10 some other way (the next reload shows it).
    map = introduced("2026-11-10");
    fireEvent.click(panel.getByRole("button", { name: "Toni thanked" }));
    await waitFor(() => expect(box.value).toBe("2026-11-10"));
    // Typing Nov 3 again is a change, and is sent.
    fireEvent.change(box, { target: { value: "2026-11-03" } });
    fireEvent.blur(box);
    await waitFor(() => expect(requests.at(-1)).toEqual({ path: "links/l1/edit", body: { introduced_on: "2026-11-03" } }));
    expect(requests).toHaveLength(3);
  });

  it("puts the saved date back when saving fails", async () => {
    refuse = "links/l1/edit";
    await mount();
    const panel = await select("Cole Ashby");
    const box = panel.getByLabelText("Introduced") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "2026-11-05" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await panel.findByText("That date can't be saved.")).toBeTruthy();
    expect(box.value).toBe("2026-11-02");
    expect(requests).toHaveLength(1);
  });

  it("keeps a box for a date the stage calls for, even when it was cleared", async () => {
    map = {
      ...map,
      links: map.links.map((l) =>
        l.id === "l1"
          ? { ...l, stage: "introduced", effective_stage: "introduced", introduced_on: null, status: { key: "introduced", date: null } }
          : l,
      ),
    };
    await mount();
    const panel = await select("Cole Ashby");
    expect((panel.getByLabelText("Introduced") as HTMLInputElement).value).toBe("");
    expect(panel.getByLabelText("Offered")).toBeTruthy();
    expect(panel.queryByLabelText("Met")).toBeNull();
  });

  it("lists whom someone introduced apart from whom they only offered", async () => {
    await mount();
    const toni = await select("Toni Merriman");
    const made = within(toni.getByRole("list", { name: "Introduced you to" }));
    expect(made.getAllByRole("button").map((b) => b.textContent)).toEqual(["Cole Ashby"]);
    const open = within(toni.getByRole("list", { name: "Offered or asked" }));
    expect(open.getAllByRole("button").map((b) => b.textContent)).toEqual(["Jerry Rourke"]);
    fireEvent.click(open.getByRole("button", { name: "Jerry Rourke" }));
    expect(await screen.findByRole("region", { name: "Jerry Rourke" })).toBeTruthy();
  });

  it("removes a line and offers Undo", async () => {
    await mount();
    const panel = await select("Cole Ashby");
    const remove = panel.getByRole("button", { name: "Remove" });
    fireEvent.click(remove);
    fireEvent.click(remove);
    await posted();
    expect(requests).toEqual([{ path: "links/remove", body: { ids: ["l1"] } }]);
    expect(await screen.findByText("Removed from the map.")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(requests.at(-1)!.path).toBe("links/u1/undo"));
    await waitFor(() => expect(screen.queryByText("Removed from the map.")).toBeNull());
  });

  it("asks before removing a person from the map and says how many lines go", async () => {
    await mount();
    const panel = await select("Toni Merriman");
    fireEvent.click(panel.getByRole("button", { name: "Remove Toni from map" }));
    expect(
      panel.getByText("Removes Toni Merriman's 2 introductions and 1 knows line. The people stay in the CRM."),
    ).toBeTruthy();
    expect(requests).toEqual([]);
    fireEvent.click(panel.getByRole("button", { name: "Remove from map" }));
    await posted();
    expect(requests.at(-1)).toEqual({ path: "links/remove", body: { person_id: "p1" } });
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("offers Same person as… only on a person with just a name", async () => {
    await mount();
    const cole = await select("Cole Ashby");
    expect(cole.queryByRole("button", { name: "Same person as…" })).toBeNull();
    const jerry = await select("Jerry Rourke");
    fireEvent.click(jerry.getByRole("button", { name: "Same person as…" }));
    await pick(jerry.getByRole("combobox", { name: "Same person as" }), "Paul", /Paul Silva/);
    expect(jerry.getByText("Merge Jerry Rourke into Paul Silva?")).toBeTruthy();
    // A merge can't be undone: the safe answer has the focus, so Enter cancels.
    expect(document.activeElement).toBe(jerry.getByRole("button", { name: "Cancel" }));
    expect(requests).toEqual([]);
    fireEvent.click(jerry.getByRole("button", { name: "Merge" }));
    await posted();
    expect(requests.at(-1)).toEqual({ path: "merge", body: { kind: "people", keep_id: "p9", remove_id: "p3" } });
  });

  it("opens the email an introduction was found in", async () => {
    await mount();
    const heard = vi.fn();
    window.addEventListener("motion:crm-email", heard);
    try {
      const panel = await select("Cole Ashby");
      expect(panel.getByText("Found in email")).toBeTruthy();
      fireEvent.click(panel.getByRole("button", { name: "Open the email" }));
      expect(heard).toHaveBeenCalledTimes(1);
      expect((heard.mock.calls[0][0] as CustomEvent).detail.threadId).toBe("t1");
    } finally {
      window.removeEventListener("motion:crm-email", heard);
    }
  });

  it("starts the Add line from the panel with Who filled in", async () => {
    await mount();
    const panel = await select("Cole Ashby");
    fireEvent.click(panel.getByRole("button", { name: "Cole introduced me to…" }));
    await waitFor(() => expect((whoBox() as HTMLInputElement).value).toBe("Cole Ashby"));
    expect(verbBox().selectedOptions[0].textContent).toBe("introduced me to");
    expect(document.activeElement).toBe(whomBox());
  });
});
