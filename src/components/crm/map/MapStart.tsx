"use client";
import { useRef, useState, type FormEvent } from "react";
import type { IntroSample } from "@/lib/crm/store/intro-reads";
import { shortDay } from "@/lib/crm/intro-status";
import { crmApi } from "../api";
import { ResourceError } from "../CrmProvider";
import { buttonClass, inputClass } from "../ui/Field";

type Found = IntroSample["rows"][number]["found"][number];

const STAGE_WORDS: Record<Found["stage"], string> = {
  introduced: "Introduced",
  offered: "Offered",
  asked: "You asked",
  asking: "Is asking",
};

/** Why a line the reader found wouldn't go on the map. */
const WHY_NOT: Record<NonNullable<Found["reason"]>, string> = {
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

const STOPPED: Record<NonNullable<IntroSample["stopped"]>, string> = {
  gmail: "Stopped early: Gmail isn't answering right now.",
  budget: "Stopped early: today's AI budget is used up.",
  ai: "Stopped early: the AI isn't answering right now.",
  time: "Stopped early: it took too long.",
};

/** One line of the sample per introduction found, or one for a conversation
 *  with none: "Nothing found" only for one the reader actually read.
 *  `adds`: the line would go on the map. Someone it would add as a new
 *  person is marked, so a duplicate shows before Start; a line it wouldn't
 *  add says why. */
function sampleLines(sample: IntroSample): { text: string; adds: boolean }[] {
  return sample.rows.flatMap((row) =>
    row.found.length
      ? row.found.map((f) => ({
          adds: f.adds,
          text: f.adds
            ? `${f.introducer} → ${f.introduced}${f.new_person ? " (new person)" : ""} · ${STAGE_WORDS[f.stage]} · from “${row.subject}” (${shortDay(row.day)})`
            : `Wouldn't add: ${f.introducer} → ${f.introduced}${f.reason ? ` (${WHY_NOT[f.reason]})` : ""}`,
        }))
      : [
          {
            adds: false,
            text: row.unread ? `Couldn't read “${row.subject}”` : `Nothing found in “${row.subject}”`,
          },
        ],
  );
}

/** Before Start: what reading the email would do, a sample of what it would
 *  add (nothing is written), and Start. `onStarted` runs once Start is saved. */
export function MapStart({ onStarted }: { onStarted: () => void }) {
  const [name, setName] = useState(""),
    [sampling, setSampling] = useState(false),
    [sample, setSample] = useState<IntroSample>(),
    [starting, setStarting] = useState(false),
    [error, setError] = useState<string>();
  // A second press while Start is on its way does nothing.
  const startSent = useRef(false);
  async function showSample(event: FormEvent) {
    event.preventDefault();
    if (sampling) return;
    const q = name.trim();
    setSampling(true);
    setSample(undefined);
    setError(undefined);
    try {
      setSample(await crmApi<IntroSample>("links/sample", q ? { q } : {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSampling(false);
    }
  }
  async function start() {
    if (startSent.current) return;
    startSent.current = true;
    setStarting(true);
    setError(undefined);
    try {
      await crmApi("links/start", {});
      onStarted();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      startSent.current = false;
      setStarting(false);
    }
  }
  const lines = sample ? sampleLines(sample) : [];
  return (
    <section className="crm-map-start" aria-label="Fill the map from your email">
      <p>
        Motion can fill this map from your email since August 1. It reads each conversation between people, adds the
        introductions and offers it finds, and links each one to its email.
      </p>
      <form className="crm-map-start-line" onSubmit={showSample}>
        <input
          aria-label="A name to look for"
          className={`${inputClass} crm-map-start-name`}
          placeholder="A name to look for"
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className={buttonClass("secondary")} disabled={sampling}>
          Show me a sample first
        </button>
        <button type="button" className={buttonClass("primary")} disabled={starting} onClick={start}>
          Start
        </button>
      </form>
      {/* Loading, the list and why it stopped, read out when they change. */}
      <div role="status">
        {/* The server reads at most SAMPLE_SIZE (10) conversations. */}
        {sampling && <p className="crm-map-start-note">Reading up to 10 conversations…</p>}
        {sample &&
          (lines.length ? (
            <ul className="crm-map-sample" aria-label="Sample">
              {lines.map((line, i) => (
                <li key={i} className={line.adds ? undefined : "crm-map-sample-quiet"}>
                  {line.text}
                </li>
              ))}
            </ul>
          ) : (
            <p className="crm-map-start-note">No conversations matched. Try a name.</p>
          ))}
        {sample?.stopped && <p className="crm-map-start-note">{STOPPED[sample.stopped]}</p>}
      </div>
      <ResourceError message={error} />
    </section>
  );
}
