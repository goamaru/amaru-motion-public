"use client";
import { Fragment, useState } from "react";
import { RECORD_FIELDS, type FieldInfo } from "@/lib/crm/fields";
import type { RecordKind } from "@/lib/crm/store/records";
import type { TidyUpDone, TidyUpList } from "@/lib/crm/store/tidy-up";
import { crmApi } from "./api";
import {
  useCrm,
  useCrmResource,
  ResourceError,
  RecordLink,
} from "./CrmProvider";
import { buttonClass } from "./ui/Field";

const KINDS: Array<{
  kind: RecordKind;
  title: string;
  one: string;
  many: string;
}> = [
  { kind: "people", title: "People", one: "person", many: "people" },
  { kind: "companies", title: "Companies", one: "company", many: "companies" },
  { kind: "deals", title: "Deals", one: "deal", many: "deals" },
];
/** "1 box", "2 boxes". */
const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;
/** A box as its form names it: Company is just Company here. */
const boxLabel = (kind: RecordKind, key: string) =>
  (RECORD_FIELDS[kind] as ReadonlyArray<FieldInfo>)
    .find((f) => f.key === key)
    ?.label.replace(/ \(optional\)$/, "") ?? key;
/** What the notice says a tidy up changed, and what it left alone. */
function tidied(done: TidyUpDone) {
  const lines = [
    done.boxes
      ? `Motion can now fill in ${count(done.boxes, "empty box", "empty boxes")} on ${count(done.records, "record", "records")}.`
      : "",
    done.names
      ? `${count(done.names, "person", "people")} will take a real name from their next email.`
      : "",
    done.renamed
      ? `Renamed ${count(done.renamed, "company", "companies")}.`
      : "",
    done.kept
      ? `Left ${count(done.kept, "record", "records")} as ${done.kept === 1 ? "it was" : "they were"}.`
      : "",
  ].filter(Boolean);
  if (!lines.length) lines.push("Nothing changed.");
  if (done.skipped)
    lines.push(
      `Skipped ${count(done.skipped, "record", "records")} changed since this list loaded.`,
    );
  return lines.join(" ");
}
/** What Tidy up says of the websites still to be read: how many Motion is
 * reading and, apart, how many it couldn't open; or, while sync and
 * proactive work are both off, that it reads them once sync is on. */
