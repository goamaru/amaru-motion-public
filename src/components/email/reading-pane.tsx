"use client";

import {CrmAddress} from "@/components/crm/CrmProvider";
import { Fragment, useEffect, useRef, useState } from "react";
import type React from "react";
import { createPortal, flushSync } from "react-dom";
import {
  ArrowLeft,
  Building2,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  FileEdit,
  FileText,
  FolderInput,
  Forward,
  type LucideIcon,
  Mail,
  MailOpen,
  MoreVertical,
  MoveHorizontal,
  PenLine,
  Printer,
  RefreshCw,
  Reply,
  ReplyAll,
  Sparkle,
  SquareKanban,
  Star,
  Trash2,
} from "lucide-react";
import { getInitials, formatToLine } from "@/lib/email-inbox-helpers";
import { usePhoneWidth } from "@/lib/use-media-query";
import { useEmailToolbarOrder, type EmailActionSlot, type EmailMenuSlot } from "@/lib/use-email-toolbar-order";
import { ToolbarArrange, type ToolbarArrangeButton } from "@/components/email/toolbar-arrange";
import type { ReplyCardAiAction } from "@/lib/use-reply-card-ai";
import { ReplyCard } from "@/components/email/reply-card";
import { DraftStatus } from "@/components/email/draft-status";
import { MessageRecipientDetails } from "@/components/email/message-recipient-details";
import { EmailPhoneSheet } from "@/components/email/email-phone-sheets";
import { EmailPhonePager } from "@/components/email/email-phone-pager";
import type { TurnDirection } from "@/lib/swipe-gesture";

export interface ReadingPaneMessage {
  id: string;
  subject: string;
  senderName: string;
  senderEmail: string;
  toHeader: string;
  /** Signed-in address, so the To line can render it as "me". */
  myEmail: string;
  time: string;
  starred?: boolean;
  isDraft?: boolean;
  /** Drives the kebab's "Mark as read" / "Mark as unread" label. */
  isRead?: boolean;
  /** Rendered as a second, muted line under "to me · time" when present. */
  ccLine?: string;
}

export interface ReadingPaneProps {
  /** Shared workspace action bar; standalone readers keep their own toolbar. */
  toolbarContainer?: HTMLElement | null;
  message: ReadingPaneMessage | null;
  /** A conversation was requested (e.g. from the CRM) and is still loading. */
  opening?: boolean;

  hubspotConfigured: boolean;

  onDelete: () => void;
  onToggleTasks: () => void;
  onToggleHubSpot: () => void;

  onPrev: () => void;
  onNext: () => void;
  canPrev: boolean;
  canNext: boolean;
  /** Spinner on the "Older" control while the next page is still loading in. */
  nextLoading?: boolean;

  onToggleStar: () => void;
  onMarkReadUnread: () => void;
  /** Gates archive/delete/star/mark-read/move — mirrors the original's
   * `!expandedActionTarget || expandedActionBusy`. */
  metaActionsDisabled: boolean;

  /** Opens the system file chooser for this pinned reply without replacing the
   * card with the full composer. */
  onAttachFiles: () => void;
  onEditRecipients: () => void;
  onReplyAll: () => void;
  canReplyAll: boolean;
  onForward: () => void;
  writingTools?: React.ReactNode;
  writingBusy?: boolean;
  /** The AI action writing into this card right now, if any. */
  aiAction?: ReplyCardAiAction | null;
  /** Holds the AI created with the reply now in the card. */
  replyHold?: { count: number; meetingTypeName: string; durationMinutes: number } | null;
  onUndoHolds?: () => void;
  undoingHolds?: boolean;
  /** Why the AI could not do everything asked (such as no holds), or its error. */
  replyAiNotice?: { tone: "warn" | "error"; message: string } | null;

