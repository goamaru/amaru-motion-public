"use client";
import { useEffect, useState } from "react";
import { displayPersonName } from "@/lib/person-names";
import {
  moveOutOfSpam,
  moveToSpam,
  type MoveOutcome,
} from "@/components/email/move-to-folder-dialog";
import { useCrm, ResourceError } from "./CrmProvider";
import { crmApi } from "./api";
import { buttonClass } from "./ui/Field";
import { Modal, CancelButton } from "./ui/Overlay";

interface Choices {
  people: Array<{ id: string; name: string; emails: string[]; wrote: boolean }>;
  domains: Array<{ domain: string; others: number }>;
}

const BLOCK_TICK = "Move this email to Gmail's Spam and block them";
// Motion's Email screen has no Spam folder, so the box says where to look.
const NOTE_BLOCKED =
  "They're never added to the CRM again, and their new email goes to Gmail's Spam. To see it, open Spam in Gmail.";
const NOTE_KEPT =
  "The email stays in Gmail. Undo right after, or later in Settings, Never track.";
// Where the email is, the notice can't say: the card stays on Today after he
// files its conversation in a folder, so it may not have been in the Inbox.
const NOT_MOVED = "This email couldn't be moved to Gmail's Spam.";
const MOVE_UNCONFIRMED =
  "Gmail didn't answer in time, so this email may not have moved to Gmail's Spam.";
// Moving it back can be done twice over, so pressing again is safe.
const BACK_UNCONFIRMED =
  "Gmail didn't answer in time, so it may be back in your Inbox anyway. Press Undo again to finish.";

/** "a", "a and b", "a and 2 more": a domain reads "everyone at x.org". */
function spamList(entries: string[]) {
  const named = entries.map((e) => (e.includes("@") ? e : `everyone at ${e}`));
  return named.length <= 2
    ? named.join(" and ")
    : `${named[0]} and ${named.length - 1} more`;
}

/** Who this press blocked, as a sentence. An address keeps its own case. */
function blockedLine(blocked: string[]) {
  if (!blocked.length) return "They're already blocked.";
  const who = spamList(blocked).replace(/^everyone/, "Everyone");
  return `${who} ${blocked.length === 1 ? "is" : "are"} blocked.`;
}

/**
 * Spam on a Today card: who on the conversation the CRM never adds again.
 * Whoever wrote in it is ticked (everyone, when no one did). Each of their
 * work domains can go too, saying who else in the CRM it would take.
 *
 * One more tick, on unless he takes it off, also blocks them and moves this
 * conversation to Gmail's Spam (D36). Never track comes first and stands
 * whatever Gmail then says; the one notice says what happened and offers
 * Undo, which moves the conversation back before it puts the people back.
 * With the tick off the email stays in Gmail, as it always did.
 */
export function SpamDialog({
  conversationId,
  threadId,
  onClose,
  onMarked,
  onRestored,
}: {
  conversationId: string;
  /** The Gmail conversation to move, when Gmail holds one for the card. */
  threadId: string | null;
  onClose: () => void;
  /** They were marked: the card's screen takes the card away (Home, D37). */
  onMarked?: () => void;
  /** Undo put them back. */
  onRestored?: () => void;
}) {
  const crm = useCrm(),
    [choices, setChoices] = useState<Choices | null>(null),
    [people, setPeople] = useState<string[]>([]),
    [domains, setDomains] = useState<string[]>([]),
    [block, setBlock] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    crmApi<Choices>(
      `never-track/conversation/${conversationId}`,
      undefined,
      undefined,
      abort.signal,
    )
      .then((loaded) => {
        setChoices(loaded);
        const wrote = loaded.people.filter((p) => p.wrote);
        setPeople((wrote.length ? wrote : loaded.people).map((p) => p.id));
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError((e as Error).message);
      });
    return () => abort.abort();
  }, [conversationId]);
  const toggle = (list: string[], value: string) =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
  async function confirm() {
    setBusy(true);
    setError("");
    try {
      const {
        undo_id,
        entries,
        blocked = [],
      } = await crmApi<{
        undo_id: string;
        entries: string[];
        blocked?: string[];
      }>("never-track/conversation", {
        id: conversationId,
        people,
        domains,
        // Left out with the tick off: the request is the one Spam always sent.
        ...(block ? { block: true } : {}),
      });
      // Never track stands whatever Gmail says to the move.
      const moved: MoveOutcome | null =
        block && threadId ? await moveToSpam(threadId) : null;
      crm.invalidate();
      onMarked?.();
      onClose();
      // Undo moves the conversation back first, if it went or may have gone.
      // Pressed again after a failure, it does only what is left.
      let inSpam = !!moved && moved.ok !== false;
      let cameBack = false;
      const undo = {
        label: "Undo",
        run: async () => {
          if (inSpam) {
            const back = await moveOutOfSpam(threadId!);
            if (back.ok === false) throw new Error(back.message);
            if (back.ok === "unconfirmed") throw new Error(BACK_UNCONFIRMED);
            inSpam = false;
            cameBack = true;
          }
          await crmApi(`never-track/${undo_id}/undo`, {}).catch((e: Error) => {
            throw cameBack
              ? new Error(
                  `The email is back in your Inbox, but they couldn't be put back in the CRM. ${e.message}`,
                )
              : e;
          });
          crm.invalidate();
          onRestored?.();
        },
      };
      crm.notify(
        !block
          ? entries.length
            ? `${spamList(entries)} won't be added to the CRM again.`
            : "They're already on your Never track list."
          : [
              blockedLine(blocked),
              !moved || moved.ok === true
                ? "Their email goes to Gmail's Spam."
                : moved.ok === "unconfirmed"
                  ? MOVE_UNCONFIRMED
                  : [NOT_MOVED, moved.message].filter(Boolean).join(" "),
            ].join(" "),
        undo,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Mark as spam?"
      onClose={onClose}
      footer={
        <>
          <CancelButton />
          <button
            className={buttonClass("primary")}
            disabled={busy || !choices || !(people.length || domains.length)}
            onClick={() => void confirm()}
          >
            Mark as spam
          </button>
        </>
      }
    >
      {!choices && !error && <p>Loading…</p>}
      {choices && (
        <div className="crm-spam-choices">
          {choices.people.map((p) => (
            <label key={p.id} className="crm-check">
              <input
                type="checkbox"
                checked={people.includes(p.id)}
                onChange={() => setPeople((list) => toggle(list, p.id))}
              />
              <span>
                {[displayPersonName(p.name), p.emails.join(", ")]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </label>
          ))}
          {choices.domains.map((d) => (
            <label key={d.domain} className="crm-check">
              <input
                type="checkbox"
                checked={domains.includes(d.domain)}
                onChange={() => setDomains((list) => toggle(list, d.domain))}
              />
              <span>
                Everyone at {d.domain}
                {d.others > 0 && (
                  // The space stays outside: names read from inside <small>
                  // lose their leading space.
                  <>
                    {" "}
                    <small>
                      {`· ${d.others} other ${d.others === 1 ? "person" : "people"} in your CRM`}
                    </small>
                  </>
                )}
              </span>
            </label>
          ))}
          <label className="crm-check crm-spam-block">
            <input
              type="checkbox"
              checked={block}
              onChange={() => setBlock((on) => !on)}
            />
            <span>{BLOCK_TICK}</span>
          </label>
          <p className="crm-muted">{block ? NOTE_BLOCKED : NOTE_KEPT}</p>
        </div>
      )}
      <ResourceError message={error} />
    </Modal>
  );
}