function reading({ companies, checking, retrying, paused }: TidyUpList) {
  const left = checking + retrying;
  if (paused)
    return left === 1
      ? "Motion will read the website of 1 company named after its web address once sync is on."
      : left
        ? `Motion will read the websites of ${left} companies named after their web address once sync is on.`
        : "";
  return [
    !checking
      ? ""
      : companies.length
        ? `Motion is still reading ${count(checking, "more company's website", "more companies' websites")}.`
        : checking === 1
          ? "Motion is reading the website of 1 company named after its web address. The name it gives will show here to confirm."
          : `Motion is reading the websites of ${checking} companies named after their web address. The names they give will show here to confirm.`,
    retrying
      ? `Motion couldn't open ${retrying === 1 ? "1 company's website" : `${retrying} companies' websites`} and will try again in a few days.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Settings → Tidy up, while there's anything to tidy (ruling 7): the empty
 * boxes past Edits froze, people whose name only stands in for their
 * address, and names read from the websites of companies named after their
 * domain. Only what's ticked changes; what's left unticked is kept as it is
 * and not offered again. The notice offers Undo.
 */
export function TidyUp() {
  const crm = useCrm(),
    { data, error } = useCrmResource<TidyUpList>("tidy-up"),
    // Everything starts ticked: what's left unticked is kept for good.
    [openBoxes, setOpenBoxes] = useState(true),
    [letNames, setLetNames] = useState(true),
    [unticked, setUnticked] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    // The list last applied: Tidy up stays off until the list loads again,
    // so it's never sent twice.
    [applied, setApplied] = useState<TidyUpList>(),
    [failed, setFailed] = useState("");
  if (!data)
    return error ? (
      <section className="crm-settings-section">
        <h2>Tidy up</h2>
        <ResourceError message={error} />
      </section>
    ) : null;
  const frozen = KINDS.map((k) => ({
    ...k,
    records: data.boxes[k.kind],
    boxes: data.boxes[k.kind].reduce((n, r) => n + r.boxes.length, 0),
  })).filter((k) => k.records.length);
  const records = frozen.reduce((n, k) => n + k.records.length, 0),
    boxes = frozen.reduce((n, k) => n + k.boxes, 0),
    listed = records > 0 || data.names.length > 0 || data.companies.length > 0,
    waiting = reading(data);
  if (!listed && !waiting) return null;
  async function confirm(list: TidyUpList) {
    setBusy(true);
    setFailed("");
    const shown = KINDS.flatMap(({ kind }) =>
        list.boxes[kind].map(({ id, version, boxes }) => ({
          kind,
          id,
          version,
          boxes,
        })),
      ),
      names = list.names.map(({ id, version }) => ({ id, version })),
      companies = list.companies.map(({ id, version }) => ({ id, version })),
      ticked = (c: { id: string }) => !unticked.includes(c.id);
    try {
      const done = await crmApi<TidyUpDone>("tidy-up", {
        boxes: openBoxes ? shown : [],
        names: letNames ? names : [],
        companies: companies.filter(ticked),
        // What's left unticked is kept as it is.
        keep: {
          boxes: openBoxes ? [] : shown,
          names: letNames ? [] : names,
          companies: companies.filter((c) => !ticked(c)),
        },
      });
      setApplied(list);
      crm.invalidate();
      crm.notify(
        tidied(done),
        done.undo_id
          ? {
              label: "Undo",
              run: async () => {
                const back = await crmApi<{ skipped?: number }>(
                  `tidy-up/${done.undo_id}/undo`,
                  {},
                );
                crm.invalidate();
                // Said in the notice, as Today's Undo says Gmail didn't answer.
                if (back.skipped)
                  throw new Error(
                    `Put back, but for ${count(back.skipped, "record", "records")} changed since.`,
                  );
              },
            }
          : undefined,
      );
    } catch (e) {
      setFailed((e as Error).message);
      // Anything changed since shows as it is now.
      crm.invalidate();
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="crm-settings-section">
      <h2>Tidy up</h2>
      {records > 0 && (
        // Spaced as Preferences' ticks are, each reading as plainly as
        // Spam's choices. A checkbox keeps its size when its line runs to
        // two, as the email card's do.
        <div className="crm-preferences">
          <label className="crm-check">
            <input
              type="checkbox"
              className="shrink-0"
              checked={openBoxes}
              onChange={(e) => setOpenBoxes(e.target.checked)}
            />
            <span className="text-sm text-text">
              {`Let Motion fill in ${count(boxes, "empty box", "empty boxes")} on ${count(records, "record", "records")}`}
            </span>
          </label>
          <p className="crm-muted">
            Saving a record in Edit used to keep every box on it as you left it,
            even the empty ones, so Motion stopped filling them in from email
            signatures, imports and Read public website. Anything you typed
            stays as it is.
          </p>
          {frozen.map((k) => (
            <details key={k.kind} className="mt-2">
              <summary>{`${k.title}: ${count(k.boxes, "box", "boxes")} on ${count(k.records.length, k.one, k.many)}`}</summary>
              {k.records.map((r) => (
                <div key={r.id} className="crm-related-row">
                  <RecordLink kind={k.kind} id={r.id}>
                    {r.name}
                  </RecordLink>
                  <small>
                    {r.boxes.map((box) => boxLabel(k.kind, box)).join(", ")}
                  </small>
                </div>
              ))}
            </details>
          ))}
        </div>
      )}
      {data.names.length > 0 && (
        <div className="crm-preferences">
          <label className="crm-check">
            <input
              type="checkbox"
              className="shrink-0"
              checked={letNames}
              onChange={(e) => setLetNames(e.target.checked)}
            />
            <span className="text-sm text-text">
              {`Let their next email give ${count(data.names.length, "person", "people")} a real name`}
            </span>
          </label>
          <p className="crm-muted">
            {data.names.length === 1 ? "Their name is" : "Each one's name is"}{" "}
            only their email address, or the part before @, kept as if you typed
            it.
          </p>
          <details className="mt-2">
            <summary>Show who</summary>
            {data.names.map((p) => (
              <div key={p.id} className="crm-related-row">
                <RecordLink kind="people" id={p.id}>
                  {p.name}
                </RecordLink>
                {p.email && p.email !== p.name && <small>{p.email}</small>}
              </div>
            ))}
          </details>
        </div>
      )}
      {/* The websites' own names, then apart the ones the AI gave where a
          website gave none: a guess to look at before it's confirmed. */}
      {(
        [
          [
            data.companies.filter((c) => !c.asked),
            "Motion read this company's website for the name it gives itself.",
            "Motion read these companies' websites for the name each gives itself.",
          ],
          [
            data.companies.filter((c) => c.asked),
            "Motion couldn't get a name from this company's website, so its AI named it from the web address. Check it before you tidy up.",
            "Motion couldn't get a name from these companies' websites, so its AI named them from their web addresses. Check them before you tidy up.",
          ],
        ] as const
      ).map(
        ([companies, one, several]) =>
          companies.length > 0 && (
            <Fragment key={one}>
              <p>{companies.length === 1 ? one : several}</p>
              <div className="crm-preferences">
                {companies.map((c) => (
                  <Fragment key={c.id}>
                    <label className="crm-check">
                      <input
                        type="checkbox"
                        className="shrink-0"
                        checked={!unticked.includes(c.id)}
                        onChange={(e) =>
                          setUnticked((list) =>
                            e.target.checked
                              ? list.filter((id) => id !== c.id)
                              : [...list, c.id],
                          )
                        }
                      />
                      <span className="text-sm text-text">
                        {`${c.name} → ${c.proposed_name}`}
                      </span>
                    </label>
                    {/* Two companies of one name make Add deal and the email
                        card ask which one is meant. */}
                    {c.namesake && (
                      <p className="crm-muted">
                        {`Motion already has a company called ${c.namesake}. To make them one, use Merge duplicates below.`}
                      </p>
                    )}
                  </Fragment>
                ))}
              </div>
            </Fragment>
          ),
      )}
      {waiting && <p>{waiting}</p>}
      {listed && (
        <>
          <p className="crm-muted">
            Anything you leave unticked stays as it is, and isn&apos;t offered
            again.
          </p>
          <button
            className={buttonClass("primary")}
            disabled={busy || data === applied}
            onClick={() => void confirm(data)}
          >
            Tidy up
          </button>
        </>
      )}
      <ResourceError message={failed} />
    </section>
  );
}