  /* ─── Pinned reply card ─────────────────────────────────
   * The source's persistent "Reply to {FirstName}" card. Its Send drives the
   * same outbox path as the full composer (signature, threading, 60s scheduled
   * send all preserved) — see `handleQuickReplySend` in email-inbox.tsx. */
  replyFirstName: string;
  /** HTML, not plain text — the card composes with the same rich-text editor the
   * full composer uses, so `handleQuickReplySend` must treat it as HTML. */
  replyDraft: string;
  onReplyDraftChange: (value: string) => void;
  /** Files attached directly to this pinned reply. They stay in the same card
   * through send/save rather than escalating to the full composer. */
  replyAttachments: File[];
  onRemoveReplyAttachment: (file: File) => void;
  onReplySend: () => void;
  replySending: boolean;
  /** Gmail-style "Aa": the formatting controls live in the card but stay
   * collapsed until asked for, so reading stays calm. Previously the only route
   * to bold/italic/lists was the full composer, which nobody guesses. */
  formatOpen: boolean;
  onToggleFormat: () => void;
  /** Review meeting times and insert their offer into this reply. */
  onHolds: () => void;
  /** Saves the card's draft as a real Gmail draft — a genuine save from the
   * card, not a disguised escalation into the composer. */
  onSaveDraft: () => void;
  savingDraft?: boolean;
  /** Returns true only after the draft and its holds have been discarded. */
  onDiscard: () => Promise<boolean>;
  /** The card is writing into a saved Gmail draft, which Discard deletes even
   * once its text has been cleared. */
  replyHasSavedDraft?: boolean;
  /** Reopens the shown message for editing when it is an unsent draft. */
  onEditDraft?: () => void;
  /** True when the draft has no visible text. Computed by the parent because
   * "empty" is HTML-aware now — an untouched editor still returns `<p><br></p>`,
   * so a `.trim()` on the raw value would wrongly read as non-empty and enable
   * Send on a blank reply. */
  replyDraftEmpty: boolean;
  /** Outcome of the last quick-reply send. Never null-and-forgotten: a failed
   * send renders in the card. */
  replyResult: { ok: boolean; message: string } | null;
  onSnooze: () => void;
  onMove: () => void;
  onPrint: () => void;
  onViewOriginal: () => void;
  /** Saves the message as an .eml file, byte for byte as Gmail holds it. */
  onDownloadEml: () => void;
  /** Gates reply/forward/AI-draft/snooze/print/view-original/download — mirrors the
   * original's `!expandedMsg` (these all need the full loaded message, not
   * just the lighter row/thread-summary snapshot `metaActionsDisabled` uses). */
  contentActionsDisabled: boolean;

  moreOpen: boolean;
  onToggleMore: () => void;
  /** Closes the kebab without toggling — used by item clicks, outside click, Escape. */
  onCloseMore: () => void;

  /** True while a reply/reply-all/forward composer is mounted inline — the full
   * composer then takes the pinned slot *instead of* the quick reply card (the
   * two are mutually exclusive, matching the original's `isInlineMode` swap). */
  isComposing: boolean;
  composerSlot?: React.ReactNode;

  /** Ref to the `.read-body` scroll container itself. The parent uses this to
   * reset scroll-to-top on message navigate (`expandedBodyRef` /
   * `resetExpandedBodyScroll` in email-inbox.tsx). */
  bodyScrollRef?: React.Ref<HTMLDivElement>;

  /** A stacked thread names every sender on its own row, so the pane's single
   * sender header would just repeat the newest message. Hiding it moves the
   * star up into the toolbar, where it stays reachable. */
  hideSenderRow?: boolean;

  /** Carried-over blocks (built by the parent, not reimplemented here) that
   * plug into the `.read-body` scroll region, in this order. */
  threadHistorySlot?: React.ReactNode;
  inviteSlot?: React.ReactNode;
  bodySlot: React.ReactNode;
  attachmentsSlot?: React.ReactNode;

  tasksPopover: React.ReactNode;
  hubspotPopover: React.ReactNode;

  /** Add to pipeline, drawn for where it goes: beside the sender, or in the
   * toolbar when a stacked thread hides the sender row (as the star does) and
   * on a phone, where the sender row has no room to spare. */
  pipeline?: (place: "row" | "toolbar") => React.ReactNode;

  /** Add to calendar, drawn for the desktop toolbar or the phone's top bar.
   * Left out for a draft, and for an invitation Google has already put on the
   * calendar. */
  calendar?: (place: "toolbar" | "phone") => React.ReactNode;

  /** The phone reader: its own top bar, More as a sheet, and a sticky bar of
   * reply actions in place of the pinned reply card. */
  phone?: ReadingPanePhone | null;
}

export interface ReadingPanePhone {
  onBack: () => void;
  /** The primary writing action: a draft from this conversation, reviewed
   * in the editor before anything is sent. */
  onDraftWithAi: () => void;
  /** Opens the editor with no AI at all. */
  onReplyManually: (mode: "reply" | "reply-all") => void;
  /** Opens KITT with this email attached. */
  onKitt: () => void;
  /** Others are on the thread, so the bar's manual reply goes to everyone. */
  replyAllByDefault: boolean;
  /** Where the conversation is and its labels, under the subject. */
  labels: string[];
  /** The email text size control ("Aa"), which the phone has nowhere else. */
  textSize?: React.ReactNode;
  /** A sideways swipe on the email opens its neighbour in the list, as in
   * Gmail: true once it is opening, false if it won't. */
  onTurn: (towards: TurnDirection) => Promise<boolean>;
  /** Start loading the email a swipe is heading for. */
  onWarmTurn?: (towards: TurnDirection) => void;
}

