import { describe, expect, it } from "vitest";
import type { MapLink, MapPerson } from "@/lib/crm/store/links";
import { COL_GAP, GROUP_GAP, NODE_H, NODE_W, PAD, ROW_GAP, YOU_W, layoutMap } from "../map/layout";

const P = (id: string): MapPerson => ({ id, name: id, company_name: null, name_only: false });
const when = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString();
const base = { stage: null, offered_on: null, introduced_on: null, met_on: null, thanked: false, note: null, source: "manual", thread_id: null } as const;
const intro = (id: string, from: string, to: string, created: number, status = "offered"): MapLink =>
  ({ ...base, id, kind: "intro", from, to, created_at: when(created), status: { key: status, date: null } }) as unknown as MapLink;
const knows = (id: string, a: string, b: string, created: number): MapLink =>
  ({ ...base, id, kind: "knows", from: a, to: b, created_at: when(created), status: null }) as unknown as MapLink;

describe("layoutMap", () => {
  it("puts the introducer at depth 1 and their people at depth 2", () => {
    const { nodes, edges } = layoutMap([P("t"), P("c"), P("j")], [intro("l1", "t", "c", 1), intro("l2", "t", "j", 2)]);
    const at = Object.fromEntries(nodes.map((n) => [n.id, n]));
    expect(at.t).toMatchObject({ depth: 1, parent: "you", x: PAD + YOU_W + COL_GAP });
    expect(at.c).toMatchObject({ depth: 2, parent: "t", y: PAD });
    expect(at.j.y).toBe(PAD + NODE_H + ROW_GAP);
    expect(at.t.y).toBe((at.c.y + at.j.y) / 2);
    expect(edges.filter((e) => e.kind === "you")).toHaveLength(1);
  });

  it("draws a second introducer's line across, without drawing the person twice", () => {
    const { nodes, edges } = layoutMap([P("a"), P("b"), P("x")], [intro("l1", "a", "x", 1), intro("l2", "b", "x", 2)]);
    expect(nodes.filter((n) => n.id === "x")).toHaveLength(1);
    expect(nodes.find((n) => n.id === "x")!.parent).toBe("a");
    expect(edges.find((e) => e.id === "l2")).toMatchObject({ from: "b", to: "x", tree: false });
  });

  it("hangs a knows-only person off the person they know", () => {
    const { nodes, edges } = layoutMap([P("t"), P("c"), P("l")], [intro("l1", "t", "c", 1), knows("k1", "t", "l", 2)]);
    expect(nodes.find((n) => n.id === "l")!.parent).toBe("t");
    expect(edges.find((e) => e.id === "k1")).toMatchObject({ kind: "knows", tree: true });
  });

  it("grows a chain", () => {
    const { nodes } = layoutMap([P("t"), P("c"), P("d")], [intro("l1", "t", "c", 1), intro("l2", "c", "d", 2)]);
    const depth = Object.fromEntries(nodes.map((n) => [n.id, n.depth]));
    expect(depth).toEqual({ t: 1, c: 2, d: 3 });
    expect(nodes.find((n) => n.id === "d")!.x).toBe(PAD + YOU_W + COL_GAP + 2 * (NODE_W + COL_GAP));
  });

  it("finishes on loops and draws each person once", () => {
    const { nodes } = layoutMap([P("a"), P("b")], [intro("l1", "a", "b", 1), intro("l2", "b", "a", 2)]);
    expect(nodes.map((n) => n.id).sort()).toEqual(["a", "b"]);
    const ring = layoutMap([P("a"), P("b"), P("c")], [knows("k1", "a", "b", 1), knows("k2", "b", "c", 2), knows("k3", "a", "c", 3)]);
    expect(ring.nodes).toHaveLength(3);
  });

  it("orders introducers newest activity first and separates their groups", () => {
    const { nodes } = layoutMap(
      [P("a"), P("b"), P("a1"), P("b1")],
      [intro("l1", "a", "a1", 1), intro("l2", "b", "b1", 5)],
    );
    const at = Object.fromEntries(nodes.map((n) => [n.id, n]));
    expect(at.b.y).toBeLessThan(at.a.y);
    expect(at.a1.y - (at.b1.y + NODE_H)).toBe(GROUP_GAP);
  });

  it("marks an introduction that's made", () => {
    const made = layoutMap([P("a"), P("b")], [intro("l1", "a", "b", 1, "introduced")]);
    expect(made.edges.find((e) => e.id === "l1")!.made).toBe(true);
    const not = layoutMap([P("a"), P("b")], [intro("l1", "a", "b", 1, "offered")]);
    expect(not.edges.find((e) => e.id === "l1")!.made).toBe(false);
  });

  it("returns an empty map as just You", () => {
    expect(layoutMap([], []).nodes).toEqual([]);
    expect(layoutMap([P("z")], []).nodes).toEqual([]);
  });
});
