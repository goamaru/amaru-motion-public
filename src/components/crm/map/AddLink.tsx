"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { crmApi } from "../api";
import { ResourceError, useCrm } from "../CrmProvider";
import { buttonClass, inputClass } from "../ui/Field";
import { PersonBox, type PersonChoice } from "./PersonBox";

export type AddVerb = "introduced" | "offered" | "asking" | "asked" | "knows";

const VERBS: { id: AddVerb; words: string }[] = [
  { id: "introduced", words: "introduced me to" },
  { id: "offered", words: "offered to introduce me to" },
  { id: "asking", words: "is asking for me" },
  { id: "asked", words: "I asked for an intro to" },
  { id: "knows", words: "knows" },
];

/** What the server takes: an existing person by id alone, a new one by name. */
export const personForServer = (choice: PersonChoice) =>
  "id" in choice ? { id: choice.id } : { name: choice.name };

/** The one-line Add introduction form: Who, what happened, Whom, a note for a
 *  knows line, and Add. Started from a person's panel, Who and the verb come
 *  filled in and the cursor waits in Whom. `onDone` gets the line the server
 *  answered with: the new one, or the one already on the map for that pair. */
export function AddLink({
  from,
  verb = "introduced",
  onDone,
}: {
  from?: PersonChoice;
  verb?: AddVerb;
  onDone: (linkId: string) => void;
}) {
  const crm = useCrm();
  const [who, setWho] = useState<PersonChoice | null>(from ?? null),
    [what, setWhat] = useState<AddVerb>(verb),
    [whom, setWhom] = useState<PersonChoice | null>(null),
    [note, setNote] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string>();
  const whomRef = useRef<HTMLDivElement>(null);
  const startedWithWho = useRef(!!from);
  useEffect(() => {
    if (startedWithWho.current) whomRef.current?.querySelector("input")?.focus();
  }, []);
  const ready = !!who && !!whom && !busy;
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!who || !whom || busy) return;
    const ends = { from: personForServer(who), to: personForServer(whom) };
    const words = note.trim();
    const body =
      what === "knows"
        ? { kind: "knows", ...ends, ...(words ? { note: words } : {}) }
        : { kind: "intro", stage: what, ...ends };
    setBusy(true);
    setError(undefined);
    try {
      const { link_id } = await crmApi<{ link_id?: string }>("links", body);
      crm.invalidate();
      setWho(null);
      setWhom(null);
      setNote("");
      if (link_id) onDone(link_id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="crm-map-add" aria-label="Add introduction" onSubmit={add}>
      <div className="crm-map-add-line">
        <div className="crm-map-add-person">
          <PersonBox label="Who" value={who} onChange={setWho} />
        </div>
        <select
          aria-label="What happened"
          className={`${inputClass} crm-map-add-verb`}
          value={what}
          onChange={(e) => setWhat(e.target.value as AddVerb)}
        >
          {VERBS.map((v) => (
            <option key={v.id} value={v.id}>
              {v.words}
            </option>
          ))}
        </select>
        <div className="crm-map-add-person" ref={whomRef}>
          <PersonBox label="Whom" value={whom} onChange={setWhom} />
        </div>
        {what === "knows" && (
          <input
            aria-label="Note"
            className={`${inputClass} crm-map-add-note`}
            placeholder="How they know each other"
            maxLength={140}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
        <button type="submit" className={buttonClass("primary")} disabled={!ready}>
          Add
        </button>
      </div>
      <ResourceError message={error} />
    </form>
  );
}
