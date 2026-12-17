"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ArrowUpRight, Check, ChevronDown, ChevronRight, CircleCheck, Clock, FileText, Mail, Reply, type LucideIcon } from "lucide-react";
import { TodayEmailThread, useThreadPreview } from "@/components/crm/TodayEmail";
import { useCardActions } from "@/components/crm/useCardActions";
import { countdown, useCardReply, useQueuedReplies } from "@/components/crm/useCardReply";
import type { BriefingSource } from "@/lib/briefing";
import type { CardActionRow } from "@/lib/crm/types";
import { GROUP_SHOWN, type AttentionGroup, type AttentionItem, type AttentionTarget } from "@/lib/home/attention";
import type { EmailOutboxItem } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useOpenTarget } from "./use-open-target";

const KIND_ICON: Record<AttentionItem["kind"], LucideIcon> = { reply: Mail, hold: Clock, task: FileText, follow_up: Reply };

/** A reply has someone waiting and a hold runs out, so their buttons are filled. Tasks and follow-ups get the plain one. */
const FILLED: ReadonlySet<AttentionItem["kind"]> = new Set(["reply", "hold"]);

/** What a card's button says, by where it goes. */
const ACTION: Record<AttentionTarget["type"], string> = {
  thread: "Open in Email",
  person: "Open in CRM",
  crm: "Open in CRM",
  hold: "Review hold",
  task: "Open task",
};

/** What "Show {n} more" counts in each group, for one and for several. Holds have no cap, so theirs is never said. */
const MORE_OF: Record<AttentionGroup, readonly [one: string, several: string]> = {
  requests: ["email", "emails"],
  holds: ["hold", "holds"],
  tasks: ["task", "tasks"],
  reminders: ["reminder", "reminders"],
  follow_ups: ["follow-up", "follow-ups"],
};

/** The lists the cards are drawn from, named as the failure line says them, in the order it says them. */
const LISTS: Array<[source: BriefingSource, name: string]> = [["tasks", "tasks"], ["holds", "holds"], ["crm", "CRM reminders"]];

/** "tasks, holds and CRM reminders": the lists in `failed` that cards come from. Null when all of them loaded. */
function unloadedLists(failed: BriefingSource[]): string | null {
  const names = LISTS.filter(([source]) => failed.includes(source)).map(([, name]) => name);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? null);
}

/** What a hold's or a task's card hands the CRM's buttons, which it never draws: a hook can't be left out of a card. */
const NO_ROW: CardActionRow = { id: "", kind: "meeting", title: "", bucket: null };

/** The cards drawn in `list`, in the order the page has them; not the emails of a conversation open on one. */
const drawnCards = (list: HTMLElement | null) => [...(list?.querySelectorAll<HTMLElement>("article.attention-row") ?? [])];

/**
 * One thing that needs you: what it is and when, why, the button that opens it, and who it concerns (when the CRM named them).
 * A task's card also has Mark done. Home saves the task and answers whether it did; a saved card goes with Home's next
 * draw, so only a failure gives the button back. While it saves the button reads Marking done… and is `aria-disabled`,
 * not `disabled`: a disabled button can't keep keyboard focus, and one whose save fails should still have it.
 *
 * A CRM card (an email, a message, a meeting recap) has the CRM card's own buttons, from the piece Today's card takes
 * them from (useCardActions, D37), so a press here does what it does there, with the same notice and Undo. Snooze ends
 * the card's own row; a second row, the CRM card's, holds the ways to close it (Replied elsewhere, Done, No action
 * needed, Not interested), Spam, Gmail's Move and Delete, and the person. Each shows by the CRM's rule. Once a press is
 * saved Home hides the card (`onChanged`), and Undo brings it back (`onRestored`); a press that fails says why under
 * the buttons and gives focus back to the button. Each names its card to a screen reader, as the card's own buttons
 * do. None of them shows once a reply from the card is in Outbox.
 *
 * A card with an email shows its newest email's words, as Today's card does, and Show email opens the whole conversation
 * in their place (a click on the words does too, and focus then goes to Hide email). So a card can be read and answered
 * here, without a trip to Email.
 *
 * A card with an email also has Reply, which opens Today's reply box under the card's buttons (useCardReply, shared with
 * Today's cards): it answers the newest email in the conversation and sends through Outbox's minute. Then a line says the
 * reply is waiting, with Undo when Home has its words, says why if Outbox couldn't send it, and once it has gone says so
 * until Home's next draw takes it away or moves it on. Meanwhile there is no second Reply, and no Mark done. The box takes
 * focus as Reply opens it; Reply gets it back when the box is minimized, and the waiting line gets it when Send takes the box
 * away, and keeps it as Undo goes. When the line goes and the card stays, Reply has it, else Open email.
 */
