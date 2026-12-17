"use client";
import { useRef, useState } from "react";
import type { MapData, MapLink } from "@/lib/crm/store/links";
import { crmApi } from "../api";
import { ResourceError, useCrm, useCrmResource } from "../CrmProvider";
import { AddLink, type AddVerb } from "./AddLink";
import { MapDrawing } from "./MapDrawing";
import { MapPanel } from "./MapPanel";
import { MapStart } from "./MapStart";
import type { PersonChoice } from "./PersonBox";

export type MapFilter = "all" | "open" | "owed";

const OPEN = new Set(["offered", "asked", "asking"]);

/** all: every link. open: introductions whose status is offered, asked or asking. owed: introductions whose status is thank_owed. */
export function filterLinks(links: MapLink[], filter: MapFilter): MapLink[] {
  if (filter === "all") return links;
  return links.filter(
    (l) =>
      l.kind === "intro" && !!l.status && (filter === "open" ? OPEN.has(l.status.key) : l.status.key === "thank_owed"),
  );
}

const FILTERS: { id: MapFilter; name: string }[] = [
  { id: "all", name: "All" },
  { id: "open", name: "Open offers" },
  { id: "owed", name: "Thank-you owed" },
];

/** The people a set of links draws. */
function peopleIn(links: MapLink[]) {
  return new Set(links.flatMap((l) => [l.from, l.to]));
}

/** While the reader works through his email: how much is left. None left
 *  while running: Start was pressed, and the next mail check queues the rest. */
function readingLine(left: number) {
  const begun = "Reading your email since August 1 for introductions.";
  if (!left) return `${begun} Starting with the next mail check.`;
  return `${begun} ${left} ${left === 1 ? "conversation" : "conversations"} left.`;
}

export function MapView() {
  const crm = useCrm();
  const { data, error } = useCrmResource<MapData>("map");
  const [filter, setFilter] = useState<MapFilter>("all");
  const [selected, setSelected] = useState<string | null>(null);
  // The Add line, remade with Who and the verb filled in when a panel starts it.
  const [start, setStart] = useState<{ from?: PersonChoice; verb?: AddVerb; n: number }>({ n: 0 });
  // The line Add just made (or found already there), and the map as it was
  // then: once the map has that line, the person introduced is picked, so
  // the panel shows it.
  const [added, setAdded] = useState<{ id: string; since: MapData | undefined } | null>(null);
  const shown = data ? filterLinks(data.links, filter) : [];
  const visible = peopleIn(shown);
  if (added && data) {
    const line = data.links.find((l) => l.id === added.id);
    // Not there after the reload: nobody is picked, then or later.
    if (line || data !== added.since) setAdded(null);
    if (line) {
      if (!visible.has(line.to)) setFilter("all");
      setSelected(line.to);
    }
  }
  // A person the filter hides, or whose last line went, loses the selection.
  // Checked when the map or the filter changes, so a person picked before the
  // map reloads with them (after a merge) stays picked.
  const [checked, setChecked] = useState({ data, filter });
  if (checked.data !== data || checked.filter !== filter) {
    setChecked({ data, filter });
    if (selected && data && !visible.has(selected)) setSelected(null);
  }
  const person = selected && visible.has(selected) ? data?.people.find((p) => p.id === selected) : undefined;
  function select(id: string) {
    // Someone the filter hides is shown by showing everyone.
    if (data?.people.some((p) => p.id === id) && !visible.has(id)) setFilter("all");
    setSelected(id);
  }
  // Stop: no more email is read for introductions until Start is pressed
  // again. A second press while it is on its way does nothing.
  const [stopError, setStopError] = useState<string>();
  const stopSent = useRef(false);
  async function stop() {
    if (stopSent.current) return;
    stopSent.current = true;
    setStopError(undefined);
    try {
      await crmApi("links/stop", {});
      crm.invalidate();
    } catch (e) {
      setStopError((e as Error).message);
    } finally {
      stopSent.current = false;
    }
  }
  return (
    <div className="crm-view">
      <header className="crm-page-heading">
        <div>
          <h1>Map</h1>
          <p>Who introduced you to whom, who offered, and who knows whom.</p>
        </div>
      </header>
      {data?.reading.state === "off" && <MapStart onStarted={() => crm.invalidate()} />}
      {data?.reading.state === "running" && (
        <p className="crm-map-reading">
          {readingLine(data.reading.left)}{" "}
          <button type="button" className="crm-map-stop" onClick={() => void stop()}>
            Stop
          </button>
        </p>
      )}
      <ResourceError message={error ?? (data?.reading.state === "running" ? stopError : undefined)} />
      {data && data.links.length === 0 && (
        <p className="crm-queue-empty">
          {data.reading.state === "off"
            ? "No introductions yet. Add one here, or press Start to fill the map from your email."
            : "No introductions yet. Add one, or they'll appear here as they come in by email."}
        </p>
      )}
      {data && data.links.length > 0 && (
        <nav className="crm-queues" aria-label="Show on the map">
          <div className="crm-queue-tabs">
            {FILTERS.map(({ id, name }) => (
              <button
                key={id}
                type="button"
                className="crm-queue"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                {name} <span className="crm-queue-count">{filterLinks(data.links, id).length}</span>
              </button>
            ))}
          </div>
        </nav>
      )}
      {data && (
        <AddLink key={start.n} from={start.from} verb={start.verb} onDone={(id) => setAdded({ id, since: data })} />
      )}
      {data &&
        data.links.length > 0 &&
        (shown.length > 0 ? (
          <MapDrawing people={data.people} links={shown} selected={person ? person.id : null} onSelect={setSelected} />
        ) : (
          <p className="crm-queue-empty">None right now.</p>
        ))}
      {data && person && (
        <MapPanel
          key={person.id}
          person={person}
          data={data}
          onAdd={(from, verb) => setStart((s) => ({ from, verb, n: s.n + 1 }))}
          onClose={() => setSelected(null)}
          onSelect={select}
        />
      )}
    </div>
  );
}
