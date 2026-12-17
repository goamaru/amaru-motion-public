"use client";
import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import type { MapData, MapLink, MapPerson } from "@/lib/crm/store/links";
import { shortDay } from "@/lib/crm/intro-status";
import { firstNameOf } from "@/lib/person-names";
import { crmApi, openCrmEmail } from "../api";
import { ResourceError, useCrm } from "../CrmProvider";
import { Confirm } from "../ui/Confirm";
import { buttonClass } from "../ui/Field";
import type { AddVerb } from "./AddLink";
import { PersonBox, type PersonChoice } from "./PersonBox";

const MADE = new Set(["introduced", "thank_owed", "thanked"]);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const ordinary = buttonClass("secondary");

/** One introduction told from the introduced person's side: "Toni Merriman
 *  introduced you Nov 2. You met Nov 9. Toni hasn't been thanked." */
export function introSentence(link: MapLink, introducer: string): string {
  const first = firstNameOf(introducer);
  const on = (day: string | null) => (day ? ` ${shortDay(day)}` : "");
  const key = link.status?.key;
  if (key && MADE.has(key)) {
    let words = `${introducer} introduced you${on(link.introduced_on)}.`;
    if (key === "thank_owed") words += ` You met${on(link.status!.date)}. ${first} hasn't been thanked.`;
    if (key === "thanked") words += `${link.met_on ? ` You met${on(link.met_on)}.` : ""} ${first} has heard from you since.`;
    return words;
  }
  if (key === "asked") return `You asked ${introducer}${on(link.offered_on)}.`;
  if (key === "asking") return `${introducer} is asking.`;
  return `${introducer} offered${on(link.offered_on)}.`;
}

/** Posts, reloads the CRM, and answers with what the server said. A failure
 *  shows its message on the panel and answers null. A press while another
 *  change is still on its way does nothing and answers undefined; with
 *  `wait` it is sent once that change is done instead. */
type Send = (path: string, body: unknown, wait?: boolean) => Promise<{ answer: unknown } | null | undefined>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A date box that keeps what's typed and saves it on leaving the box or on
 *  Enter, once it's a whole date or truly empty (which clears it). A failed
 *  save puts the saved date back. */
function DateBox({
  label,
  value,
  onSave,
}: {
  label: string;
  value: string;
  onSave: (day: string | null) => Promise<boolean | undefined>;
}) {
  const [draft, setDraft] = useState<string | null>(null),
    [saved, setSaved] = useState(value);
  // What was last sent, so Enter then leaving the box sends it once.
  const sent = useRef<string | null>(null);
  if (saved !== value) {
    setSaved(value);
    setDraft(null);
  }
  // The saved date changed: what was sent before says nothing about it now,
  // so the same day typed again is a change and is sent.
  useEffect(() => {
    sent.current = null;
  }, [value]);
  async function save(input: HTMLInputElement) {
    const typed = input.value;
    const whole = DAY.test(typed) || (typed === "" && !input.validity.badInput);
    if (!whole || typed === value || typed === sent.current) return;
    sent.current = typed;
    const ok = await onSave(typed || null);
    // Not saved: it can be sent again. Refused: the saved date goes back in.
    if (ok !== true) sent.current = null;
    if (ok === false) setDraft(null);
  }
  return (
    <label className="crm-map-date">
      {label}
      <input
        type="date"
        value={draft ?? value}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => void save(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          void save(e.currentTarget);
        }}
      />
    </label>
  );
}

/** The stage a line reads as: the one its status implies, which can be further along than the one saved. */
const stageShown = (link: MapLink) => link.effective_stage ?? link.stage ?? "";

/** Offered always; Introduced and Met once the line reads that far, or when the date is set. */
function datesShown(link: MapLink) {
  const at = (stages: string[], day: string | null) => !!day || stages.includes(stageShown(link));
  return [
    ["offered_on", "Offered", true],
    ["introduced_on", "Introduced", at(["introduced", "met"], link.introduced_on)],
    ["met_on", "Met", at(["met"], link.met_on)],
  ] as const;
}

