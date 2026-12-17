"use client";
import {
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  BellRing,
  CalendarDays,
  CheckCircle2,
  FileText,
  Info,
  Mail,
  MessageSquare,
  Reply as ReplyIcon,
} from "lucide-react";
import type { TodayPerson, TodayRow } from "@/lib/crm/types";
import type { EmailOutboxItem } from "@/lib/types";
import { dayInNewYork } from "@/lib/crm/dates";
import { displayPersonName } from "@/lib/person-names";
import {
  useCrm,
  ResourceError,
  RecordLink,
  type RecordTarget,
} from "./CrmProvider";
import { openCrmEmail } from "./api";
import { Modal } from "./ui/Overlay";
import { dateLabel } from "./ui/Badges";
import {
  cardWhen,
  dayLabel,
  followupNote,
  initials,
  soleFirstName,
} from "./today-card";
import {
  TodayEmailThread,
  forgetLoadedThread,
  useThreadPreview,
} from "./TodayEmail";
import { useCardActions } from "./useCardActions";
import { countdown, useCardReply } from "./useCardReply";

/** "today", "yesterday" or "on Oct 12", on New York's calendar. */
function whenReplied(at: string) {
  const day = dayInNewYork(at),
    today = dayInNewYork();
  if (day === today) return "today";
  const yesterday = new Date(`${today}T12:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  return day === yesterday.toISOString().slice(0, 10)
    ? "yesterday"
    : `on ${dateLabel(day)}`;
}
const LINKEDIN_NOTE =
  "Motion can't send LinkedIn messages. Reply there, then mark it done.";

/**
 * One row of Today: who, what, their words in a shaded box, one quiet note,
 * and two rows of actions on a strip along the bottom. Reply (Follow up on a
 * follow-up) is its one solid button and opens the Email screen's reply box
 * on the card. `onAnswered` says when a reply was queued from the card, or
 * when the CRM took "Replied elsewhere".
 */
export function TodayCard({
  row,
  queued,
  onAnswered,
}: {
  row: TodayRow;
  queued?: EmailOutboxItem;
  onAnswered?: (row: TodayRow, how: "sent" | "elsewhere") => void;
}) {
  // "Okafor, Grace" is stored that way; Today says "Grace Okafor".
  const contactNames = row.people
    ?.map((person) => displayPersonName(person.name))
    .join(", ");
  // One person is named in sentences; a group is "they".
  const firstName = soleFirstName(row);
  const emailChannel = row.kind === "conversation" && row.channel === "email";
  // Reading, answering and moving it need its Gmail thread.
  const email = emailChannel && !!row.external_id;
  const linkedIn = row.kind === "conversation" && row.channel === "linkedin";
  const threadId = email ? row.external_id! : null;
  const crm = useCrm(),
    [emailOpen, setEmailOpen] = useState(false),
    [meetingOpen, setMeetingOpen] = useState(false),
    [error, setError] = useState("");
  const showEmailToggle = useRef<HTMLButtonElement>(null);
  const replyButton = useRef<HTMLButtonElement>(null);
  // Discard takes the box away, and the button pressed with it.
  const focusAfterDiscard = useRef(false);
  // The reply being written on the card, and one sent from it (or still in
  // Outbox after a reload) until the CRM has recorded it. Home's cards share
  // it, so a reply is one reply wherever it is written.
  const {
    reply,
    boxBound,
    outbox,
    secondsLeft,
    undoing,
    withdraw,
    openReply,
    replyBox,
  } = useCardReply({
    threadId,
    row,
    queued,
    setError,
    onQueued: () => onAnswered?.(row, "sent"),
    onDiscarded: () => {
      focusAfterDiscard.current = true;
    },
  });
  // Once the card is drawn without the box, focus goes back to Reply, as on
  // Home. An unsorted card offers Reply only for a reply begun, so there it
  // goes to Show email.
  useLayoutEffect(() => {
    if (!focusAfterDiscard.current) return;
    focusAfterDiscard.current = false;
    (replyButton.current ?? showEmailToggle.current)?.focus();
  });
  const waitingOnThem =
    email &&
    !row.not_sorted &&
    (outbox !== null || (!!row.replied_at && row.bucket === "coming_up"));
  // The waiting card shows no words, so it asks Gmail for none.
  const preview = useThreadPreview(
    waitingOnThem ? null : threadId,
    row.last_message_at ?? null,
  );
  // The buttons every card shares, and what each press does (D37).
  const actions = useCardActions({
    row,
    replying: {
      open: !!reply?.open,
      bound: boxBound,
      inOutbox: outbox !== null,
    },
    error,
    setError,
    openInEmail,
    onRepliedElsewhere: () => onAnswered?.(row, "elsewhere"),
  });
  /** To Email for what it does and Today doesn't. Email may change the
   * conversation, so the card reads it afresh next time. */
  function openInEmail() {
    if (threadId) forgetLoadedThread(threadId);
    crm.close();
    openCrmEmail({ threadId: row.external_id });
  }
  const emailThread = email && emailOpen && (
    <TodayEmailThread
      id={`crm-email-${row.id}`}
      threadId={row.external_id!}
      lastMessageAt={row.last_message_at}
    />
  );
  const showEmailButton = email && (
    <button
      type="button"
      ref={showEmailToggle}
      className="crm-btn-quiet"
      aria-expanded={emailOpen}
      aria-controls={emailOpen ? `crm-email-${row.id}` : undefined}
      onClick={() => setEmailOpen((open) => !open)}
    >
      {emailOpen ? "Hide email" : "Show email"}
    </button>
  );
  if (waitingOnThem) {
    // The approved after-reply card: who you are waiting on, when you
    // replied, when you'll be reminded, and that the reply is on the record.
    const due = outbox ? row.reminder_if_replied : row.due_on;
    const unless = firstName
      ? `if ${firstName} doesn't answer`
      : "if no one answers";
    const reminder = !due
      ? null
      : outbox || /^Follow-up|^Snoozed|^Reminder/.test(row.reason)
        ? `Reminder ${dayLabel(due)} ${unless}`
        : row.reason === "Meeting scheduled"
          ? `Meeting on ${dayLabel(due)}`
          : row.reason === "Away until this date"
            ? `Away until ${dayLabel(due)}`
            : `Follow up ${dayLabel(due)}, the date you agreed`;
    return (
      <article className="crm-card crm-card-waiting">
        <CardWho
          row={row}
          waiting
          when={
            due ? (
              <span className="crm-card-when">Reminder {dateLabel(due)}</span>
            ) : null
          }
        />
        {contactNames && (
          <p className="crm-card-subject">
            <Mail size={13} aria-hidden />
            <span>{row.title}</span>
          </p>
        )}
        <ul className="crm-waiting-lines">
          <li>
            <ReplyIcon size={14} aria-hidden />
            {!outbox ? (
              <span>
                {row.replied_another_way
                  ? "You replied another way"
                  : "You replied"}{" "}
                {whenReplied(row.replied_at!)}
              </span>
            ) : outbox.phase === "queued" ? (
              <>
                <span>
                  {outbox.item
                    ? `Sending in ${countdown(secondsLeft)}`
                    : "Sending in about a minute"}
                </span>
                {outbox.item && (
                  <button
                    type="button"
                    className="crm-ink-link"
                    onClick={() => void withdraw()}
                    disabled={undoing}
                  >
                    Undo
                  </button>
                )}
              </>
            ) : outbox.phase === "sent" ? (
              <span>You replied today</span>
            ) : (
              <span className="crm-waiting-failed">{outbox.message}</span>
            )}
          </li>
          {reminder && (
            <li>
              <BellRing size={14} aria-hidden />
              <span>{reminder}</span>
            </li>
          )}
          {!outbox && row.reply_saved && (
            <li>
              <CheckCircle2 size={14} aria-hidden />
              <span>
                {firstName
                  ? `Saved to ${firstName}'s record`
                  : "Saved to their records"}
              </span>
            </li>
          )}
        </ul>
        {emailThread}
        {replyBox}
        <ResourceError message={error} />
        <div className="crm-card-actions">
          <div className="crm-card-row1">
            {showEmailButton}
            {!outbox && (
              <>
                {!reply?.open && (
                  <button
                    ref={replyButton}
                    type="button"
                    className="crm-btn-quiet"
                    onClick={openReply}
                  >
                    Reply
                  </button>
                )}
                <span className="crm-card-spacer" />
                {actions.changeReminderButton}
              </>
            )}
          </div>
          <div className="crm-card-row2">
            {!outbox && (
              <div className="crm-card-resolve">{actions.doneButton}</div>
            )}
            {actions.mailButtons}
          </div>
        </div>
        {actions.dialogs}
      </article>
    );
  }

  const when = cardWhen(row, dayInNewYork());
  // Your move cards answer with Reply, the rest of the email cards with
  // Follow up. Unsorted ones offer it only for a reply already begun.
  const primary = !email
    ? null
    : !row.not_sorted
      ? row.bucket === "your_move"
        ? "Reply"
        : "Follow up"
      : reply
        ? "Reply"
        : null;
  // A draft in this conversation opens with Reply; without Reply on the card,
  // its chip opens the conversation in Email, where the draft resumes. A
  // draft to them elsewhere can't be a reply here, so its chip opens it.
  // Never while the box is bound to a Gmail draft: that one goes to Email
  // only through the box, saved first, and a person's drafts may include it.
  const draftHere = preview?.hasDraft === true;
  const openDraft = boxBound
    ? null
    : draftHere
      ? primary
        ? null
        : openInEmail
      : row.draft_ids?.length
        ? () => {
            crm.close();
            openCrmEmail({ draftId: row.draft_ids![0] });
          }
        : null;
  const draftChip = openDraft ? (
    <button
      type="button"
      className="crm-chip"
      title="Opens your draft in Email"
      onClick={openDraft}
    >
      Draft ready
    </button>
  ) : draftHere || row.draft_ids?.length ? (
    <span className="crm-chip">Draft ready</span>
  ) : null;
  const note = linkedIn ? LINKEDIN_NOTE : followupNote(row);
  return (
    <article className="crm-card">
      <CardWho
        row={row}
        when={
          when ? (
            <span className="crm-card-when" data-tone={when.tone ?? undefined}>
              {when.text}
            </span>
          ) : null
        }
      />
      <p className="crm-card-subject">
        {linkedIn ? (
          <>
            <span className="crm-chip crm-chip-linkedin">LinkedIn</span>{" "}
            <span>message</span>
          </>
        ) : (
          <>
            {row.kind === "meeting" ? (
              <CalendarDays size={13} aria-hidden />
            ) : emailChannel ? (
              <Mail size={13} aria-hidden />
            ) : (
              <MessageSquare size={13} aria-hidden />
            )}
            <span>{row.title}</span>
          </>
        )}
        {draftChip}
      </p>
      {emailThread ||
        (preview && (
          // Their words are the button's name, as they read on screen.
          <button
            type="button"
            className="crm-card-words"
            title="Show the whole conversation"
            onClick={() => {
              setEmailOpen(true);
              // The box gives way to the conversation: focus stays on the
              // card, on the button that folds it away again.
              showEmailToggle.current?.focus();
            }}
          >
            {preview.fromMe && (
              // The space outside the span keeps it in the button's name.
              <>
                <span className="crm-card-you">You:</span>{" "}
              </>
            )}
            {preview.text}
          </button>
        ))}
      {note && (
        <p className="crm-card-note">
          {linkedIn ? (
            <Info size={12} aria-hidden />
          ) : (
            <FileText size={12} aria-hidden />
          )}
          <span>{note}</span>
        </p>
      )}
      {replyBox}
      <ResourceError message={error} />
      <div className="crm-card-actions">
        {emailChannel ? (
          <>
            <div className="crm-card-row1">
              {primary && !reply?.open && (
                <button
                  ref={replyButton}
                  type="button"
                  className="crm-btn-primary"
                  onClick={openReply}
                >
                  <ReplyIcon size={15} aria-hidden />
                  {primary}
                </button>
              )}
              {showEmailButton}
              {email && row.not_sorted && !boxBound && (
                // Unconfirmed: open it to see whether a reply is owed at all.
                // A reply bound to a Gmail draft leaves through its own box.
                <button
                  type="button"
                  className="crm-btn-quiet"
                  title="Opens this conversation in Email"
                  onClick={openInEmail}
                >
                  Open conversation
                </button>
              )}
              <span className="crm-card-spacer" />
              {actions.snoozeButton}
            </div>
            <div className="crm-card-row2">
              <div className="crm-card-resolve">
                {actions.repliedElsewhereButton}
                {actions.doneButton}
                {actions.noActionButton}
                {actions.notInterestedButton}
              </div>
              {actions.spamButton}
              {actions.mailButtons}
            </div>
          </>
        ) : row.kind === "conversation" ? (
          // LinkedIn and other messages Motion can't answer: answer them
          // there, then say so here.
          <>
            <div className="crm-card-row1">
              {linkedIn && (
                <a
                  className="crm-btn-secondary"
                  href="https://www.linkedin.com/messaging/"
                  target="_blank"
                  rel="noreferrer"
                >
                  Open LinkedIn
                </a>
              )}
              {actions.handledButton}
            </div>
            <div className="crm-card-row2">
              <div className="crm-card-resolve">
                {actions.hideButton}
                {actions.snoozeButton}
                {actions.notInterestedButton}
              </div>
            </div>
          </>
        ) : row.kind === "meeting" ? (
          <>
            <div className="crm-card-row1">
              {row.meeting && (
                <button
                  type="button"
                  className="crm-btn-secondary"
                  onClick={() => setMeetingOpen(true)}
                >
                  View meeting
                </button>
              )}
              <span className="crm-card-spacer" />
              {actions.snoozeButton}
            </div>
            <div className="crm-card-row2">
              <div className="crm-card-resolve">{actions.handledButton}</div>
            </div>
          </>
        ) : null}
      </div>
      {meetingOpen && row.meeting && (
        <Modal title={row.title} onClose={() => setMeetingOpen(false)}>
          <div className="grid gap-3">
            <p>
              {new Date(row.meeting.starts_at).toLocaleString("en-US", {
                timeZone: "America/New_York",
                dateStyle: "full",
                timeStyle: "short",
              })}{" "}
              (New York)
            </p>
            <p>With {contactNames}</p>
            <p>{row.context?.why}</p>
            <p className="crm-muted">
              Meeting notes and action items are not available from this
              calendar reminder.
            </p>
            <a
              className="crm-ink-link"
              href={`https://calendar.google.com/calendar/u/0/r/day/${dayInNewYork(row.meeting.starts_at).replaceAll("-", "/")}`}
              target="_blank"
              rel="noreferrer"
            >
              Open calendar day
            </a>
          </div>
        </Modal>
      )}
      {actions.dialogs}
    </article>
  );
}