function Card({ item, queued, open, onMarkDone, onChanged, onRestored, onReplySent, onOutboxChange, onAnswered }: {
  item: AttentionItem;
  /** A reply to the card's email still in its Outbox minute, as Outbox lists it. */
  queued?: EmailOutboxItem;
  open(target: AttentionTarget): void;
  onMarkDone(item: AttentionItem, card: HTMLElement | null): Promise<boolean>;
  /** One of the CRM's buttons closed the card's item or moved it on; then its Undo put it back. */
  onChanged(item: AttentionItem, card: HTMLElement | null): void;
  onRestored(item: AttentionItem): void;
  onReplySent(item: AttentionItem, card: HTMLElement | null): void;
  /** The card put a reply in Outbox, or took one back out. */
  onOutboxChange(): void;
  /** Whether the card is answered: its reply waits in Outbox, or has gone and waits for Home's next draw. */
  onAnswered(key: string, answered: boolean): void;
}) {
  const Icon = KIND_ICON[item.kind];
  const { chip, person, email } = item;
  const who = person?.name.trim();
  // Several cards share a button's words, so the title says which card a button belongs to.
  const titleId = useId();
  const row = useRef<HTMLElement>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // Why the card's last press didn't work: one of the CRM's buttons, or Undo taking the reply back out of Outbox.
  const [problem, setProblem] = useState("");
  const replyButton = useRef<HTMLButtonElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const waiting = useRef<HTMLParagraphElement>(null);
  // Where focus goes once the box has gone from view, after the draw that takes it away.
  const focusNext = useRef<RefObject<HTMLElement | null> | null>(null);
  // Whether focus is in the waiting line, as its focus events last said. A focused Undo goes when the minute ends, and
  // the line when the card moves on, and focus would drop to the page with them.
  const inLine = useRef(false);
  const [emailShown, setEmailShown] = useState(false);
  const emailToggle = useRef<HTMLButtonElement>(null);
  const conversationId = `${titleId}-email`;
  // Read two at a time and kept for the session, as Today's previews are, so Gmail's allowance holds.
  const preview = useThreadPreview(email?.threadId ?? null, email?.lastMessageAt ?? null);
  const { reply, boxBound, outbox, secondsLeft, undoing, withdraw, openReply, replyBox } = useCardReply({
    threadId: email?.threadId ?? null,
    row: { external_id: email?.threadId, last_message_at: email?.lastMessageAt, replied_at: email?.repliedAt, people: email?.people },
    queued,
    focusOnOpen: true,
    setError: setProblem,
    onQueued: () => {
      focusNext.current = waiting;
      onOutboxChange();
    },
    onWithdrawn: onOutboxChange,
    onMinimize: () => {
      focusNext.current = replyButton;
    },
    onDiscarded: () => {
      focusNext.current = replyButton;
    },
    onSent: () => onReplySent(item, row.current),
  });
  // The CRM card's buttons. Not once a reply from the card is in Outbox: it is answered, and waits for its minute.
  const crmRow = outbox ? null : item.actions;
  const actions = useCardActions({
    row: item.actions ?? NO_ROW,
    replying: { open: !!reply?.open, bound: boxBound, inOutbox: outbox !== null },
    error: problem,
    setError: setProblem,
    describedBy: titleId,
    onChanged: () => onChanged(item, row.current),
    onRestored: () => onRestored(item),
  });
  // The button of theirs pressed last. It is disabled while its press is out, and a browser takes focus off a disabled
  // button, so once the press is over and the card is still here (it failed, or Gmail took the email and the CRM
  // didn't close the card) focus goes back to it. Not while one of their boxes is open: the box has the page, and
  // focus behind it would let Tab walk the cards.
  const pressed = useRef<HTMLElement | null>(null);
  const notePress = (event: { target: EventTarget }) => {
    // Theirs only: Reply, Open and Show email share the first row, and have their own places for focus to go.
    pressed.current = (event.target as HTMLElement).closest<HTMLElement>("button.crm-btn-quiet");
  };
  const pressing = actions.busy;
  useLayoutEffect(() => {
    if (pressing || !pressed.current?.isConnected || document.querySelector("[data-crm-overlay]")) return;
    if (!document.activeElement || document.activeElement === document.body) pressed.current.focus();
  }, [pressing]);
  // Answered, the card no longer holds its group's place, so the next card in the queue shows below it at once. It stays
  // so until it leaves: Undo, or a reply Outbox couldn't send, never folds away a card below that may be in use. The group
  // shows one card more until Home's next draw.
  const answered = outbox !== null;
  useEffect(() => {
    if (answered) onAnswered(item.key, true);
  }, [item.key, answered, onAnswered]);
  useEffect(() => () => onAnswered(item.key, false), [item.key, onAnswered]);

  useLayoutEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next) next.current?.focus();
    // Focus dropped to the page from the waiting line: it goes back to the line, else Reply, else Open email.
    else if (inLine.current && (!document.activeElement || document.activeElement === document.body)) {
      inLine.current = false;
      (waiting.current ?? replyButton.current ?? openButton.current)?.focus();
    }
  });

  async function markDone() {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    let saved = false;
    try {
      saved = await onMarkDone(item, row.current);
    } catch {
      // Home answers false for what it can't save. Anything else thrown is a task that wasn't marked done all the same.
    }
    if (!saved) {
      setSaving(false);
      setFailed(true);
    }
  }

  const personLink = person && who && (
    <button type="button" className="home-source-link" onClick={() => open({ type: "person", id: person.id })}>
      {who}
      <ArrowUpRight size={12} aria-hidden="true" />
    </button>
  );

  return (
    <article ref={row} className="attention-row" data-key={item.key}>
      <div className="attention-type">
        <Icon size={12} aria-hidden="true" />
        <span className="attention-label">{item.label}</span>
        {chip && <span className="home-due" data-tone={chip.tone}>{chip.text}</span>}
      </div>
      <h3 id={titleId}>{item.title}</h3>
      {item.detail && <p className="home-reason">{item.detail}</p>}
      {item.why && <p className="home-why">{item.why}</p>}
      {email &&
        (emailShown ? (
          <TodayEmailThread id={conversationId} threadId={email.threadId} lastMessageAt={email.lastMessageAt} />
        ) : (
          preview && (
            // Their words are the button's name, as on Today's card. The conversation opens in their place, so focus goes
            // to Hide email, which folds it away again.
            <button
              type="button"
              className="crm-card-words home-words"
              title="Show the whole conversation"
              aria-describedby={titleId}
              onClick={() => {
                focusNext.current = emailToggle;
                setEmailShown(true);
              }}
            >
              {preview.fromMe && (
                <>
                  <span className="crm-card-you">You:</span>{" "}
                </>
              )}
              {preview.text}
            </button>
          )
        ))}
      <div className="attention-bottom" onClickCapture={notePress}>
        {/* Not while the box is open (Reply is in it), nor once a reply has left for Outbox. */}
        {email && !reply?.open && !outbox && (
          <button ref={replyButton} type="button" className={cn("home-btn", FILLED.has(item.kind) && "home-btn-primary")} aria-describedby={titleId} onClick={openReply}>
            <Reply size={14} aria-hidden="true" />
            Reply
          </button>
        )}
        {/* While the box is open, or bound to a Gmail draft even minimized, its own Open in Email is the way to Email: it
            saves the reply first. The item's key, so Home can give focus back to this button when the box it opens closes. */}
        {!reply?.open && !boxBound && (
          <button ref={openButton} type="button" className={cn("home-btn", FILLED.has(item.kind) && !email && "home-btn-primary")} data-item-key={item.key} aria-describedby={titleId} onClick={() => open(item.target)}>
            {ACTION[item.target.type]}
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        )}
        {email && (
          <button
            ref={emailToggle}
            type="button"
            className="home-btn-quiet"
            aria-describedby={titleId}
            aria-expanded={emailShown}
            aria-controls={emailShown ? conversationId : undefined}
            onClick={() => setEmailShown((shown) => !shown)}
          >
            {emailShown ? "Hide email" : "Show email"}
          </button>
        )}
        {item.task && !outbox && (
          <button type="button" className="home-btn-quiet" aria-describedby={titleId} aria-disabled={saving || undefined} onClick={markDone}>
            <Check size={14} aria-hidden="true" />
            {saving ? "Marking done…" : "Mark done"}
          </button>
        )}
        {/* Snooze ends the row, at the right, as the person's link does on a card without the CRM's buttons. */}
        {crmRow ? actions.snoozeButton : personLink}
      </div>
      {crmRow && (
        // The CRM card's own second row, so it is laid out as the CRM's is, on phones too.
        <div className="attention-resolve crm-card-row2" onClickCapture={notePress}>
          <div className="crm-card-resolve">
            {actions.repliedElsewhereButton}
            {crmRow.kind === "conversation" && crmRow.channel === "email" ? actions.doneButton : actions.handledButton}
            {actions.noActionButton}
            {actions.notInterestedButton}
            {actions.hideButton}
          </div>
          {actions.spamButton}
          {/* Gmail's buttons and the person end the row together, and wrap together when it is too narrow. */}
          {(actions.mailButtons || personLink) && (
            <div className="attention-end">
              {actions.mailButtons}
              {personLink}
            </div>
          )}
        </div>
      )}
      {failed && <p className="home-fail" role="alert">{"Couldn't mark it done."}</p>}
      {replyBox}
      {/* Not a live region: it would read the countdown out every second. Focus comes here when Send takes the box away,
          and the same line says why if Outbox couldn't send the reply, so focus stays on it. */}
      {outbox && (
        <p
          ref={waiting}
          tabIndex={-1}
          className="home-outbox"
          onFocus={() => {
            inLine.current = true;
          }}
          onBlur={(event) => {
            inLine.current = event.currentTarget.contains(event.relatedTarget);
          }}
        >
          {/* Why it failed is a paragraph of its own, as Mark done's is: the icon would sit on a row of its own above it. */}
          {outbox.phase !== "failed" && <Reply size={13} aria-hidden="true" />}
          {outbox.phase === "failed" ? (
            <span role="alert">{outbox.message}</span>
          ) : outbox.phase === "sent" ? (
            <span>You replied today</span>
          ) : (
            <>
              <span>{outbox.item ? `Sending in ${countdown(secondsLeft)}` : "Sending in about a minute"}</span>
              {/* Only with its words, to put back in the box: a reply sent from Email is taken back in Email's Outbox, which
                  keeps it as a draft. aria-disabled while it undoes, as Mark done is while it saves, so it keeps keyboard focus. */}
              {outbox.item && outbox.html && (
                <button type="button" className="crm-ink-link" aria-describedby={titleId} aria-disabled={undoing || undefined} onClick={() => {
                  if (!undoing) void withdraw();
                }}>
                  Undo
                </button>
              )}
            </>
          )}
        </p>
      )}
      {problem && <p className="home-fail" role="alert">{problem}</p>}
      {item.actions && actions.dialogs}
    </article>
  );
}