function IntroBlock({
  link,
  introducer,
  busy,
  send,
  remove,
}: {
  link: MapLink;
  introducer: string;
  busy: boolean;
  send: Send;
  remove: (body: unknown) => void;
}) {
  const first = firstNameOf(introducer);
  const edit = (body: Record<string, unknown>, wait?: boolean) => send(`links/${link.id}/edit`, body, wait);
  // Thanked or not is only a question once they have met.
  const key = link.status?.key;
  return (
    <li className="crm-map-intro">
      <p className="crm-map-sentence">{introSentence(link, introducer)}</p>
      {link.source === "ai" && link.thread_id && (
        <p className="crm-map-found">
          Found in email
          <button type="button" className={ordinary} onClick={() => openCrmEmail({ threadId: link.thread_id! })}>
            Open the email
          </button>
        </p>
      )}
      <div className="crm-map-controls">
        {key === "thanked" && (
          <button type="button" className={ordinary} aria-disabled={busy} onClick={() => void edit({ thanked: "no" })}>
            Not thanked yet
          </button>
        )}
        {key === "thank_owed" && (
          <button type="button" className={ordinary} aria-disabled={busy} onClick={() => void edit({ thanked: "yes" })}>
            {first} thanked
          </button>
        )}
        <select
          aria-label="Stage"
          aria-disabled={busy}
          className="crm-map-stage"
          value={stageShown(link)}
          onChange={(e) => void edit({ stage: e.target.value })}
        >
          <option value="offered">Offered</option>
          <option value="asked">You asked</option>
          <option value="asking">{first} is asking</option>
          <option value="introduced">Introduced</option>
          <option value="met">Met</option>
        </select>
        {datesShown(link).map(([field, label, shown]) =>
          shown ? (
            <DateBox
              key={field}
              label={label}
              value={link[field] ?? ""}
              onSave={async (day) => {
                // A date he finished typing waits for a change already on
                // its way rather than staying in the box, unsent.
                const done = await edit({ [field]: day }, true);
                return done === undefined ? undefined : !!done;
              }}
            />
          ) : null,
        )}
        <button type="button" className={ordinary} aria-disabled={busy} onClick={() => remove({ ids: [link.id] })}>
          Remove
        </button>
      </div>
    </li>
  );
}