/** One kebab row: click-to-activate + Enter/Space-to-activate, mirroring
 * FolderMenu's `MenuItem`/`activateOnKey` convention. `disabled` mirrors the
 * original's per-button `disabled` props (a plain `<div role="menuitem">`
 * has no native disabled state, so this fakes both the visual and the
 * behavioral half — the underlying handlers already no-op safely on their
 * own, but a kebab row that looks clickable and silently does nothing is a
 * worse experience than one that's visibly inert). */
function KebabItem({
  onSelect,
  disabled,
  children,
}: {
  onSelect: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      role="menuitem"
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      className="kebab-item"
      style={disabled ? { opacity: 0.4, cursor: "default", pointerEvents: "none" } : undefined}
      onClick={disabled ? undefined : onSelect}
      onKeyDown={(event) => {
        if (disabled) return;
        if (event.key === "Enter") {
          // Used up here, so its keypress can't click what the item hands the
          // keyboard to (HubSpot hands it to More).
          event.preventDefault();
          onSelect();
        } else if (event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
    >
      {children}
    </div>
  );
}

/** A toolbar button: on the toolbar, as a chip while it's being arranged, and
 *  as an item in the More menu when it works from there. */
type ToolbarAction = ToolbarArrangeButton & {
  control: React.ReactNode;
  item?: { face: React.ReactNode; onSelect: () => void; disabled?: boolean };
};

/* The menu's lines fall between its first groups. Toolbar buttons moved into
   it make a group of their own. */
const MENU_GROUPS: Partial<Record<EmailActionSlot, number>> = {
  replyAll: 1, forward: 1, read: 1, snooze: 2, original: 3, download: 3, print: 3,
};

/** One of the More menu's own items. Out on the toolbar it's an icon with the
 *  same name, action and wait. */
function menuAction(slot: EmailMenuSlot, label: string, Icon: LucideIcon, onSelect: () => void, disabled: boolean): ToolbarAction {
  return {
    slot,
    label,
    face: <Icon size={16} />,
    control: (
      <button type="button" className="rt-ico" title={label} aria-label={label} onClick={onSelect} disabled={disabled}>
        <Icon size={16} />
      </button>
    ),
    item: { face: <><Icon size={15} /> {label}</>, onSelect, disabled },
  };
}

export function ReadingPane(props: ReadingPaneProps) {
  const m = props.message;
  const [replyView, setReplyView] = useState<{ messageId: string; open: boolean } | null>(null);
  const hasDraft =
    !props.replyDraftEmpty ||
    props.replyAttachments.length > 0 ||
    Boolean(props.replyHold) ||
    Boolean(props.replyHasSavedDraft);
  const replyOpen = replyView && replyView.messageId === m?.id ? replyView.open : hasDraft;
  /* Focus follows the reader opening the card, not a saved draft arriving in
     it mid-read — keys meant for the page would type into the reply. */
  const openedByReader = Boolean(replyView && replyView.messageId === m?.id && replyView.open);
  // While the AI writes into the card, the card is its output: typing, sending,
  // or saving mid-stream would race the text arriving.
  const aiBusy = props.aiAction != null || Boolean(props.writingBusy);
  // And the AI must not start writing into a reply that is leaving the card,
  // or whose holds are mid-release.
  const aiBlocked =
    props.contentActionsDisabled ||
    aiBusy ||
    props.replySending ||
    Boolean(props.savingDraft) ||
    Boolean(props.undoingHolds);
  const kebabRef = useRef<HTMLDivElement>(null);
  const pipelineInToolbar = usePhoneWidth() || Boolean(props.hideSenderRow);
  // The toolbar stays locked in the saved order; More → Arrange buttons
  // unlocks it until Lock order.
  const [arranging, setArranging] = useState(false);
  const toolbarOrder = useEmailToolbarOrder();
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  // Destructured to a plain local (matching the `viewportRef` convention in
  // ui/scroll-area.tsx) rather than read as `props.bodyScrollRef` inline —
  // the react-hooks/refs rule flags member-expression reads of ref-shaped
  // props at the JSX `ref=` site.
  const { bodyScrollRef } = props;

  // Focus management + Escape-to-close for the kebab, consistent with
  // FolderMenu/TasksPopover: move focus to the first item on open, close on
  // Escape from anywhere inside it.
  useEffect(() => {
    if (!props.moreOpen) return;
    const container = kebabRef.current;
    if (!container) return;
    // The menu gets the room left under it by whatever cuts it off (the
    // inbox's card), so Arrange buttons can always be reached.
    let clip = container.parentElement;
    while (clip && getComputedStyle(clip).overflowY === "visible") clip = clip.parentElement;
    const bottom = clip ? clip.getBoundingClientRect().bottom : window.innerHeight;
    container.style.maxHeight = `${bottom - container.getBoundingClientRect().top - 8}px`;
    const firstItem = container.querySelector<HTMLElement>(
      '[role="menuitem"]:not([aria-disabled="true"]):not([disabled])'
    );
    (firstItem ?? container).focus();
  }, [props.moreOpen]);

  if (props.phone) {
    return <PhoneReader {...props} phone={props.phone} hasDraft={hasDraft} aiBusy={aiBusy} aiBlocked={aiBlocked} />;
  }

  if (!m) {
    return (
      <div className="mail-read">
        <div className="read-empty" aria-live="polite">
          {props.opening ? (
            <div>
              <div className="ico">
                <RefreshCw size={20} className="animate-spin" />
              </div>
              <h2>Opening conversation…</h2>
              <p>Loading it from Gmail.</p>
            </div>
          ) : (
            <div>
              <div className="ico">
                <FileText size={20} />
              </div>
              <h2>Your conversations, in focus</h2>
              <p>Choose a message to read, reply, or find a time to meet.</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  function closeMoreAnd(action: () => void) {
    return () => {
      action();
      props.onCloseMore();
    };
  }

  /* Every toolbar button and More-menu item this layout has, each drawn in
     its saved place and order. Each one also says how it looks as a chip
     while the toolbar is being arranged. */
  const toolbarButtons: Partial<Record<EmailActionSlot, ToolbarAction>> = {
    move: {
      slot: "move",
      label: "Move to folder",
      face: <><FolderInput size={16} /><span>Move to folder</span></>,
      control: (
        <button
          type="button"
          className="rt-ico rt-labeled"
          title="Move to folder"
          aria-label="Move to folder"
          onClick={props.onMove}
          disabled={props.metaActionsDisabled}
        >
          <FolderInput size={16} /><span>Move to folder</span>
        </button>
      ),
      item: { face: <><FolderInput size={15} /> Move to folder</>, onSelect: props.onMove, disabled: props.metaActionsDisabled },
    },
    trash: {
      slot: "trash",
      label: "Delete",
      face: <Trash2 size={16} />,
      control: (
        <button
          type="button"
          className="rt-ico"
          title="Delete"
          aria-label="Delete"
          onClick={props.onDelete}
          disabled={props.metaActionsDisabled}
        >
          <Trash2 size={16} />
        </button>
      ),
      item: { face: <><Trash2 size={15} /> Delete</>, onSelect: props.onDelete, disabled: props.metaActionsDisabled },
    },
    ...(props.hideSenderRow && {
      star: {
        slot: "star" as const,
        label: m.starred ? "Unstar" : "Star",
        face: <Star size={16} fill={m.starred ? "currentColor" : "none"} />,
        control: (
          <button
            type="button"
            className={`rt-ico${m.starred ? " starred" : ""}`}
            title={m.starred ? "Unstar" : "Star"}
            aria-label={m.starred ? "Unstar" : "Star"}
            onClick={props.onToggleStar}
            disabled={props.metaActionsDisabled}
          >
            <Star size={16} fill={m.starred ? "currentColor" : "none"} />
          </button>
        ),
        item: {
          face: <><Star size={15} fill={m.starred ? "currentColor" : "none"} /> {m.starred ? "Unstar" : "Star"}</>,
          onSelect: props.onToggleStar,
          disabled: props.metaActionsDisabled,
        },
      },
    }),
    ...(pipelineInToolbar && props.pipeline && {
      pipeline: {
        slot: "pipeline" as const,
        label: "Pipeline",
        face: <><SquareKanban size={16} /><span>Pipeline</span></>,
        control: props.pipeline("toolbar"),
      },
    }),
    ...(props.calendar && {
      calendar: {
        slot: "calendar" as const,
        label: "Add to calendar",
        face: <><CalendarPlus size={16} /><span>Add to calendar</span></>,
        control: props.calendar("toolbar"),
      },
    }),
    tasks: {
      slot: "tasks",
      label: "Tasks",
      face: <CheckCircle2 size={16} />,
      color: "var(--wb-accent)",
      control: (
        <button
          type="button"
          className="rt-ico"
          title="Tasks"
          aria-label="Tasks"
          aria-haspopup="dialog"
          onClick={props.onToggleTasks}
          style={{ color: "var(--wb-accent)" }}
        >
          <CheckCircle2 size={16} />
        </button>
      ),
      // Its popover opens from the toolbar, wherever the button is.
      item: { face: <><CheckCircle2 size={15} style={{ color: "var(--wb-accent)" }} /> Tasks</>, onSelect: props.onToggleTasks },
    },
    ...(props.hubspotConfigured && {
      hubspot: {
        slot: "hubspot" as const,
        label: "HubSpot",
        face: <Building2 size={16} />,
        color: "var(--orange)",
        control: (
          <button
            type="button"
            className="rt-ico"
            title="HubSpot"
            aria-label="HubSpot"
            aria-haspopup="dialog"
            onClick={props.onToggleHubSpot}
            style={{ color: "var(--orange)" }}
          >
            <Building2 size={16} />
          </button>
        ),
        item: { face: <><Building2 size={15} style={{ color: "var(--orange)" }} /> HubSpot</>, onSelect: props.onToggleHubSpot },
      },
    }),
    nav: {
      slot: "nav",
      label: "Newer and older",
      face: <><ChevronLeft size={16} /><ChevronRight size={16} /></>,
      control: (
        <div className="rt-grp rt-nav">
          <button
            type="button"
            className="rt-ico"
            title="Newer"
            aria-label="Newer message"
            onClick={props.onPrev}
            disabled={!props.canPrev}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            className="rt-ico"
            title="Older"
            aria-label="Older message"
            onClick={props.onNext}
            disabled={!props.canNext}
          >
            {props.nextLoading ? <RefreshCw size={16} className="animate-spin" /> : <ChevronRight size={16} />}
          </button>
        </div>
      ),
    },
    // These open the full composer in the card's place; mid-write they would
    // carry off a half-finished reply.
    ...(props.canReplyAll && {
      replyAll: menuAction("replyAll", "Reply all", ReplyAll, props.onReplyAll, props.contentActionsDisabled || aiBusy),
    }),
    forward: menuAction("forward", "Forward", Forward, props.onForward, aiBlocked),
    read: menuAction("read", m.isRead ? "Mark as unread" : "Mark as read", m.isRead ? Mail : MailOpen, props.onMarkReadUnread, props.metaActionsDisabled),
    snooze: menuAction("snooze", "Snooze", Clock, props.onSnooze, props.contentActionsDisabled),
    original: menuAction("original", "View original", FileText, props.onViewOriginal, props.contentActionsDisabled),
    download: menuAction("download", "Download .eml", Download, props.onDownloadEml, props.contentActionsDisabled),
    print: menuAction("print", "Print", Printer, props.onPrint, props.contentActionsDisabled),
  };
  const menuButtons = toolbarOrder.menu.flatMap((slot) => {
    const button = toolbarButtons[slot];
    return button?.item ? [{ ...button, item: button.item }] : [];
  });

  // The menu's items in their saved order, then Arrange buttons, so
  // arranging can always be reached.
  const moreMenu = props.moreOpen && (
    <>
      <div style={{ position: "fixed", inset: 0, zIndex: 59 }} onClick={props.onCloseMore} aria-hidden />
      <div
        className="kebab-menu"
        role="menu"
        ref={kebabRef}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onCloseMore();
        }}
      >
        {menuButtons.map((button, index) => (
          <Fragment key={button.slot}>
            {index > 0 && MENU_GROUPS[button.slot] !== MENU_GROUPS[menuButtons[index - 1].slot] && <div className="kebab-sep" />}
            <KebabItem
              onSelect={() => {
                button.item.onSelect();
                props.onCloseMore();
                // HubSpot's popover doesn't take the keyboard, and the menu
                // goes as it opens: the keyboard stays on More.
                if (button.slot === "hubspot") moreButtonRef.current?.focus();
              }}
              disabled={button.item.disabled}
            >
              {button.item.face}
            </KebabItem>
          </Fragment>
        ))}
        {menuButtons.length > 0 && <div className="kebab-sep" />}
        <KebabItem onSelect={closeMoreAnd(() => setArranging(true))}>
          <MoveHorizontal size={15} /> Arrange buttons
        </KebabItem>
      </div>
    </>
  );

  // More and its menu always stay on the toolbar. The menu opens under its
  // button, wherever the button has been moved.
  toolbarButtons.more = {
    slot: "more",
    label: "More actions",
    face: <MoreVertical size={16} />,
    control: (
      <span className="rt-more">
        <button
          ref={moreButtonRef}
          type="button"
          className="rt-ico"
          title="More"
          aria-label="More actions"
          aria-haspopup="menu"
          aria-expanded={props.moreOpen}
          onClick={props.onToggleMore}
        >
          <MoreVertical size={16} />
        </button>
        {moreMenu}
      </span>
    ),
  };
  const shownButtons = toolbarOrder.order.flatMap((slot) => toolbarButtons[slot] ?? []);

  const toolbar = (
      <div className="read-toolbar" style={{ position: "relative" }}>
        {arranging ? (
          <ToolbarArrange
            buttons={shownButtons}
            menuButtons={menuButtons.map(({ slot, label, item }) => ({ slot, label, face: item.face }))}
            onMoveSlot={toolbarOrder.moveSlot}
            onReset={toolbarOrder.resetOrder}
            onLock={() => {
              // Hand the keyboard back to More, where arranging began.
              flushSync(() => setArranging(false));
              moreButtonRef.current?.focus();
            }}
          />
        ) : (
          <div className="rt-grp">
            {shownButtons.map((button) => <Fragment key={button.slot}>{button.control}</Fragment>)}
          </div>
        )}

        {props.tasksPopover}
        {props.hubspotPopover}
      </div>
  );

  return (
    <div className="mail-read">
      {props.toolbarContainer ? createPortal(toolbar, props.toolbarContainer) : toolbar}

      <div className="read-body" ref={bodyScrollRef}>
      <div className="read-subject2">
        <span className="sj">{m.subject}</span>
      </div>

      {!props.hideSenderRow && (
        <div className="read-from-row">
          <div className="rf-left">
            <span className="read-av" aria-hidden>
              {getInitials(m.senderName || m.senderEmail)}
            </span>
            <div className="rf-meta">
              {m.isDraft && (
                <span className="email-draft-line">
                  <DraftStatus />
                  {props.onEditDraft && (
                    <button type="button" className="act-btn email-draft-edit" onClick={props.onEditDraft}>
                      <FileEdit aria-hidden />
                      Edit draft
                    </button>
                  )}
                </span>
              )}
              <div className="nm">
                <CrmAddress email={m.senderEmail} name={m.senderName}/> <span className="addr"><CrmAddress email={m.senderEmail}/></span>
              </div>
              <MessageRecipientDetails
                summary={formatToLine(m.toHeader, m.myEmail)}
                senderName={m.senderName}
                senderEmail={m.senderEmail}
                toHeader={m.toHeader}
                ccHeader={m.ccLine}
                time={m.time}
              />
            </div>
          </div>
          <div className="rf-right">
            {!pipelineInToolbar && props.pipeline?.("row")}
            <button
              type="button"
              className={`rt-ico${m.starred ? " starred" : ""}`}
              title={m.starred ? "Unstar" : "Star"}
              aria-label={m.starred ? "Unstar" : "Star"}
              onClick={props.onToggleStar}
              disabled={props.metaActionsDisabled}
            >
              <Star size={16} fill={m.starred ? "currentColor" : "none"} />
            </button>
          </div>
        </div>
      )}

        {props.threadHistorySlot}
        {props.inviteSlot}
        {props.bodySlot}
        {props.attachmentsSlot}
      </div>

      {props.isComposing ? (
        props.composerSlot
      ) : <>
      {!replyOpen && (
        <div className="email-reply-start">
          <button type="button" disabled={props.contentActionsDisabled} onClick={() => setReplyView({ messageId: m.id, open: true })}>
            <Reply size={16} />{hasDraft ? "Resume reply" : "Reply"}
          </button>
          {props.canReplyAll && <button type="button" onClick={props.onReplyAll} disabled={aiBlocked}><ReplyAll size={16} />Reply all</button>}
          <button type="button" onClick={props.onForward} disabled={aiBlocked}><Forward size={15} />Forward</button>
          {props.replyResult && <span role="status">{props.replyResult.message}</span>}
          {props.replyAiNotice && <span role="status">{props.replyAiNotice.message}</span>}
          {props.replyHold && <span role="status">{props.replyHold.count} calendar holds · Resume reply to review</span>}
        </div>
      )}
        <ReplyCard
          hidden={!replyOpen}
          autoFocus={openedByReader}
          focusKey={m.id}
          replyFirstName={props.replyFirstName}
          onEditRecipients={props.onEditRecipients}
          onMinimize={() => setReplyView({ messageId: m.id, open: false })}
          canReplyAll={props.canReplyAll}
          onReplyAll={props.onReplyAll}
          onForward={props.onForward}
          replyDraft={props.replyDraft}
          onReplyDraftChange={props.onReplyDraftChange}
          replyDraftEmpty={props.replyDraftEmpty}
          replyAttachments={props.replyAttachments}
          onRemoveReplyAttachment={props.onRemoveReplyAttachment}
          onAttachFiles={props.onAttachFiles}
          writingTools={props.writingTools}
          writingBusy={props.writingBusy}
          aiAction={props.aiAction}
          replyHold={props.replyHold}
          onUndoHolds={props.onUndoHolds}
          undoingHolds={props.undoingHolds}
          replyAiNotice={props.replyAiNotice}
          formatOpen={props.formatOpen}
          onToggleFormat={props.onToggleFormat}
          onHolds={props.onHolds}
          onSaveDraft={props.onSaveDraft}
          savingDraft={props.savingDraft}
          onDiscard={props.onDiscard}
          onDiscarded={() => setReplyView({ messageId: m.id, open: false })}
          onReplySend={props.onReplySend}
          replySending={props.replySending}
          replyResult={props.replyResult}
          contentActionsDisabled={props.contentActionsDisabled}
        />
      </>}
    </div>
  );
}

/** The phone reader keeps Move and reply actions in the fixed bottom bar.
 * Draft reply with AI writes; KITT answers. More holds secondary actions. */
function PhoneReader(props: ReadingPaneProps & {
  phone: ReadingPanePhone;
  hasDraft: boolean;
  aiBusy: boolean;
  aiBlocked: boolean;
}) {
  const { phone, bodyScrollRef } = props;
  const m = props.message;
  const closeMoreAnd = (action: () => void) => () => {
    props.onCloseMore();
    action();
  };
  const otherReply = phone.replyAllByDefault ? "reply" : "reply-all";
  // The list behind is out of reach once a conversation opens, so the reader
  // starts at its subject: a screen reader announces what was opened.
  const subjectRef = useRef<HTMLHeadingElement>(null);
  const messageId = m?.id;
  useEffect(() => {
    if (messageId) subjectRef.current?.focus({ preventScroll: true });
  }, [messageId]);

  const bar = (
    <header className="email-phone-bar" aria-label="Conversation actions">
      <button type="button" className="email-phone-icon" aria-label="Back to inbox" onClick={phone.onBack}>
        <ArrowLeft aria-hidden />
      </button>
      <span className="email-phone-grow" />
      {m && props.calendar?.("phone")}
      {m && props.pipeline?.("toolbar")}
      {m && (
        <>
          <button type="button" className="email-phone-icon" aria-label="Move to trash" onClick={props.onDelete} disabled={props.metaActionsDisabled}>
            <Trash2 aria-hidden />
          </button>
          <button type="button" className="email-phone-icon" aria-label="More conversation actions" aria-haspopup="dialog" aria-expanded={props.moreOpen} onClick={props.onToggleMore}>
            <MoreVertical aria-hidden />
          </button>
        </>
      )}
      {props.tasksPopover}
      {props.hubspotPopover}
    </header>
  );

  if (!m) {
    return (
      <div className="mail-read email-phone-reader">
        {bar}
        <div className="read-empty" aria-live="polite">
          <div>
            <div className="ico">
              {props.opening ? <RefreshCw size={20} className="animate-spin" /> : <FileText size={20} />}
            </div>
            <h2>{props.opening ? "Opening conversation…" : "This conversation is no longer here"}</h2>
            <p>{props.opening ? "Loading it from Gmail." : "Go back to the inbox to pick another."}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mail-read email-phone-reader">
      {bar}

      <EmailPhonePager messageId={m.id} canOlder={props.canNext} canNewer={props.canPrev} onTurn={phone.onTurn} onWarm={phone.onWarmTurn}>
        <div className="read-body" ref={bodyScrollRef}>
          <h1 className="email-phone-read-subject" ref={subjectRef} tabIndex={-1}>{m.subject}</h1>
          {phone.labels.length > 0 && (
            <div className="email-phone-chips is-reader">
              {phone.labels.map((label) => <span key={label} className="email-phone-chip">{label}</span>)}
            </div>
          )}

          {!props.hideSenderRow && (
            <div className="read-from-row">
              <div className="rf-left">
                <span className="read-av" aria-hidden>
                  {getInitials(m.senderName || m.senderEmail)}
                </span>
                <div className="rf-meta">
                  {m.isDraft && (
                    <span className="email-draft-line">
                      <DraftStatus />
                      {props.onEditDraft && (
                        <button type="button" className="act-btn email-draft-edit" onClick={props.onEditDraft}>
                          <FileEdit aria-hidden />
                          Edit draft
                        </button>
                      )}
                    </span>
                  )}
                  <div className="nm">
                    <CrmAddress email={m.senderEmail} name={m.senderName}/>
                  </div>
                  <MessageRecipientDetails
                    summary={formatToLine(m.toHeader, m.myEmail)}
                    senderName={m.senderName}
                    senderEmail={m.senderEmail}
                    toHeader={m.toHeader}
                    ccHeader={m.ccLine}
                    time={m.time}
                  />
                </div>
              </div>
              <div className="rf-right">
                <button
                  type="button"
                  className={`email-phone-icon${m.starred ? " is-starred" : ""}`}
                  aria-label={m.starred ? "Unstar conversation" : "Star conversation"}
                  aria-pressed={Boolean(m.starred)}
                  onClick={props.onToggleStar}
                  disabled={props.metaActionsDisabled}
                >
                  <Star aria-hidden fill={m.starred ? "currentColor" : "none"} />
                </button>
              </div>
            </div>
          )}

          {props.threadHistorySlot}
          {props.inviteSlot}
          {props.bodySlot}
          {props.attachmentsSlot}
        </div>
      </EmailPhonePager>

      <footer className="email-phone-replybar" aria-label="Email actions">
        {props.replyResult && <p role="status" className={`email-phone-replybar-note${props.replyResult.ok ? "" : " is-error"}`}>{props.replyResult.message}</p>}
        {props.replyAiNotice && <p role="status" className={`email-phone-replybar-note${props.replyAiNotice.tone === "error" ? " is-error" : ""}`}>{props.replyAiNotice.message}</p>}
        {props.replyHold && <p role="status" className="email-phone-replybar-note">{props.replyHold.count} calendar holds are waiting in your reply.</p>}
        <div className="email-phone-replyrow">
          {m.isDraft && props.onEditDraft ? (
            <button type="button" className="email-phone-primary" onClick={props.onEditDraft}>
              <FileEdit aria-hidden />
              Edit draft
            </button>
          ) : (
            <button type="button" className="email-phone-primary" onClick={phone.onDraftWithAi} disabled={props.aiBlocked}>
              <PenLine aria-hidden />
              Draft reply with AI
            </button>
          )}
          <button type="button" className="email-phone-move-button" aria-label="Move to folder" onClick={props.onMove} disabled={props.metaActionsDisabled}>
            <FolderInput aria-hidden /><span>Move</span>
          </button>
        </div>
        {!(m.isDraft && props.onEditDraft) && (
          <div className="email-phone-replyrow">
            <button type="button" className="email-phone-secondary" onClick={() => phone.onReplyManually(phone.replyAllByDefault ? "reply-all" : "reply")}
              disabled={props.contentActionsDisabled || props.aiBusy}>
              {phone.replyAllByDefault ? <ReplyAll aria-hidden /> : <Reply aria-hidden />}
              {props.hasDraft ? "Resume reply" : phone.replyAllByDefault ? "Reply all manually" : "Reply manually"}
            </button>
            <button type="button" className="email-phone-square" aria-label="Forward" onClick={props.onForward} disabled={props.aiBlocked}>
              <Forward aria-hidden />
            </button>
            <button type="button" className="email-phone-kitt" aria-label="Ask KITT about this email" onClick={phone.onKitt} disabled={props.contentActionsDisabled}>
              <Sparkle aria-hidden />
              KITT
            </button>
          </div>
        )}
      </footer>

      <EmailPhoneSheet open={props.moreOpen} onClose={props.onCloseMore} title="Conversation actions">
        <div className="email-phone-reader-navigation" aria-label="Navigate conversations">
          <button type="button" className="email-phone-secondary" aria-label="Newer message" onClick={closeMoreAnd(props.onPrev)} disabled={!props.canPrev}>
            <ChevronUp aria-hidden />Newer
          </button>
          <button type="button" className="email-phone-secondary" aria-label="Older message" onClick={closeMoreAnd(props.onNext)} disabled={!props.canNext}>
            {props.nextLoading ? <RefreshCw aria-hidden className="animate-spin" /> : <ChevronDown aria-hidden />}Older
          </button>
        </div>
        <div className="email-phone-sheet-list">
          {props.canReplyAll && (
            <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(() => phone.onReplyManually(otherReply))} disabled={props.contentActionsDisabled || props.aiBusy}>
              {otherReply === "reply-all" ? <ReplyAll aria-hidden /> : <Reply aria-hidden />}
              <span>{otherReply === "reply-all" ? "Reply all" : "Reply to sender only"}</span>
            </button>
          )}
          <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onMove)} disabled={props.metaActionsDisabled}>
            <FolderInput aria-hidden /><span>Move to folder</span>
          </button>
          <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onDelete)} disabled={props.metaActionsDisabled}>
            <Trash2 aria-hidden /><span>Move to trash</span>
          </button>
          <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onMarkReadUnread)} disabled={props.metaActionsDisabled}>
            {m.isRead ? <Mail aria-hidden /> : <MailOpen aria-hidden />}
            <span>{m.isRead ? "Mark as unread" : "Mark as read"}</span>
          </button>
          <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onToggleStar)} disabled={props.metaActionsDisabled}>
            <Star aria-hidden /><span>{m.starred ? "Unstar" : "Star"}</span>
          </button>
          <button type="button" className="email-phone-sheet-action" aria-label="Remind me about this conversation" onClick={closeMoreAnd(props.onSnooze)} disabled={props.contentActionsDisabled}>
            <Clock aria-hidden /><span>Remind me</span>
          </button>
          {phone.textSize && <div className="email-phone-reader-text-size"><span>Email text size</span>{phone.textSize}</div>}
          <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onToggleTasks)}>
            <CheckCircle2 aria-hidden /><span>Tasks for this email</span>
          </button>
          {props.hubspotConfigured && (
            <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onToggleHubSpot)}>
              <Building2 aria-hidden /><span>HubSpot</span>
            </button>
          )}
          <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onViewOriginal)} disabled={props.contentActionsDisabled}>
            <FileText aria-hidden /><span>View original</span>
          </button>
          <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onDownloadEml)} disabled={props.contentActionsDisabled}>
            <Download aria-hidden /><span>Download .eml</span>
          </button>
          <button type="button" className="email-phone-sheet-action" onClick={closeMoreAnd(props.onPrint)} disabled={props.contentActionsDisabled}>
            <Printer aria-hidden /><span>Print</span>
          </button>
        </div>
      </EmailPhoneSheet>
    </div>
  );
}
