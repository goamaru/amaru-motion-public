"use client";
import { useState, type ReactNode } from "react";
import {
  Ban,
  BellOff,
  BellRing,
  Check,
  CircleCheck,
  Clock,
  ExternalLink,
  FolderInput,
  Trash2,
  X,
} from "lucide-react";
import type { CardActionRow, CrmSettings, Deal } from "@/lib/crm/types";
import {
  MoveToFolderDialog,
  moveOutOfTrash,
  moveThread,
  moveToTrash,
  type FolderDestination,
} from "@/components/email/move-to-folder-dialog";
import { useCrm, ResourceError } from "./CrmProvider";
import { crmApi } from "./api";
import { buttonClass, inputClass } from "./ui/Field";
import { Modal, CancelButton } from "./ui/Overlay";
import { SpamDialog } from "./SpamDialog";
import { dayLabel, soleFirstName } from "./today-card";

// Sending to Trash and back can be done twice over, so pressing again is safe.
const DELETE_UNCONFIRMED =
  "Gmail didn't answer in time, so it may be in Trash anyway. Press Delete again to finish.";
const UNTRASH_UNCONFIRMED =
  "Gmail didn't answer in time, so it may be out of Trash anyway. Press Undo again to finish.";
// Delete means he is finished with the conversation (D36), unless he wrote
// last in it: their answer to something he sent always shows.
const DELETED_FOR_GOOD =
  "Deleted. You won't be reminded about this conversation again.";
const DELETED_WAITING = "Deleted. It comes back if they answer.";

/**
 * What a card's buttons do, for every screen that draws one (D37): Today's
 * card and Home's take their buttons from here, so a press does the same
 * thing wherever it is made and a new button lands on both. Each press saves,
 * says what happened in the CRM's notice, and offers Undo there.
 *
 * The card lays the buttons out and owns its one error line (`error`,
 * `setError`), which its reply box shares. A button the row's facts don't
 * allow comes back false: Replied elsewhere is for a sorted reply he owes, No
 * action needed for an email whose last word is theirs, Spam for an email
 * with someone on it, and the Gmail buttons for a conversation Gmail holds.
 *
 * `onChanged` hears every press that closes the item or moves it on, once it
 * is saved, and `onRestored` every Undo that put it back; Move to folder is
 * neither, since the card stays. The CRM's own lists are told here.
 */
