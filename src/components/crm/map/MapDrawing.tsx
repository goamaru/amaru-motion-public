"use client";
import type { KeyboardEvent } from "react";
import type { MapLink, MapPerson } from "@/lib/crm/store/links";
import { statusLabel } from "@/lib/crm/intro-status";
import { firstNameOf } from "@/lib/person-names";
import { NODE_H, NODE_W, YOU_H, YOU_W, layoutMap, type LaidEdge } from "./layout";

type StatusKey = NonNullable<MapLink["status"]>["key"];
const PILL_TONE: Record<StatusKey, string> = {
  thank_owed: "red",
  asking: "amber",
  asked: "amber",
  introduced: "blue",
  thanked: "green",
  offered: "neutral",
};

const trim = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const time = (s: string | null) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? 0 : t;
};
const introTime = (l: MapLink) => time(l.offered_on ?? l.introduced_on ?? l.created_at);

/** The pill on an introduced person: the status of an introduction that owes a thank-you when one does, otherwise of
 *  their earliest, naming its introducer when they have more than one. */
function pillFor(id: string, links: MapLink[], byId: Map<string, MapPerson>) {
  const intros = links.filter((l) => l.kind === "intro" && l.to === id && l.status && byId.has(l.from));
  if (intros.length === 0) return null;
  const owed = intros.filter((l) => l.status!.key === "thank_owed");
  const first = (owed.length ? owed : intros).reduce((a, b) => {
    const d = introTime(b) - introTime(a);
    return d < 0 || (d === 0 && b.id < a.id) ? b : a;
  });
  const introducer = firstNameOf(byId.get(first.from)!.name);
  const label = statusLabel(first.status!, introducer);
  return {
    words: intros.length > 1 && !label.includes(introducer) ? `${label} · ${introducer}` : label,
    tone: PILL_TONE[first.status!.key],
  };
}

const lineClass = (e: LaidEdge) =>
  e.kind === "you"
    ? "crm-map-line-you"
    : e.kind === "knows"
      ? "crm-map-line-knows"
      : e.made
        ? "crm-map-line-made"
        : "crm-map-line-intro";

export function MapDrawing({
  people,
  links,
  selected,
  onSelect,
}: {
  people: MapPerson[];
  links: MapLink[];
  selected: string | null;
  onSelect: (personId: string | null) => void;
}) {
  const { nodes, edges, you, width, height } = layoutMap(people, links);
  const byId = new Map(people.map((p) => [p.id, p]));
  const choose = (id: string) => onSelect(selected === id ? null : id);
  return (
    <div className="crm-map">
      <div className="crm-map-scroll">
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label="Introductions map">
          {edges.map((e) => (
            <path key={e.id} d={e.d} className={`crm-map-line ${lineClass(e)}`} />
          ))}
          <g className="crm-map-you" aria-hidden="true">
            <rect x={you.x} y={you.y} width={YOU_W} height={YOU_H} rx={YOU_H / 2} />
            <text x={you.x + YOU_W / 2} y={you.y + YOU_H / 2} textAnchor="middle" dominantBaseline="central">
              You
            </text>
          </g>
          {nodes.map((n) => {
            const person = byId.get(n.id)!;
            const pill = pillFor(n.id, links, byId);
            const on = selected === n.id;
            return (
              <g
                key={n.id}
                className="crm-map-node"
                role="button"
                tabIndex={0}
                aria-pressed={on}
                aria-label={pill ? `${person.name}, ${pill.words}` : person.name}
                onClick={() => choose(n.id)}
                onKeyDown={(event: KeyboardEvent) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  choose(n.id);
                }}
              >
                <rect className="crm-map-box" x={n.x} y={n.y} width={NODE_W} height={NODE_H} rx={10} />
                <foreignObject x={n.x} y={n.y} width={NODE_W} height={NODE_H}>
                  <div className="crm-map-card" aria-hidden="true">
                    <span className="crm-map-name">{trim(person.name, 28)}</span>
                    <span className="crm-map-sub">
                      <span className="crm-map-company">{person.company_name ? trim(person.company_name, 34) : ""}</span>
                      {pill && <span className={`crm-map-pill crm-map-pill-${pill.tone}`}>{pill.words}</span>}
                    </span>
                  </div>
                </foreignObject>
              </g>
            );
          })}
        </svg>
      </div>
      <ul className="crm-map-legend" aria-label="Lines">
        <li>
          <svg width="28" height="8" aria-hidden="true">
            <path d="M 1 4 L 27 4" className="crm-map-line crm-map-line-made" />
          </svg>
          Introduced
        </li>
        <li>
          <svg width="28" height="8" aria-hidden="true">
            <path d="M 1 4 L 27 4" className="crm-map-line crm-map-line-intro" />
          </svg>
          Not introduced yet
        </li>
        <li>
          <svg width="28" height="8" aria-hidden="true">
            <path d="M 2 4 L 26 4" className="crm-map-line crm-map-line-knows" />
          </svg>
          Knows
        </li>
      </ul>
    </div>
  );
}