/**
 * One group of cards: its first few, then a toggle that shows the rest where they belong and reads
 * Show fewer once they are out. The toggle stays the same button either way, so keyboard focus stays on it.
 * An answered card (its reply waits in Outbox, or has gone) stays for its minute but isn't counted until it leaves, so
 * the next card shows at once: Follow-ups, one at a time, become a queue worked from Home.
 */
function Group({ group, cards, queued, open, onMarkDone, onChanged, onRestored, onReplySent, onOutboxChange }: {
  group: AttentionGroup; cards: AttentionItem[];
  /** Replies still in their Outbox minute, by Gmail thread. */
  queued: Map<string, EmailOutboxItem>;
  open(target: AttentionTarget): void;
  onMarkDone(item: AttentionItem, card: HTMLElement | null): Promise<boolean>;
  onChanged(item: AttentionItem, card: HTMLElement | null): void;
  onRestored(item: AttentionItem): void;
  onReplySent(item: AttentionItem, card: HTMLElement | null): void;
  onOutboxChange(): void;
}) {
  const [all, setAll] = useState(false);
  const shown = GROUP_SHOWN[group];
  // Answered as its card says, or, for a card not drawn, as Outbox lists its reply.
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const onAnswered = useCallback((key: string, isAnswered: boolean) => {
    setAnswered((current) => {
      if (current.has(key) === isAnswered) return current;
      const next = new Set(current);
      if (isAnswered) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  // The first `shown` cards that still need you, and the answered ones among them. A group with no cap (Infinity) shows
  // every card, and nothing hides when the group fits.
  const folded: AttentionItem[] = [];
  let unanswered = 0;
  for (const item of cards) {
    if (unanswered === shown) break;
    folded.push(item);
    if (!answered.has(item.key) && !(item.email && queued.has(item.email.threadId))) unanswered++;
  }
  const hidden = cards.length - folded.length;
  const [one, several] = MORE_OF[group];
  return (
    <>
      {(all ? cards : folded).map((item) => (
        <Card
          key={item.key}
          item={item}
          queued={item.email ? queued.get(item.email.threadId) : undefined}
          open={open}
          onMarkDone={onMarkDone}
          onChanged={onChanged}
          onRestored={onRestored}
          onReplySent={onReplySent}
          onOutboxChange={onOutboxChange}
          onAnswered={onAnswered}
        />
      ))}
      {hidden > 0 && (
        <div className="attention-more">
          <button type="button" className="home-more" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show ${hidden} more ${hidden === 1 ? one : several}`}
            <ChevronDown size={12} aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
}

/**
 * What needs you today, as cards under the "Needs your attention" heading, in groups: who is waiting
 * on you, holds, tasks, reminders, then follow-ups. Each group draws its first few cards and a "Show N more"
 * for the rest, so the heading's count is every card here or behind a toggle. Each card's button opens the
 * exact email, person, hold or task when there is one, else the CRM's list. A task's card can be marked done
 * (`onMarkDone` saves it and says whether it did), a CRM item's card has the CRM's own buttons (`onCardChanged` hears
 * once a press of one is saved, `onCardRestored` once its Undo is), and a card with an email can be replied to where
 * it is (`onReplySent` hears once the reply has gone). When a card goes any of these ways, focus goes to the card that takes its
 * place, else the one above, else `heading`; a card moved on to another group keeps it. Lists that couldn't load are
 * named under the cards, and "nothing needs you" is only said when every list loaded.
 */
export function AttentionList({ items, failed, onOpenHold, onOpenTask, onOpenCrm, onMarkDone, onCardChanged, onCardRestored, onReplySent, heading, onRetry }: {
  items: AttentionItem[]; failed: BriefingSource[];
  onOpenHold(id: string): void; onOpenTask(id: string): void; onOpenCrm(): void;
  /** Saves the card's task as done; true once it is saved. */
  onMarkDone(item: AttentionItem): Promise<boolean>;
  /** One of the CRM's buttons closed the card's item or moved it on, and the CRM has saved it. */
  onCardChanged(item: AttentionItem): void;
  /** That press's Undo put the item back. */
  onCardRestored(item: AttentionItem): void;
  /** A reply sent from the card has gone from Outbox: the CRM now has it. */
  onReplySent(item: AttentionItem): void;
  /** The list's heading, which takes focus when the last card has been marked done. */
  heading?: RefObject<HTMLElement | null>;
  onRetry(): void;
}) {
  const open = useOpenTarget({ onOpenHold, onOpenTask, onOpenCrm });
  const unloaded = unloadedLists(failed);
  // The model's order: each group sits where its first card does.
  const groups = [...new Set(items.map((item) => item.group))];
  const list = useRef<HTMLDivElement>(null);
  // A reply still in its Outbox minute shows on its card when Home opens again, so it isn't answered twice, and when a
  // card folded away shows again. Outbox is asked only while a card has an email, and again when a card has sent a
  // reply or taken one back.
  const [outboxChanged, setOutboxChanged] = useState(0);
  const queued = useQueuedReplies(items.some((item) => item.email), outboxChanged);
  const askOutbox = () => setOutboxChanged((n) => n + 1);
  // The card on its way out, marked done or replied to, its place among the cards drawn, and the card itself, so focus
  // can go to what takes that place once it goes, or to the card drawn afresh in another group.
  const leaving = useRef<{ key: string; place: number; card: HTMLElement | null } | null>(null);

  function leave(item: AttentionItem, card: HTMLElement | null) {
    leaving.current = { key: item.key, place: card ? drawnCards(list.current).indexOf(card) : -1, card };
  }

  // The place is taken before the save: it may finish after the card has already been taken off the page.
  function markDone(item: AttentionItem, card: HTMLElement | null): Promise<boolean> {
    leave(item, card);
    return onMarkDone(item);
  }

  // A card one of the CRM's buttons closed goes at once: Home hides it.
  function cardChanged(item: AttentionItem, card: HTMLElement | null) {
    leave(item, card);
    onCardChanged(item);
  }

  // A card whose reply has gone goes with Home's next draw, or moves on.
  function replySent(item: AttentionItem, card: HTMLElement | null) {
    leave(item, card);
    onReplySent(item);
  }

  // Marking a task done takes its card, and the button just pressed, off the page, and focus drops to the page with
  // them; so does a card whose reply has gone. It goes to the card now in that place, else the one above, else the
  // heading. A card the CRM moves on to another group is drawn afresh there, and focus goes to it. Whoever has moved
  // focus on while the save was out keeps what they moved to.
  useLayoutEffect(() => {
    const gone = leaving.current;
    if (!gone) return;
    const drawn = drawnCards(list.current);
    const listed = items.some((item) => item.key === gone.key);
    const again = listed ? drawn.find((card) => card.dataset.key === gone.key) : undefined;
    // Still listed, it has gone only when drawn afresh: not while it is the same card, nor while it is folded away.
    if (listed && (!again || again === gone.card)) return;
    leaving.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const next = again ?? drawn[gone.place] ?? drawn[gone.place - 1];
    // Its first action (Reply, else its own button), not the email's words or the conversation open above them.
    (next?.querySelector<HTMLElement>(".attention-bottom button") ?? heading?.current)?.focus();
  }, [items, heading]);

  return (
    <>
      {items.length > 0 ? (
        <div ref={list} className="attention-list">
          {groups.map((group) => (
            <Group
              key={group}
              group={group}
              cards={items.filter((item) => item.group === group)}
              queued={queued}
              open={open}
              onMarkDone={markDone}
              onChanged={cardChanged}
              onRestored={onCardRestored}
              onReplySent={replySent}
              onOutboxChange={askOutbox}
            />
          ))}
        </div>
      ) : !unloaded && (
        <div className="attention-list">
          <div className="home-empty">
            <CircleCheck size={20} aria-hidden="true" />
            <div>
              <strong>Nothing needs you right now.</strong>
              <p>New replies and due tasks will show up here.</p>
            </div>
          </div>
        </div>
      )}
      {unloaded && (
        <div className="attention-note">
          <span>{`Couldn't load ${unloaded}.`}</span>
          <button type="button" onClick={onRetry}>Try again</button>
        </div>
      )}
    </>
  );
}