export function useCardActions({
  row,
  replying,
  error,
  setError,
  openInEmail,
  describedBy,
  onRepliedElsewhere,
  onChanged,
  onRestored,
}: {
  row: CardActionRow;
  /** The card's reply, as useCardReply says it: its box open, bound to a
   * Gmail draft, or sent and in Outbox. */
  replying: { open: boolean; bound: boolean; inOutbox: boolean };
  /** The card's one error line. */
  error: string;
  setError: (message: string) => void;
  /** Opens the conversation in Email; without it there is no Open in Email. */
  openInEmail?: () => void;
  /** The id of the card's title, where a screen reader needs it to tell one
   * card's Delete from the next card's (Home's cards). */
  describedBy?: string;
  /** "Replied elsewhere" was saved. */
  onRepliedElsewhere?: () => void;
  onChanged?: () => void;
  onRestored?: () => void;
}): {
  busy: boolean;
  snoozeButton: ReactNode;
  changeReminderButton: ReactNode;
  doneButton: ReactNode;
  handledButton: ReactNode;
  repliedElsewhereButton: ReactNode;
  noActionButton: ReactNode;
  notInterestedButton: ReactNode;
  spamButton: ReactNode;
  hideButton: ReactNode;
  /** Move, Delete and Open in Email, in their group; false with no Gmail thread. */
  mailButtons: ReactNode;
  /** The Snooze, Move and Spam boxes. */
  dialogs: ReactNode;
} {
  const crm = useCrm(),
    [moveOpen, setMoveOpen] = useState(false),
    [spamOpen, setSpamOpen] = useState(false),
    [dateChoice, setDateChoice] = useState<"snooze" | "reminder" | null>(null),
    [until, setUntil] = useState(""),
    [busy, setBusy] = useState(false);
  // One person is named in sentences; a group is "they".
  const firstName = soleFirstName(row);
  const emailChannel = row.kind === "conversation" && row.channel === "email";
  // Reading, answering and moving it need its Gmail thread.
  const email = emailChannel && !!row.external_id;
  const threadId = email ? row.external_id! : null;
  // The last word is theirs: they wrote, and he hasn't reached out since.
  const theirWordLast =
    emailChannel && !!row.last_inbound_at && !row.replied_at;

  async function act(action: string) {
    setBusy(true);
    setError("");
    try {
      const response = await crmApi<{ undo_id?: string }>("followups", {
        kind: row.kind,
        id: row.id,
        action,
        ...(action === "snooze" ? { until } : {}),
      });
      const changedReminder = dateChoice === "reminder";
      setDateChoice(null);
      if (action === "replied_elsewhere") onRepliedElsewhere?.();
      crm.invalidate();
      onChanged?.();
      const actions: Array<{ label: string; run: () => Promise<void> }> = [];
      if (response.undo_id)
        actions.push({
          label: "Undo",
          run: async () => {
            await crmApi(`followups/${response.undo_id}/undo`, {});
            crm.invalidate();
            onRestored?.();
          },
        });
      if (action === "not_interested" && row.deal_id)
        actions.push({
          label: "Move deal to Not a fit",
          run: async () => {
            const [deal, status] = await Promise.all([
              crmApi<Deal>(`records/deals/${row.deal_id}`),
              crmApi<{ config: CrmSettings }>("settings"),
            ]);
            const stage =
              status.config.stages.find((s) => s.key === "not_a_fit") ??
              status.config.stages.find((s) => s.kind === "lost");
            if (!stage)
              throw new Error("Add a lost stage in CRM settings first.");
            await crmApi(`deals/${deal.id}/stage`, {
              stage: stage.key,
              revision: deal.revision,
            });
            crm.invalidate();
          },
        });
      crm.notify(
        action === "snooze"
          ? changedReminder
            ? "Reminder changed."
            : "Follow-up snoozed."
          : action === "done" || action === "handled"
            ? row.kind === "meeting"
              ? "Done."
              : "Done. It comes back if they write again."
            : action === "not_interested"
              ? "Marked not interested. It comes back if they write again."
              : action === "replied_elsewhere"
                ? row.reminder_if_replied
                  ? `Noted. Reminder ${dayLabel(row.reminder_if_replied)} if ${firstName ?? "no one"} ${firstName ? "doesn't answer" : "answers"}.`
                  : "Noted that you replied."
                : action === "no_action"
                  ? `No more reminders for this email.${
                      firstName
                        ? ` ${firstName} stays in your CRM.`
                        : row.people?.length
                          ? " They stay in your CRM."
                          : ""
                    }`
                  : "Follow-up updated.",
        actions,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function moved(destination: FolderDestination) {
    const thread = threadId!;
    crm.notify(
      `Moved to ${destination.name} in Gmail. The card stays here until you reply or close it.`,
      destination.id === "INBOX"
        ? undefined
        : {
            label: "Undo",
            run: async () => {
              const back = await moveThread(thread, "INBOX", destination.id);
              if (back.ok === false) throw new Error(back.message);
              if (back.ok === "unconfirmed")
                throw new Error(
                  "Gmail didn't answer in time, so it may be back in Inbox anyway. Open it in Email to check.",
                );
            },
          },
    );
  }
  /** Delete, as on the Email screen: the whole conversation goes to Gmail's
   * Trash, then the card closes. Nothing is marked done unless Gmail took it.
   * One Undo brings both back, with no question first, as Email asks none.
   * Whether a later email of theirs brings it back is settled when that email
   * is filed, by what Trash holds (D36): not when their word was last. */
  async function deleteConversation() {
    const thread = threadId!;
    setBusy(true);
    setError("");
    try {
      const trashed = await moveToTrash(thread);
      if (trashed.ok !== true) {
        setError(trashed.ok === false ? trashed.message : DELETE_UNCONFIRMED);
        return;
      }
      // Undo takes it out of Trash first. Pressed again after a failure, it
      // does only what is left.
      let inTrash = true;
      const outOfTrash = async () => {
        if (!inTrash) return;
        const back = await moveOutOfTrash(thread);
        if (back.ok === false) throw new Error(back.message);
        if (back.ok === "unconfirmed") throw new Error(UNTRASH_UNCONFIRMED);
        inTrash = false;
      };
      let undoId: string | undefined;
      try {
        ({ undo_id: undoId } = await crmApi<{ undo_id?: string }>(
          "followups",
          { kind: row.kind, id: row.id, action: "done" },
        ));
      } catch (e) {
        crm.notify(
          `The email is in Trash, but the card couldn't be marked done. ${(e as Error).message}`,
          { label: "Undo", run: outOfTrash },
        );
        return;
      }
      crm.invalidate();
      onChanged?.();
      crm.notify(theirWordLast ? DELETED_FOR_GOOD : DELETED_WAITING, {
        label: "Undo",
        run: async () => {
          await outOfTrash();
          if (undoId)
            await crmApi(`followups/${undoId}/undo`, {}).catch((e: Error) => {
              throw new Error(
                `The email is out of Trash, but the card couldn't come back. ${e.message}`,
              );
            });
          crm.invalidate();
          onRestored?.();
        },
      });
    } finally {
      setBusy(false);
    }
  }

  const snoozeButton = (
    <button
      type="button"
      className="crm-btn-quiet"
      aria-describedby={describedBy}
      onClick={() => setDateChoice("snooze")}
      disabled={busy}
    >
      <Clock size={14} aria-hidden />
      Snooze
    </button>
  );
  const changeReminderButton = (
    <button
      type="button"
      className="crm-btn-quiet"
      aria-describedby={describedBy}
      onClick={() => setDateChoice("reminder")}
      disabled={busy}
    >
      <BellRing size={14} aria-hidden />
      Change reminder
    </button>
  );
  const doneButton = (
    <button
      type="button"
      className="crm-btn-quiet"
      aria-describedby={describedBy}
      title="No more reminders unless they write again"
      onClick={() => void act("done")}
      disabled={busy}
    >
      <CircleCheck size={14} aria-hidden />
      Done
    </button>
  );
  const handledButton = (
    <button
      type="button"
      className="crm-btn-quiet"
      aria-describedby={describedBy}
      onClick={() => void act("handled")}
      disabled={busy}
    >
      <CircleCheck size={14} aria-hidden />
      Done
    </button>
  );
  const repliedElsewhereButton = email &&
    !row.not_sorted &&
    row.bucket === "your_move" && (
      <button
        type="button"
        className="crm-btn-quiet"
        aria-describedby={describedBy}
        title="You answered by phone, a booking link or a new email"
        onClick={() => void act("replied_elsewhere")}
        disabled={busy}
      >
        <Check size={14} aria-hidden />
        Replied elsewhere
      </button>
    );
  // No more reminders for this email, even if they write again: the people
  // stay. Only where their word is last; his own email waits for an answer.
  const noActionButton = theirWordLast && (
    <button
      type="button"
      className="crm-btn-quiet"
      aria-describedby={describedBy}
      title="No more reminders for this email, even if they write again. They stay in your CRM."
      onClick={() => void act("no_action")}
      disabled={busy}
    >
      <BellOff size={14} aria-hidden />
      No action needed
    </button>
  );
  const notInterestedButton = row.kind === "conversation" && (
    <button
      type="button"
      className="crm-btn-quiet"
      aria-describedby={describedBy}
      onClick={() => void act("not_interested")}
      disabled={busy}
    >
      <X size={14} aria-hidden />
      Not interested
    </button>
  );
  // Spam: the CRM never adds their emails again (Settings' Never track) and,
  // unless its box is told otherwise, they are blocked and this email goes to
  // Gmail's Spam (D36). With no one on the card, there's no one to stop.
  const spamButton = emailChannel && !!row.people?.length && (
    <button
      type="button"
      className="crm-btn-quiet"
      aria-describedby={describedBy}
      title="Stop tracking them, block them and move this email to Gmail's Spam."
      onClick={() => setSpamOpen(true)}
      disabled={busy}
    >
      <Ban size={14} aria-hidden />
      Spam
    </button>
  );
  // LinkedIn and text cards only: on email, No action needed takes its place.
  const hideButton = row.not_sorted &&
    row.kind === "conversation" &&
    !emailChannel && (
      <button
        type="button"
        className="crm-btn-quiet"
        aria-describedby={describedBy}
        onClick={() => void act("hide")}
        disabled={busy}
      >
        Hide
      </button>
    );
  // Icons on wide screens, named by their tooltips; short labels on phones.
  const mailButtons = email && (
    <div className="crm-card-mail">
      {!replying.inOutbox && (
        <button
          type="button"
          className="crm-btn-quiet crm-btn-icon"
          aria-describedby={describedBy}
          aria-label="Move to folder"
          title="Move to folder"
          onClick={() => setMoveOpen(true)}
        >
          <FolderInput size={15} aria-hidden />
          <span className="crm-btn-label">Move</span>
        </button>
      )}
      {!replying.inOutbox && !replying.open && !replying.bound && (
        // Not while it is being answered: a reply in Outbox, or one on the
        // card that Delete would close (or, as a Gmail draft, send to Trash).
        <button
          type="button"
          className="crm-btn-quiet crm-btn-icon"
          aria-describedby={describedBy}
          aria-label="Delete"
          title={
            theirWordLast
              ? "Move to Trash. You won't be reminded about it again."
              : "Move to Trash. It comes back if they answer."
          }
          onClick={() => void deleteConversation()}
          disabled={busy}
        >
          <Trash2 size={15} aria-hidden />
          <span className="crm-btn-label">Delete</span>
        </button>
      )}
      {openInEmail && !replying.open && !replying.bound && (
        <button
          type="button"
          className="crm-btn-quiet crm-btn-icon"
          aria-describedby={describedBy}
          aria-label="Open in Email"
          title="Open in Email"
          onClick={openInEmail}
        >
          <ExternalLink size={15} aria-hidden />
          <span className="crm-btn-label">Open in Email</span>
        </button>
      )}
    </div>
  );
  const dateDialog = dateChoice && (
    <Modal
      title={dateChoice === "reminder" ? "Change reminder" : "Snooze follow-up"}
      onClose={() => setDateChoice(null)}
      footer={
        <>
          <CancelButton />
          <button
            className={buttonClass("primary")}
            disabled={!until || busy}
            onClick={() => void act("snooze")}
          >
            {dateChoice === "reminder" ? "Save reminder" : "Snooze"}
          </button>
        </>
      }
    >
      <div className="crm-toolbar">
        {[
          { name: "Tomorrow", days: 1 },
          { name: "Next week", days: 7 },
          { name: "In 2 weeks", days: 14 },
        ].map((v) => (
          <button
            key={v.name}
            className={buttonClass()}
            onClick={() => {
              const d = new Date();
              d.setDate(d.getDate() + v.days);
              setUntil(d.toLocaleDateString("en-CA"));
            }}
          >
            {v.name}
          </button>
        ))}
      </div>
      <label>
        Date
        <input
          type="date"
          className={inputClass}
          value={until}
          onChange={(e) => setUntil(e.target.value)}
        />
      </label>
      <ResourceError message={error} />
    </Modal>
  );
  const dialogs = (
    <>
      {threadId && (
        <MoveToFolderDialog
          open={moveOpen}
          threadId={threadId}
          subject={row.title}
          onOpenChange={setMoveOpen}
          onMoved={moved}
        />
      )}
      {dateDialog}
      {spamOpen && (
        <SpamDialog
          conversationId={row.id}
          threadId={threadId}
          onClose={() => setSpamOpen(false)}
          onMarked={onChanged}
          onRestored={onRestored}
        />
      )}
    </>
  );

  return {
    busy,
    snoozeButton,
    changeReminderButton,
    doneButton,
    handledButton,
    repliedElsewhereButton,
    noActionButton,
    notInterestedButton,
    spamButton,
    hideButton,
    mailButtons,
    dialogs,
  };
}
