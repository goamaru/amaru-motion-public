import type { MapLink, MapPerson } from "@/lib/crm/store/links";

export const NODE_W = 240,
  NODE_H = 46,
  ROW_GAP = 8,
  GROUP_GAP = 20,
  COL_GAP = 84,
  YOU_W = 60,
  YOU_H = 36,
  PAD = 16;

export interface LaidNode {
  id: string;
  x: number;
  y: number;
  depth: number;
  parent: string | "you";
}
export interface LaidEdge {
  id: string; // the link's id, or `you:<personId>`
  from: string | "you";
  to: string;
  kind: "you" | "intro" | "knows";
  made: boolean; // intro only: status is introduced, thank_owed or thanked
  tree: boolean; // false for a line drawn across the branches
  d: string; // SVG path from the source's right edge to the target's left edge
}

const MADE = new Set(["introduced", "thank_owed", "thanked"]);

const time = (s: string | null | undefined): number => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? 0 : t;
};
const byTimeThenId = (a: { t: number; id: string }, b: { t: number; id: string }) =>
  a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function curve(x1: number, y1: number, x2: number, y2: number): string {
  if (y1 === y2) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const mx = (x1 + x2) / 2;
  return `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
}

/** Works out where each person's box goes and the path of each line. Pure and deterministic. */
export function layoutMap(people: MapPerson[], links: MapLink[]) {
  const known = new Set(people.map((p) => p.id));
  // Only links between two different people we know about; people in no link are left out.
  const valid = links.filter((l) => l.from !== l.to && known.has(l.from) && known.has(l.to));

  const activity = new Map<string, number>(); // newest created_at among a person's links
  const earliestIntro = new Map<string, MapLink>(); // by the introduced person
  const hasOutgoingIntro = new Set<string>();
  const knowsOf = new Map<string, MapLink[]>();
  const introKey = (l: MapLink) => time(l.offered_on ?? l.introduced_on ?? l.created_at);
  for (const l of valid) {
    const created = time(l.created_at);
    for (const id of [l.from, l.to]) activity.set(id, Math.max(activity.get(id) ?? 0, created));
    if (l.kind === "intro") {
      hasOutgoingIntro.add(l.from);
      const cur = earliestIntro.get(l.to);
      if (!cur || byTimeThenId({ t: introKey(l), id: l.id }, { t: introKey(cur), id: cur.id }) < 0) earliestIntro.set(l.to, l);
    } else {
      for (const me of [l.from, l.to]) {
        const list = knowsOf.get(me) ?? [];
        list.push(l);
        knowsOf.set(me, list);
      }
    }
  }

  const seen = new Set<string>();
  const involved = people.filter((p) => activity.has(p.id) && !seen.has(p.id) && !!seen.add(p.id));
  const otherEnd = (l: MapLink, me: string) => (l.from === me ? l.to : l.from);

  // ---- placement order: parents are always placed before their children, so loops can't hang it ----
  const parentOf = new Map<string, string | "you">();
  const parentLink = new Map<string, string>(); // person → the link that parents them
  const order: string[] = [];
  const children = new Map<string, string[]>();
  const place = (id: string, parent: string | "you", via: string | null) => {
    parentOf.set(id, parent);
    if (via) parentLink.set(id, via);
    order.push(id);
    const siblings = children.get(parent) ?? [];
    siblings.push(id);
    children.set(parent, siblings);
  };
  const newestFirst = (a: string, b: string) => (activity.get(b) ?? 0) - (activity.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0);

  involved
    .map((p) => p.id)
    .filter((id) => !earliestIntro.has(id) && hasOutgoingIntro.has(id))
    .sort(newestFirst)
    .forEach((id) => place(id, "you", null));

  const unplaced = new Set(involved.map((p) => p.id).filter((id) => !parentOf.has(id)));
  while (unplaced.size > 0) {
    // Everyone whose parent is already placed (judged at the start of the round).
    const ready: { id: string; parent: string; link: MapLink }[] = [];
    for (const id of unplaced) {
      const intro = earliestIntro.get(id);
      if (intro) {
        if (parentOf.has(intro.from)) ready.push({ id, parent: intro.from, link: intro });
        continue;
      }
      let best: MapLink | null = null;
      for (const l of knowsOf.get(id) ?? []) {
        if (!parentOf.has(otherEnd(l, id))) continue;
        if (!best || byTimeThenId({ t: time(l.created_at), id: l.id }, { t: time(best.created_at), id: best.id }) < 0) best = l;
      }
      if (best) ready.push({ id, parent: otherEnd(best, id), link: best });
    }
    if (ready.length > 0) {
      ready.sort((a, b) => byTimeThenId({ t: time(a.link.created_at), id: a.id }, { t: time(b.link.created_at), id: b.id }));
      for (const r of ready) {
        place(r.id, r.parent, r.link.id);
        unplaced.delete(r.id);
      }
    } else {
      // Nothing can be placed: a pure loop (or a knows-only group). Put one person under "you".
      const rest = [...unplaced].sort(newestFirst);
      const pick = rest.find((id) => !earliestIntro.has(id)) ?? rest[0];
      place(pick, "you", null);
      unplaced.delete(pick);
    }
  }

  // ---- rows ----
  const pos = new Map<string, { x: number; y: number; depth: number }>();
  const depthOf = (id: string): number => {
    let d = 0;
    for (let cur: string | "you" = id; cur !== "you"; cur = parentOf.get(cur)!) d++;
    return d;
  };
  let cursor = PAD;
  const assign = (id: string) => {
    const depth = depthOf(id);
    const kids = children.get(id) ?? [];
    let y: number;
    if (kids.length === 0) {
      y = cursor;
      cursor += NODE_H + ROW_GAP;
    } else {
      kids.forEach(assign);
      y = (pos.get(kids[0])!.y + pos.get(kids[kids.length - 1])!.y) / 2;
    }
    pos.set(id, { x: PAD + YOU_W + COL_GAP + (depth - 1) * (NODE_W + COL_GAP), y, depth });
  };
  const tops = children.get("you") ?? [];
  tops.forEach((id, i) => {
    if (i > 0) cursor += GROUP_GAP - ROW_GAP;
    assign(id);
  });

  const nodes: LaidNode[] = order.map((id) => ({ id, ...pos.get(id)!, parent: parentOf.get(id)! }));

  const firstTop = tops.length ? pos.get(tops[0])!.y : PAD;
  const lastTop = tops.length ? pos.get(tops[tops.length - 1])!.y : PAD;
  const youY = tops.length ? (firstTop + lastTop) / 2 + NODE_H / 2 - YOU_H / 2 : PAD;
  const you = { x: PAD, y: youY };

  // ---- edges ----
  const rightOf = (id: string | "you") => {
    if (id === "you") return { x: you.x + YOU_W, y: you.y + YOU_H / 2 };
    const p = pos.get(id)!;
    return { x: p.x + NODE_W, y: p.y + NODE_H / 2 };
  };
  const leftOf = (id: string) => {
    const p = pos.get(id)!;
    return { x: p.x, y: p.y + NODE_H / 2 };
  };
  const edges: LaidEdge[] = [];
  const draw = (id: string, from: string | "you", to: string, kind: LaidEdge["kind"], made: boolean, tree: boolean) => {
    const a = rightOf(from);
    const b = leftOf(to);
    edges.push({ id, from, to, kind, made, tree, d: curve(a.x, a.y, b.x, b.y) });
  };
  for (const id of tops) draw(`you:${id}`, "you", id, "you", false, true);
  const treeLinks = new Set(parentLink.values());
  for (const l of valid) {
    const tree = treeLinks.has(l.id);
    let from = l.from;
    let to = l.to;
    if (l.kind === "knows") {
      // No direction: draw from the parent when it is one, otherwise from the shallower person.
      const swap = tree
        ? parentOf.get(l.from) === l.to
        : pos.get(l.from)!.depth > pos.get(l.to)!.depth;
      if (swap) [from, to] = [to, from];
    }
    draw(l.id, from, to, l.kind, l.kind === "intro" && !!l.status && MADE.has(l.status.key), tree);
  }

  let right = PAD + YOU_W;
  let bottom = you.y + YOU_H;
  for (const n of nodes) {
    right = Math.max(right, n.x + NODE_W);
    bottom = Math.max(bottom, n.y + NODE_H);
  }
  return { nodes, edges, you, width: right + PAD, height: bottom + PAD };
}