/** A short list of names, each selecting that person; nothing when empty. */
function NameList({ title, ids, nameOf, onSelect }: { title: string; ids: string[]; nameOf: (id: string) => string; onSelect: (id: string) => void }) {
  const id = useId();
  if (ids.length === 0) return null;
  return (
    <div className="crm-map-group">
      <h3 id={id}>{title}</h3>
      <ul className="crm-map-names" aria-labelledby={id}>
        {ids.map((p) => (
          <li key={p}>
            <button type="button" className="crm-map-name-link" onClick={() => onSelect(p)}>
              {nameOf(p)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The panel under the map for the person picked on it: how they came to
 *  you, whom they introduced you to, whom they know, and what can be done. */
export function MapPanel({
  person,
  data,
  onAdd,
  onClose,
  onSelect,
}: {
  person: MapPerson;
  data: MapData;
  onAdd: (from: PersonChoice, verb: AddVerb) => void;
  onClose: () => void;
  onSelect: (personId: string) => void;
}) {
  const crm = useCrm();
  const [error, setError] = useState<string>(),
    [confirming, setConfirming] = useState(false),
    [merging, setMerging] = useState(false),
    [same, setSame] = useState<{ id: string; name?: string } | null>(null),
    [newName, setNewName] = useState(false),
    [busy, setBusy] = useState(false);
  // The change on its way. Set at once, so a second press before the
  // re-render is still ignored.
  const inFlight = useRef<Promise<unknown> | null>(null);
  // The panel sits under the map: picking someone brings it into view. Once
  // per person (the panel is remade for each), not on every reload.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, []);
  const byId = new Map(data.people.map((p) => [p.id, p]));
  const nameOf = (id: string) => byId.get(id)?.name ?? "Someone";
  const first = firstNameOf(person.name);
  const mine = data.links.filter((l) => l.from === person.id || l.to === person.id);
  const intros = mine.filter((l) => l.kind === "intro");
  const knows = mine.filter((l) => l.kind === "knows");
  const cameThrough = intros.filter((l) => l.to === person.id);
  const sentOn = intros.filter((l) => l.from === person.id);
  const introducedTo = [...new Set(sentOn.filter((l) => l.status && MADE.has(l.status.key)).map((l) => l.to))];
  const offeredTo = [...new Set(sentOn.map((l) => l.to))].filter((id) => !introducedTo.includes(id));

  const send: Send = async (path, body, wait = false) => {
    while (inFlight.current) {
      if (!wait) return undefined;
      await inFlight.current;
    }
    setBusy(true);
    setError(undefined);
    // Never rejects, so a change waiting on it can't fail with it.
    const change = (async () => {
      try {
        const answer = await crmApi(path, body);
        crm.invalidate();
        return { answer };
      } catch (e) {
        setError((e as Error).message);
        return null;
      }
    })();
    inFlight.current = change;
    try {
      return await change;
    } finally {
      // Another change may have taken its turn already.
      if (inFlight.current === change) {
        inFlight.current = null;
        setBusy(false);
      }
    }
  };
  async function remove(body: unknown) {
    const sent = await send("links/remove", body);
    if (!sent) return;
    const result = sent.answer as { undo_id: string; removed: number };
    if (!result.removed) return crm.notify("Already off the map.");
    crm.notify("Removed from the map.", {
      label: "Undo",
      run: async () => {
        await crmApi(`links/${result.undo_id}/undo`, {});
        crm.invalidate();
      },
    });
  }
  async function merge(into: { id: string; name?: string }) {
    const done = await send("merge", { kind: "people", keep_id: into.id, remove_id: person.id });
    if (done) onSelect(into.id);
  }
  const removeWords = [
    intros.length ? plural(intros.length, "introduction", "introductions") : "",
    knows.length ? plural(knows.length, "knows line", "knows lines") : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const chosen = same && same.id !== person.id ? same : null;
  function stopMerging() {
    setSame(null);
    setNewName(false);
    setMerging(false);
  }

  return (
    <section ref={panel} className="crm-map-panel" aria-label={person.name}>
      <header className="crm-map-panel-head">
        <div>
          <h2>{person.name}</h2>
          {person.company_name && <p>{person.company_name}</p>}
        </div>
        <button type="button" className="crm-map-close" aria-label="Close" onClick={onClose}>
          <X size={16} />
        </button>
      </header>
      <ResourceError message={error} />
      {cameThrough.length > 0 && (
        <ul className="crm-map-intros">
          {cameThrough.map((l) => (
            <IntroBlock key={l.id} link={l} introducer={nameOf(l.from)} busy={busy} send={send} remove={remove} />
          ))}
        </ul>
      )}
      <NameList title="Introduced you to" ids={introducedTo} nameOf={nameOf} onSelect={onSelect} />
      <NameList title="Offered or asked" ids={offeredTo} nameOf={nameOf} onSelect={onSelect} />
      {knows.length > 0 && (
        <ul className="crm-map-knows">
          {knows.map((l) => (
            <li key={l.id}>
              <span>
                Knows {nameOf(l.from === person.id ? l.to : l.from)}
                {l.note ? ` · ${l.note}` : ""}
              </span>
              <button type="button" className={ordinary} aria-disabled={busy} onClick={() => remove({ ids: [l.id] })}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="crm-map-actions">
        <button type="button" className={ordinary} onClick={() => crm.open({ kind: "people", id: person.id })}>
          Open {first}
        </button>
        <button type="button" className={ordinary} onClick={() => onAdd({ id: person.id, name: person.name }, "introduced")}>
          {first} introduced me to…
        </button>
        <button type="button" className={ordinary} onClick={() => onAdd({ id: person.id, name: person.name }, "knows")}>
          {first} knows…
        </button>
        {person.name_only && !merging && (
          <button type="button" className={ordinary} onClick={() => setMerging(true)}>
            Same person as…
          </button>
        )}
        {confirming ? (
          <Confirm
            message={`Removes ${person.name}'s ${removeWords}. The people stay in the CRM.`}
            confirmLabel="Remove from map"
            onConfirm={() => {
              setConfirming(false);
              void remove({ person_id: person.id });
            }}
            onCancel={() => setConfirming(false)}
          />
        ) : (
          <button type="button" className={ordinary} onClick={() => setConfirming(true)}>
            Remove {first} from map
          </button>
        )}
      </div>
      {merging && (
        <div className="crm-map-merge">
          <PersonBox
            label="Same person as"
            value={same}
            placeholder="Search people"
            onChange={(choice) => {
              // A merge needs someone Motion has; a typed name isn't added here.
              setSame(choice && "id" in choice ? choice : null);
              setNewName(!!choice && !("id" in choice));
            }}
          />
          {newName && <p className="crm-map-hint">Pick someone Motion already has.</p>}
          {chosen ? (
            <Confirm
              message={`Merge ${person.name} into ${chosen.name ?? "this person"}?`}
              confirmLabel="Merge"
              cancelLabel="Cancel"
              // A merge has no undo: the safe answer takes the focus.
              focus="cancel"
              onConfirm={() => void merge(chosen)}
              onCancel={stopMerging}
            />
          ) : (
            <button
              type="button"
              className={ordinary}
              onClick={stopMerging}
            >
              Cancel
            </button>
          )}
        </div>
      )}
    </section>
  );
}