/**
 * Who a card is about: the lead person's initials, every name as a link of
 * its own, and the lead person's company. Anywhere else on the row opens the
 * lead person; with no one to open, it opens nothing. The names stay buttons,
 * for keyboards.
 */
function CardWho({
  row,
  waiting = false,
  when,
}: {
  row: TodayRow;
  /** The after-reply card: "Waiting on" them, without the company. */
  waiting?: boolean;
  when: ReactNode;
}) {
  const crm = useCrm();
  const people: TodayPerson[] = row.people ?? [];
  const lead = people[0];
  const opens: RecordTarget | null = lead
    ? { kind: "people", id: lead.id }
    : null;
  const company = waiting ? null : lead?.company;
  return (
    <header
      className="crm-card-who"
      data-opens={opens ? "" : undefined}
      onClick={opens ? () => crm.open(opens) : undefined}
    >
      {lead && (
        <span className="crm-avatar" aria-hidden>
          {initials(lead.name)}
        </span>
      )}
      <div className="crm-card-names">
        {waiting && <span className="crm-card-waiting-on">Waiting on </span>}
        {people.length ? (
          people.map((person, index) => (
            <Fragment key={person.id}>
              {index > 0 && ", "}
              <RecordLink kind="people" id={person.id}>
                {displayPersonName(person.name)}
              </RecordLink>
            </Fragment>
          ))
        ) : (
          row.title
        )}
        {company && (
          <>
            <span className="crm-sep" aria-hidden>
              ·
            </span>
            <span className="crm-card-company">
              <RecordLink kind="companies" id={company.id}>
                {company.name}
              </RecordLink>
            </span>
          </>
        )}
      </div>
      {when}
    </header>
  );
}
