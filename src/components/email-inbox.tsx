"use client";

import { createGmailRequestGate, GmailRequestTimeoutError } from "@/lib/gmail-request-gate";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useEmailTextSize } from "@/lib/use-email-text-size";
import { EmailTextSize } from "@/components/email/email-text-size";
import { EmailWorkspaceHeader } from "@/components/email/email-workspace-header";
import { EmailBody } from "@/components/email/email-body";
import { EmailRichTextEditor } from "@/components/email-rich-text-editor";
import { RecipientInput } from "@/components/recipient-input";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Download,
  FileEdit,
  Inbox,
  Mail,
  Paperclip,
  PenLine,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Type,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  buildReplyAllRecipients,
  buildReplyRecipients,
  formatToLine,
  cleanSnippet,
  labelDotColor,
} from "@/lib/email-inbox-helpers";
import {
  findThreadReplyDraft,
  resolveActiveThreadMessageId,
  resolveThreadActionMessage,
  toThreadHistoryMessages,
} from "@/lib/email-thread-view";
import {
  ThreadStack,
  type ThreadStackMessage,
} from "@/components/email/thread-stack";
import { useOpenThreadSync } from "@/lib/use-open-thread-sync";
import { resolveEmailListScope } from "@/lib/email-search-scope";
import { completeRecipients, incompleteRecipients } from "@/lib/email-addresses";
import { warmContactSearch } from "@/lib/contact-search-warmup";
import {
  ensureHtmlEmailBody,
  htmlToPlainText,
  parseMailtoLink,
  plainTextToHtml,
} from "@/lib/email-format";
import { buildForwardQuote } from "@/lib/email-forward";
import { buildEmailTaskDescription } from "@/lib/email-task";
import { sanitizeDraftWritingForEditor, sanitizeEmailHtmlForDisplay } from "@/lib/email-html";
import { MAX_BULK_EMAIL_TARGETS } from "@/lib/email-bulk-actions";
import { DEFAULT_SIGNATURE, loadSignature, saveSignature } from "@/lib/email-signature";
import { cn } from "@/lib/utils";
import { FolderMenu } from "@/components/email/folder-menu";
import { EmailMailboxControls, type EmailMailboxControlsProps } from "@/components/email/email-mailbox-controls";
import { createEmailListSuppression } from "@/lib/email-list-suppression";
import { createEmailListMemory, refreshRowsInPlace, wouldMoveRows } from "@/lib/email-list-memory";
import { fillKeptRows, heldRowsFor, knownThreadsParam, rememberServerRows } from "@/lib/email-held-rows";
import { createEmailListEdits } from "@/lib/email-list-edits";
import { EmailOutboxStatus } from "@/components/email/email-outbox-status";
import { OutboxCountdown } from "@/components/email/outbox-countdown";
import {
  departedOutboxItems,
  matchSentReplies,
  nextOutboxCheckDelay,
  outboxStatusText,
  type LandingReply,
} from "@/lib/email-pending-replies";
import type { DraftResponseHold } from "@/lib/ai-draft-http";
import { EmailCategoryTabs } from "@/components/email/email-category-tabs";
import { EmailListPane, alsoSearchedMailWith } from "@/components/email/email-list-pane";
import { EmailHoldDialog, type CreatedEmailHold } from "@/components/email/email-hold-dialog";
import { ReadingPane, type ReadingPaneMessage, type ReadingPanePhone } from "@/components/email/reading-pane";
import {
  AddToPipeline,
  pipelineGroup,
  pipelineParticipants,
} from "@/components/email/add-to-pipeline";
import { AddToCalendar } from "@/components/email/add-to-calendar";
import { TasksPopover } from "@/components/email/tasks-popover";
import {
  HubSpotPopover,
  type HubSpotEmailParticipant,
} from "@/components/email/hubspot-popover";
import { EditTaskDialog } from "@/components/edit-task-dialog";
import { TemplatePicker, type AppliedTemplate } from "@/components/template-picker";
import type { EmailOutboxItem as ScheduledEmail, Task } from "@/lib/types";
import type { GmailMessageAttachment } from "@/lib/gmail-message-parts";
import {
  formatAttachmentSize,
  MessageAttachmentList,
} from "@/components/email/message-attachment-list";
import type { HubSpotContactProfile } from "@/lib/hubspot";
import { EmailWritingTools } from "@/components/email/email-writing-tools";
import { insertEmailHoldOffer, removeEmailHoldOffer, replaceEmailWriting, splitEmailDraft } from "@/lib/email-draft-sections";
import { fetchEditableDraft, replyCardDraftSplit, type EditableGmailDraft } from "@/lib/email-draft-resume";
import {
  describeThreadLogResult,
  isDraftMessage,
  resolveCounterparty,
  resolveThreadParticipants,
  statusForThread,
  tickedPeopleToAdd,
  type EmailParticipant,
  type ThreadLogResult,
  type ThreadLogStatus,
} from "@/lib/hubspot-counterparty";
import { extractMeetCode, pickNonSelfAttendee } from "@/lib/hubspot-calendar-counterparty";
import {useEffectEvent} from "react";
import type {CrmEmailRequest} from "@/components/crm/api";
import { useReplyCardAi } from "@/lib/use-reply-card-ai";
import { usePhoneWidth } from "@/lib/use-media-query";
import { useNavigationHistory } from "@/lib/use-navigation-history";
import { publishEmailUnreadCount } from "@/lib/email-unread-count";
import { draftKittContext, emailKittContext, type KittContext } from "@/lib/kitt-handoff";
import type { WorkbenchTab } from "@/components/workbench/top-bar";
import { EmailPhoneHeader } from "@/components/email/email-phone-header";
import { EmailPhoneDrawer } from "@/components/email/email-phone-drawer";
import { EmailPhoneAiSheet, EmailPhoneMoveSheet, EmailPhoneSheet } from "@/components/email/email-phone-sheets";
import { readRecentMoveFolders, rememberMoveFolder } from "@/lib/email-recent-folders";
import { EmailPhoneComposer } from "@/components/email/email-phone-composer";
import {
  MAX_CLIENT_ATTACHMENT_BYTES,
  attachmentKey,
  buildEmailFormData,
  buildReferences,
  buildReplyComposerBody,
  deleteReplyDraft,
  freshReplyEnvelope as replyEnvelopeFor,
  mergeAttachments,
  queueOutboxSend,
  replyDraftForm,
  saveReplyDraft,
  sendReplyDraft,
  type EmailFormInput,
  type ReplyCardEnvelope,
} from "@/lib/email-reply";

/* ─── Types ──────────────────────────────────────────── */

interface InboxMessage {
  id: string;
  threadId: string;
  draftId?: string;
  from: string;
  to: string;
  subject: string;
  snippet: string;
  date: string;
  isRead: boolean;
  isStarred?: boolean;
  labels?: string[];
  snoozeState?: "active" | "due";
  snoozedUntil?: string;
  /** The conversation's Gmail version when listed (see email-held-rows.ts). */
  threadHistoryId?: string;
  /** Left blank by the server: the screen holds this conversation. */
  kept?: true;
}

interface FullMessage extends InboxMessage {
  body: string;
  messageId?: string; // raw Message-ID header (for inReplyTo / references)
  cc?: string;
  /* The server's own attachment model, not a copy of it — a local restatement
     silently drops whatever fields it forgets, and Content-Disposition is the
     field that decides whether the reader ever sees a file. */
  attachments: GmailMessageAttachment[];
}

interface AiCreatedHoldState {
  id: string;
  meetingTypeName: string;
  durationMinutes: number;
  proposedCount: number;
  expiresAt: string | null;
}

interface GmailLabel {
  id: string;
  name: string;
  type: string;
  /** Set only when the user has chosen a colour for the label in Gmail. */
  color?: string;
}

interface ComposerDraftSnapshot {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  mode: "new" | "reply" | "reply-all" | "forward";
  attachments: File[];
  keepAttachmentIds: string[];
}

/** The Gmail draft the reply card is writing into. Its envelope and tail are
 * the draft's own, kept exactly as stored: the card edits only the writing. */
interface QuickReplyDraftBinding extends ReplyCardEnvelope {
  draftId: string;
  /** The card as Gmail last stored it, so a draft the reader only looked at is
   * never rewritten — which would also bump it to the top of Drafts. */
  savedHtml: string;
  savedAttachmentKeys: string;
}

type GmailTab = "all" | "primary" | "social" | "promotions" | "updates";
type GmailFolder = "inbox" | "starred" | "sent" | "drafts" | "trash" | "important" | "all";

type EmailNavigationSnapshot = {
  folder: GmailFolder;
  label: string | null;
  category: GmailTab;
  filter: "all" | "unread" | "flagged";
  search: string;
  thread: string | null;
  message: string | null;
  composer: number | null;
  signature: boolean;
};
const INITIAL_EMAIL_NAVIGATION: EmailNavigationSnapshot = {
  folder: "inbox", label: null, category: "primary", filter: "all", search: "",
  thread: null, message: null, composer: null, signature: false,
};
type ComposeMode = "idle" | "reply" | "reply-all" | "forward" | "compose";
type CalendarInviteResponseStatus = "accepted" | "tentative" | "declined";
type MoveDestinationType = "system" | "label";
type EmailActionScope = "message" | "thread";
type EmailActionName =
  | "star"
  | "unstar"
  | "archive"
  | "trash"
  | "untrash"
  | "read"
  | "unread"
  | "move";

interface MoveDestination {
  id: string;
  name: string;
  type: MoveDestinationType;
}

interface EmailActionTarget {
  messageId: string;
  threadId: string;
  subject: string;
  scope: EmailActionScope;
  isRead?: boolean;
  isStarred?: boolean;
}

interface UndoState {
  label: string;
  targets: EmailActionTarget[];
  action: EmailActionName;
  bulk?: boolean;
  addLabelIds?: string[];
  removeLabelIds?: string[];
}

interface CalendarInviteAction {
  calendarId?: string;
  eventId: string;
  responseStatus: CalendarInviteResponseStatus;
}

interface SnoozeOption {
  id: string;
  label: string;
  until: Date;
  description: string;
}

const GMAIL_FOLDERS: { value: GmailFolder; label: string; icon: typeof Inbox }[] = [
  { value: "inbox", label: "Inbox", icon: Inbox },
  { value: "all", label: "All Mail", icon: Mail },
  { value: "starred", label: "Starred", icon: Star },
  { value: "sent", label: "Sent", icon: Send },
  { value: "drafts", label: "Drafts", icon: FileEdit },
  { value: "important", label: "Important", icon: ShieldAlert },
  { value: "trash", label: "Trash", icon: Trash2 },
];
const GMAIL_CATEGORY_LABELS: Record<GmailTab, string> = {
  all: "Inbox",
  primary: "Primary",
  social: "Social",
  promotions: "Promotions",
  updates: "Updates",
};

/** Why recipient lines can't be sent or saved yet: something on them isn't
 * a complete address ("brian"). Null when every line is fine. */
function incompleteRecipientMessage(...lines: string[]): string | null {
  const incomplete = lines.flatMap(incompleteRecipients).map((text) => `"${text}"`);
  if (incomplete.length === 0) return null;
  return incomplete.length === 1
    ? `${incomplete[0]} isn't a complete email address. Pick someone from the list or finish typing it.`
    : `${incomplete.join(", ")} aren't complete email addresses. Pick people from the list or finish typing them.`;
}

/** One key per mailbox view: the folder, label, category and search shown. */
function emailListView(
  folder: GmailFolder,
  labelId: string | null | undefined,
  category: GmailTab,
  search: string | undefined
): string {
  return JSON.stringify([folder, labelId ?? null, category, search ?? ""]);
}

/* While Email is on screen, Gmail is asked about new inbox mail this often, and
   about any other change (a draft saved, mail archived elsewhere) less often. */
const INBOX_ARRIVALS_CHECK_MS = 5_000;
const INBOX_AUTO_REFRESH_MS = 30_000;
/* A reply that has left Outbox stays in its conversation until a re-read
   shows the sent email: re-read this often, and stop showing it after this
   long (it was cancelled elsewhere, or Gmail is slow; the next refresh has it). */
const LANDING_RECHECK_MS = 2_000;
const LANDING_GIVE_UP_MS = 8_000;
/* After a reply lands, its thread is read fresh this long: another server
   instance may still hold a copy cached from before the send (15 s). */
const FRESH_AFTER_LANDING_MS = 20_000;
/* An Undo whose answer is lost is asked again after these waits; then, if
   Outbox still can't be reached, whether it went is left unknown. */
const CANCEL_RETRY_WAITS_MS = [400, 800, 1_600];
/* Gmail answers an action in well under a second. Every action shares one
   lock, so a reply that never arrives would otherwise freeze them all. */
const EMAIL_ACTION_TIMEOUT_MS = 15_000;
/* A 100-conversation batch runs five at a time on the server. */
const BULK_EMAIL_ACTION_TIMEOUT_MS = 60_000;
const SYSTEM_MOVE_DESTINATIONS: MoveDestination[] = [
  { id: "INBOX", name: "Inbox", type: "system" },
  { id: "STARRED", name: "Starred", type: "system" },
  { id: "IMPORTANT", name: "Important", type: "system" },
];
const UNDO_VISIBILITY_MS = 12_000;
const SYSTEM_LABEL_NAMES: Record<string, string> = {
  INBOX: "Inbox",
  STARRED: "Starred",
  IMPORTANT: "Important",
  SENT: "Sent",
  DRAFT: "Drafts",
  TRASH: "Trash",
};
const HIDDEN_LABEL_IDS = new Set([
  "UNREAD",
  "CATEGORY_PERSONAL",
  "CATEGORY_SOCIAL",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_UPDATES",
]);

const ROW_LABEL_BADGE_LIMIT = 2;

function isCustomLabelId(labelId: string): boolean {
  if (HIDDEN_LABEL_IDS.has(labelId)) return false;
  if (labelId in SYSTEM_LABEL_NAMES) return false;
  return true;
}

function getRowLabelBadges(
  labelIds: string[] | undefined,
  labelNameById: Map<string, string>
): string[] {
  if (!labelIds?.length) return [];
  const out: string[] = [];
  for (const id of labelIds) {
    if (!isCustomLabelId(id)) continue;
    const name = labelNameById.get(id);
    if (!name) continue;
    out.push(name);
    if (out.length >= ROW_LABEL_BADGE_LIMIT) break;
  }
  return out;
}

/** Where a conversation lives, as Gmail's labels say: Inbox, Trash, one of
 * the account's own labels, or All mail once it has been archived. `id` is
 * the Move to folder destination it already is, when there is one. */
function conversationLocation(
  labelIds: string[] | undefined,
  labelName: (labelId: string) => string
): { id: string | null; name: string } {
  if (!labelIds?.length) return { id: null, name: "" };
  if (labelIds.includes("TRASH")) return { id: null, name: "Trash" };
  if (labelIds.includes("SPAM")) return { id: null, name: "Spam" };
  if (labelIds.includes("INBOX")) return { id: "INBOX", name: "Inbox" };
  const custom = labelIds.find(isCustomLabelId);
  if (custom) return { id: custom, name: labelName(custom) };
  if (labelIds.includes("DRAFT")) return { id: null, name: "Drafts" };
  if (labelIds.includes("SENT")) return { id: null, name: "Sent" };
  return { id: null, name: "All mail" };
}

/* Gmail's system labels are filters, not folders: the phone's Move to folder
   offers Inbox and the account's own labels only. */
const PHONE_HIDDEN_MOVE_IDS = new Set(["STARRED", "IMPORTANT"]);
const CATEGORY_UNREAD_LABEL: Record<GmailTab, string> = {
  all: "INBOX",
  primary: "CATEGORY_PERSONAL",
  social: "CATEGORY_SOCIAL",
  promotions: "CATEGORY_PROMOTIONS",
  updates: "CATEGORY_UPDATES",
};
const SEARCH_OPERATORS: Array<{ label: string; insert: string }> = [
  { label: "from:", insert: "from:" },
  { label: "to:", insert: "to:" },
  { label: "subject:", insert: "subject:" },
  { label: "has:attachment", insert: "has:attachment " },
  { label: "is:unread", insert: "is:unread " },
  { label: "is:starred", insert: "is:starred " },
  { label: "newer_than:7d", insert: "newer_than:7d " },
];
/* ─── Inline Composer Draft Autosave ────────────────── */

const INLINE_DRAFT_STORAGE_PREFIX = "amaru-motion-email-inline-draft:";
const INLINE_DRAFT_SAVE_DEBOUNCE_MS = 500;

interface InlineDraftSnapshot {
  to: string;
  cc: string;
  subject: string;
  body: string;
  updatedAt: number;
}

function loadInlineDraft(key: string): InlineDraftSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(INLINE_DRAFT_STORAGE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<InlineDraftSnapshot> | null;
    if (!parsed || typeof parsed.body !== "string") return null;
    return {
      to: typeof parsed.to === "string" ? parsed.to : "",
      cc: typeof parsed.cc === "string" ? parsed.cc : "",
      subject: typeof parsed.subject === "string" ? parsed.subject : "",
      body: parsed.body,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

function saveInlineDraft(
  key: string,
  snapshot: Omit<InlineDraftSnapshot, "updatedAt">
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      INLINE_DRAFT_STORAGE_PREFIX + key,
      JSON.stringify({ ...snapshot, updatedAt: Date.now() })
    );
  } catch {
    // localStorage unavailable or quota exceeded — non-fatal
  }
}

function clearInlineDraft(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(INLINE_DRAFT_STORAGE_PREFIX + key);
  } catch {
    // localStorage unavailable — non-fatal
  }
}

/* ─── Signature ──────────────────────────────────────── */
// SIGNATURE_STORAGE_KEY / DEFAULT_SIGNATURE / loadSignature / saveSignature
// now live in @/lib/email-signature (shared with the Settings screen's
// Signature row) — imported above.

/** Append signature below body using RFC 3676 delimiter. */
function withSignature(body: string, signature: string): string {
  if (!signature.trim()) return body;
  return `${body}\n\n-- \n${signature}`;
}

function initialComposerBody(signature: string): string {
  if (!signature.trim()) return "";
  return `<p><br/></p><p><br/></p><p><br/></p>${plainTextToHtml(`-- \n${signature}`)}`;
}

/* ─── Helpers ────────────────────────────────────────── */

function formatSender(from: string): string {
  const match = from.match(/^"?([^"<]+)"?\s*</);
  if (match) return match[1].trim();
  return from.split("@")[0];
}

function formatDraftRecipients(to: string): string {
  const recipients = splitAddressHeader(to);
  if (recipients.length === 0) return "(No recipients)";
  return formatRecipientNames(recipients);
}

/** "Ana Lopez", or "Ana Lopez +1" when there are more. */
function formatRecipientNames(recipients: readonly string[]): string {
  const first = formatSender(recipients[0] ?? "");
  return recipients.length > 1 ? `${first} +${recipients.length - 1}` : first;
}

function extractEmail(from: string): string {
  const match = from.match(/<([^>]+)>/);
  if (match) return match[1];
  return from;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeDownloadFilename(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized || "email";
}

function toDateTimeLocalValue(date: Date): string {
  const offsetMs = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
}

function parseDateTimeLocalValue(value: string): Date | null {
  if (!value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatSnoozeTimestamp(value: Date | string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) {
    return typeof value === "string" ? value : "";
  }

  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function buildQuickSnoozeOptions(now = new Date()): SnoozeOption[] {
  const laterToday = new Date(now);
  laterToday.setHours(18, 0, 0, 0);
  if (laterToday <= now) {
    laterToday.setDate(laterToday.getDate() + 1);
    laterToday.setHours(8, 0, 0, 0);
  }

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);

  const weekend = new Date(now);
  const weekendOffset = (() => {
    const day = weekend.getDay();
    const delta = (6 - day + 7) % 7;
    return delta === 0 && weekend.getHours() >= 9 ? 7 : delta;
  })();
  weekend.setDate(weekend.getDate() + weekendOffset);
  weekend.setHours(9, 0, 0, 0);

  const nextWeek = new Date(now);
  let daysUntilMonday = (8 - nextWeek.getDay()) % 7;
  if (daysUntilMonday === 0) daysUntilMonday = 7;
  nextWeek.setDate(nextWeek.getDate() + daysUntilMonday);
  nextWeek.setHours(8, 0, 0, 0);

  return [
    {
      id: "later-today",
      label:
        laterToday.toDateString() === now.toDateString()
          ? "Later today"
          : "Tomorrow morning",
      until: laterToday,
      description: formatSnoozeTimestamp(laterToday),
    },
    {
      id: "tomorrow",
      label: "Tomorrow",
      until: tomorrow,
      description: formatSnoozeTimestamp(tomorrow),
    },
    {
      id: "weekend",
      label: "This weekend",
      until: weekend,
      description: formatSnoozeTimestamp(weekend),
    },
    {
      id: "next-week",
      label: "Next week",
      until: nextWeek,
      description: formatSnoozeTimestamp(nextWeek),
    },
  ];
}

function buildPrintableEmailDocument(message: FullMessage, bodyHtml: string): string {
  const ccRow = message.cc
    ? `<div class="meta-row"><strong>Cc</strong><span>${escapeHtml(message.cc)}</span></div>`
    : "";
  const attachments = message.attachments.length
    ? `
      <section class="attachments">
        <h2>Attachments</h2>
        <ul>
          ${message.attachments
            .map(
              (attachment) =>
                `<li>${escapeHtml(attachment.filename)} <span>${escapeHtml(formatAttachmentSize(attachment.size))}</span></li>`
            )
            .join("")}
        </ul>
      </section>
    `
    : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(message.subject || "(No subject)")}</title>
    <style>
      body {
        margin: 0;
        padding: 32px;
        color: #111827;
        font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #ffffff;
      }
      main {
        max-width: 820px;
        margin: 0 auto;
      }
      h1 {
        margin: 0 0 24px;
        font-size: 28px;
        line-height: 1.2;
      }
      .meta {
        margin-bottom: 24px;
        padding: 16px 18px;
        border: 1px solid #e5e7eb;
        border-radius: 16px;
        background: #f9fafb;
      }
      .meta-row {
        display: grid;
        grid-template-columns: 72px 1fr;
        gap: 12px;
        font-size: 14px;
        line-height: 1.5;
      }
      .meta-row + .meta-row {
        margin-top: 8px;
      }
      .meta-row strong {
        color: #4b5563;
      }
      .body {
        font-size: 15px;
        line-height: 1.65;
      }
      .body img {
        max-width: 100%;
        height: auto;
      }
      .body table {
        max-width: 100%;
      }
      .attachments {
        margin-top: 28px;
        padding-top: 20px;
        border-top: 1px solid #e5e7eb;
      }
      .attachments h2 {
        margin: 0 0 12px;
        font-size: 16px;
      }
      .attachments ul {
        margin: 0;
        padding-left: 20px;
      }
      .attachments li + li {
        margin-top: 6px;
      }
      .attachments span {
        color: #6b7280;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(message.subject || "(No subject)")}</h1>
      <section class="meta">
        <div class="meta-row"><strong>From</strong><span>${escapeHtml(message.from)}</span></div>
        <div class="meta-row"><strong>To</strong><span>${escapeHtml(message.to || "—")}</span></div>
        ${ccRow}
        <div class="meta-row"><strong>Date</strong><span>${escapeHtml(message.date)}</span></div>
      </section>
      <section class="body">${bodyHtml || "<p>No content</p>"}</section>
      ${attachments}
    </main>
  </body>
</html>`;
}

function splitAddressHeader(value: string): string[] {
  if (!value.trim()) return [];

  const addresses: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;

  for (let i = 0; i < value.length; i += 1) {
    const character = value[i];
    const previous = value[i - 1];

    if (character === '"' && previous !== "\\") {
      inQuotes = !inQuotes;
    } else if (character === "<" && !inQuotes) {
      angleDepth += 1;
    } else if (character === ">" && !inQuotes && angleDepth > 0) {
      angleDepth -= 1;
    }

    if (character === "," && !inQuotes && angleDepth === 0) {
      const address = current.trim();
      if (address) addresses.push(address);
      current = "";
      continue;
    }

    current += character;
  }

  const finalAddress = current.trim();
  if (finalAddress) addresses.push(finalAddress);

  return addresses;
}

function formatDate(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    if (isToday) {
      return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    }
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch {
    return dateStr;
  }
}

/* ─── HubSpot popover summary formatting ──────────────────
   hubspot-sidebar.tsx (now superseded by HubSpotPopover, Task 8) kept local
   copies of these same three formatters rather than exporting them; these
   mirror that logic exactly, used only to build the popover's pre-formatted
   `deal` summary (stage/amount/lifecycle/lastActivity strings — see
   HubSpotPopoverProps). */
function formatHubSpotCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

function formatHubSpotLifecycleStage(stage: string): string {
  const map: Record<string, string> = {
    subscriber: "Subscriber",
    lead: "Lead",
    marketingqualifiedlead: "MQL",
    salesqualifiedlead: "SQL",
    opportunity: "Opportunity",
    customer: "Customer",
    evangelist: "Evangelist",
    other: "Other",
  };
  return map[stage?.toLowerCase()] ?? stage;
}

function formatHubSpotRelativeDate(dateStr: string): string {
  const d = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokenizeSearchText(value: string): string[] {
  const normalized = normalizeSearchText(value);
  return normalized ? normalized.split(/\s+/) : [];
}

function getSearchMatchScore(candidate: string, query: string): number | null {
  const normalizedCandidate = normalizeSearchText(candidate);
  const normalizedQuery = normalizeSearchText(query);

  if (!normalizedCandidate || !normalizedQuery) return null;
  if (normalizedCandidate === normalizedQuery) return 0;

  const substringIndex = normalizedCandidate.indexOf(normalizedQuery);
  if (substringIndex !== -1) {
    return 10 + substringIndex;
  }

  const candidateTokens = tokenizeSearchText(candidate);
  const queryTokens = tokenizeSearchText(query);
  if (!candidateTokens.length || !queryTokens.length) return null;

  let searchStart = 0;
  let distance = 0;

  for (const token of queryTokens) {
    let matchedIndex = -1;
    for (let i = searchStart; i < candidateTokens.length; i += 1) {
      if (candidateTokens[i].startsWith(token)) {
        matchedIndex = i;
        break;
      }
    }

    if (matchedIndex === -1) {
      return null;
    }

    distance += matchedIndex - searchStart;
    searchStart = matchedIndex + 1;
  }

  return 100 + distance;
}

/** Add `delta` to a count kept by key, forgetting it at zero. */
function countIn(counts: Map<string, number>, key: string, delta: number): void {
  const next = (counts.get(key) ?? 0) + delta;
  if (next > 0) counts.set(key, next);
  else counts.delete(key);
}

/** The map without those keys — the same map when none were in it. */
function withoutKeys<K, V>(map: ReadonlyMap<K, V>, keys: Iterable<K>): ReadonlyMap<K, V> {
  const drop = [...keys].filter((key) => map.has(key));
  if (drop.length === 0) return map;
  const next = new Map(map);
  drop.forEach((key) => next.delete(key));
  return next;
}

function composerDraftFingerprint(snapshot: ComposerDraftSnapshot): string {
  return JSON.stringify({
    to: snapshot.to,
    cc: snapshot.cc,
    bcc: snapshot.bcc,
    subject: snapshot.subject,
    body: snapshot.body,
    threadId: snapshot.threadId ?? "",
    inReplyTo: snapshot.inReplyTo ?? "",
    references: snapshot.references ?? "",
    mode: snapshot.mode,
    attachments: snapshot.attachments.map(attachmentKey),
    keepAttachmentIds: [...snapshot.keepAttachmentIds].sort(),
  });
}

function decodeGoogleCalendarEid(
  eid: string
): { eventId: string; calendarId?: string } | null {
  try {
    const normalized = eid.replace(/-/g, "+").replace(/_/g, "/");
    const paddingLength = (4 - (normalized.length % 4)) % 4;
    const padded = `${normalized}${"=".repeat(paddingLength)}`;
    const decoded = window.atob(padded);
    const [eventId, calendarId] = decoded.split(" ");

    if (!eventId) return null;

    return {
      eventId,
      calendarId: calendarId?.trim() || undefined,
    };
  } catch {
    return null;
  }
}

function mapGoogleInviteResponseCode(
  rst: string | null
): CalendarInviteResponseStatus | null {
  switch (rst) {
    case "1":
      return "accepted";
    case "2":
      return "tentative";
    case "3":
      return "declined";
    default:
      return null;
  }
}

function parseGoogleCalendarInviteAction(
  href: string
): CalendarInviteAction | null {
  try {
    const url = new URL(href, window.location.origin);
    const hostname = url.hostname.toLowerCase();
    const isGoogleCalendarHost =
      hostname === "calendar.google.com" ||
      hostname === "www.google.com" ||
      hostname === "google.com";

    if (!isGoogleCalendarHost) return null;
    if (url.searchParams.get("action")?.toUpperCase() !== "RESPOND") {
      return null;
    }

    const responseStatus = mapGoogleInviteResponseCode(url.searchParams.get("rst"));
    const eid = url.searchParams.get("eid");
    if (!responseStatus || !eid) return null;

    const decoded = decodeGoogleCalendarEid(eid);
    if (!decoded) return null;

    return {
      calendarId: decoded.calendarId,
      eventId: decoded.eventId,
      responseStatus,
    };
  } catch {
    return null;
  }
}

function extractCalendarInviteActions(html: string): CalendarInviteAction[] {
  if (typeof window === "undefined" || !html) return [];

  const doc = new window.DOMParser().parseFromString(html, "text/html");
  const actionsByStatus = new Map<
    CalendarInviteResponseStatus,
    CalendarInviteAction
  >();

  doc.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((anchor) => {
    const action = parseGoogleCalendarInviteAction(anchor.href);
    if (action && !actionsByStatus.has(action.responseStatus)) {
      actionsByStatus.set(action.responseStatus, action);
    }
  });

  return ["accepted", "tentative", "declined"]
    .map((status) => actionsByStatus.get(status as CalendarInviteResponseStatus))
    .filter((action): action is CalendarInviteAction => Boolean(action));
}

function inviteResponseLabel(status: CalendarInviteResponseStatus): string {
  switch (status) {
    case "accepted":
      return "Yes";
    case "tentative":
      return "Maybe";
    case "declined":
      return "No";
  }
}

function inviteResponsePastTense(status: CalendarInviteResponseStatus): string {
  switch (status) {
    case "accepted":
      return "accepted";
    case "tentative":
      return "marked tentative";
    case "declined":
      return "declined";
  }
}

/* ─── Component ──────────────────────────────────────── */

interface EmailInboxProps {
  crmRequest?:CrmEmailRequest|null;
  compact?: boolean;
  /** On a phone: the drawer's links to the rest of Motion. */
  onNavigate?: (tab: WorkbenchTab) => void;
  /** On a phone: KITT, with the email or draft it was asked about. */
  onAskKitt?: (context: KittContext | null) => void;
}

export function EmailInbox({ compact = false,crmRequest,onNavigate,onAskKitt }: EmailInboxProps = {}) {
  const [emailTextSize, setEmailTextSize] = useEmailTextSize();
  /* The phone layout draws the same mail and runs the same actions; only the
     screens differ (see email-phone-*.tsx). */
  const phone = usePhoneWidth();
  const [phoneDrawerOpen, setPhoneDrawerOpen] = useState(false);
  const [phoneAiSheetOpen, setPhoneAiSheetOpen] = useState(false);
  const [phoneAiRequest, setPhoneAiRequest] = useState<{ id: string; notes: string } | null>(null);
  // Remind me's own problems, said inside its sheet: the list's error line
  // sits under the reader on a phone.
  const [snoozeProblem, setSnoozeProblem] = useState<string | null>(null);
  // Signed-in address, so the reading pane's To line can render the user as
  // "me" while still naming every co-recipient. Passed down whole; the pane
  // itself has no other notion of "who am I" today.
  const { data: session } = useSession();
  const myEmail = session?.user?.email ?? "";

  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [labels, setLabels] = useState<GmailLabel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [requiresGoogleReconnect, setRequiresGoogleReconnect] = useState(false);
  const [reconnectingGoogle, setReconnectingGoogle] = useState(false);
  // Gmail's main Inbox is its Primary category; keep the merged All view as an
  // explicit choice instead of flattening Updates/Promotions into the default.
  const [activeTab, setActiveTab] = useState<GmailTab>("primary");
  const [activeFolder, setActiveFolder] = useState<GmailFolder>("inbox");
  const [activeLabelId, setActiveLabelId] = useState<string | null>(null);
  const [listSuppression] = useState(createEmailListSuppression);
  /* The last list each mailbox view showed, so going back to one is instant. */
  const [listMemory] = useState(() => createEmailListMemory<InboxMessage>());
  /* Each conversation as Gmail last sent it, edits here left out: a list
     request names these, and Gmail is asked only about the rest. */
  const serverRowsRef = useRef(new Map<string, InboxMessage>());
  /* Read and star marks just changed here, kept over answers that predate them. */
  const [listEdits] = useState(() => createEmailListEdits());
  const [refreshing, setRefreshing] = useState(false);
  const [newMailAvailable, setNewMailAvailable] = useState(false);
  const inboxRequestIdRef = useRef(0);
  const knownInboxMessageIdsRef = useRef(new Set<string>());
  /** The view the rows on screen belong to, the rows as last rendered, and the
   * mailbox cursor they were read at. */
  const messagesViewRef = useRef<string | null>(null);
  const messagesRef = useRef<InboxMessage[]>([]);
  const messagesHistoryIdRef = useRef<string | null>(null);
  /** The pointer is over the list: its rows must not move under it. */
  const pointerInListRef = useRef(false);
  /** An answer kept from moving rows while the reader was in the list. */
  const heldListChangesRef = useRef(false);
  const backgroundRefreshRef = useRef(false);
  const [gmailRequest] = useState(createGmailRequestGate);
  const mailboxHistoryIdRef = useRef<string | null>(null);
  const nextBackgroundCheckRef = useRef(0);
  const lastFullCheckRef = useRef(0);
  const lastCountsRefreshRef = useRef(0);
  const actionPendingRef = useRef(false);
  const countRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unreadCountsRequestIdRef = useRef(0);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchInput, setSearchInput] = useState("");
  /* Whose mail the server added to a search, kept with the search it answered
     so a newer search never shows an older one's people. */
  const [searchPeople, setSearchPeople] = useState({ search: "", names: [] as string[] });
  /* What a search's first page asked Gmail. Its later pages and refreshes ask
     exactly that, so the people found stay in and page tokens still fit. */
  const searchAskedRef = useRef<{ search: string; q: string } | null>(null);
  const [listFilter, setListFilter] = useState<"all" | "unread" | "flagged">("all");
  /* Gmail's unread totals per folder. Null until the first fetch lands. */
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number> | null>(null);
  /* The message a forward is passing along. Its parts are resolved server-side
     when the draft is created. A ref rather than state: the draft save runs
     from a queued closure, which would capture a stale value. */
  const forwardFromMessageIdRef = useRef<string | null>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [nextPageToken, setNextPageToken] = useState<string | undefined>();
  const [nextSnoozeDueAt, setNextSnoozeDueAt] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [moveDialogMessage, setMoveDialogMessage] = useState<{
    messageId: string;
    threadId: string;
    subject: string;
    scope: EmailActionScope;
    targets?: EmailActionTarget[];
  } | null>(null);
  const [moveDialogError, setMoveDialogError] = useState<string | null>(null);
  const [movePending, setMovePending] = useState(false);
  const movePendingRef = useRef(false);
  const [moveDialogQuery, setMoveDialogQuery] = useState("");
  const [recentMoveDestinationIds, setRecentMoveDestinationIds] = useState<string[]>([]);
  const [moveDialogHighlightedIdx, setMoveDialogHighlightedIdx] = useState(0);
  const [moveDialogSelectedId, setMoveDialogSelectedId] = useState<string | null>(null);
  const [outboxItems, setOutboxItems] = useState<ScheduledEmail[]>([]);
  /* Replies that have left Outbox and are on their way into the open
     conversation; each stays on screen until a re-read shows the sent email. */
  const [landingReplies, setLandingReplies] = useState<LandingReply[]>([]);
  /* What each reply sent from the card said, by Outbox id, so Undo can put it
     back in the box. */
  const [sentWriting, setSentWriting] = useState<
    ReadonlyMap<
      string,
      {
        threadId: string;
        html: string;
        attachments: File[];
        hold: DraftResponseHold | null;
        /** Where it was going, so it can be kept as a draft there instead. */
        envelope: ReplyCardEnvelope;
      }
    >
  >(new Map());
  const [outboxActionLoading, setOutboxActionLoading] = useState<string | null>(null);
  const [outboxActionError, setOutboxActionError] = useState<string | null>(null);
  /** Said beside Outbox when what it reports belongs to another conversation. */
  const [outboxNotice, setOutboxNotice] = useState<string | null>(null);
  const [outboxNow, setOutboxNow] = useState(() => Date.now());
  const [taskCreationState, setTaskCreationState] = useState<
    Record<string, "pending" | "done" | string>
  >({});
  const [createdEmailTasks, setCreatedEmailTasks] = useState<Record<string, Task>>({});
  const [undoState, setUndoState] = useState<UndoState | null>(null);
  const [undoLoading, setUndoLoading] = useState(false);
  const [selectedEmailIds, setSelectedEmailIds] = useState<string[]>([]);
  const [bulkActionLoading, setBulkActionLoading] = useState(false);

  // Expanded message
  const [expandedThreadId, setExpandedThreadId] = useState<string | null>(null);
  const [expandedRowMessageId, setExpandedRowMessageId] = useState<string | null>(null);
  const [expandedMessageId, setExpandedMessageId] = useState<string | null>(null);
  // HubSpot must follow the specific message the reader opens inside a thread,
  // rather than the thread-level reply/action target (which intentionally stays
  // on the newest message). This prevents a visible sender from being logged
  // against an older participant in the same conversation.
  const [hubspotMessageId, setHubspotMessageId] = useState<string | null>(null);
  const [expandedMsg, setExpandedMsg] = useState<FullMessage | null>(null);
  const [loadingBody, setLoadingBody] = useState(false);

  // Thread view
  const [threadMessages, setThreadMessages] = useState<InboxMessage[]>([]);
  /* Bodies for the stacked thread. Summaries above still drive the detail
     fallback and the read/star/snooze bookkeeping; these carry the prose. */
  const [threadFullMessages, setThreadFullMessages] = useState<FullMessage[]>([]);
  /* Bumped every time the inbox list reloads. The open thread watches this so a
     reply that lands mid-read joins the conversation, instead of the thread
     staying frozen at whatever it held when it was first expanded. */
  const [inboxRefreshTick, setInboxRefreshTick] = useState(0);
  const hubspotMessage = useMemo(
    () =>
      (hubspotMessageId
        ? threadFullMessages.find((message) => message.id === hubspotMessageId)
        : undefined) ?? expandedMsg,
    [expandedMsg, hubspotMessageId, threadFullMessages]
  );

  // Reply / Compose state
  const [mode, setMode] = useState<ComposeMode>("idle");
  const [replyTo, setReplyTo] = useState("");
  const [replyCc, setReplyCc] = useState("");
  const [replyBcc, setReplyBcc] = useState("");
  const [showCopyRecipients, setShowCopyRecipients] = useState(false);
  const [replySubject, setReplySubject] = useState("");
  const [replyBody, setReplyBody] = useState("");
  const [composerAttachments, setComposerAttachments] = useState<File[]>([]);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [retainedDraftAttachments, setRetainedDraftAttachments] = useState<
    GmailMessageAttachment[]
  >([]);
  const [draftSaveState, setDraftSaveState] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const [sending, setSending] = useState(false);
  const [scheduledSendAt, setScheduledSendAt] = useState("");
  const [sendResult, setSendResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [holdDialogOpen, setHoldDialogOpen] = useState(false);
  const [holdDialogTarget, setHoldDialogTarget] = useState<"quick" | "full">("full");
  const [templateMissingVars, setTemplateMissingVars] = useState<string[] | null>(null);
  const [templatePreviewError, setTemplatePreviewError] = useState<string | null>(null);

  // Pinned quick-reply card (kept separate from the composer's `replyBody`: this
  // one is what the user types, not the composed HTML + signature + quote that
  // eventually goes out). Now HTML rather than plain text — the card composes
  // with the same rich-text editor as the full composer so formatting is
  // available without escalating.
  const [quickReplyDraft, setQuickReplyDraft] = useState("");
  const [quickReplyAttachments, setQuickReplyAttachments] = useState<File[]>([]);
  // Gmail-style "Aa": collapsed by default so the reading pane stays calm.
  const [quickReplyFormatOpen, setQuickReplyFormatOpen] = useState(false);
  const [quickReplySending, setQuickReplySending] = useState(false);
  const [quickReplySavingDraft, setQuickReplySavingDraft] = useState(false);
  const [quickReplyResult, setQuickReplyResult] = useState<{ ok: boolean; message: string } | null>(
    null
  );
  /* The Gmail draft the card writes into once it has one: a reply resumed from
     the open thread, or the card's own after Save draft. Saving goes back to
     that draft instead of filing another copy; Send and Discard remove it. */
  const [quickReplyDraftBinding, setQuickReplyDraftBinding] =
    useState<QuickReplyDraftBinding | null>(null);
  const [hubspotConfigured, setHubspotConfigured] = useState(false);
  const [hubspotOpen, setHubspotOpen] = useState(false);
  const [hubspotLogging, setHubspotLogging] = useState(false);
  // Remembers which thread the status line describes, so it never shows on another.
  const [hubspotResult, setHubspotResult] = useState<ThreadLogStatus | null>(null);
  // Owns the fetch hubspot-sidebar.tsx used to do internally — HubSpotPopover
  // (Task 8) is presentational, so the reading pane's parent fetches the
  // contact profile itself and hands the popover pre-shaped props.
  const [hubspotProfile, setHubspotProfile] = useState<HubSpotContactProfile | null>(null);
  // Nothing fails silently: a non-OK response or thrown/network error from the
  // profile fetch (or the create-contact POST below) lands here so the popover
  // can render a visibly-different "fetch failed" state instead of quietly
  // looking like "connected, no data".
  const [hubspotProfileError, setHubspotProfileError] = useState<string | null>(null);
  const [hubspotProfileResolvedEmail, setHubspotProfileResolvedEmail] = useState<
    string | null
  >(null);
  const [hubspotCreatingContact, setHubspotCreatingContact] = useState(false);
  // Who the open email is really about — the counterparty, not necessarily the
  // sender. For mail the owner sent, `from` is the owner, so the HubSpot bits
  // must target the recipient (or, for automated calendar mail, the person named
  // in the body). The reading-pane header still shows the real sender.
  const [hubspotCounterparty, setHubspotCounterparty] = useState<{ email: string; name: string | null } | null>(null);
  // Associations UI (Task 8): search/select contacts+companies+deals to tag on the log-to-HubSpot
  // call. State lives here, not in HubSpotPopover — the popover is presentational only;
  // this component owns the debounced search fetch and the selection set.
  const [assocOpen, setAssocOpen] = useState(false);
  const [selectedAssoc, setSelectedAssoc] = useState<Set<string>>(new Set());
  const [assocQuery, setAssocQuery] = useState("");
  const [assocSearching, setAssocSearching] = useState(false);
  const [assocSearchError, setAssocSearchError] = useState<string | null>(null);
  const [contactResults, setContactResults] = useState<Array<{ id: string; name: string; email: string | null }>>([]);
  const [emailParticipants, setEmailParticipants] = useState<HubSpotEmailParticipant[]>([]);
  const [emailParticipantError, setEmailParticipantError] = useState<string | null>(null);
  // Addresses of people on the email ticked to be added to HubSpot on log.
  const [participantsToAdd, setParticipantsToAdd] = useState<Set<string>>(new Set());
  const [companyResults, setCompanyResults] = useState<Array<{ id: string; name: string; domain: string | null }>>([]);
  const [dealResults, setDealResults] = useState<Array<{ id: string; name: string; stage: string }>>([]);
  const [creatingCompany, setCreatingCompany] = useState(false);
  // AI-suggested tagging: pre-ticks likely contact/company/deal rows with a reason.
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggestReasons, setSuggestReasons] = useState<Record<string, string>>({});
  const [createCompanyError, setCreateCompanyError] = useState<string | null>(null);
  const [snoozeLoading, setSnoozeLoading] = useState(false);
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);
  const [customSnoozeValue, setCustomSnoozeValue] = useState(() =>
    toDateTimeLocalValue(buildQuickSnoozeOptions(new Date())[0].until)
  );
  const [originalDialogOpen, setOriginalDialogOpen] = useState(false);
  const [originalMessageId, setOriginalMessageId] = useState<string | null>(null);
  const [originalMessageSubject, setOriginalMessageSubject] = useState("");
  const [originalMessageRaw, setOriginalMessageRaw] = useState("");
  const [originalLoading, setOriginalLoading] = useState(false);
  const [originalError, setOriginalError] = useState<string | null>(null);
  const [inviteResponseLoading, setInviteResponseLoading] = useState<CalendarInviteResponseStatus | null>(null);
  const [inviteResponseResult, setInviteResponseResult] = useState<{ ok: boolean; message: string } | null>(null);
  // EmailListPane (Task 7 restyle): collapse of the message-list pane itself, and
  // Persistent folders live in the workspace header; More keeps categories and labels.
  const [emailListCollapsed, setEmailListCollapsed] = useState(false);
  const deferInboxUpdatesRef = useRef(false);
  useEffect(() => {
    deferInboxUpdatesRef.current = emailListCollapsed || selectedEmailIds.length > 0;
  }, [emailListCollapsed, selectedEmailIds]);
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);
  const [mailToolbarContainer, setMailToolbarContainer] = useState<HTMLDivElement | null>(null);

  // Threading metadata for send
  const [sendThreadId, setSendThreadId] = useState<string | undefined>(undefined);
  const [sendInReplyTo, setSendInReplyTo] = useState<string | undefined>(undefined);
  const [sendReferences, setSendReferences] = useState<string | undefined>(undefined);
  const [sendMode, setSendMode] = useState<"new" | "reply" | "reply-all" | "forward">("new");

  // AI draft
  const [writingBusy, setWritingBusy] = useState(false);
  const [quickWritingBusy, setQuickWritingBusy] = useState(false);
  const [composeFormatOpen, setComposeFormatOpen] = useState(false);
  const [writingSession, setWritingSession] = useState(0);
  const [aiDraftError, setAiDraftError] = useState<string | null>(null);
  /** Not an error: the draft was written, but not everything asked for happened. */
  const [aiDraftNotice, setAiDraftNotice] = useState<string | null>(null);
  const [aiCreatedHold, setAiCreatedHold] = useState<AiCreatedHoldState | null>(null);
  const [aiHoldReleasing, setAiHoldReleasing] = useState(false);

  // Signature
  const [signature, setSignature] = useState<string>(DEFAULT_SIGNATURE);
  const [editingSignature, setEditingSignature] = useState(false);
  const [signatureDraft, setSignatureDraft] = useState("");

  // Keep refs current for async handlers
  const expandedMsgRef = useRef<FullMessage | null>(null);
  /* The message the reply card last answered. Archiving the open thread does
     not take the reply in the card with it, and leaving must still save it. */
  const lastReplyTargetRef = useRef<FullMessage | null>(null);
  // Mirrors `hubspotCounterparty` state so async handlers (handleCreateHubSpotContact's
  // stale-response guard) can read the *current* counterparty after an await,
  // the same reason expandedMsgRef exists below.
  const hubspotCounterpartyRef = useRef<{ email: string; name: string | null } | null>(null);
  const hubspotProfileCacheRef = useRef(
    new Map<string, HubSpotContactProfile>()
  );
  const hubspotParticipantCacheRef = useRef(
    new Map<string, HubSpotEmailParticipant[]>()
  );
  // Gmail ids logged this session: HubSpot's search takes a few moments to show
  // them, so the next thread log skips them explicitly.
  const hubspotLoggedMessageIdsRef = useRef(new Set<string>());
  const threadContextCacheRef = useRef(new Map<string, FullMessage[]>());
  const pendingThreadFullRequestsRef = useRef(
    new Map<string, Promise<FullMessage[]>>()
  );
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const messageRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  // The conversation a swipe on the phone reader is opening, until the
  // browser's history has taken it in place of the one swiped away.
  const pagedToThreadRef = useRef<string | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const folderTriggerRef = useRef<HTMLButtonElement | null>(null);
  const lastFiredPageTokenRef = useRef<string | null>(null);
  const expandedBodyRef = useRef<HTMLDivElement | null>(null);
  const inlineSendButtonRef = useRef<HTMLButtonElement | null>(null);
  const standaloneSendButtonRef = useRef<HTMLButtonElement | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const quickReplyAttachmentInputRef = useRef<HTMLInputElement | null>(null);
  const composerAttachmentsRef = useRef<File[]>([]);
  const editingDraftIdRef = useRef<string | null>(null);
  const retainedDraftAttachmentsRef = useRef<GmailMessageAttachment[]>([]);
  const composerSavedFingerprintRef = useRef<string | null>(null);
  const composerDraftSaveQueueRef = useRef<Promise<EditableGmailDraft | null>>(
    Promise.resolve(null)
  );
  const discardingComposerSessionsRef = useRef(new Set<number>());
  const enqueueComposerDraftSaveRef = useRef<
    (
      snapshot: ComposerDraftSnapshot,
      options?: { quiet?: boolean; sessionId?: number; completeOnly?: boolean }
    ) => Promise<EditableGmailDraft | null>
  >(() => Promise.resolve(null));
  const composerSessionRef = useRef(0);
  const composerDraftIdsBySessionRef = useRef(new Map<number, string | null>());
  const outboxProcessInFlightRef = useRef(false);
  /** Outbox as last applied, and a counter that retires listings requested
   * before a newer one or a local change (a send, a cancel). */
  const outboxItemsRef = useRef<ScheduledEmail[]>([]);
  const outboxListingRef = useRef(0);
  /** Follows emails that have left Outbox into their conversation. */
  const followDepartedOutboxItemsRef = useRef<(departed: ScheduledEmail[]) => void>(() => {});
  /** Emails already followed out of Outbox: each leaves it only once. */
  const followedOutboxIdsRef = useRef(new Set<string>());
  /** Emails with an Undo or Cancel still waiting on Outbox's answer: whether
   * they left sent or cancelled is decided by that answer, not by a listing. */
  const cancelingOutboxIdsRef = useRef(new Set<string>());
  /** Sent emails already matched to a reply, so none is matched twice. */
  const claimedSentIdsRef = useRef(new Set<string>());
  /** `landingReplies` as last set, for callbacks that run between renders. */
  const landingRepliesRef = useRef<LandingReply[]>([]);

  /** Threads whose next read must skip every cache: a reply just left. */
  const freshThreadReadsRef = useRef(new Set<string>());
  /** Threads read fresh until then: another server instance may still hold a
   * copy of the thread from before its reply was sent. */
  const freshThreadUntilRef = useRef(new Map<string, number>());
  /** How many such reads are under way, by thread; a re-check leaves them to finish. */
  const freshThreadReadsInFlightRef = useRef(new Map<string, number>());
  /** Threads whose cached copy, or read in flight, came fresh from Gmail. */
  const freshThreadCacheRef = useRef(new Set<string>());
  const freshPendingThreadReadsRef = useRef(new Set<string>());
  const emailCacheGenerationRef = useRef(0);

  const replyPlainBody = useMemo(() => htmlToPlainText(replyBody).trim(), [replyBody]);
  /** Visible text of the quick-reply card. The card's value is HTML now, and an
   * untouched editor still yields `<p><br></p>` — so emptiness has to be judged
   * on the rendered text, not on `quickReplyDraft.trim()`, or Send would enable
   * itself on a blank reply and ship an empty message. */
  const quickReplyPlainBody = useMemo(
    () => htmlToPlainText(quickReplyDraft).trim(),
    [quickReplyDraft]
  );
  /* Read by the thread re-sync, which runs on a timer and would otherwise close
     over a stale draft when deciding whether it may move the reply target. */
  const quickReplyPlainBodyRef = useRef("");
  useEffect(() => {
    quickReplyPlainBodyRef.current = quickReplyPlainBody;
  }, [quickReplyPlainBody]);

  /* Read after the draft round trip that resumes a thread's draft, by which
     time the closure's values may be a render or two old. */
  const quickReplyDraftBindingRef = useRef<QuickReplyDraftBinding | null>(null);
  const quickReplyAttachmentsRef = useRef<File[]>([]);
  useEffect(() => {
    quickReplyAttachmentsRef.current = quickReplyAttachments;
  }, [quickReplyAttachments]);
  const modeRef = useRef<ComposeMode>("idle");
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  /* Drafts already offered to the card on this visit to the thread, so the
     timed re-syncs never pull a draft back in after the reader set it aside. */
  const offeredThreadDraftIdsRef = useRef(new Set<string>());
  /* Drafts this session sent or discarded. A thread read from a cache that
     predates the removal must not put them back on screen. */
  const removedDraftIdsRef = useRef(new Set<string>());
  const expandedThreadIdRef = useRef<string | null>(null);
  useEffect(() => {
    expandedThreadIdRef.current = expandedThreadId;
    offeredThreadDraftIdsRef.current.clear();
  }, [expandedThreadId]);
  /* Set while the card's Gmail draft is being deleted: leaving or saving
     meanwhile must not write it back. */
  const quickReplyDiscardingRef = useRef(false);

  function bindQuickReplyDraft(binding: QuickReplyDraftBinding | null) {
    quickReplyDraftBindingRef.current = binding;
    setQuickReplyDraftBinding(binding);
    // A draft the card has held is never offered to it again on this visit.
    if (binding) offeredThreadDraftIdsRef.current.add(binding.draftId);
  }

  function setCurrentEditingDraftId(draftId: string | null) {
    editingDraftIdRef.current = draftId;
    setEditingDraftId(draftId);
  }

  function setCurrentRetainedDraftAttachments(attachments: GmailMessageAttachment[]) {
    retainedDraftAttachmentsRef.current = attachments;
    setRetainedDraftAttachments(attachments);
  }

  function getComposerDraftSnapshot(): ComposerDraftSnapshot {
    return {
      to: replyTo,
      cc: replyCc,
      bcc: replyBcc,
      subject: replySubject,
      body: replyBody,
      threadId: sendThreadId,
      inReplyTo: sendInReplyTo,
      references: sendReferences,
      mode: sendMode,
      attachments: composerAttachments,
      keepAttachmentIds: retainedDraftAttachmentsRef.current.map(
        (attachment) => attachment.attachmentId
      ),
    };
  }

  function markComposerDraftBaseline(snapshot: ComposerDraftSnapshot) {
    composerSavedFingerprintRef.current = composerDraftFingerprint(snapshot);
    setDraftSaveState("idle");
  }

  const draftKey = useMemo<string | null>(() => {
    if (mode === "idle") return null;
    if (sendThreadId) return `thread:${sendThreadId}:${sendMode}`;
    return `new:${sendMode}`;
  }, [mode, sendThreadId, sendMode]);

  const lastLoadedDraftKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!draftKey) {
      lastLoadedDraftKeyRef.current = null;
      return;
    }
    if (lastLoadedDraftKeyRef.current === draftKey) return;
    if (editingDraftIdRef.current) {
      lastLoadedDraftKeyRef.current = draftKey;
      return;
    }
    const saved = loadInlineDraft(draftKey);
    lastLoadedDraftKeyRef.current = draftKey;
    if (!saved) return;
    setReplyTo(saved.to);
    setReplyCc(saved.cc);
    setReplySubject(saved.subject);
    setReplyBody(saved.body);
  }, [draftKey]);

  useEffect(() => {
    if (!draftKey || lastLoadedDraftKeyRef.current !== draftKey) return;
    const id = window.setTimeout(() => {
      saveInlineDraft(draftKey, {
        to: replyTo,
        cc: replyCc,
        subject: replySubject,
        body: replyBody,
      });
    }, INLINE_DRAFT_SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [draftKey, replyTo, replyCc, replyBcc, replySubject, replyBody]);

  /* Gmail-level lifecycle: once the composer differs from the version already
     in Gmail, save it after a short idle window. The close button also flushes
     this queue immediately, so changing rows or folders cannot strand a draft
     in browser-only state. */
  useEffect(() => {
    if (mode === "idle" || sending || composerSavedFingerprintRef.current === null) return;
    const snapshot: ComposerDraftSnapshot = {
      to: replyTo,
      bcc: replyBcc,
      cc: replyCc,
      subject: replySubject,
      body: replyBody,
      threadId: sendThreadId,
      inReplyTo: sendInReplyTo,
      references: sendReferences,
      mode: sendMode,
      attachments: composerAttachments,
      keepAttachmentIds: retainedDraftAttachments.map(
        (attachment) => attachment.attachmentId
      ),
    };
    if (composerDraftFingerprint(snapshot) === composerSavedFingerprintRef.current) return;

    const sessionId = composerSessionRef.current;
    const timeoutId = window.setTimeout(() => {
      if (discardingComposerSessionsRef.current.has(sessionId)) return;
      void enqueueComposerDraftSaveRef.current(snapshot, {
        quiet: true,
        sessionId,
        completeOnly: true,
      }).catch(() => {
        // The save function already surfaces the error in the composer.
      });
    }, 1200);
    return () => window.clearTimeout(timeoutId);
  }, [
    mode,
    replyTo,
    replyCc,
    replyBcc,
    replySubject,
    replyBody,
    composerAttachments,
    retainedDraftAttachments,
    sendThreadId,
    sendInReplyTo,
    sendReferences,
    sendMode,
    sending,
  ]);

  useEffect(() => {
    expandedMsgRef.current = expandedMsg;
    if (expandedMsg) lastReplyTargetRef.current = expandedMsg;
  }, [expandedMsg]);

  useEffect(() => {
    hubspotCounterpartyRef.current = hubspotCounterparty;
  }, [hubspotCounterparty]);

  useEffect(() => {
    composerAttachmentsRef.current = composerAttachments;
  }, [composerAttachments]);

  const invalidateEmailCaches = useCallback(() => {
    emailCacheGenerationRef.current += 1;
    threadContextCacheRef.current.clear();
    pendingThreadFullRequestsRef.current.clear();
    freshThreadCacheRef.current.clear();
    freshPendingThreadReadsRef.current.clear();
  }, []);

  /* A badge is not worth interrupting anyone over: a failed count leaves the
     previous figure in place rather than raising an error. */
  const refreshUnreadCounts = useCallback(async () => {
    const requestId = ++unreadCountsRequestIdRef.current;
    try {
      const res = await gmailRequest.fetch("/api/email/unread-counts");
      if (!res.ok) return;
      const data = (await res.json()) as { counts?: Record<string, number> };
      if (data.counts && requestId === unreadCountsRequestIdRef.current) {
        setUnreadCounts((previous) => ({ ...previous, ...data.counts }));
        lastCountsRefreshRef.current = Date.now();
      }
    } catch {
      // Leave the last known counts showing.
    }
  }, [gmailRequest]);

  // Deleting/marking the next conversation should not refetch every badge each time.
  const scheduleUnreadCounts = useCallback(() => {
    if (countRefreshTimerRef.current) clearTimeout(countRefreshTimerRef.current);
    countRefreshTimerRef.current = setTimeout(() => {
      countRefreshTimerRef.current = null;
      void refreshUnreadCounts();
    }, 1500);
  }, [refreshUnreadCounts]);
  useEffect(() => () => {
    if (countRefreshTimerRef.current) clearTimeout(countRefreshTimerRef.current);
  }, []);

  const composerAttachmentBytes = useMemo(
    () => composerAttachments.reduce((sum, file) => sum + file.size, 0),
    [composerAttachments]
  );

  const scrollListToNode = useCallback((node: HTMLElement | null, behavior: ScrollBehavior = "smooth") => {
    const container = messageListRef.current;
    if (!container || !node) return;

    const containerRect = container.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    const top = container.scrollTop + (nodeRect.top - containerRect.top) - 12;

    container.scrollTo({ top: Math.max(0, top), behavior });
  }, []);

  /* Whole-thread bodies, for the stacked reading view and for AI draft context
     — one request supplies the reading pane, reply target and draft context. */
  const fetchThreadFull = useCallback(async (threadId: string): Promise<FullMessage[]> => {
    /* Asked for right after a reply leaves Outbox: past every cache — this
       one, a read already in flight, and the server's own copy. */
    const forced = freshThreadReadsRef.current.delete(threadId);
    /* For a while after it lands: past the server's copy, which another
       instance may hold from before the send — while still sharing a fresh
       read already made or under way. */
    const inWindow = (freshThreadUntilRef.current.get(threadId) ?? 0) > Date.now();
    if (!forced) {
      const cached = threadContextCacheRef.current.get(threadId);
      if (cached && (!inWindow || freshThreadCacheRef.current.has(threadId))) return cached;

      const pending = pendingThreadFullRequestsRef.current.get(threadId);
      if (pending && (!inWindow || freshPendingThreadReadsRef.current.has(threadId))) return pending;
    }
    const fresh = forced || inWindow;
    const cacheGeneration = emailCacheGenerationRef.current;
    if (fresh) countIn(freshThreadReadsInFlightRef.current, threadId, 1);

    const request: Promise<FullMessage[]> = gmailRequest.fetch(`/api/email/thread/${threadId}${fresh ? "?fresh=1" : ""}`)
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new Error(data?.error ?? "Failed to load thread");
        }

        const data = (await res.json()) as FullMessage[];
        // Two reads of a thread can overlap; only the latest may be kept.
        if (
          cacheGeneration === emailCacheGenerationRef.current &&
          pendingThreadFullRequestsRef.current.get(threadId) === request
        ) {
          threadContextCacheRef.current.set(threadId, data);
          if (fresh) freshThreadCacheRef.current.add(threadId);
          else freshThreadCacheRef.current.delete(threadId);
        }
        return data;
      })
      .finally(() => {
        if (fresh) countIn(freshThreadReadsInFlightRef.current, threadId, -1);
        // A fresh read may have taken this one's place.
        if (pendingThreadFullRequestsRef.current.get(threadId) === request) {
          pendingThreadFullRequestsRef.current.delete(threadId);
          freshPendingThreadReadsRef.current.delete(threadId);
        }
      });

    pendingThreadFullRequestsRef.current.set(threadId, request);
    if (fresh) freshPendingThreadReadsRef.current.add(threadId);
    else freshPendingThreadReadsRef.current.delete(threadId);
    return request;
  }, [gmailRequest]);

  // Retain cancellation and hold cleanup for restored replies; new writing uses a preview.
  const replyCardAi = useReplyCardAi({
    message: expandedMsg,
    draftHtml: quickReplyDraft,
    draftText: quickReplyPlainBody,
    onDraftHtml: setQuickReplyDraft,
    loadThread: fetchThreadFull,
  });

  const scrollMessageRowIntoView = useCallback((messageId: string, behavior: ScrollBehavior = "smooth") => {
    scrollListToNode(messageRowRefs.current[messageId] ?? null, behavior);
  }, [scrollListToNode]);

  const resetExpandedBodyScroll = useCallback(() => {
    if (typeof window === "undefined") return;

    window.requestAnimationFrame(() => {
      expandedBodyRef.current?.scrollTo({ top: 0, behavior: "auto" });
    });
  }, []);

  // Load signature from localStorage on mount
  useEffect(() => {
    setSignature(loadSignature());
  }, []);

  /* ─── Fetch inbox ──────────────────────────────────── */

  const fetchInbox = useCallback(async (
    folder: GmailFolder,
    category: GmailTab,
    search?: string,
    labelId?: string | null,
    pageToken?: string,
    /** `quiet`: an automatic re-check, which must not move rows the reader is
     * pointing at, scrolled to or has selected. `background` checks are too. */
    options?: { silent?: boolean; background?: boolean; fresh?: boolean; quiet?: boolean }
  ): Promise<InboxMessage[]> => {
    const silent = options?.silent ?? false;
    const view = emailListView(folder, labelId, category, search);
    const requestId = ++inboxRequestIdRef.current;
    const suppressionSnapshot = listSuppression.capture();
    if (!pageToken) {
      invalidateEmailCaches();
      if (!options?.background) lastFiredPageTokenRef.current = null;
    }
    try {
      // A query is retrieval, not browsing: it must not inherit the folder /
      // category filter, which Gmail ANDs with the query. See resolveEmailListScope.
      const scope = resolveEmailListScope({ folder, category, labelId, search });
      // Twenty fills the visible list with room to spare. Asking Gmail for 50
      // made the server fan the first paint into 50 thread-metadata requests;
      // older mail remains one scroll away through the existing page token.
      const params = new URLSearchParams({ limit: "20" });
      if (scope.labelId) params.set("labelId", scope.labelId);
      if (scope.folder) params.set("folder", scope.folder);
      if (scope.category) params.set("category", scope.category);
      const firstAsked = searchAskedRef.current;
      const asked = scope.q && firstAsked && firstAsked.search === search ? firstAsked.q : null;
      if (scope.q) params.set("q", asked ?? scope.q);
      if (asked) params.set("exact", "1");
      if (pageToken) params.set("pageToken", pageToken);
      if (options?.fresh && !pageToken) params.set("refresh", "1");
      // The conversations this view shows, or last showed, that the screen
      // holds as Gmail sent them: those come back blank while unchanged.
      const held = heldRowsFor(listMemory.recall(view)?.messages ?? [], serverRowsRef.current);
      if (held.size > 0) params.set("known", knownThreadsParam(held.values()));
      const res = await gmailRequest.fetch(`/api/email?${params.toString()}`, { cache: "no-store" });
      if (requestId !== inboxRequestIdRef.current) return [];
      if (!res.ok) {
        const data = await res.json();
        if (!silent && requestId === inboxRequestIdRef.current) {
          setRequiresGoogleReconnect(data.code === "GOOGLE_REAUTH_REQUIRED");
          setError(data.error ?? "Failed to load inbox");
        }
        return [];
      }
      const data = await res.json();
      if (requestId !== inboxRequestIdRef.current) return [];
      if (!pageToken && typeof data.historyId === "string") mailboxHistoryIdRef.current = data.historyId;
      // Handle both paginated { messages, nextPageToken } and legacy array responses
      const newMessages = fillKeptRows<InboxMessage>(data.messages ?? data, held);
      rememberServerRows(serverRowsRef.current, newMessages);
      if (options?.fresh && !pageToken) listSuppression.reconcile(suppressionSnapshot);
      // An answer can predate a read or star change made here since it was asked.
      const visibleMessages = listEdits.apply(
        newMessages.filter((message) => !listSuppression.isSuppressed(message))
      );
      const token: string | undefined = data.nextPageToken;
      const deferUpdates =
        deferInboxUpdatesRef.current ||
        pointerInListRef.current ||
        (messageListRef.current?.scrollTop ?? 0) > 4;
      if (
        !pageToken &&
        (options?.background || options?.quiet) &&
        deferUpdates &&
        knownInboxMessageIdsRef.current.size > 0 &&
        messagesViewRef.current === view
      ) {
        setError(null);
        setRequiresGoogleReconnect(false);
        setInboxRefreshTick((tick) => tick + 1);
        // Keep selection, scroll position and the rows under the pointer
        // stable. Rows take their newer read and star state where they are;
        // arrivals wait behind "Show new mail", and any other move waits until
        // the pointer leaves the list. Ordinary reading at the top, away from
        // the list, receives everything directly.
        if (wouldMoveRows(messagesRef.current, visibleMessages)) heldListChangesRef.current = true;
        setMessages((current) => refreshRowsInPlace(current, visibleMessages));
        setNewMailAvailable((pending) => pending || visibleMessages.some((message) => !knownInboxMessageIdsRef.current.has(message.id)));
        return newMessages;
      }
      if (!pageToken) {
        knownInboxMessageIdsRef.current = new Set(visibleMessages.map((message) => message.id));
        messagesViewRef.current = view;
        messagesHistoryIdRef.current = typeof data.historyId === "string" ? data.historyId : null;
        heldListChangesRef.current = false;
        setNewMailAvailable(false);
        // A search's first answer fixes what its later requests ask.
        if (!asked) {
          searchAskedRef.current =
            scope.q && typeof data.searchQuery === "string" ? { search: search ?? "", q: data.searchQuery } : null;
          setSearchPeople({ search: search ?? "", names: Array.isArray(data.searchPeople) ? data.searchPeople : [] });
        }
      } else {
        visibleMessages.forEach((message) => knownInboxMessageIdsRef.current.add(message.id));
      }

      if (pageToken) {
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          return [...prev, ...visibleMessages.filter((m) => !seen.has(m.id))];
        });
      } else {
        setMessages(visibleMessages);
        setInboxRefreshTick((tick) => tick + 1);
      }
      setNextPageToken(token);
      const dueAt =
        typeof data.nextSnoozeDueAt === "string" ? data.nextSnoozeDueAt : null;
      if (!pageToken) {
        setNextSnoozeDueAt(dueAt);
      }
      // A successful background refresh should heal a transient folder error
      // instead of leaving the error screen pinned until a full page reload.
      setError(null);
      setRequiresGoogleReconnect(false);
      return newMessages;
    } catch (err) {
      if (!silent && requestId === inboxRequestIdRef.current) {
        setRequiresGoogleReconnect(false);
        setError(err instanceof Error ? err.message : "Failed to load inbox");
      }
      return [];
    } finally {
      if (requestId === inboxRequestIdRef.current && !options?.background) {
        setLoading(false);
        setRefreshing(false);
        setLoadingMore(false);
      }
    }
  }, [gmailRequest, invalidateEmailCaches, listEdits, listMemory, listSuppression]);

  /** Apply Outbox as it now stands. An email that has left it is followed into
   * its conversation in the same render, so its reply never blinks out first. */
  const applyOutboxItems = useCallback((next: ScheduledEmail[]) => {
    const departed = departedOutboxItems(outboxItemsRef.current, next);
    outboxItemsRef.current = next;
    setOutboxItems(next);
    if (departed.length > 0) followDepartedOutboxItemsRef.current(departed);
  }, []);

  /** A change this screen made to Outbox (a send, a cancel) shows at once. Any
   * listing still in flight predates it, so that listing is retired. */
  const setOutbox = useCallback(
    (next: ScheduledEmail[]) => {
      outboxListingRef.current += 1;
      applyOutboxItems(next);
    },
    [applyOutboxItems]
  );

  /** True when Outbox answered; the list is applied only if no newer
   * listing or local change came after it. */
  const fetchOutbox = useCallback(async (): Promise<boolean> => {
    const listing = ++outboxListingRef.current;
    try {
      const res = await fetch("/api/email/outbox", { cache: "no-store" });
      if (!res.ok) return false;

      const data = (await res.json()) as ScheduledEmail[];
      if (!Array.isArray(data)) return false;
      // Answers can arrive out of order; only the newest request's counts.
      if (listing === outboxListingRef.current) applyOutboxItems(data);
      return true;
    } catch {
      // Keep background sync quiet.
      return false;
    }
  }, [applyOutboxItems]);

  /** Emails Outbox has just said it sent — at this screen's check, or by Send
   * now. They leave the list now, not at the next listing, and are followed
   * into their conversation whatever the list last said of them: a failed
   * reply sent by Retry was never "waiting". */
  const settleSentOutboxItems = useCallback((sent: readonly ScheduledEmail[]) => {
    if (sent.length === 0) return;
    const ids = new Set(sent.map((item) => item.id));
    outboxListingRef.current += 1;
    const next = outboxItemsRef.current.filter((item) => !ids.has(item.id));
    outboxItemsRef.current = next;
    setOutboxItems(next);
    followDepartedOutboxItemsRef.current([...sent]);
  }, []);

  /** Emails Outbox has just cancelled: they leave the list, unsent. */
  const forgetOutboxItems = useCallback((ids: readonly string[]) => {
    outboxListingRef.current += 1;
    const next = outboxItemsRef.current.filter((item) => !ids.includes(item.id));
    outboxItemsRef.current = next;
    setOutboxItems(next);
  }, []);

  /** A send Outbox has just accepted joins the list at once, so its reply is
   * in the conversation as the box empties; Outbox's own listing follows. */
  const trackQueuedOutboxItem = useCallback(
    (item: ScheduledEmail | null | undefined) => {
      if (item?.id && item.status && item.sendAt) {
        // The toolbar counts down from now, not from whenever it last ticked.
        setOutboxNow(Date.now());
        setOutbox([...outboxItemsRef.current.filter((existing) => existing.id !== item.id), item]);
      }
      void fetchOutbox();
    },
    [fetchOutbox, setOutbox]
  );

  function updateLandingReplies(next: (current: LandingReply[]) => LandingReply[]) {
    landingRepliesRef.current = next(landingRepliesRef.current);
    setLandingReplies(landingRepliesRef.current);
  }

  /** A read of the open conversation is in. A reply on its way into it gives
   * way to the sent email in the same render, so it never shows twice. A reply
   * Outbox still lists that the read already holds — sent a moment ago by the
   * worker or another screen — sends this screen to Outbox to confirm it. */
  function settleLandingReplies(thread: FullMessage[]) {
    const threadId = expandedThreadIdRef.current;
    if (!threadId) return;
    const landing = landingRepliesRef.current.filter((reply) => reply.item.threadId === threadId);
    const landed = matchSentReplies(
      landing.map((reply) => reply.item),
      thread,
      claimedSentIdsRef.current
    );
    if (landed.length > 0) {
      landed.forEach(({ messageId }) => claimedSentIdsRef.current.add(messageId));
      const ids = new Set(landed.map(({ outboxId }) => outboxId));
      setSentWriting((current) => withoutKeys(current, ids));
      updateLandingReplies((current) => current.filter((reply) => !ids.has(reply.item.id)));
      freshThreadUntilRef.current.set(threadId, Date.now() + FRESH_AFTER_LANDING_MS);
    }
    const listedHere = outboxItemsRef.current.filter((item) => item.threadId === threadId);
    if (
      listedHere.length > 0 &&
      matchSentReplies(listedHere, thread, claimedSentIdsRef.current).length > 0
    ) {
      void fetchOutbox();
    }
  }

  /** Re-read the open conversation past every cache — unless such a read is
   * already under way: a slow Gmail must get to answer one. */
  function requestFreshThreadRead() {
    const threadId = expandedThreadIdRef.current;
    if (!threadId || freshThreadReadsInFlightRef.current.has(threadId)) return;
    freshThreadReadsRef.current.add(threadId);
    setInboxRefreshTick((tick) => tick + 1);
  }

  const refreshCurrentInbox = useCallback(
    async (options?: {
      silent?: boolean;
      background?: boolean;
      fresh?: boolean;
      quiet?: boolean;
      /** The rows on screen belong to this view: they stay while Gmail is asked. */
      keepRows?: boolean;
    }) => {
      const silent = options?.silent ?? false;
      if (!silent) {
        setRefreshing(true);
        if (!options?.keepRows) setLoading(true);
      }

      // The list snapshot invalidates counts for changed Gmail history first.
      const messages = await fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, undefined, {
        silent, background: options?.background, fresh: options?.fresh, quiet: options?.quiet,
      });
      void refreshUnreadCounts();
      return messages;
    },
    [
      activeFolder,
      activeLabelId,
      activeTab,
      fetchInbox,
      refreshUnreadCounts,
      searchQuery,
    ]
  );

  const inboxScopeKey = emailListView(activeFolder, activeLabelId, activeTab, searchQuery);
  const lastVisibleInboxScopeRef = useRef<string | null>(null);
  useEffect(() => {
    // Activity resumes effects when Email returns. Keep the current list visible
    // during that refresh.
    if (lastVisibleInboxScopeRef.current === inboxScopeKey) {
      void refreshCurrentInbox({ silent: true, quiet: true });
      return;
    }
    lastVisibleInboxScopeRef.current = inboxScopeKey;
    heldListChangesRef.current = false;
    const remembered = listMemory.recall(inboxScopeKey);
    // A view not seen yet gets its loading state.
    if (!remembered) {
      void refreshCurrentInbox();
      return;
    }
    // A view seen before shows its last rows at once while Gmail is asked again.
    messagesViewRef.current = inboxScopeKey;
    // Changes are looked for from when these rows were read: a newer cursor
    // would hide mail that came since. Unknown means look again.
    messagesHistoryIdRef.current = remembered.historyId;
    mailboxHistoryIdRef.current = remembered.historyId;
    knownInboxMessageIdsRef.current = new Set(remembered.messages.map((message) => message.id));
    setMessages(remembered.messages);
    setNextPageToken(remembered.nextPageToken);
    setNextSnoozeDueAt(remembered.nextSnoozeDueAt);
    setNewMailAvailable(false);
    setLoading(false);
    void refreshCurrentInbox({ quiet: true, keepRows: true });
  }, [listMemory, refreshCurrentInbox, inboxScopeKey]);

  // What the list shows is what its view shows on return, edits included.
  useEffect(() => {
    messagesRef.current = messages;
    if (messagesViewRef.current === inboxScopeKey) {
      listMemory.remember(inboxScopeKey, {
        messages,
        nextPageToken,
        nextSnoozeDueAt,
        historyId: messagesHistoryIdRef.current,
      });
    }
  }, [inboxScopeKey, listMemory, messages, nextPageToken, nextSnoozeDueAt]);

  /* The pointer has left the list. Whatever an answer held back while it was
     there would have moved is asked for again and shown — once the list is at
     rest at its top, with nothing selected. */
  const handleListPointer = useCallback((inside: boolean) => {
    pointerInListRef.current = inside;
    if (
      inside ||
      !heldListChangesRef.current ||
      deferInboxUpdatesRef.current ||
      (messageListRef.current?.scrollTop ?? 0) > 4
    ) return;
    heldListChangesRef.current = false;
    void refreshCurrentInbox({ silent: true, quiet: true });
  }, [refreshCurrentInbox]);
  // The selection is cleared or the list shown again, from outside the list:
  // what was held back for them is caught up the same way.
  useEffect(() => {
    // A collapsed list is gone without ever reporting the pointer leaving it.
    if (emailListCollapsed) {
      pointerInListRef.current = false;
      return;
    }
    if (selectedEmailIds.length === 0 && !pointerInListRef.current) handleListPointer(false);
  }, [emailListCollapsed, handleListPointer, selectedEmailIds]);

  /* One full-thread request drives every reading surface. The previous path
     separately fetched the selected body, thread summaries, and full thread,
     then prefetched another 24 resources after 120ms; that background storm
     competed with the click the user was waiting on and was duplicated across
     warm serverless instances. Hover now warms this same full-thread cache. */
  useOpenThreadSync({
    threadId: expandedThreadId,
    refreshTick: inboxRefreshTick,
    fetchThread: fetchThreadFull,
    onSynced: (fetched) => {
      const data = fetched.filter(
        (message) => !(message.draftId && removedDraftIdsRef.current.has(message.draftId))
      );
      setThreadFullMessages(data);
      settleLandingReplies(data);
      setThreadMessages(toThreadHistoryMessages(data));
      setExpandedMessageId((current) =>
        resolveActiveThreadMessageId(data, current)
      );
      /* Reply, forward and the meta actions all read `expandedMsg`, so keeping
         it on the thread's newest message is what stops the reply card from
         answering whoever happened to be newest when the thread was opened.
         Judged now, as of this sync: React runs the updater later, by when a
         draft resumed from this very thread may already be in the card. */
      const draftInProgress =
        // An AI write in progress is a draft too, even before its first word,
        // and so is a Gmail draft in the card: Send answers its recipient.
        Boolean(quickReplyPlainBodyRef.current) ||
        replyCardAi.isWriting() ||
        Boolean(quickReplyDraftBindingRef.current);
      setExpandedMsg((current) =>
        resolveThreadActionMessage(data, current, { draftInProgress })
      );
      setLoadingBody(false);
      setError(null);
      void resumeThreadDraftInReplyCard(data);
    },
    onError: (error) => {
      setLoadingBody(false);
      if (threadFullMessages.length === 0) {
        setError(error instanceof Error ? error.message : "Failed to load thread");
      }
    },
  });

  useEffect(() => {
    void fetchOutbox();
  }, [fetchOutbox]);

  function handleRefresh() {
    // The rows stay on screen while Gmail is asked; the button shows the wait.
    void refreshCurrentInbox({ fresh: true, keepRows: messages.length > 0 });
  }

  useEffect(() => {
    fetch("/api/email/labels")
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data)) setLabels(data);
      })
      .catch(() => setLabels([]));
  }, []);

  // Check if HubSpot is configured
  useEffect(() => {
    fetch("/api/integrations/hubspot")
      .then((r) => r.json())
      .then((d) => setHubspotConfigured(d.configured === true))
      .catch(() => setHubspotConfigured(false));
  }, []);

  // Load CRM context only when the user asks for the HubSpot popover. Eagerly
  // doing this for every selected email fanned one row click into profile,
  // company, deal, activity and participant calls even while the popover was
  // closed, which both slowed reading and exhausted HubSpot's per-second limit.
  useEffect(() => {
    if (!hubspotConfigured || !hubspotCounterparty?.email) {
      setHubspotProfile(null);
      setHubspotProfileError(null);
      setHubspotProfileResolvedEmail(null);
      setSelectedAssoc(new Set());
      setParticipantsToAdd(new Set());
      setAssocQuery("");
      setContactResults([]);
      setCompanyResults([]);
      setDealResults([]);
      setAssocSearchError(null);
      setCreateCompanyError(null);
      setSuggestError(null);
      setSuggestReasons({});
      return;
    }
    const cleanEmail = hubspotCounterparty.email.trim().toLowerCase();
    // Unreachable given the hubspotCounterparty?.email guard above; kept
    // defensively. If that guard changes, add the association-state resets
    // here too.
    if (!cleanEmail) {
      setHubspotProfile(null);
      setHubspotProfileError(null);
      setHubspotProfileResolvedEmail(null);
      return;
    }
    if (!hubspotOpen) {
      setHubspotProfile(null);
      setHubspotProfileError(null);
      setHubspotProfileResolvedEmail(null);
      return;
    }
    let cancelled = false;
    setHubspotProfile(null);
    setHubspotProfileError(null);
    setHubspotProfileResolvedEmail(null);
    setSelectedAssoc(new Set());
    setParticipantsToAdd(new Set());
    setAssocQuery("");
    setContactResults([]);
    setCompanyResults([]);
    setDealResults([]);
    setAssocSearchError(null);
    setCreateCompanyError(null);
    setSuggestError(null);
    setSuggestReasons({});
    const cachedProfile = hubspotProfileCacheRef.current.get(cleanEmail);
    if (cachedProfile) {
      setHubspotProfile(cachedProfile);
      setHubspotProfileResolvedEmail(cleanEmail);
      return;
    }
    fetch(`/api/integrations/hubspot/contact?email=${encodeURIComponent(cleanEmail)}`)
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          const message =
            (body && typeof body.error === "string" && body.error) ||
            `HubSpot contact lookup failed (${res.status})`;
          throw new Error(message);
        }
        return res.json() as Promise<HubSpotContactProfile>;
      })
      .then((data) => {
        if (cancelled) return;
        hubspotProfileCacheRef.current.set(cleanEmail, data);
        setHubspotProfile(data);
        setHubspotProfileError(null);
        setHubspotProfileResolvedEmail(cleanEmail);
      })
      .catch((err: unknown) => {
        // Nothing fails silently: log it AND surface it, and distinguish this
        // from "no data / not a contact" (found === false is valid, non-error data).
        console.error("HubSpot contact profile fetch failed:", err);
        if (cancelled) return;
        setHubspotProfile(null);
        setHubspotProfileError(err instanceof Error ? err.message : "Failed to load HubSpot contact");
        // Participant matching may still work even when the richer profile is
        // unavailable, but it should start only after this request settles.
        setHubspotProfileResolvedEmail(cleanEmail);
      });
    return () => {
      cancelled = true;
    };
    // Depend on the counterparty's email, not the whole `hubspotCounterparty`
    // object — a new object identity (same email) would otherwise refetch the
    // profile needlessly whenever the resolve effect above re-runs.
  }, [hubspotConfigured, hubspotCounterparty?.email, hubspotOpen]);

  // Associations search: debounced 250ms, contact + company + deal in parallel. Only runs
  // while the Associations section is open and the query is non-empty — errors
  // are surfaced to `assocSearchError`, never swallowed into an empty result set.
  useEffect(() => {
    const q = assocQuery.trim();
    if (!assocOpen || !q) {
      setContactResults([]);
      setCompanyResults([]);
      setDealResults([]);
      setAssocSearching(false);
      setAssocSearchError(null);
      return;
    }
    let cancelled = false;
    setAssocSearching(true);
    setAssocSearchError(null);
    const t = setTimeout(async () => {
      try {
        const search = async <T,>(type: "contact" | "company" | "deal"): Promise<T[]> => {
          const res = await fetch(
            `/api/integrations/hubspot/search?type=${type}&q=${encodeURIComponent(q)}`
          );
          const body = await res.json().catch(() => null);
          if (!res.ok) {
            throw new Error(
              (body && typeof body.error === "string" && body.error) ||
                `${type} search failed (${res.status})`
            );
          }
          return body?.results ?? [];
        };
        const [contacts, companies, deals] = await Promise.allSettled([
          search<{ id: string; name: string; email: string | null }>("contact"),
          search<{ id: string; name: string; domain: string | null }>("company"),
          search<{ id: string; name: string; stage: string }>("deal"),
        ]);
        if (cancelled) return;
        setContactResults(contacts.status === "fulfilled" ? contacts.value : []);
        setCompanyResults(companies.status === "fulfilled" ? companies.value : []);
        setDealResults(deals.status === "fulfilled" ? deals.value : []);

        const failures = [
          ["Contact", contacts],
          ["Company", companies],
          ["Deal", deals],
        ] as const;
        const messages = failures.flatMap(([label, outcome]) => {
          if (outcome.status === "fulfilled") return [];
          const detail = outcome.reason instanceof Error ? outcome.reason.message : "";
          return [
            /429|RATE_LIMIT|secondly limit/i.test(detail)
              ? `${label} search is temporarily rate-limited`
              : `${label} search failed`,
          ];
        });
        setAssocSearchError(
          messages.length ? `${messages.join("; ")}. Other results are still shown.` : null
        );
      } catch (err) {
        if (cancelled) return;
        console.error("HubSpot association search failed:", err);
        setAssocSearchError(err instanceof Error ? err.message : "Search failed");
        setContactResults([]);
        setCompanyResults([]);
        setDealResults([]);
      } finally {
        if (!cancelled) setAssocSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [assocQuery, assocOpen]);

  // A note beside Outbox says its piece, then goes.
  useEffect(() => {
    if (!outboxNotice) return;
    const timer = window.setTimeout(() => setOutboxNotice(null), 8_000);
    return () => window.clearTimeout(timer);
  }, [outboxNotice]);

  const hasQueuedOutbox = outboxItems.some((item) => item.status === "queued");
  useEffect(() => {
    if (!hasQueuedOutbox) return;

    // Read the time at once: the clock last ticked whenever Outbox last held
    // mail, so a new send would otherwise count down from a stale minute.
    const firstTick = window.setTimeout(() => setOutboxNow(Date.now()), 0);
    const intervalId = window.setInterval(() => {
      setOutboxNow(Date.now());
    }, 1000);

    return () => {
      window.clearTimeout(firstTick);
      window.clearInterval(intervalId);
    };
    // A listing replaces the items. Depending on that array would restart this
    // clock before it ticks, freezing the visible send countdown.
  }, [hasQueuedOutbox]);

  /* Outbox sends an email once its undo minute is over. The screen sleeps
     until the first one is due and asks then, instead of asking every second
     all minute long; the scheduled worker sends it anyway if the screen is
     closed. Restarted whenever what is waiting, or when it is due, changes. */
  const outboxWaitKey = outboxItems
    .filter((item) => item.status === "queued" || item.status === "sending")
    .map((item) => `${item.id}:${item.status}:${item.sendAt}:${item.nextRetryAt ?? ""}`)
    .join("|");
  useEffect(() => {
    if (!outboxWaitKey) return;
    let stopped = false;
    let timer: number | undefined;

    function schedule() {
      const delay = nextOutboxCheckDelay(outboxItemsRef.current, Date.now());
      if (!stopped && delay !== null) timer = window.setTimeout(() => void check(), delay);
    }

    async function check() {
      if (!outboxProcessInFlightRef.current) {
        outboxProcessInFlightRef.current = true;
        try {
          const res = await fetch("/api/email/outbox/process", { method: "POST" });
          const data = res.ok
            ? ((await res.json().catch(() => null)) as { items?: ScheduledEmail[] } | null)
            : null;
          // What this check sent is followed in now, not at the next listing.
          settleSentOutboxItems((data?.items ?? []).filter((item) => item.status === "sent"));
        } catch {
          // Offline for a moment: the next check asks again.
        } finally {
          outboxProcessInFlightRef.current = false;
        }
      }
      if (stopped) return;
      await fetchOutbox();
      schedule();
    }

    schedule();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [fetchOutbox, outboxWaitKey, settleSentOutboxItems]);

  /* However an email leaves Outbox — this screen's check, Send now, the
     scheduled worker, another screen — it is followed into its conversation at
     once, rather than at the next mail check half a minute later. Kept current
     after each render, for `applyOutboxItems` to call. */
  useEffect(() => {
    followDepartedOutboxItemsRef.current = (departed) => {
      // Each email leaves Outbox once, however many listings or answers say so.
      const leaving = departed.filter((item) => !followedOutboxIdsRef.current.has(item.id));
      if (leaving.length === 0) return;
      leaving.forEach((item) => followedOutboxIdsRef.current.add(item.id));
      // With an Undo still waiting on Outbox, its answer decides: sent or not.
      const canceling = (item: ScheduledEmail) => cancelingOutboxIdsRef.current.has(item.id);
      const sent = leaving.filter((item) => !canceling(item));
      setSentWriting((current) => withoutKeys(current, sent.map((item) => item.id)));
      // Replies to the open conversation stay on screen until it shows them;
      // one it shows already needs nothing more.
      const here = leaving.filter((item) => item.threadId && item.threadId === expandedThreadId);
      const shown = matchSentReplies(here, threadFullMessages, claimedSentIdsRef.current);
      shown.forEach(({ messageId }) => claimedSentIdsRef.current.add(messageId));
      const shownIds = new Set(shown.map(({ outboxId }) => outboxId));
      const departedAt = Date.now();
      const landing = here
        .filter((item) => !shownIds.has(item.id))
        .map((item) => ({ item, departedAt, canceling: canceling(item) }));
      if (landing.length > 0) updateLandingReplies((current) => [...current, ...landing]);
      if (shownIds.size > 0 && expandedThreadId) {
        freshThreadUntilRef.current.set(expandedThreadId, departedAt + FRESH_AFTER_LANDING_MS);
      }
      // What was sent is read into its conversation and the list at once.
      if (sent.length > 0) {
        if (landing.some((reply) => !reply.canceling)) requestFreshThreadRead();
        void refreshCurrentInbox({ silent: true, fresh: true });
      }
    };
  });

  /* Until a re-read shows the sent email, keep re-reading; past the grace
     period the reply stops being shown and the next refresh has the rest. */
  const recheckLandingReplies = useEffectEvent(() => {
    const now = Date.now();
    // One waiting on Undo's answer stays until the answer settles it.
    updateLandingReplies((current) =>
      current.filter(
        (reply) =>
          reply.canceling ||
          (reply.item.threadId === expandedThreadId && now - reply.departedAt < LANDING_GIVE_UP_MS)
      )
    );
    // Re-read only while a sent reply still has to arrive in this thread.
    if (
      landingRepliesRef.current.some(
        (reply) => !reply.canceling && reply.item.threadId === expandedThreadId
      )
    ) {
      requestFreshThreadRead();
    }
  });
  const hasLandingReplies = landingReplies.length > 0;
  useEffect(() => {
    if (!hasLandingReplies) return;
    const timer = window.setInterval(() => recheckLandingReplies(), LANDING_RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [hasLandingReplies]);

  useEffect(() => {
    const refreshIfVisible = async () => {
      if (document.visibilityState !== "visible" || loading || refreshing || loadingMore ||
        backgroundRefreshRef.current || actionPendingRef.current || bulkActionLoading || gmailRequest.isCoolingDown() ||
        Date.now() < nextBackgroundCheckRef.current) return;
      /* Ask about any change every 30 seconds and on return to the window. In
         between, ask only about new inbox mail: Motion's own draft saves and
         triage are changes too, and must not reload the list every beat. Beats
         run a little late by varying amounts, so allow half a beat of slack. */
      const fullCheck = Date.now() - lastFullCheckRef.current >= INBOX_AUTO_REFRESH_MS - INBOX_ARRIVALS_CHECK_MS / 2;
      const historyId = mailboxHistoryIdRef.current;
      // A list that never loaded has no history to compare; only the full check retries it.
      if (!historyId && !fullCheck) return;
      // A check never holds off the next beat or hover warm-ups; only actions and errors do.
      backgroundRefreshRef.current = true;
      if (fullCheck) lastFullCheckRef.current = Date.now();
      const loadsBefore = inboxRequestIdRef.current;
      try {
        if (historyId) {
          const scope = fullCheck ? "" : "&scope=arrivals";
          const response = await gmailRequest.fetch(`/api/email/changes?historyId=${encodeURIComponent(historyId)}${scope}`);
          if (!response.ok) {
            nextBackgroundCheckRef.current = Date.now() + 60_000;
            return;
          }
          const result = await response.json();
          if (!result.changed) {
            // Heal a missed/transient badge response even if no newer mail arrives.
            // Stamped on the attempt too, so a failing badge isn't re-asked every beat.
            if (Date.now() - lastCountsRefreshRef.current >= 120_000) {
              lastCountsRefreshRef.current = Date.now();
              void refreshUnreadCounts();
            }
            return;
          }
        }
        /* A list load that started during this check (Refresh, a folder change)
           brings its own cursor. Replacing it with a background load would also
           leave that load's spinner, and with it every later check, stuck. */
        if (inboxRequestIdRef.current !== loadsBefore) return;
        await refreshCurrentInbox({ silent: true, background: true, fresh: true });
        // The list didn't load, so every beat would ask again: retry at the 30-second pace.
        if (historyId && mailboxHistoryIdRef.current === historyId) {
          nextBackgroundCheckRef.current = Date.now() + INBOX_AUTO_REFRESH_MS;
        }
      } catch {
        nextBackgroundCheckRef.current = Date.now() + 60_000;
      } finally {
        backgroundRefreshRef.current = false;
      }
    };
    const onTick = () => { void refreshIfVisible(); };
    const onResume = () => {
      // A tab switch fires both visibilitychange and focus: one full check covers them.
      if (Date.now() - lastFullCheckRef.current < 2_000) return;
      lastFullCheckRef.current = 0;
      void refreshIfVisible();
    };
    const intervalId = window.setInterval(onTick, INBOX_ARRIVALS_CHECK_MS);
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [bulkActionLoading, gmailRequest, loading, loadingMore, refreshCurrentInbox, refreshUnreadCounts, refreshing]);

  // Snooze due-poll: refresh precisely when the next snoozed thread becomes due.
  useEffect(() => {
    if (!nextSnoozeDueAt) return;
    const dueTs = Date.parse(nextSnoozeDueAt);
    if (!Number.isFinite(dueTs)) return;
    const delay = Math.max(dueTs - Date.now() + 500, 1_000);
    const capped = Math.min(delay, 30 * 60_000);
    const timerId = window.setTimeout(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      void refreshCurrentInbox({ silent: true, quiet: true });
    }, capped);
    return () => window.clearTimeout(timerId);
  }, [nextSnoozeDueAt, refreshCurrentInbox]);

  // Infinite-scroll: auto-load the next page when the sentinel scrolls into view.
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    if (!nextPageToken) return;
    const sentinel = loadMoreSentinelRef.current;
    const root = messageListRef.current;
    if (!sentinel || !root) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry?.isIntersecting) return;
        if (loading || loadingMore || refreshing) return;
        if (lastFiredPageTokenRef.current === nextPageToken) return;
        lastFiredPageTokenRef.current = nextPageToken;
        setLoadingMore(true);
        void fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, nextPageToken);
      },
      { root, rootMargin: "200px 0px", threshold: 0 }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    activeFolder,
    activeLabelId,
    activeTab,
    emailListCollapsed,
    fetchInbox,
    loading,
    loadingMore,
    nextPageToken,
    refreshing,
    searchQuery,
  ]);

  /** Logs every email in the open thread to HubSpot. The server loads the thread
   * from Gmail and skips emails HubSpot already has, so clicking again after a
   * new reply only adds what's missing. */
  async function handleLogThreadToHubSpot() {
    if (hubspotLogging || !hubspotMessage || !hubspotCounterparty?.email) return;
    const threadId = hubspotMessage.threadId;
    const newContacts = tickedPeopleToAdd(emailParticipants, participantsToAdd);
    setHubspotLogging(true);
    setHubspotResult(null);
    try {
      const res = await fetch("/api/integrations/hubspot/thread", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId,
          myEmail,
          counterpartyEmail: hubspotCounterparty.email,
          associations: Array.from(selectedAssoc).map((key) => {
            const [objectType, objectId] = key.split(":");
            return { objectType, objectId };
          }),
          newContacts,
          skipMessageIds: Array.from(hubspotLoggedMessageIdsRef.current),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setHubspotResult({
          threadId,
          text: (data && typeof data.error === "string" && data.error) || "Failed to log",
        });
        return;
      }
      const result = data as ThreadLogResult;
      for (const entry of result.logged) hubspotLoggedMessageIdsRef.current.add(entry.messageId);
      // A successful run means every ticked person is in HubSpot. Show them as
      // contacts now, cached lookups included: search lags a fresh contact, so a
      // re-lookup would still say "Not in HubSpot" and invite a second add.
      const added = new Set(newContacts.map((contact) => contact.email));
      if (added.size) {
        const markAdded = (participants: HubSpotEmailParticipant[]) =>
          participants.map((participant) =>
            added.has(participant.email) ? { ...participant, status: "matched" as const } : participant
          );
        for (const [key, cached] of hubspotParticipantCacheRef.current) {
          hubspotParticipantCacheRef.current.set(key, markAdded(cached));
        }
        setEmailParticipants(markAdded);
        // Only the addresses this run actually sent — not the whole set — so a
        // tick made on another row while the request was in flight survives.
        setParticipantsToAdd((previous) => {
          const next = new Set(previous);
          for (const email of added) next.delete(email);
          return next;
        });
      }
      setHubspotResult({ threadId, text: describeThreadLogResult(result) });
    } catch {
      setHubspotResult({ threadId, text: "Failed to log" });
    } finally {
      setHubspotLogging(false);
    }
  }

  // Recovered from the deleted hubspot-sidebar.tsx's handleCreateContact (git
  // show 3964bc6:src/components/hubspot-sidebar.tsx): same POST endpoint/body
  // shape, same name-split heuristic (now via the already-existing formatSender
  // helper instead of re-inlining its regex), then a refetch of the profile so
  // the popover flips from the "Add to HubSpot" CTA to the real contact data.
  async function handleCreateHubSpotContact() {
    if (!hubspotMessage || hubspotCreatingContact) return;
    const cleanEmail = hubspotCounterparty?.email ?? "";
    if (!cleanEmail) return;
    // Guards against the user switching to a different message (or the
    // resolved counterparty changing) while the create+refetch round-trip is
    // in flight (would otherwise apply a stale response to the now-open
    // contact's profile). Reads the ref, not the `hubspotCounterparty` state
    // closed over above, so it sees the value as of right now rather than the
    // value from whenever this function was created.
    const isStale = () => hubspotCounterpartyRef.current?.email !== cleanEmail;

    setHubspotCreatingContact(true);
    setHubspotProfileError(null);
    try {
      const fullName = hubspotCounterparty?.name ?? "";
      const [firstName, ...lastParts] = fullName.split(" ").filter(Boolean);

      const res = await fetch("/api/integrations/hubspot/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: cleanEmail,
          firstName: firstName || undefined,
          lastName: lastParts.join(" ") || undefined,
        }),
      });
      const created = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          (created && typeof created.error === "string" && created.error) ||
            `Failed to create HubSpot contact (${res.status})`
        );
      }

      const profileRes = await fetch(
        `/api/integrations/hubspot/contact?email=${encodeURIComponent(cleanEmail)}`
      );
      const profileBody = await profileRes.json().catch(() => null);
      if (!profileRes.ok) {
        throw new Error(
          (profileBody && typeof profileBody.error === "string" && profileBody.error) ||
            `HubSpot contact lookup failed (${profileRes.status})`
        );
      }

      if (isStale()) return;
      const profile = profileBody as HubSpotContactProfile;
      hubspotProfileCacheRef.current.set(cleanEmail, profile);
      hubspotParticipantCacheRef.current.clear();
      setHubspotProfile(profile);
      setHubspotProfileError(null);
      setHubspotProfileResolvedEmail(cleanEmail);
    } catch (err) {
      console.error("HubSpot create contact failed:", err);
      if (!isStale()) {
        setHubspotProfileError(err instanceof Error ? err.message : "Failed to create HubSpot contact");
      }
    } finally {
      setHubspotCreatingContact(false);
    }
  }

  /** Ask the assistant which of the currently-listed records this email relates
   * to, then PRE-TICK them (never auto-log). The candidate list we send is the
   * same one on screen, so a suggestion can only ever be a record that exists. */
  async function handleSuggestAssociations() {
    if (!hubspotMessage || suggesting) return;
    const contacts = contactResults.filter((contact) => contact.id !== hubspotProfile?.contact?.id);
    const preDeals = hubspotProfile?.deals ?? [];
    const companies = [
      ...(hubspotProfile?.company ? [hubspotProfile.company] : []),
      ...companyResults.filter((c) => c.id !== hubspotProfile?.company?.id),
    ];
    const deals = [
      ...preDeals.map((d) => ({ id: d.id, name: d.name, stage: d.stage })),
      ...dealResults.filter((d) => !preDeals.some((p) => p.id === d.id)),
    ];

    setSuggesting(true);
    setSuggestError(null);
    try {
      const res = await fetch("/api/integrations/hubspot/suggest-associations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: hubspotMessage.subject,
          body: hubspotMessage.body?.substring(0, 1500) ?? hubspotMessage.snippet,
          contacts,
          companies,
          deals,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          (data && typeof data.error === "string" && data.error) ||
            `Couldn't suggest tags (${res.status})`
        );
      }
      const suggestions: Array<{ objectType: "contact" | "company" | "deal"; objectId: string; reason: string }> =
        data?.suggestions ?? [];
      if (!suggestions.length) {
        setSuggestError("No confident match — pick manually.");
        setSuggestReasons({});
        return;
      }
      setSelectedAssoc((prev) => {
        const next = new Set(prev);
        suggestions.forEach((s) => next.add(`${s.objectType}:${s.objectId}`));
        return next;
      });
      setSuggestReasons(
        Object.fromEntries(suggestions.map((s) => [`${s.objectType}:${s.objectId}`, s.reason]))
      );
    } catch (err) {
      console.error("HubSpot suggest-associations failed:", err);
      setSuggestError(err instanceof Error ? err.message : "Couldn't suggest tags");
    } finally {
      setSuggesting(false);
    }
  }

  function toggleAssociation(objectType: "contact" | "company" | "deal", id: string) {
    setSelectedAssoc((prev) => {
      const next = new Set(prev);
      const key = `${objectType}:${id}`;
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleParticipantToAdd(email: string) {
    setParticipantsToAdd((prev) => {
      const next = new Set(prev);
      if (next.has(email)) next.delete(email);
      else next.add(email);
      return next;
    });
  }

  async function handleCreateCompany(name: string) {
    if (!name.trim() || creatingCompany) return;
    const cpEmail = hubspotCounterparty?.email ?? "";
    // Guards against the user switching to a different message (or the
    // resolved counterparty changing) while the create round-trip is in
    // flight (would otherwise associate the just-created company with the
    // wrong message's association state). Reads the ref, not the
    // `hubspotCounterparty` state closed over above, so it sees the value as
    // of right now rather than the value from whenever this function was
    // created. Mirrors handleCreateHubSpotContact's guard above.
    const isStale = () => hubspotCounterpartyRef.current?.email !== cpEmail;
    setCreatingCompany(true);
    setCreateCompanyError(null);
    try {
      const res = await fetch("/api/integrations/hubspot/company", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(
          (body && typeof body.error === "string" && body.error) || `Failed to create company (${res.status})`
        );
      }
      const company = body.company as { id: string; name: string; domain: string | null };
      if (isStale()) return;
      setCompanyResults((prev) => [company, ...prev.filter((c) => c.id !== company.id)]);
      setSelectedAssoc((prev) => new Set(prev).add(`company:${company.id}`));
    } catch (err) {
      console.error("HubSpot create company failed:", err);
      setCreateCompanyError(err instanceof Error ? err.message : "Failed to create company");
    } finally {
      setCreatingCompany(false);
    }
  }

  async function handleOutboxAction(
    id: string,
    action: "cancel" | "send_now" | "retry"
  ) {
    if (outboxActionLoading) return;
    setOutboxActionError(null);
    setOutboxActionLoading(`${action}:${id}`);
    try {
      if (action === "cancel") await cancelOutboxItem(id);
      else await sendOutboxItem(id, action);
    } finally {
      setOutboxActionLoading(null);
    }
  }

  async function sendOutboxItem(id: string, action: "send_now" | "retry") {
    try {
      const res = await fetch(`/api/email/outbox/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json().catch(() => null)) as
        | (ScheduledEmail & { error?: string })
        | null;
      if (!res.ok) {
        setOutboxActionError(data?.error ?? "Failed to update scheduled email");
      } else if (data?.status === "sent") {
        // Gmail has it, so its conversation can show it now.
        settleSentOutboxItems([data]);
      }
    } catch (err) {
      setOutboxActionError(
        err instanceof Error ? err.message : "Failed to update scheduled email"
      );
    }
    await fetchOutbox();
  }

  /** Undo or Cancel. Only Outbox knows whether the email had already gone, so
   * only its answer decides — asked again if an answer is lost, since asking
   * twice answers the same. */
  async function cancelOutboxItem(id: string) {
    // Until Outbox answers, a listing can't say whether it left sent or cancelled.
    cancelingOutboxIdsRef.current.add(id);
    const answer = await askOutboxToCancel(id);
    if (answer.outcome === "cancelled") {
      cancelingOutboxIdsRef.current.delete(id);
      // Leaving Outbox this way is no send: there is nothing to follow in.
      followedOutboxIdsRef.current.add(id);
      forgetOutboxItems([id]);
      updateLandingReplies((current) => current.filter((reply) => reply.item.id !== id));
      keepCanceledReply(id);
      await fetchOutbox();
      return;
    }
    if (answer.outcome === "too-late") {
      // It is going, or gone: followed in as sent.
      followUndoneTooLate(id);
      setOutboxActionError(answer.message);
      await fetchOutbox();
      return;
    }
    // Outbox couldn't be asked. Still listed, nothing changed: Undo can be
    // tried again. Otherwise whether it went is unknown, so the writing is
    // kept as a draft — never put back in the box as if it surely wasn't sent.
    const listed = await fetchOutbox();
    if (listed && outboxItemsRef.current.some((item) => item.id === id)) {
      cancelingOutboxIdsRef.current.delete(id);
      setOutboxActionError(`Couldn't reach Outbox to cancel it: ${answer.message}`);
      return;
    }
    cancelingOutboxIdsRef.current.delete(id);
    updateLandingReplies((current) => current.filter((reply) => reply.item.id !== id));
    keepUnconfirmedReply(id);
    // If it did go, the next read of its conversation has it.
    requestFreshThreadRead();
    void refreshCurrentInbox({ silent: true, fresh: true });
  }

  /** Ask Outbox to cancel; ask again, a little later each time, when the
   * answer is lost or Outbox stumbles. Cancelling twice answers the same. */
  async function askOutboxToCancel(
    id: string
  ): Promise<{ outcome: "cancelled" | "too-late" | "unknown"; message: string }> {
    let message = "Failed to cancel the email";
    for (let attempt = 0; ; attempt += 1) {
      try {
        const res = await fetch(`/api/email/outbox/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "cancel" }),
        });
        if (res.ok) return { outcome: "cancelled", message: "" };
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        message = data?.error ?? message;
        if (res.status === 409) return { outcome: "too-late", message };
      } catch (error) {
        message = error instanceof Error ? error.message : message;
      }
      const wait = CANCEL_RETRY_WAITS_MS[attempt];
      if (wait === undefined) return { outcome: "unknown", message };
      await new Promise((resolve) => window.setTimeout(resolve, wait));
    }
  }

  /** An Undo Outbox couldn't confirm: the reply may have gone. Its writing is
   * kept as a draft in its conversation, with word to check Sent first —
   * never put back in the box as though it surely wasn't sent. */
  function keepUnconfirmedReply(id: string) {
    const writing = sentWriting.get(id);
    setSentWriting((current) => withoutKeys(current, [id]));
    setOutboxActionError(
      "Couldn't confirm the Undo. Check Sent before sending this reply again" +
        (writing ? " — it's kept as a draft in its conversation." : ".")
    );
    if (writing) void keepCanceledReplyAsDraft(writing, { unconfirmed: true });
  }

  /** Undo came too late: Outbox had already handed the reply to Gmail. If it
   * has left the list it is followed in as sent; if not, it is followed in
   * when it does. */
  function followUndoneTooLate(id: string) {
    cancelingOutboxIdsRef.current.delete(id);
    if (!followedOutboxIdsRef.current.has(id)) return;
    setSentWriting((current) => withoutKeys(current, [id]));
    if (landingRepliesRef.current.some((reply) => reply.item.id === id)) {
      updateLandingReplies((current) =>
        current.map((reply) =>
          reply.item.id === id ? { ...reply, canceling: false, departedAt: Date.now() } : reply
        )
      );
      requestFreshThreadRead();
    }
    void refreshCurrentInbox({ silent: true, fresh: true });
  }

  /** Undo keeps what was written: back in the reply box it came from when
   * that box is free, or else as a Gmail draft in its conversation — never
   * over writing done since, and never dropped. */
  function keepCanceledReply(id: string) {
    const writing = sentWriting.get(id);
    if (!writing) return;
    setSentWriting((current) => withoutKeys(current, [id]));
    const boxFree =
      writing.threadId === expandedThreadIdRef.current &&
      !quickReplyPlainBodyRef.current &&
      quickReplyAttachments.length === 0 &&
      !replyCardAi.hold &&
      !replyCardAi.isWriting();
    if (boxFree) {
      setQuickReplyDraft(writing.html);
      setQuickReplyAttachments(writing.attachments);
      if (writing.hold) replyCardAi.adoptHold(writing.hold);
      setQuickReplyResult(null);
      return;
    }
    void keepCanceledReplyAsDraft(writing);
  }

  async function keepCanceledReplyAsDraft(
    writing: {
      threadId: string;
      html: string;
      attachments: File[];
      envelope: ReplyCardEnvelope;
    },
    options: { unconfirmed?: boolean } = {}
  ) {
    const form = () =>
      replyDraftForm(writing.envelope, `${writing.html}${writing.envelope.tail}`, writing.attachments, {
        update: false,
      });
    const saved = await saveReplyDraft(null, { update: form, create: form });
    const here = writing.threadId === expandedThreadIdRef.current;
    if (options.unconfirmed) {
      // The warning to check Sent is already showing; a failure joins it.
      if (!saved.ok) setOutboxActionError(`Couldn't confirm the Undo, or save it as a draft: ${saved.message}`);
      else if (here) requestFreshThreadRead();
      return;
    }
    if (!saved.ok) {
      const message = `Not sent, and it couldn't be saved as a draft: ${saved.message}`;
      if (here) setQuickReplyResult({ ok: false, message });
      else setOutboxActionError(message);
      return;
    }
    if (here) {
      setQuickReplyResult({ ok: true, message: "Not sent. It's saved as a draft in this conversation." });
      requestFreshThreadRead();
    } else {
      setOutboxNotice("Not sent. It's saved as a draft in its conversation.");
    }
  }

  async function handleCreateTaskFromMessage(msg: InboxMessage) {
    if (taskCreationState[msg.id] === "pending") return;

    setTaskCreationState((prev) => ({ ...prev, [msg.id]: "pending" }));
    try {
      const fullThread =
        "body" in msg && typeof msg.body === "string"
          ? [msg as FullMessage]
          : await fetchThreadFull(msg.threadId);
      const fullMessage = fullThread.find((message) => message.id === msg.id);
      if (!fullMessage) {
        throw new Error("Could not load this email");
      }
      const subject = fullMessage.subject?.trim() || "(No subject)";
      const description = buildEmailTaskDescription({
        from: fullMessage.from,
        to: fullMessage.to,
        cc: fullMessage.cc,
        subject,
        date: fullMessage.date,
        threadId: fullMessage.threadId,
        body: fullMessage.body,
        snippet: fullMessage.snippet,
        attachments: fullMessage.attachments,
      });

      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: subject,
          description,
          priority: 3,
          source: "email",
          source_ref: msg.id,
        }),
      });

      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data && typeof data === "object" && "error" in data && typeof data.error === "string"
          ? data.error : "Failed to create task");
      }
      if (data && typeof data === "object" && "id" in data && typeof data.id === "string" && "title" in data && typeof data.title === "string") {
        setCreatedEmailTasks((previous) => ({ ...previous, [msg.id]: data as Task }));
      }
      setTaskCreationState((prev) => ({ ...prev, [msg.id]: "done" }));
      setTimeout(() => {
        setTaskCreationState((prev) => {
          if (prev[msg.id] !== "done") return prev;
          const next = { ...prev };
          delete next[msg.id];
          return next;
        });
      }, 3500);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to create task";
      setTaskCreationState((prev) => ({ ...prev, [msg.id]: message }));
      setTimeout(() => {
        setTaskCreationState((prev) => {
          if (prev[msg.id] === "pending" || prev[msg.id] === "done") return prev;
          const next = { ...prev };
          delete next[msg.id];
          return next;
        });
      }, 5000);
    }
  }

  function resetExpandedThread(options?: { keepListVisibility?: boolean }) {
    replyCardAi.cancel();
    setExpandedThreadId(null);
    setExpandedRowMessageId(null);
    setExpandedMessageId(null);
    setHubspotMessageId(null);
    setExpandedMsg(null);
    setThreadMessages([]);
    setThreadFullMessages([]);
    setLoadingBody(false);
    setInviteResponseLoading(null);
    setInviteResponseResult(null);
    if (!options?.keepListVisibility) setEmailListCollapsed(false);
  }

  async function flushQuickReplyDraftBeforeNavigation(): Promise<boolean> {
    if (replyCardAi.releasingHold || quickReplyDiscardingRef.current) return false;
    // An unfinished AI reply is not the user's draft. Stop it before anything
    // else runs — a chunk could otherwise land in the next message's card — and
    // save only what they had typed before asking.
    const typedBeforeAi = replyCardAi.cancel();
    const draftHtml = typedBeforeAi ?? quickReplyDraft;
    if (!htmlToPlainText(draftHtml).trim() && quickReplyAttachments.length === 0) {
      // Nothing to keep: a Gmail draft the card held stays as last saved.
      bindQuickReplyDraft(null);
      return true;
    }
    return handleQuickReplySaveDraft({ quiet: true, draftHtml });
  }

  /** Shows `folder` from its top: no label, search, selection or open conversation carried over. */
  function showFolder(folder: GmailFolder) {
    setActiveFolder(folder);
    setActiveTab("all");
    setActiveLabelId(null);
    setSelectedEmailIds([]);
    resetExpandedThread();
    setSearchQuery("");
    setSearchInput("");
    setNextPageToken(undefined);
  }

  async function handleFolderChange(folder: GmailFolder) {
    if (!(await flushQuickReplyDraftBeforeNavigation())) return;
    if (mode !== "idle" && !(await closeComposer())) return;
    showFolder(folder);
  }

  async function handleLabelChange(labelId: string) {
    if (!(await flushQuickReplyDraftBeforeNavigation())) return;
    if (mode !== "idle" && !(await closeComposer())) return;
    setActiveLabelId(labelId);
    setSelectedEmailIds([]);
    resetExpandedThread();
    setSearchQuery("");
    setSearchInput("");
    setNextPageToken(undefined);
  }

  async function handleCategoryChange(category: GmailTab) {
    if (!(await flushQuickReplyDraftBeforeNavigation())) return;
    if (mode !== "idle" && !(await closeComposer())) return;
    // Categories are inbox destinations. Other folders, labels and searches
    // take precedence over the category in resolveEmailListScope.
    setActiveFolder("inbox");
    setActiveLabelId(null);
    setActiveTab(category);
    setNewMailAvailable(false);
    setListFilter("all");
    setEmailListCollapsed(false);
    setSelectedEmailIds([]);
    resetExpandedThread();
    setSearchQuery("");
    setSearchInput("");
    setNextPageToken(undefined);
  }

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setSelectedEmailIds([]);
    setSearchQuery(searchInput);
    setSearchFocused(false);
  }

  function suppressTargetInCurrentView(target: EmailActionTarget) {
    listSuppression.suppress(target);
  }

  function restoreTargetToCurrentView(target: EmailActionTarget) {
    listSuppression.restore(target);
  }

  /* ─── Search autocomplete ─────────────────────────── */
  type Suggestion = { type: "folder"; label: string; value: GmailFolder }
    | { type: "label"; label: string; id: string }
    | { type: "operator"; label: string; insert: string };

  const searchSuggestions = useMemo((): Suggestion[] => {
    const q = searchInput.trim();
    if (!q) return [];

    const folderMatches = GMAIL_FOLDERS
      .map((folder) => ({
        folder,
        score:
          getSearchMatchScore(folder.label, q) ??
          getSearchMatchScore(folder.value, q),
      }))
      .filter((entry): entry is { folder: (typeof GMAIL_FOLDERS)[number]; score: number } => entry.score !== null)
      .sort((a, b) => a.score - b.score || a.folder.label.localeCompare(b.folder.label))
      .map(({ folder }) => ({ type: "folder", label: folder.label, value: folder.value }) satisfies Suggestion);

    const labelMatches = labels
      .filter((label) => label.type === "user")
      .map((label) => ({
        label,
        score: getSearchMatchScore(label.name, q),
      }))
      .filter((entry): entry is { label: GmailLabel; score: number } => entry.score !== null)
      .sort((a, b) => a.score - b.score || a.label.name.localeCompare(b.label.name))
      .map(({ label }) => ({ type: "label", label: label.name, id: label.id }) satisfies Suggestion);

    const operatorMatches = SEARCH_OPERATORS
      .filter(
        (operator) =>
          getSearchMatchScore(operator.label, q) !== null &&
          !searchInput.includes(operator.insert.trim())
      )
      .map((operator) => ({ type: "operator", label: operator.label, insert: operator.insert }) satisfies Suggestion);

    return [...folderMatches, ...labelMatches, ...operatorMatches].slice(0, 8);
  }, [searchInput, labels]);

  function applySuggestion(suggestion: Suggestion) {
    if (suggestion.type === "folder") {
      handleFolderChange(suggestion.value);
      setSearchInput("");
      setSearchFocused(false);
    } else if (suggestion.type === "label") {
      handleLabelChange(suggestion.id);
      setSearchInput("");
      setSearchFocused(false);
    } else {
      // Insert operator into input
      setSearchInput(suggestion.insert);
      setSearchFocused(true);
    }
    setHighlightedIdx(-1);
  }

  function handleSearchKeyDown(e: React.KeyboardEvent) {
    if (!searchSuggestions.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev + 1) % searchSuggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev <= 0 ? searchSuggestions.length - 1 : prev - 1));
    } else if (e.key === "Tab" && highlightedIdx >= 0) {
      e.preventDefault();
      applySuggestion(searchSuggestions[highlightedIdx]);
    } else if (e.key === "Escape") {
      setSearchFocused(false);
      setHighlightedIdx(-1);
    }
  }

  function resolveLabelName(labelId: string): string {
    return (
      moveDestinations.find((destination) => destination.id === labelId)?.name ??
      labels.find((label) => label.id === labelId)?.name ??
      SYSTEM_LABEL_NAMES[labelId] ??
      labelId
    );
  }

  function buildActionTarget(
    message: Pick<InboxMessage, "id" | "threadId" | "subject" | "isRead" | "isStarred">,
    scope: EmailActionScope = "thread"
  ): EmailActionTarget {
    return {
      messageId: message.id,
      threadId: message.threadId,
      subject: message.subject || "(No subject)",
      scope,
      isRead: message.isRead,
      isStarred: message.isStarred,
    };
  }

  function openMoveDialog(target: EmailActionTarget) {
    setRecentMoveDestinationIds(readRecentMoveFolders(myEmail));
    setMoveDialogError(null);
    setMoveDialogMessage({
      messageId: target.messageId,
      threadId: target.threadId,
      subject: target.subject.trim() || "(No subject)",
      scope: target.scope,
    });
    setMoveDialogQuery("");
    setMoveDialogHighlightedIdx(0);
    setMoveDialogSelectedId(null);
  }

  function closeMoveDialog() {
    if (movePendingRef.current) return;
    setMoveDialogError(null);
    setMoveDialogMessage(null);
    setMoveDialogQuery("");
    setMoveDialogHighlightedIdx(0);
    setMoveDialogSelectedId(null);
  }

  function removeMessageFromCurrentView(messageId: string) {
    if (expandedMsgRef.current?.id === messageId) replyCardAi.cancel();
    setMessages((previous) => previous.filter((message) => message.id !== messageId));
    setThreadMessages((previous) => previous.filter((message) => message.id !== messageId));
    setExpandedMsg((previous) => (previous?.id === messageId ? null : previous));

    for (const [threadId, messages] of threadContextCacheRef.current.entries()) {
      const nextMessages = messages.filter((message) => message.id !== messageId);
      if (nextMessages.length === messages.length) continue;

      if (nextMessages.length === 0) {
        threadContextCacheRef.current.delete(threadId);
      } else {
        threadContextCacheRef.current.set(threadId, nextMessages);
      }
    }
  }

  function removeThreadFromCurrentView(threadId: string) {
    if (expandedMsgRef.current?.threadId === threadId) replyCardAi.cancel();
    setMessages((previous) => previous.filter((message) => message.threadId !== threadId));
    setThreadMessages((previous) => previous.filter((message) => message.threadId !== threadId));
    setExpandedMsg((previous) => (previous?.threadId === threadId ? null : previous));

    threadContextCacheRef.current.delete(threadId);
  }

  useEffect(() => {
    // Keep the bar while Undo waits, so it can be retried if Gmail's answer is lost.
    if (!undoState || undoLoading) return;

    const timeoutId = window.setTimeout(() => {
      setUndoState(null);
    }, UNDO_VISIBILITY_MS);

    return () => window.clearTimeout(timeoutId);
  }, [undoState, undoLoading]);

  async function handleUndoLastAction() {
    if (!undoState || undoLoading) return;

    setUndoLoading(true);
    try {
      if (undoState.bulk) {
        const res = await gmailRequest.fetch("/api/email/actions/bulk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: undoState.action,
            targets: undoState.targets,
          }),
        }, { timeoutMs: BULK_EMAIL_ACTION_TIMEOUT_MS });
        const data = await res.json().catch(() => null);

        if (!res.ok) {
          setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
          setError(data?.error ?? "Failed to undo email action");
          return;
        }

        const succeededThreadIds = new Set<string>(data?.succeededThreadIds ?? []);
        const restoredTargets = undoState.targets.filter((target) =>
          succeededThreadIds.has(target.threadId)
        );
        const failedTargets = undoState.targets.filter(
          (target) => !succeededThreadIds.has(target.threadId)
        );

        restoredTargets.forEach(restoreTargetToCurrentView);
        if (failedTargets.length > 0) {
          setUndoState({
            ...undoState,
            label: `${failedTargets.length} email${failedTargets.length === 1 ? "" : "s"} still need restoring`,
            targets: failedTargets,
          });
          setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
          setError(
            `${failedTargets.length} email${failedTargets.length === 1 ? "" : "s"} could not be restored. Try Undo again.`
          );
        } else {
          setUndoState(null);
          setRequiresGoogleReconnect(false);
          setError(null);
        }
      } else {
        const target = undoState.targets[0];
        if (!target) {
          setUndoState(null);
          return;
        }

        const res = await gmailRequest.fetch("/api/email/actions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: undoState.action,
            messageId: target.messageId,
            threadId: target.threadId,
            targetType: target.scope,
            addLabelIds: undoState.addLabelIds,
            removeLabelIds: undoState.removeLabelIds,
          }),
        }, { timeoutMs: EMAIL_ACTION_TIMEOUT_MS });

        if (!res.ok) {
          const data = await res.json().catch(() => null);
          setError(data?.error ?? "Failed to undo email action");
          return;
        }

        restoreTargetToCurrentView(target);
        setUndoState(null);
        setError(null);
      }

      await fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to undo email action");
      // Re-read the list so it shows whether the undo landed after all.
      if (err instanceof GmailRequestTimeoutError) void refreshCurrentInbox({ silent: true, fresh: true });
    } finally {
      setUndoLoading(false);
    }
  }

  /** "unconfirmed": Gmail's answer never arrived, so the action may have happened. */
  async function handleMessageAction(target: EmailActionTarget, action: string): Promise<boolean | "unconfirmed"> {
    if (actionPendingRef.current) return false;
    actionPendingRef.current = true;
    nextBackgroundCheckRef.current = Date.now() + 5000;
    setActionLoading(target.messageId);
    try {
      // Handle "move:LABEL" format
      const isMove = action.startsWith("move:");
      const moveLabelId = isMove ? action.slice(5) : null;
      const payload = isMove
        ? {
            messageId: target.messageId,
            threadId: target.threadId,
            targetType: target.scope,
            action: "move",
            addLabelIds: moveLabelId ? [moveLabelId] : [],
            removeLabelIds: moveLabelId === "INBOX" ? [] : ["INBOX"],
          }
        : {
            messageId: target.messageId,
            threadId: target.threadId,
            targetType: target.scope,
            action,
          };

      const shouldRemoveFromCurrentView =
        (action === "trash" && activeFolder !== "trash") ||
        (action === "archive" && activeFolder === "inbox" && !activeLabelId) ||
        (isMove && activeFolder === "inbox" && !activeLabelId && moveLabelId !== "INBOX");
      const expandedTargetInView =
        expandedMessageId === target.messageId || expandedThreadId === target.threadId;
      /* The reply in the card is saved before its conversation leaves the
         screen: afterwards a failed save could no longer be seen, and every
         way onward would wait on it. If it fails, the conversation stays. */
      if (
        shouldRemoveFromCurrentView &&
        expandedTargetInView &&
        !(await flushQuickReplyDraftBeforeNavigation())
      ) {
        return false;
      }

      const res = await gmailRequest.fetch("/api/email/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }, { timeoutMs: EMAIL_ACTION_TIMEOUT_MS });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
        setError(data?.error ?? "Failed to update email");
        return false;
      }

      setError(null);
      setRequiresGoogleReconnect(false);
      /* Reading, archiving and trashing all move the mailbox total. */
      scheduleUnreadCounts();
      threadContextCacheRef.current.delete(target.threadId);

      const nextReadState =
        action === "read" ? true : action === "unread" ? false : undefined;
      const nextStarredState =
        action === "star" ? true : action === "unstar" ? false : undefined;

      if (nextReadState !== undefined || nextStarredState !== undefined) {
        const matchesTarget = (message: Pick<InboxMessage, "id" | "threadId">) =>
          target.scope === "thread"
            ? message.threadId === target.threadId
            : message.id === target.messageId;

        listEdits.record(target, {
          ...(nextReadState !== undefined ? { isRead: nextReadState } : {}),
          ...(nextStarredState !== undefined ? { isStarred: nextStarredState } : {}),
        });
        setMessages((previous) =>
          previous.map((message) =>
            matchesTarget(message)
              ? {
                  ...message,
                  ...(nextReadState !== undefined ? { isRead: nextReadState } : {}),
                  ...(nextStarredState !== undefined
                    ? { isStarred: nextStarredState }
                    : {}),
                }
              : message
          )
        );

        setThreadMessages((previous) =>
          previous.map((message) =>
            matchesTarget(message)
              ? {
                  ...message,
                  ...(nextReadState !== undefined ? { isRead: nextReadState } : {}),
                  ...(nextStarredState !== undefined
                    ? { isStarred: nextStarredState }
                    : {}),
                }
              : message
          )
        );

        setExpandedMsg((previous) =>
          previous && matchesTarget(previous)
            ? {
                ...previous,
                ...(nextReadState !== undefined ? { isRead: nextReadState } : {}),
                ...(nextStarredState !== undefined
                  ? { isStarred: nextStarredState }
                  : {}),
              }
            : previous
        );
      }

      const nextLoadedMessage =
        shouldRemoveFromCurrentView && expandedTargetInView
          ? getAdjacentLoadedMessage(target)
          : null;

      if (action === "archive") {
        setUndoState({
          label: `Archived "${target.subject}"`,
          targets: [target],
          action: "move",
          addLabelIds: ["INBOX"],
          removeLabelIds: [],
        });
      } else if (action === "trash") {
        setUndoState({
          label: `Moved "${target.subject}" to Trash`,
          targets: [target],
          action: "untrash",
        });
      } else if (isMove && moveLabelId && moveLabelId !== "INBOX") {
        setUndoState({
          label: phone ? `Moved to ${resolveLabelName(moveLabelId)}` : `Moved "${target.subject}" to ${resolveLabelName(moveLabelId)}`,
          targets: [target],
          action: "move",
          addLabelIds: ["INBOX"],
          removeLabelIds: [moveLabelId],
        });
      }

      if (shouldRemoveFromCurrentView) {
        suppressTargetInCurrentView(target);
        if (target.scope === "thread") {
          removeThreadFromCurrentView(target.threadId);
        } else {
          removeMessageFromCurrentView(target.messageId);
        }

        if (
          expandedTargetInView
        ) {
          if (phone) {
            // A phone opens the next email in the reader, Undo showing over it,
            // or goes back to the list when none is left: if that one is still
            // open. The reader may have moved on while Gmail answered.
            if (expandedThreadIdRef.current === target.threadId) {
              if (nextLoadedMessage) void handleExpand(nextLoadedMessage);
              else resetExpandedThread();
            }
          } else if (nextLoadedMessage) {
            resetExpandedThread({ keepListVisibility: true });
            void handleExpand(nextLoadedMessage);
          } else {
            replyCardAi.cancel();
            setExpandedRowMessageId(null);
            setExpandedMessageId(null);
            setExpandedMsg(null);
            setThreadMessages([]);
            setThreadFullMessages([]);
            setLoadingBody(true);
            setInviteResponseLoading(null);
            setInviteResponseResult(null);
            const refreshedMessages = await fetchInbox(
              activeFolder,
              activeTab,
              searchQuery,
              activeLabelId,
              undefined,
              { silent: true }
            );
            const fallbackMessage = refreshedMessages.find(
              (message) => !listSuppression.isSuppressed(message)
            );
            if (fallbackMessage) {
              void handleExpand(fallbackMessage);
            } else {
              resetExpandedThread();
            }
          }
        }
        return true;
      }

      if (nextReadState !== undefined || nextStarredState !== undefined) {
        if (action === "unstar" && activeFolder === "starred") removeThreadFromCurrentView(target.threadId);
        return true;
      }
      // Moving/restoring can change membership in the current folder.
      await fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId);
      return true;
    } catch (err) {
      console.error("Email action failed:", err);
      setRequiresGoogleReconnect(false);
      setError(err instanceof Error ? err.message : "Failed to update email");
      if (err instanceof GmailRequestTimeoutError) {
        // Re-read the list so it shows whether the action landed after all.
        void refreshCurrentInbox({ silent: true, fresh: true });
        return "unconfirmed";
      }
      return false;
    } finally {
      actionPendingRef.current = false;
      nextBackgroundCheckRef.current = Date.now() + 5000;
      setActionLoading(null);
    }
  }

  async function handleReconnectGoogle() {
    if (typeof window === "undefined" || reconnectingGoogle) return;

    setReconnectingGoogle(true);

    try {
      const providersRes = await fetch("/api/auth/providers");
      const providers = providersRes.ok ? await providersRes.json() : null;
      const googleCallbackUrl = providers?.google?.callbackUrl as string | undefined;
      const authOrigin = googleCallbackUrl ? new URL(googleCallbackUrl).origin : null;
      const currentUrl = new URL(window.location.href);
      const returnTo = `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}` || "/";
      const reauthUrl = new URL("/login", authOrigin ?? currentUrl.origin);
      reauthUrl.searchParams.set("google_reauth", "1");
      reauthUrl.searchParams.set("returnTo", returnTo);

      window.location.assign(reauthUrl.toString());
    } catch (err) {
      setReconnectingGoogle(false);
      setError(err instanceof Error ? err.message : "Failed to reconnect Google");
    }
  }

  /* ─── Expand message + fetch thread ───────────────── */

  async function openGmailDraft(msg: InboxMessage) {
    if (!msg.draftId) return;

    if (editingDraftIdRef.current === msg.draftId && mode !== "idle") {
      if (await closeComposer()) {
        setExpandedRowMessageId(null);
      }
      return;
    }

    if (mode !== "idle" && !(await closeComposer())) return;

    resetExpandedThread();
    setExpandedRowMessageId(msg.id);
    setLoadingBody(true);
    setSendResult(null);

    try {
      const res = await fetch(`/api/email/drafts/${encodeURIComponent(msg.draftId)}`);
      const data = (await res.json().catch(() => null)) as
        | (EditableGmailDraft & { error?: string })
        | null;
      if (!res.ok || !data?.draftId) {
        throw new Error(data?.error || `Failed to load draft (${res.status})`);
      }

      beginComposerSession({
        mode: "compose",
        to: data.to,
        cc: data.cc,
        bcc: data.bcc,
        subject: data.subject,
        // Into the live editor only once nothing in it can run.
        body: sanitizeDraftWritingForEditor(ensureHtmlEmailBody(data.body)),
        threadId: data.threadId || undefined,
        inReplyTo: data.inReplyTo,
        references: data.references,
        sendMode: data.mode,
        draftId: data.draftId,
        retainedAttachments: data.attachments,
      });
      setError(null);
    } catch (error) {
      setExpandedRowMessageId(null);
      setError(error instanceof Error ? error.message : "Failed to load draft");
    } finally {
      setLoadingBody(false);
    }
  }

  /* ─── Drafts inside an open thread ───────────────────
     Gmail keeps an unsent reply inside its conversation. Shown there like
     received mail it could be read but never finished, so it goes back into
     the reply card — the open reply box Gmail shows under a thread — or, when
     the card cannot hold it faithfully, into the composer under the thread. */

  /** Nothing the user wrote, attached or asked for is in the reply card. */
  function quickReplyCardIsFree(): boolean {
    return (
      !quickReplyDraftBindingRef.current &&
      !quickReplyPlainBodyRef.current &&
      quickReplyAttachmentsRef.current.length === 0 &&
      !replyCardAi.isWriting() &&
      modeRef.current === "idle" &&
      !editingDraftIdRef.current
    );
  }

  /** How the card answers `msg` before it has a Gmail draft of its own. */
  function freshReplyEnvelope(msg: FullMessage): ReplyCardEnvelope {
    return replyEnvelopeFor(msg, myEmail, signature);
  }

  /** The draft split for the reply card, when the card can hold it whole. */
  function replyCardSplitFor(
    draft: EditableGmailDraft,
    replyTarget: FullMessage | null,
    thread: readonly FullMessage[]
  ): { writing: string; tail: string } | null {
    return replyCardDraftSplit(draft, replyTarget, thread, { myEmail, signature });
  }

  function loadDraftIntoReplyCard(
    draft: EditableGmailDraft,
    threadId: string,
    split: { writing: string; tail: string }
  ) {
    setQuickReplyDraft(split.writing);
    setQuickReplyResult(null);
    bindQuickReplyDraft({
      draftId: draft.draftId,
      threadId,
      to: draft.to,
      subject: draft.subject,
      inReplyTo: draft.inReplyTo,
      references: draft.references,
      tail: split.tail,
      savedHtml: split.writing,
      savedAttachmentKeys: "",
    });
  }

  /** Writing already in the card always wins over a draft found in the thread. */
  async function resumeThreadDraftInReplyCard(thread: FullMessage[]) {
    const draft = findThreadReplyDraft(thread);
    const draftId = draft?.draftId;
    if (!draft || !draftId || offeredThreadDraftIdsRef.current.has(draftId)) return;
    /* Offered once a visit, and only the newest: a draft that turns up while
       the card is in use, or an older one left once this is sent, stays in
       the thread rather than landing in the card later. */
    for (const message of thread) {
      if (message.draftId) offeredThreadDraftIdsRef.current.add(message.draftId);
    }
    if (!quickReplyCardIsFree()) return;
    const replyTarget = resolveThreadActionMessage(thread, null);

    let editable: EditableGmailDraft;
    try {
      editable = await fetchEditableDraft(draftId);
    } catch (error) {
      // Still in the thread, where Edit draft tries again and says why.
      console.warn("[email] Could not resume the thread's draft in the reply card", error);
      return;
    }
    const answering = expandedMsgRef.current;
    if (
      expandedThreadIdRef.current !== draft.threadId ||
      removedDraftIdsRef.current.has(draftId) ||
      // A reply that arrived meanwhile moved the card on to its sender.
      (answering !== null && answering.id !== replyTarget?.id) ||
      !quickReplyCardIsFree()
    ) {
      return;
    }

    const split = replyCardSplitFor(editable, replyTarget, thread);
    if (split) loadDraftIntoReplyCard(editable, draft.threadId, split);
  }

  async function editThreadDraft(messageId: string) {
    const message = threadFullMessages.find((candidate) => candidate.id === messageId);
    const draftId = message?.draftId;
    if (!message || !draftId) return;
    // Whatever the card or composer holds is saved first, so nothing is lost.
    if (!(await flushQuickReplyDraftBeforeNavigation())) return;
    if (mode !== "idle" && !(await closeComposer())) return;

    let editable: EditableGmailDraft;
    try {
      editable = await fetchEditableDraft(draftId);
    } catch (error) {
      setQuickReplyResult({
        ok: false,
        message: error instanceof Error ? error.message : "Failed to load draft",
      });
      return;
    }
    if (expandedThreadIdRef.current !== message.threadId) return;
    offeredThreadDraftIdsRef.current.add(draftId);

    // Writing typed into the card while the draft loaded is not overwritten.
    const cardInUse =
      Boolean(quickReplyPlainBodyRef.current) ||
      quickReplyAttachmentsRef.current.length > 0 ||
      replyCardAi.isWriting();
    const split = cardInUse
      ? null
      : replyCardSplitFor(editable, expandedMsgRef.current, threadFullMessages);
    if (split) {
      loadDraftIntoReplyCard(editable, message.threadId, split);
      return;
    }
    // The inline composer has no Bcc field, and a new email edits its To:
    // those open in the full composer, every recipient in view.
    if (editable.bcc.trim() || editable.mode === "new") {
      await openGmailDraft(message);
      return;
    }
    beginComposerSession({
      // Inline under the thread; a forward or reply-all keeps its editable To.
      mode: editable.mode === "reply-all" || editable.mode === "forward" ? editable.mode : "reply",
      to: editable.to,
      cc: editable.cc,
      bcc: editable.bcc,
      subject: editable.subject,
      body: sanitizeDraftWritingForEditor(ensureHtmlEmailBody(editable.body)),
      threadId: editable.threadId || undefined,
      inReplyTo: editable.inReplyTo,
      references: editable.references,
      sendMode: editable.mode,
      draftId: editable.draftId,
      retainedAttachments: editable.attachments,
    });
  }

  async function deleteGmailDraft(
    draftId: string
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    return deleteReplyDraft(draftId);
  }

  function markDraftRemoved(draftId: string) {
    removedDraftIdsRef.current.add(draftId);
    const remains = (message: InboxMessage) => message.draftId !== draftId;
    setThreadFullMessages((current) => current.filter(remains));
    setThreadMessages((current) => current.filter(remains));
    invalidateEmailCaches();
  }

  /**
   * Mark a thread read because it was opened, the way Gmail does.
   *
   * Deliberately quiet: the reader asked to see a message, not to run a
   * command, so the row unbolds at once and a failure rolls that back without
   * an error banner. The next list refresh reconciles either way.
   */
  async function markThreadRead(threadId: string) {
    const applyRead = (isRead: boolean) => {
      const inThread = (message: Pick<InboxMessage, "threadId">) =>
        message.threadId === threadId;

      setMessages((previous) =>
        previous.map((message) => (inThread(message) ? { ...message, isRead } : message))
      );
      setThreadMessages((previous) =>
        previous.map((message) => (inThread(message) ? { ...message, isRead } : message))
      );
    };

    const target = { scope: "thread" as const, threadId, messageId: threadId };
    applyRead(true);
    listEdits.record(target, { isRead: true });

    try {
      const res = await gmailRequest.fetch("/api/email/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId,
          targetType: "thread",
          action: "read",
        }),
      }, { timeoutMs: EMAIL_ACTION_TIMEOUT_MS });

      if (!res.ok) {
        listEdits.forget(target);
        applyRead(false);
        return;
      }

      scheduleUnreadCounts();
    } catch (err) {
      // Gmail most likely marked it read; the re-read list settles it either way.
      if (err instanceof GmailRequestTimeoutError) void refreshCurrentInbox({ silent: true, fresh: true });
      else {
        listEdits.forget(target);
        applyRead(false);
      }
    }
  }

  /**
   * Opens `msg` in the reader; resolves true once it is opening there.
   *
   * `auto` marks an open the app performed rather than the user: landing on a
   * folder opens its first row so the reading pane is not empty. That must not
   * mark mail read — otherwise merely switching folders would clear the unread
   * state of messages nobody looked at. `paged` marks one a swipe on the phone
   * reader turned to.
   */
  async function handleExpand(
    msg: InboxMessage,
    options?: { auto?: boolean; navigationPrepared?: boolean; paged?: boolean }
  ): Promise<boolean> {
    if (!options?.navigationPrepared && !(await flushQuickReplyDraftBeforeNavigation())) return false;
    if (msg.draftId) {
      await openGmailDraft(msg);
      return false;
    }
    if (!options?.navigationPrepared && mode !== "idle" && !(await closeComposer())) return false;

    if (expandedThreadId === msg.threadId && expandedRowMessageId === msg.id) {
      resetExpandedThread();
      setMode("idle");
      return false;
    }

    if (msg.snoozeState === "due") {
      void clearDueSnooze(msg.threadId);
    }

    if (!options?.auto && !msg.isRead) {
      void markThreadRead(msg.threadId);
    }

    pagedToThreadRef.current = options?.paged ? msg.threadId : null;
    setExpandedThreadId(msg.threadId);
    setExpandedRowMessageId(msg.id);
    setExpandedMessageId(msg.id);
    setHubspotMessageId(null);
    setExpandedMsg(null);
    setThreadMessages([]);
    setThreadFullMessages([]);
    setLoadingBody(true);
    setMode("idle");
    setReplyBody("");
    setSendResult(null);
    // The quick reply is addressed to *this* message — it must not follow the
    // user onto the next one.
    setQuickReplyDraft("");
    setQuickReplyAttachments([]);
    setQuickReplyResult(null);
    bindQuickReplyDraft(null);

    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => scrollMessageRowIntoView(msg.id));
    }
    resetExpandedBodyScroll();

    // Setting the thread id triggers the single full-thread loader above.
    // Its cache is also warmed by row hover, so a deliberate click is usually
    // an immediate state transition rather than three competing requests.
    return true;
  }

  function getMessageListIndex(
    target: Pick<EmailActionTarget, "messageId" | "threadId" | "scope">
  ): number {
    return messages.findIndex((message) =>
      target.scope === "thread" ? message.threadId === target.threadId : message.id === target.messageId
    );
  }

  function getAdjacentLoadedMessage(
    target: Pick<EmailActionTarget, "messageId" | "threadId" | "scope">
  ): InboxMessage | null {
    const currentIndex = getMessageListIndex(target);

    if (currentIndex === -1) return null;
    return messages[currentIndex + 1] ?? messages[currentIndex - 1] ?? null;
  }

  async function openNextMessage(options?: { paged?: boolean }) {
    const currentIndex = expandedMessageIndex;
    if (currentIndex === -1) return false;

    const nextLoadedMessage = messages[currentIndex + 1];
    if (nextLoadedMessage) return handleExpand(nextLoadedMessage, options);

    if (!nextPageToken || loadingMore) return false;

    setLoadingMore(true);
    const loadedMessages = await fetchInbox(
      activeFolder,
      activeTab,
      searchQuery,
      activeLabelId,
      nextPageToken,
      { silent: true }
    );
    const firstOlderMessage = loadedMessages[0];
    return firstOlderMessage ? handleExpand(firstOlderMessage, options) : false;
  }

  async function openPreviousMessage(options?: { paged?: boolean }) {
    const currentIndex = expandedMessageIndex;
    if (currentIndex <= 0) return false;

    const previousLoadedMessage = messages[currentIndex - 1];
    if (!previousLoadedMessage) return false;

    return handleExpand(previousLoadedMessage, options);
  }

  const handleCalendarInviteResponse = useCallback(async (action: CalendarInviteAction) => {
    if (inviteResponseLoading) return;

    setInviteResponseLoading(action.responseStatus);
    setInviteResponseResult(null);

    try {
      const res = await fetch(`/api/calendar/events/${encodeURIComponent(action.eventId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          responseStatus: action.responseStatus,
          calendarId: action.calendarId,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? "Failed to respond to invite");
      }

      setInviteResponseResult({
        ok: true,
        message: `Invite ${inviteResponsePastTense(action.responseStatus)} in Google Calendar.`,
      });
    } catch (err) {
      setInviteResponseResult({
        ok: false,
        message:
          err instanceof Error ? err.message : "Failed to respond to invite",
      });
    } finally {
      setInviteResponseLoading(null);
    }
  }, [inviteResponseLoading]);

  function handleExpandedBodyLinkClick(href: string) {
    const mailto = parseMailtoLink(href);
    if (mailto) {
      resetExpandedThread();
      beginComposerSession({
        mode: "compose",
        to: mailto.to,
        cc: mailto.cc,
        subject: mailto.subject,
        body: mailto.body
          ? plainTextToHtml(withSignature(mailto.body, signature))
          : initialComposerBody(signature),
        sendMode: "new",
      });
      return false;
    }

    const inviteAction = parseGoogleCalendarInviteAction(href);
    if (!inviteAction) return;

    void handleCalendarInviteResponse(inviteAction);
    return false;
  }

  /* ─── Reply / Compose ──────────────────────────────── */

  const openAttachmentPicker = useCallback(() => {
    attachmentInputRef.current?.click();
  }, []);

  const handleAttachmentSelection = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const selected = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (selected.length === 0) return;

      const merged = mergeAttachments(composerAttachmentsRef.current, selected);
      const totalBytes = merged.reduce((sum, file) => sum + file.size, 0);

      if (totalBytes > MAX_CLIENT_ATTACHMENT_BYTES) {
        setSendResult({
          ok: false,
          message: "Attachments exceed the 18 MB limit.",
        });
        return;
      }

      setComposerAttachments(merged);
      setSendResult(null);
    },
    []
  );

  const removeComposerAttachment = useCallback((fileToRemove: File) => {
    setComposerAttachments((current) =>
      current.filter((file) => attachmentKey(file) !== attachmentKey(fileToRemove))
    );
  }, []);

  function removeRetainedDraftAttachment(attachmentId: string) {
    setCurrentRetainedDraftAttachments(
      retainedDraftAttachmentsRef.current.filter(
        (attachment) => attachment.attachmentId !== attachmentId
      )
    );
    setSendResult(null);
  }

  function beginComposerSession(input: {
    mode: ComposeMode;
    to: string;
    cc: string;
    bcc?: string;
    subject: string;
    body: string;
    threadId?: string;
    inReplyTo?: string;
    references?: string;
    sendMode: "new" | "reply" | "reply-all" | "forward";
    draftId?: string;
    retainedAttachments?: GmailMessageAttachment[];
    /** Message whose parts travel with a forward, resolved server-side. */
    forwardFromMessageId?: string;
  }) {
    const sessionId = composerSessionRef.current + 1;
    const retainedAttachments = input.retainedAttachments ?? [];
    const snapshot: ComposerDraftSnapshot = {
      to: input.to,
      bcc: input.bcc ?? "",
      cc: input.cc,
      subject: input.subject,
      body: input.body,
      threadId: input.threadId,
      inReplyTo: input.inReplyTo,
      references: input.references,
      mode: input.sendMode,
      attachments: [],
      keepAttachmentIds: retainedAttachments.map(
        (attachment) => attachment.attachmentId
      ),
    };

    composerSessionRef.current = sessionId;
    setWritingSession(sessionId);
    setComposeFormatOpen(false);
    composerDraftIdsBySessionRef.current.set(sessionId, input.draftId ?? null);
    forwardFromMessageIdRef.current = input.forwardFromMessageId ?? null;
    setMode(input.mode);
    setShowCopyRecipients(Boolean(input.cc || input.bcc));
    setReplyBcc(input.bcc ?? "");
    setReplyTo(input.to);
    setReplyCc(input.cc);
    setReplySubject(input.subject);
    setReplyBody(input.body);
    setComposerAttachments([]);
    setCurrentEditingDraftId(input.draftId ?? null);
    setCurrentRetainedDraftAttachments(retainedAttachments);
    setSendResult(null);
    setAiDraftError(null);
    setAiDraftNotice(null);
    setAiCreatedHold(null);
    setAiHoldReleasing(false);
    setSendThreadId(input.threadId);
    setSendInReplyTo(input.inReplyTo);
    setSendReferences(input.references);
    setSendMode(input.sendMode);
    markComposerDraftBaseline(snapshot);
  }

  function enqueueComposerDraftSave(
    snapshot: ComposerDraftSnapshot,
    /** `completeOnly`: the quiet save while typing, which leaves a name still
     * being typed out of Gmail's copy. Send, Save draft and Close never do:
     * they stop first (incompleteRecipientMessage). */
    options?: { quiet?: boolean; sessionId?: number; completeOnly?: boolean }
  ): Promise<EditableGmailDraft | null> {
    const sessionId = options?.sessionId ?? composerSessionRef.current;
    if (discardingComposerSessionsRef.current.has(sessionId)) {
      return Promise.resolve(null);
    }
    const uploadedAttachmentKeys = new Set(snapshot.attachments.map(attachmentKey));

    if (sessionId === composerSessionRef.current) {
      setDraftSaveState("saving");
      if (!options?.quiet) setSendResult(null);
    }

    const save = composerDraftSaveQueueRef.current
      .catch(() => null)
      .then(async () => {
        const draftId = composerDraftIdsBySessionRef.current.get(sessionId) ?? null;
        const res = await fetch(
          draftId ? `/api/email/drafts/${encodeURIComponent(draftId)}` : "/api/email/drafts",
          {
            method: draftId ? "PATCH" : "POST",
            body: buildEmailFormData({
              // While typing, a name not yet finished stays in the box but not
              // in Gmail's copy: Gmail refuses a line that isn't addresses.
              to: options?.completeOnly ? completeRecipients(snapshot.to) : snapshot.to.trim(),
              subject: snapshot.subject.trim(),
              body: htmlToPlainText(snapshot.body).trim(),
              htmlBody: snapshot.body.trim() || undefined,
              cc: (options?.completeOnly ? completeRecipients(snapshot.cc) : snapshot.cc.trim()) || undefined,
              bcc: (options?.completeOnly ? completeRecipients(snapshot.bcc) : snapshot.bcc.trim()) || undefined,
              threadId: snapshot.threadId,
              inReplyTo: snapshot.inReplyTo,
              references: snapshot.references,
              mode: snapshot.mode,
              attachments: snapshot.attachments,
              keepAttachmentIds: snapshot.keepAttachmentIds,
              /* Only while the draft is being created. Once the forwarded
                 parts are on the Gmail draft they are retained by id like any
                 other attachment; asking for them again on a later save would
                 attach a second copy of every one. */
              ...(draftId
                ? {}
                : { forwardFromMessageId: forwardFromMessageIdRef.current ?? undefined }),
            }),
          }
        );
        const data = (await res.json().catch(() => null)) as
          | (EditableGmailDraft & { error?: string })
          | null;
        if (!res.ok || !data?.draftId) {
          throw new Error(data?.error || `Failed to save draft (${res.status})`);
        }

        composerDraftIdsBySessionRef.current.set(sessionId, data.draftId);
        if (
          sessionId === composerSessionRef.current &&
          !discardingComposerSessionsRef.current.has(sessionId)
        ) {
          setCurrentEditingDraftId(data.draftId);
          setCurrentRetainedDraftAttachments(data.attachments);
          setComposerAttachments((current) =>
            current.filter((file) => !uploadedAttachmentKeys.has(attachmentKey(file)))
          );
          composerSavedFingerprintRef.current = composerDraftFingerprint({
            ...snapshot,
            attachments: [],
            keepAttachmentIds: data.attachments.map(
              (attachment) => attachment.attachmentId
            ),
          });
          setDraftSaveState("saved");
          if (!options?.quiet) {
            setSendResult({ ok: true, message: "Draft saved to Gmail." });
          }
        }

        return data;
      })
      .catch((error: unknown) => {
        if (
          sessionId === composerSessionRef.current &&
          !discardingComposerSessionsRef.current.has(sessionId)
        ) {
          setDraftSaveState("error");
          setSendResult({
            ok: false,
            message: error instanceof Error ? error.message : "Failed to save draft",
          });
        }
        throw error;
      });

    composerDraftSaveQueueRef.current = save.catch(() => null);
    return save;
  }

  enqueueComposerDraftSaveRef.current = enqueueComposerDraftSave;

  async function closeComposer(): Promise<boolean> {
    if (mode === "idle") return true;
    // Gmail's copy may lack a name still being typed: say so rather than close.
    const recipientProblem = incompleteRecipientMessage(replyTo, replyCc, replyBcc);
    if (recipientProblem) {
      setSendResult({ ok: false, message: recipientProblem });
      return false;
    }
    const sessionId = composerSessionRef.current;
    const snapshot = getComposerDraftSnapshot();
    const changed =
      composerSavedFingerprintRef.current !== null &&
      composerDraftFingerprint(snapshot) !== composerSavedFingerprintRef.current;

    if (changed) {
      try {
        await enqueueComposerDraftSave(snapshot, { sessionId });
      } catch {
        return false;
      }
    }

    if (draftKey) clearInlineDraft(draftKey);
    resetCompose();
    if (activeFolder === "drafts") {
      void refreshCurrentInbox({ silent: true });
    }
    return true;
  }

  async function discardComposer() {
    if (mode === "idle") return;
    const sessionId = composerSessionRef.current;
    const draftId = composerDraftIdsBySessionRef.current.get(sessionId) ?? null;
    const snapshot = getComposerDraftSnapshot();
    const changed =
      composerSavedFingerprintRef.current !== null &&
      composerDraftFingerprint(snapshot) !== composerSavedFingerprintRef.current;

    if ((draftId || changed) && !window.confirm("Discard this draft permanently?")) {
      return;
    }

    // A draft generated with automatic holds is one logical unit. Discarding
    // the email must release its calendar time first, or an abandoned draft
    // would keep blocking the user's calendar until the sweeper catches up.
    if (aiCreatedHold && !(await handleReleaseAiCreatedHold())) {
      return;
    }

    if (discardingComposerSessionsRef.current.has(sessionId)) return;
    discardingComposerSessionsRef.current.add(sessionId);
    const previousFingerprint = composerSavedFingerprintRef.current;
    composerSavedFingerprintRef.current = composerDraftFingerprint(snapshot);
    try {
      await composerDraftSaveQueueRef.current.catch(() => null);
      const savedDraftId = composerDraftIdsBySessionRef.current.get(sessionId) ?? draftId;
      if (savedDraftId) {
        const res = await fetch(`/api/email/drafts/${encodeURIComponent(savedDraftId)}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new Error(data?.error ?? "Failed to discard draft");
        }
        markDraftRemoved(savedDraftId);
      }
      if (draftKey) clearInlineDraft(draftKey);
      resetCompose();
      void refreshCurrentInbox({ silent: true });
    } catch (error) {
      discardingComposerSessionsRef.current.delete(sessionId);
      composerSavedFingerprintRef.current = previousFingerprint;
      setSendResult({
        ok: false,
        message: error instanceof Error ? error.message : "Failed to discard draft",
      });
    }
  }

  function resetCompose() {
    const wasStandaloneDraft = mode === "compose" && editingDraftIdRef.current !== null;
    composerSessionRef.current += 1;
    composerSavedFingerprintRef.current = null;
    setCurrentEditingDraftId(null);
    setCurrentRetainedDraftAttachments([]);
    setDraftSaveState("idle");
    setHoldDialogOpen(false);
    setMode("idle");
    setReplyTo("");
    setReplyCc("");
    setReplyBcc("");
    setScheduledSendAt("");
    setReplySubject("");
    setReplyBody("");
    setComposerAttachments([]);
    setSendResult(null);
    setAiDraftError(null);
    setAiDraftNotice(null);
    setAiCreatedHold(null);
    setAiHoldReleasing(false);
    setSendThreadId(undefined);
    setSendInReplyTo(undefined);
    setSendReferences(undefined);
    setSendMode("new");
    setTemplateMissingVars(null);
    setTemplatePreviewError(null);
    if (wasStandaloneDraft) {
      setExpandedRowMessageId(null);
    }
  }

  function applyTemplate(applied: AppliedTemplate) {
    setReplySubject(applied.subject);
    setReplyBody(plainTextToHtml(applied.body));
    setTemplateMissingVars(
      applied.missingVars.length > 0 ? applied.missingVars : null
    );
    setTemplatePreviewError(applied.previewError ?? null);
  }

  function startReply(msgOverride?: FullMessage) {
    const msg = msgOverride ?? expandedMsg;
    if (!msg) return;

    const inReplyTo = msg.messageId;
    const references = inReplyTo
      ? buildReferences(undefined, inReplyTo)
      : undefined;

    beginComposerSession({
      mode: "reply",
      to: buildReplyRecipients(msg, myEmail).join(", "),
      cc: "",
      subject: msg.subject.startsWith("Re:") ? msg.subject : `Re: ${msg.subject}`,
      body: buildReplyComposerBody(msg, signature),
      threadId: msg.threadId,
      inReplyTo,
      references,
      sendMode: "reply",
    });
  }

  function startReplyAll(msgOverride?: FullMessage) {
    const msg = msgOverride ?? expandedMsg;
    if (!msg) return;

    const inReplyTo = msg.messageId;
    const references = inReplyTo
      ? buildReferences(undefined, inReplyTo)
      : undefined;
    const recipients = buildReplyAllRecipients(msg, myEmail);

    beginComposerSession({
      mode: "reply-all",
      to: recipients.to,
      cc: recipients.cc,
      subject: msg.subject.startsWith("Re:") ? msg.subject : `Re: ${msg.subject}`,
      body: buildReplyComposerBody(msg, signature),
      threadId: msg.threadId,
      inReplyTo,
      references,
      sendMode: "reply-all",
    });
  }

  function startForward(msgOverride?: FullMessage) {
    const msg = msgOverride ?? expandedMsg;
    if (!msg) return;

    /* The original is passed along as it was written. Flattening it to text
       lost tables, links, lists and images — a forwarded report arrived as a
       wall of words, which is not what the sender wrote or what the recipient
       is meant to read. */
    const quote = buildForwardQuote({
      from: msg.from,
      date: msg.date,
      subject: msg.subject,
      to: msg.to,
      cc: msg.cc,
      html: msg.body,
      text: msg.snippet,
    });

    beginComposerSession({
      mode: "forward",
      to: "",
      cc: "",
      subject: msg.subject.startsWith("Fwd:") ? msg.subject : `Fwd: ${msg.subject}`,
      body: `${plainTextToHtml(withSignature("", signature))}<br>${quote}`,
      threadId: msg.threadId,
      sendMode: "forward",
      /* Every part travels with it, inline images included: their Content-IDs
         are preserved so the `cid:` references in the quoted body still
         resolve in the recipient's client. */
      forwardFromMessageId: msg.id,
    });
  }

  function startCompose() {
    resetExpandedThread();
    if (compact) setEmailListCollapsed(true);
    beginComposerSession({
      mode: "compose",
      to: "",
      cc: "",
      subject: "",
      body: initialComposerBody(signature),
      sendMode: "new",
    });
  }

  const handledCrmRequest=useRef<string|null>(null);
  /* The CRM request still loading. Until it lands, the reading pane says so
     rather than showing the conversation that happened to be open before. */
  const [crmOpening,setCrmOpening]=useState<string|null>(null);
  const openFromCrm=useEffectEvent(async(request:CrmEmailRequest,signal:AbortSignal)=>{
    try{
      if(!(await flushQuickReplyDraftBeforeNavigation())||signal.aborted)return;
      if(mode!=="idle"&&!(await closeComposer()))return;
      if(signal.aborted)return;
      if(request.messageId||request.threadId){let message:FullMessage|undefined;
        // Already showing it: opening it again would toggle it closed.
        if(request.threadId&&request.threadId===expandedThreadId){if(compact)setEmailListCollapsed(true);return;}
        resetExpandedThread({keepListVisibility:true});if(compact)setEmailListCollapsed(true);setCrmOpening(request.requestId);
        if(request.threadId)message=(await fetchThreadFull(request.threadId)).filter(m=>!m.labels?.includes("DRAFT")).at(-1);
        else {const response=await fetch(`/api/email/${encodeURIComponent(request.messageId!)}`,{signal});if(!response.ok)throw new Error("Could not open the CRM source email.");message=await response.json();}
        if(signal.aborted)return;if(!message)throw new Error("This source email is no longer available.");
        await handleExpand(message);return;
      }
      if(request.draftId){await openGmailDraft({id:request.draftId,draftId:request.draftId,threadId:"",from:"",to:"",subject:"",snippet:"",date:"",isRead:true});return;}
      // A folder on its own (Home's See all drafts): show the list, open nothing, start no message.
      if(request.folder){showFolder(request.folder);return;}
      resetExpandedThread();if(compact)setEmailListCollapsed(true);
      beginComposerSession({mode:"compose",to:request.to??"",cc:"",subject:request.subject??"",body:request.body?plainTextToHtml(withSignature(request.body,signature)):initialComposerBody(signature),sendMode:"new"});
    }catch(error){if(!signal.aborted)setError(error instanceof Error?error.message:"Could not open CRM email.");}
    finally{setCrmOpening(current=>current===request.requestId?null:current);}
  });
  /* A hand-off is acted on once. This effect is undone when Email is hidden (Activity) and run again when it is shown,
     and the shell keeps the last request for good, so an open that finished stays handled: coming back to Email must
     not replay it over wherever the reader has gone since. An open cut short (hidden, or StrictMode's trial run,
     before it finished) is handed back to run again. */
  useEffect(()=>{
    if(!crmRequest||handledCrmRequest.current===crmRequest.requestId)return;
    handledCrmRequest.current=crmRequest.requestId;
    const abort=new AbortController();let finished=false;
    void openFromCrm(crmRequest,abort.signal).finally(()=>{finished=true;});
    return()=>{abort.abort();if(!finished&&handledCrmRequest.current===crmRequest.requestId)handledCrmRequest.current=null;};
  },[crmRequest]);

  async function handleComposeRequested() {
    if (!(await flushQuickReplyDraftBeforeNavigation())) return;
    if (mode !== "idle" && !(await closeComposer())) return;
    startCompose();
  }

  function handleHoldEmailCreated(result: CreatedEmailHold) {
    if (holdDialogTarget === "quick") {
      setQuickReplyDraft((current) => insertEmailHoldOffer(result.emailIntro !== undefined ? replaceEmailWriting(current, result.emailIntro) : current, result.emailOffer, result.hold.id));
      replyCardAi.adoptHold(result.hold);
      setQuickReplyResult({ ok: true, message: "Meeting times added. Review your reply before sending." });
      return;
    }
    setReplyBody((current) => insertEmailHoldOffer(result.emailIntro !== undefined ? replaceEmailWriting(current, result.emailIntro) : current, result.emailOffer, result.hold.id));
    setAiCreatedHold(result.hold);
    if (!replyTo.trim() && result.prospectEmail) setReplyTo(result.prospectEmail);
    if (!replySubject.trim()) setReplySubject(`Meeting times with ${result.prospectName}`);
    setSendResult({ ok: true, message: "Three calendar holds created. Review your email, then send when ready." });
    setAiDraftError(null);
  }

  /** The one and only path to the outbox. Both the full composer (`handleSend`)
   * and the pinned quick-reply card (`handleQuickReplySend`) go through here, so
   * the 60-second scheduled-send delay, the error handling and the outbox
   * refresh are shared rather than reimplemented — and a failure always comes
   * back as a value the caller must render, never a swallowed exception. */
  async function sendViaOutbox(
    input: Omit<EmailFormInput, "delaySeconds">
  ): Promise<{ ok: true; item: ScheduledEmail | null } | { ok: false; message: string }> {
    const queued = await queueOutboxSend(input);
    if (!queued.ok) return queued;
    trackQueuedOutboxItem(queued.item);
    return { ok: true, item: queued.item };
  }

  async function handleSend() {
    if (!replyTo.trim() || !replySubject.trim() || !replyPlainBody || sending || aiHoldReleasing) return;
    // Gmail's copy may lack a name still being typed; it must not go out without it.
    const recipientProblem = incompleteRecipientMessage(replyTo, replyCc, replyBcc);
    if (recipientProblem) {
      setSendResult({ ok: false, message: recipientProblem });
      return;
    }

    setSending(true);
    setSendResult(null);

    try {
      const sessionId = composerSessionRef.current;
      const snapshot = getComposerDraftSnapshot();
      const currentDraftId = composerDraftIdsBySessionRef.current.get(sessionId) ?? null;
      const changed =
        composerSavedFingerprintRef.current === null ||
        composerDraftFingerprint(snapshot) !== composerSavedFingerprintRef.current;
      const saved = changed
        ? await enqueueComposerDraftSave(snapshot, { sessionId, quiet: true })
        : null;
      const draftId = saved?.draftId ?? currentDraftId;
      if (!draftId) throw new Error("Draft was not saved before sending.");

      const res = await fetch(
        `/api/email/drafts/${encodeURIComponent(draftId)}/schedule`,
        {
          method: "POST",
          ...(scheduledSendAt
            ? {
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  sendAt: new Date(scheduledSendAt).toISOString(),
                }),
              }
            : {}),
        }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error ?? "Failed to schedule send");
      }

      setHubspotResult(null);
      markDraftRemoved(draftId);
      if (draftKey) clearInlineDraft(draftKey);
      trackQueuedOutboxItem(data as ScheduledEmail | null);
      resetCompose();
      void refreshCurrentInbox({ silent: true });
    } catch (error) {
      setSendResult({
        ok: false,
        message: error instanceof Error ? error.message : "Failed to schedule send",
      });
    } finally {
      setSending(false);
    }
  }

  /* ─── Pinned quick reply (the source's reply card) ────
     Sends exactly what the full composer would send for a plain reply: the
     user's text on top, then the signature, then the quoted original
     (`buildReplyComposerBody`), threaded with the same In-Reply-To/References
     and scheduled through the same 60s outbox. Attachments, rich text and
     save-draft stay in the card; reply-all, forward and cc still use the full
     composer. */

  async function handleQuickReplySend() {
    const msg = expandedMsg;
    const draft = quickReplyDraft.trim();
    // `quickReplyPlainBody`, not `draft`: see its definition — the raw value is
    // HTML and is never empty-looking once the editor has been focused.
    if (
      !msg ||
      !quickReplyPlainBody ||
      quickReplySending ||
      quickReplySavingDraft ||
      replyCardAi.releasingHold ||
      quickReplyDiscardingRef.current
    ) {
      return;
    }

    const binding =
      quickReplyDraftBindingRef.current?.threadId === msg.threadId
        ? quickReplyDraftBindingRef.current
        : null;
    const envelope = binding ?? freshReplyEnvelope(msg);
    // The draft is already HTML (rich-text editor), so it goes in as-is. Running
    // plainTextToHtml over it here would escape the user's own markup and send
    // literal "&lt;p&gt;" tags in the body.
    const htmlBody = `${draft}${envelope.tail}`;

    setQuickReplySending(true);
    setQuickReplyResult(null);

    try {
      const result = binding
        ? await sendReplyCardDraft(binding, htmlBody)
        : await sendViaOutbox({
            to: envelope.to,
            subject: envelope.subject,
            body: htmlToPlainText(htmlBody).trim(),
            htmlBody,
            threadId: envelope.threadId,
            inReplyTo: envelope.inReplyTo,
            references: envelope.references,
            mode: "reply",
            attachments: quickReplyAttachments,
          });

      if (!result.ok) {
        setQuickReplyResult({ ok: false, message: result.message });
        return;
      }
      if (binding) {
        markDraftRemoved(binding.draftId);
        bindQuickReplyDraft(null);
      }
      // Kept for Undo, which puts the reply back: its writing, files and holds.
      const queuedId = result.item?.id;
      if (queuedId) {
        const writing = {
          threadId: msg.threadId,
          html: draft,
          attachments: quickReplyAttachments,
          hold: replyCardAi.hold,
          envelope,
        };
        setSentWriting((current) => new Map(current).set(queuedId, writing));
      }
      setQuickReplyDraft("");
      setQuickReplyAttachments([]);
      // Sent with its holds: they now wait on the recipient's answer.
      replyCardAi.forgetHold();
      replyCardAi.dismissStatus();
      /* The reply now waits in its conversation, counting down beside Send now
         and Undo. Said here only if Outbox's answer can't be drawn there; a
         line under the box would go stale the moment the minute moved. */
      if (!result.item?.threadId) {
        // Named from the list, not the joined header: a sender named
        // "Anthropic, PBC" is one person, however its bare comma splits.
        const answered = binding
          ? splitAddressHeader(binding.to)
          : buildReplyRecipients(msg, myEmail);
        setQuickReplyResult({
          ok: true,
          message: `Reply to ${formatRecipientNames(answered)} scheduled.`,
        });
      }
    } finally {
      setQuickReplySending(false);
    }
  }

  /** The card's reply as a draft save, with the card's files as the whole set
   * when it updates a draft rather than copies kept alongside them. */
  function replyCardDraftForm(
    envelope: ReplyCardEnvelope,
    htmlBody: string,
    options: { update: boolean }
  ): FormData {
    return replyDraftForm(envelope, htmlBody, quickReplyAttachments, options);
  }

  /** A reply written into a Gmail draft goes out as the composer sends one:
   * saved into the draft, then queued from it. The server deletes the draft
   * only once the outbox holds the reply, so it can never be sent twice. */
  async function sendReplyCardDraft(
    binding: QuickReplyDraftBinding,
    htmlBody: string
  ): Promise<{ ok: true; item: ScheduledEmail | null } | { ok: false; message: string }> {
    const sent = await sendReplyDraft(
      binding.draftId,
      replyCardDraftForm(binding, htmlBody, { update: true })
    );
    if (sent.ok) {
      trackQueuedOutboxItem(sent.item);
      return { ok: true, item: sent.item };
    }
    if (sent.reason === "gone") {
      markDraftRemoved(binding.draftId);
      bindQuickReplyDraft(null);
    }
    // Either way it may be on its way: Outbox shows whether it is.
    if (sent.reason !== "failed") void fetchOutbox();
    return { ok: false, message: sent.message };
  }

  /** Carry the reply, attachments and holds into editable recipient fields. */
  function openFullReplyFromQuickDraft(replyMode: "reply" | "reply-all" = "reply") {
    const msg = expandedMsg;
    if (!msg) return;

    const draft = quickReplyDraft.trim();
    const cardHold = replyCardAi.hold;
    const binding = quickReplyDraftBindingRef.current;
    if (replyMode === "reply-all") {
      startReplyAll(msg);
    } else {
      startReply(msg);
    }
    // The composer goes on saving into the card's Gmail draft, not a second one,
    // and keeps the draft's own signature and quote below the writing.
    const ownDraft = binding?.threadId === msg.threadId ? binding : null;
    if (ownDraft) {
      composerDraftIdsBySessionRef.current.set(composerSessionRef.current, ownDraft.draftId);
      setCurrentEditingDraftId(ownDraft.draftId);
    }
    bindQuickReplyDraft(null);
    // Already HTML — hand it straight to the composer (which also holds HTML)
    // rather than re-encoding it, which would escape the user's formatting.
    if (quickReplyPlainBody) {
      setReplyBody(`${draft}${(ownDraft ?? freshReplyEnvelope(msg)).tail}`);
    }
    // The AI's holds travel with the reply they were written into, so the
    // composer's Undo and Discard still release them.
    if (cardHold) {
      setAiCreatedHold({
        id: cardHold.id,
        meetingTypeName: cardHold.meetingTypeName,
        durationMinutes: cardHold.durationMinutes,
        proposedCount: cardHold.proposedCount,
        expiresAt: cardHold.expiresAt,
      });
      replyCardAi.forgetHold();
    }
    replyCardAi.dismissStatus();
    if (quickReplyAttachments.length > 0) {
      setComposerAttachments(quickReplyAttachments);
    }
    setQuickReplyDraft("");
    setQuickReplyAttachments([]);
    setQuickReplyResult(null);
  }

  /** Attach belongs to the pinned reply card: open its picker directly without
   * replacing the user's current composer. */
  function openQuickReplyAttachmentPicker() {
    if (!expandedMsg) return;
    quickReplyAttachmentInputRef.current?.click();
  }

  function handleQuickReplyAttachmentSelection(event: React.ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (selected.length === 0) return;

    const merged = mergeAttachments(quickReplyAttachments, selected);
    const totalBytes = merged.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > MAX_CLIENT_ATTACHMENT_BYTES) {
      setQuickReplyResult({
        ok: false,
        message: "Attachments exceed the 18 MB limit.",
      });
      return;
    }

    setQuickReplyAttachments(merged);
    setQuickReplyResult(null);
  }

  function removeQuickReplyAttachment(fileToRemove: File) {
    setQuickReplyAttachments((current) =>
      current.filter((file) => attachmentKey(file) !== attachmentKey(fileToRemove))
    );
    setQuickReplyResult(null);
  }

  /** Insert reviewed meeting times into the same reply the user is writing. */
  function openQuickReplyHolds() {
    if (!expandedMsg || replyCardAi.hold) return;
    setHoldDialogTarget("quick");
    setHoldDialogOpen(true);
  }

  /** Discard clears the draft in place. A reply with meeting times is one unit with
   * its holds: the card clears at once and its calendar time is freed, and if
   * that release fails the reply (still naming held times) comes back. A reply
   * already saved to Gmail is deleted there too, after the composer's confirm
   * and only once its holds are free, so a reply that comes back still has
   * its draft behind it. */
  async function discardQuickReply(): Promise<boolean> {
    if (quickReplyDiscardingRef.current) return false;
    const binding = quickReplyDraftBindingRef.current;
    if (binding && !window.confirm("Discard this draft permanently?")) return false;
    const messageId = expandedMsg?.id;
    const html = quickReplyDraft;
    const attachments = quickReplyAttachments;
    setQuickReplyAttachments([]);
    setQuickReplyResult(null);
    setQuickReplyFormatOpen(false);
    if (!(await replyCardAi.discard())) {
      if (expandedMsgRef.current?.id === messageId) setQuickReplyAttachments(attachments);
      return false;
    }
    if (!binding) return true;

    // Leaving or saving meanwhile must not write the draft back.
    quickReplyDiscardingRef.current = true;
    let removed: Awaited<ReturnType<typeof deleteGmailDraft>>;
    try {
      removed = await deleteGmailDraft(binding.draftId);
    } finally {
      quickReplyDiscardingRef.current = false;
    }
    if (!removed.ok) {
      // Still in Gmail, so still in the card.
      if (quickReplyDraftBindingRef.current?.draftId === binding.draftId) {
        setQuickReplyDraft(html);
        setQuickReplyAttachments(attachments);
      }
      setQuickReplyResult({ ok: false, message: removed.message });
      return false;
    }
    markDraftRemoved(binding.draftId);
    if (quickReplyDraftBindingRef.current?.draftId === binding.draftId) bindQuickReplyDraft(null);
    return true;
  }

  /** The card's Save draft. Builds the same payload `handleQuickReplySend`
   * would (threading, signature, quoted original) but stores it as a real Gmail
   * draft instead of scheduling it — so the button genuinely saves rather than
   * quietly escalating into the composer.
   *
   * Once the card has a Gmail draft, every save updates that one. An explicit
   * save keeps the reply in the card, as Gmail does; a quiet save (the reader
   * leaving) clears the card, and the reply comes back when they return. */
  async function handleQuickReplySaveDraft(options?: {
    quiet?: boolean;
    /** Save this instead of the card's current HTML (what was typed before an
     * AI write that navigation just stopped). */
    draftHtml?: string;
  }): Promise<boolean> {
    const binding = quickReplyDraftBindingRef.current;
    // Archiving the open thread leaves the reply in the card answering it.
    const msg = expandedMsg ?? lastReplyTargetRef.current;
    const envelope = binding ?? (msg ? freshReplyEnvelope(msg) : null);
    const draft = (options?.draftHtml ?? quickReplyDraft).trim();
    const draftText =
      options?.draftHtml === undefined
        ? quickReplyPlainBody
        : htmlToPlainText(options.draftHtml).trim();
    if (
      !envelope ||
      (!draftText && quickReplyAttachments.length === 0) ||
      quickReplySending ||
      quickReplySavingDraft ||
      replyCardAi.releasingHold ||
      quickReplyDiscardingRef.current
    ) {
      return false;
    }

    const attachmentKeys = quickReplyAttachments.map(attachmentKey).join("\n");
    const finishQuietSave = () => {
      setQuickReplyDraft("");
      setQuickReplyAttachments([]);
      bindQuickReplyDraft(null);
      // The holds stay with the saved draft.
      replyCardAi.forgetHold();
      replyCardAi.dismissStatus();
    };

    // A draft the reader has not changed is already saved exactly as it stands.
    if (
      binding &&
      binding.savedHtml === draft &&
      binding.savedAttachmentKeys === attachmentKeys
    ) {
      if (options?.quiet) {
        finishQuietSave();
      } else {
        setQuickReplyResult({ ok: true, message: "Draft saved to Gmail." });
      }
      return true;
    }

    const htmlBody = `${draft}${envelope.tail}`;

    setQuickReplySavingDraft(true);
    setQuickReplyResult(null);
    try {
      const saved = await saveReplyDraft(binding?.draftId ?? null, {
        update: () => replyCardDraftForm(envelope, htmlBody, { update: true }),
        create: () => replyCardDraftForm(envelope, htmlBody, { update: false }),
      });
      // Sent or deleted in another Gmail window: the reply is kept as a new draft.
      if (binding && saved.gone) markDraftRemoved(binding.draftId);
      if (!saved.ok) throw new Error(saved.message);
      // The open thread's cached copy predates this draft.
      invalidateEmailCaches();
      if (options?.quiet) {
        finishQuietSave();
        return true;
      }
      setQuickReplyResult({ ok: true, message: "Draft saved to Gmail." });
      if (saved.draftId) {
        bindQuickReplyDraft({
          ...envelope,
          draftId: saved.draftId,
          savedHtml: draft,
          savedAttachmentKeys: attachmentKeys,
        });
      }
      replyCardAi.dismissStatus();
      return true;
    } catch (err) {
      console.error("Quick reply save-draft failed:", err);
      setQuickReplyResult({
        ok: false,
        message: err instanceof Error ? err.message : "Failed to save draft",
      });
      return false;
    } finally {
      setQuickReplySavingDraft(false);
    }
  }

  /* ─── Save as Draft ──────────────────────────────────── */

  async function handleSaveDraft() {
    if (sending || aiHoldReleasing) return;
    const recipientProblem = incompleteRecipientMessage(replyTo, replyCc, replyBcc);
    if (recipientProblem) {
      setSendResult({ ok: false, message: recipientProblem });
      return;
    }

    setSending(true);
    setSendResult(null);

    try {
      const sessionId = composerSessionRef.current;
      const snapshot = getComposerDraftSnapshot();
      const currentDraftId = composerDraftIdsBySessionRef.current.get(sessionId) ?? null;
      const changed =
        composerSavedFingerprintRef.current === null ||
        composerDraftFingerprint(snapshot) !== composerSavedFingerprintRef.current;
      if (changed || !currentDraftId) {
        await enqueueComposerDraftSave(snapshot, { sessionId });
      } else {
        setDraftSaveState("saved");
        setSendResult({ ok: true, message: "Draft saved to Gmail." });
      }
      if (draftKey) clearInlineDraft(draftKey);
      setTimeout(() => {
        resetCompose();
        void refreshCurrentInbox({ silent: true });
      }, 650);
    } catch (err) {
      setSendResult({
        ok: false,
        message: err instanceof Error ? err.message : "Failed to save draft",
      });
    } finally {
      setSending(false);
    }
  }

  /* ─── AI Draft ─────────────────────────────────────── */

  async function handleReleaseAiCreatedHold(): Promise<boolean> {
    if (sending) return false;
    if (!aiCreatedHold || aiHoldReleasing) return !aiCreatedHold;
    setAiHoldReleasing(true);
    setAiDraftError(null);
    try {
      const res = await fetch(
        `/api/holds/${encodeURIComponent(aiCreatedHold.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "declined" }),
        }
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(body?.error ?? "Could not release the AI-created holds");
      }
      setReplyBody((current) => removeEmailHoldOffer(current, aiCreatedHold.id));
      setAiCreatedHold(null);
      setSendResult({
        ok: true,
        message: "The holds were released and their meeting offer was removed. Review any times you added separately before sending.",
      });
      return true;
    } catch (error) {
      setAiDraftError(
        error instanceof Error
          ? error.message
          : "Could not release the AI-created holds"
      );
      return false;
    } finally {
      setAiHoldReleasing(false);
    }
  }

  /* ─── Render ───────────────────────────────────────── */

  // Reading-pane ⋮ kebab + Tasks/HubSpot popovers (ReadingPane, Task 8) — mutually
  // exclusive so outside-click/Escape never has to pick between two open overlays.
  const [menuOpen, setMenuOpen] = useState(false);
  const [tasksMenuOpen, setTasksMenuOpen] = useState(false);
  // Task being edited from the tasks popover, plus the sibling tasks that were
  // on screen with it (EditTaskDialog's "Blocked by" picker needs candidates).
  // The dialog lives here rather than inside TasksPopover because `.email-pop`
  // stacks above the portalled modal — see TasksPopoverProps.onEditTask.
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [editingTaskPool, setEditingTaskPool] = useState<Task[]>([]);

  function openMoreMenu() {
    setMenuOpen((previous) => !previous);
    setHubspotOpen(false);
    setTasksMenuOpen(false);
  }
  function openHubspotPopover() {
    setHubspotOpen((previous) => !previous);
    setMenuOpen(false);
    setTasksMenuOpen(false);
  }
  function openTasksPopover() {
    setTasksMenuOpen((previous) => !previous);
    setMenuOpen(false);
    setHubspotOpen(false);
  }

  /* Gmail's own figure for the whole mailbox. Counting loaded rows answered a
     narrower question than the badge appears to ask — "unread on this page" —
     and drifted further from the truth the further the list was scrolled.
     Falls back to the loaded count only until the first fetch lands. */
  const unreadCount =
    unreadCounts?.INBOX ?? messages.filter((m) => !m.isRead).length;
  // The phone's bottom bar shows Gmail's own figure, never the loaded guess.
  useEffect(() => {
    publishEmailUnreadCount(unreadCounts?.INBOX ?? null);
  }, [unreadCounts?.INBOX]);
  const filteredMessages = useMemo(() => {
    if (listFilter === "unread") return messages.filter((m) => !m.isRead);
    if (listFilter === "flagged") return messages.filter((m) => m.isStarred);
    return messages;
  }, [messages, listFilter]);

  /* ─── Open the first message on load ─────────────────
     The source shows the reading room occupied — a message is open, and it is
     the hero of the screen. Landing on an empty void across ~74% of the page is
     the deviation, not the design.

     This routes through the very same `handleExpand` a row click does, but
     marked `auto`: the app chose to open this, not the reader, so it must not
     mark the message read. Otherwise every folder switch would silently clear
     the unread state of its newest conversation.

     Guarded to once per list context (folder / label / category / filter /
     search): if the user closes the message, `handleExpand`'s toggle leaves it
     closed instead of springing it back open on the next render. */
  const autoOpenedContextRef = useRef<string | null>(null);
  const handleExpandRef = useRef<
    ((msg: InboxMessage, options?: { auto?: boolean }) => void) | null
  >(null);
  const listContextKey = `${activeFolder}|${activeLabelId ?? ""}|${activeTab}|${listFilter}|${searchQuery}`;

  useEffect(() => {
    handleExpandRef.current = (msg, options) => {
      void handleExpand(msg, options);
    };
  });

  useEffect(() => {
    if (loading) return;
    // A CRM handoff is opening a specific conversation; don't race it.
    if (crmOpening) return;
    if (autoOpenedContextRef.current === listContextKey) return;
    // A phone shows the list; a conversation it opened unseen would linger
    // under the swipes and close whatever he opens next.
    if (phone) return;

    const first = filteredMessages[0];
    if (!first) return;

    autoOpenedContextRef.current = listContextKey;
    if (expandedRowMessageId) return; // the user already has something open
    handleExpandRef.current?.(first, { auto: true });
  }, [loading, listContextKey, filteredMessages, expandedRowMessageId, crmOpening, phone]);

  const expandedRowMessage = useMemo(
    () =>
      expandedRowMessageId
        ? messages.find((message) => message.id === expandedRowMessageId) ?? null
        : null,
    [expandedRowMessageId, messages]
  );
  const selectedThreadSummary = useMemo(
    () =>
      expandedMessageId
        ? threadMessages.find((message) => message.id === expandedMessageId) ?? null
        : null,
    [expandedMessageId, threadMessages]
  );
  const detailMessage = expandedMsg ?? selectedThreadSummary ?? expandedRowMessage;
  // In a multi-message conversation, this is the complete message the reader
  // explicitly opened. HubSpot waits for complete headers/body rather than
  // guessing from an inbox summary, so logging and participant lookup remain
  // accurate for every sender in the thread.
  const hubspotSourceMessage = hubspotMessage;
  // The whole open conversation, drafts excluded: Log covers every email in it,
  // and anyone copied on any of them can be ticked. Falls back to the opened
  // message when no thread (or a stale one) is loaded.
  const hubspotThreadMessages = useMemo(() => {
    if (!hubspotSourceMessage) return [];
    const conversation = threadFullMessages.some((message) => message.id === hubspotSourceMessage.id)
      ? threadFullMessages
      : [hubspotSourceMessage];
    return conversation.filter((message) => !isDraftMessage(message.labels));
  }, [hubspotSourceMessage, threadFullMessages]);
  const showExpandedDetail = Boolean(detailMessage) || Boolean(expandedThreadId);
  // Add to pipeline offers everyone on the open conversation, drafts aside,
  // newest first; the opened message alone until its thread has loaded. On a
  // group email, only the last person who wrote starts ticked (D39).
  const pipelineCard = useMemo(() => {
    if (!detailMessage) return { people: [], group: null };
    const conversation = threadFullMessages.filter(
      (message) => message.threadId === detailMessage.threadId
    );
    const messages = (conversation.length ? conversation : [detailMessage]).filter(
      (message) => !isDraftMessage(message.labels)
    );
    return {
      people: pipelineParticipants(messages, myEmail),
      group: pipelineGroup(messages, myEmail),
    };
  }, [detailMessage, threadFullMessages, myEmail]);

  // Resolve the counterparty synchronously (headers → body). Task 3 adds the
  // async calendar-attendee backstop for the null case.
  //
  // Lives here, right after `detailMessage`, rather than up with the other
  // HubSpot state/effects — `detailMessage` (and the `selectedThreadSummary` /
  // `expandedRowMessage` it folds in) isn't defined until this point in the
  // component, so an effect reading `detailMessage` can't be declared earlier.
  // Declaration order between this effect and the profile-fetch effect above
  // doesn't affect behavior: that effect keys off `hubspotCounterparty` state,
  // which changes (and re-triggers it) whenever this effect resolves a new
  // value, regardless of which effect runs first in a given commit.
  useEffect(() => {
    if (!hubspotSourceMessage) {
      setHubspotCounterparty(null);
      return;
    }
    const sync = resolveCounterparty(
      {
        from: hubspotSourceMessage.from,
        to: hubspotSourceMessage.to,
        cc: hubspotSourceMessage.cc,
        body: hubspotSourceMessage.body,
      },
      myEmail
    );
    if (sync) {
      setHubspotCounterparty({ email: sync.email, name: sync.name });
      return;
    }
    // All-self headers and no address in the body: try the linked calendar event.
    const meet = hubspotSourceMessage.body ? extractMeetCode(hubspotSourceMessage.body) : null;
    if (!meet) {
      setHubspotCounterparty(null);
      return;
    }
    let cancelled = false;
    setHubspotCounterparty(null);
    fetch(`/api/integrations/hubspot/calendar-attendees?meet=${encodeURIComponent(meet)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`calendar lookup ${r.status}`))))
      .then((d: { attendees: string[] }) => {
        if (cancelled) return;
        const email = pickNonSelfAttendee(d.attendees ?? [], myEmail);
        setHubspotCounterparty(email ? { email, name: null } : null);
      })
      .catch((err) => {
        // Nothing silent: log it. UI shows the not-a-contact / empty state, never a wrong person.
        console.error("Calendar attendee backstop failed:", err);
        if (!cancelled) setHubspotCounterparty(null);
      });
    return () => {
      cancelled = true;
    };
  }, [hubspotSourceMessage, myEmail]);

  const participantMessageId = hubspotSourceMessage?.id ?? "";

  // Keyed on content, not the `hubspotThreadMessages` array's identity: every
  // silent inbox refresh after a history change replaces
  // `threadFullMessages` with a new array of equivalent messages, which would
  // otherwise re-run the participant-matching effect below on every refresh —
  // flashing rows back to "Finding…" and re-issuing the lookup, so a person
  // ticked on a "Lookup failed" row that flips back to "Finding…" before the
  // click is silently dropped from the log.
  const hubspotParticipantsKey = useMemo(
    () => JSON.stringify(resolveThreadParticipants(hubspotThreadMessages, myEmail)),
    [hubspotThreadMessages, myEmail]
  );

  // Match every non-owner person explicitly present in From/To/CC. This is
  // independent of the optional association search: people on the email are
  // part of the email log itself, not tags the user has to discover manually.
  useEffect(() => {
    // Wait for the full Gmail message. The summary row does not carry CC, and
    // matching it early would issue a second request as soon as full headers
    // arrive (and briefly omit copied recipients like Danielle).
    if (!hubspotConfigured || !hubspotOpen || !participantMessageId) {
      setEmailParticipants([]);
      setEmailParticipantError(null);
      return;
    }

    const participants: EmailParticipant[] = JSON.parse(hubspotParticipantsKey);

    if (participants.length === 0) {
      setEmailParticipants([]);
      setEmailParticipantError(null);
      return;
    }

    const counterpartyEmail = hubspotCounterparty?.email.trim().toLowerCase() ?? "";
    // Sequence the two on-demand reads: a profile itself can fan out to company,
    // deal and activity reads, so starting participant matching concurrently is
    // enough to trip HubSpot's per-second limit on an otherwise ordinary click.
    if (
      counterpartyEmail &&
      hubspotProfileResolvedEmail !== counterpartyEmail
    ) {
      setEmailParticipants(
        participants.map((participant) => ({
          email: participant.email,
          name: participant.name || participant.email,
          status: "matching",
        }))
      );
      setEmailParticipantError(null);
      return;
    }

    const participantCacheKey = participants
      .map((participant) => participant.email)
      .sort()
      .join("|");
    const cachedParticipants =
      hubspotParticipantCacheRef.current.get(participantCacheKey);
    if (cachedParticipants) {
      setEmailParticipants(cachedParticipants);
      setEmailParticipantError(null);
      return;
    }

    let cancelled = false;
    setEmailParticipantError(null);
    setEmailParticipants(
      participants.map((participant) => ({
        email: participant.email,
        name: participant.name || participant.email,
        status: "matching",
      }))
    );

    fetch("/api/integrations/hubspot/participants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emails: participants.map((participant) => participant.email) }),
    })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(
            (body && typeof body.error === "string" && body.error) ||
              `Participant lookup failed (${res.status})`
          );
        }
        return body as {
          contacts?: Array<{ id: string; name: string; email: string | null }>;
        };
      })
      .then((body) => {
        if (cancelled) return;
        const matches = new Map(
          (body.contacts ?? [])
            .filter((contact) => Boolean(contact.email))
            .map((contact) => [contact.email!.trim().toLowerCase(), contact])
        );
        const matchedParticipants: HubSpotEmailParticipant[] = participants.map(
          (participant) => {
            const match = matches.get(participant.email);
            return {
              email: participant.email,
              name: match?.name || participant.name || participant.email,
              contactId: match?.id,
              status: match ? "matched" : "missing",
            };
          }
        );
        hubspotParticipantCacheRef.current.set(
          participantCacheKey,
          matchedParticipants
        );
        setEmailParticipants(matchedParticipants);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error("HubSpot email participant lookup failed:", error);
        const detail = error instanceof Error ? error.message : "";
        setEmailParticipants(
          participants.map((participant) => ({
            email: participant.email,
            name: participant.name || participant.email,
            status: "error",
          }))
        );
        setEmailParticipantError(
          /429|RATE_LIMIT|secondly limit/i.test(detail)
            ? "HubSpot is temporarily rate-limiting participant lookup. Try again in a moment."
            : "Couldn’t match everyone on this email in HubSpot."
        );
      });

    return () => {
      cancelled = true;
    };
  }, [
    hubspotConfigured,
    hubspotOpen,
    hubspotCounterparty?.email,
    hubspotProfileResolvedEmail,
    participantMessageId,
    hubspotParticipantsKey,
  ]);
  const isInlineMode =
    mode === "reply" || mode === "reply-all" || mode === "forward";
  const sanitizedExpandedBody = useMemo(
    () => (expandedMsg?.body ? sanitizeEmailHtmlForDisplay(expandedMsg.body) : ""),
    [expandedMsg?.body]
  );
  const calendarInviteActions = useMemo(
    () => (expandedMsg?.body ? extractCalendarInviteActions(expandedMsg.body) : []),
    [expandedMsg?.body]
  );
  const hasGoogleCalendarInviteLinks = useMemo(
    () =>
      calendarInviteActions.length > 0 ||
      /calendar\.google\.com|google\.com\/calendar/i.test(expandedMsg?.body ?? ""),
    [calendarInviteActions.length, expandedMsg?.body]
  );
  const userLabels = labels
    .filter((label) => label.type === "user")
    .sort((a, b) => a.name.localeCompare(b.name));
  const moveDestinations = useMemo(
    () => [
      ...SYSTEM_MOVE_DESTINATIONS,
      ...userLabels.map(
        (label) =>
          ({
            id: label.id,
            name: label.name,
            type: "label",
          }) satisfies MoveDestination
      ),
    ],
    [userLabels]
  );
  const filteredMoveDestinations = useMemo(() => {
    if (!moveDialogQuery.trim()) return moveDestinations;

    return moveDestinations
      .map((destination) => ({
        destination,
        score: getSearchMatchScore(destination.name, moveDialogQuery),
      }))
      .filter(
        (entry): entry is { destination: MoveDestination; score: number } =>
          entry.score !== null
      )
      .sort(
        (a, b) =>
          a.score - b.score ||
          a.destination.name.localeCompare(b.destination.name)
      )
      .map(({ destination }) => destination);
  }, [moveDestinations, moveDialogQuery]);

  function selectMoveDestinationAt(index: number) {
    const destination = filteredMoveDestinations[index];
    if (!destination) return;
    setMoveDialogHighlightedIdx(index);
    setMoveDialogSelectedId(destination.id);
  }

  useEffect(() => {
    listSuppression.clear();
  }, [activeFolder, activeLabelId, activeTab, searchQuery, listSuppression]);

  useEffect(() => {
    if (!moveDialogMessage) return;
    if (!filteredMoveDestinations.length) {
      setMoveDialogSelectedId(null);
      return;
    }

    setMoveDialogSelectedId((previous) =>
      previous && filteredMoveDestinations.some((destination) => destination.id === previous)
        ? previous
        : filteredMoveDestinations[0]?.id ?? null
    );
  }, [filteredMoveDestinations, moveDialogMessage]);
  const labelNameById = useMemo(
    () =>
      new Map<string, string>([
        ...Object.entries(SYSTEM_LABEL_NAMES),
        ...labels.map((label) => [label.id, label.name] as const),
      ]),
    [labels]
  );
  const selectedMoveDestination = useMemo(
    () =>
      filteredMoveDestinations.find(
        (destination) => destination.id === moveDialogSelectedId
      ) ?? filteredMoveDestinations[0] ?? null,
    [filteredMoveDestinations, moveDialogSelectedId]
  );

  const folderLabel = activeLabelId
    ? labels.find((label) => label.id === activeLabelId)?.name ?? "Label"
    : activeFolder === "inbox"
      ? GMAIL_CATEGORY_LABELS[activeTab]
      : GMAIL_FOLDERS.find((f) => f.value === activeFolder)?.label ?? "Inbox";
  /* A search covers all mail while the header still reads "Primary", so the
     widened scope has to be stated outright rather than left to be inferred. */
  const searchesAllMail = resolveEmailListScope({
    folder: activeFolder,
    category: activeTab,
    labelId: activeLabelId,
    search: searchQuery,
  }).searchesAllMail;
  const expandedActionTarget = detailMessage
    ? buildActionTarget(
        {
          id: detailMessage.id,
          threadId: detailMessage.threadId,
          subject: detailMessage.subject,
          isRead: detailMessage.isRead,
          isStarred: detailMessage.isStarred,
        },
        "thread"
      )
    : null;
  const expandedActionBusy = expandedActionTarget
    ? actionLoading === expandedActionTarget.messageId
    : false;
  /* The phone's Move to folder says where the conversation is now, from its
     own labels, or for several ticked ones from the list being looked at. */
  const viewLocation = activeLabelId
    ? { id: activeLabelId, name: folderLabel }
    : activeFolder === "inbox"
      ? { id: "INBOX", name: "Inbox" }
      : { id: null, name: folderLabel };
  const phoneMoveTarget =
    moveDialogMessage && !moveDialogMessage.targets
      ? messages.find((message) => message.id === moveDialogMessage.messageId) ??
        threadFullMessages.find((message) => message.id === moveDialogMessage.messageId) ??
        null
      : null;
  const phoneMoveLocation = phoneMoveTarget
    ? conversationLocation(phoneMoveTarget.labels, resolveLabelName)
    : viewLocation;
  const phoneMoveDestinations = filteredMoveDestinations.filter(
    (destination) => !PHONE_HIDDEN_MOVE_IDS.has(destination.id)
  );
  const inlineComposerLabel =
    mode === "forward" ? "Forward" : mode === "reply-all" ? "Reply All" : "Reply";
  const showInlineCopyFields =
    showCopyRecipients || mode === "reply-all" || mode === "forward" || Boolean(replyCc.trim() || replyBcc.trim());
  const composePrimaryButtonClass =
    "h-10 rounded-full bg-[var(--wb-accent)] px-4 text-sm font-medium text-white shadow-none transition-colors hover:bg-[var(--wb-accent)]/85 disabled:opacity-40";
  const composeSecondaryButtonClass =
    "h-10 rounded-full border border-[rgba(var(--wb-neutral-rgb),0.12)] bg-[rgba(var(--wb-neutral-rgb),0.04)] px-4 text-sm font-medium text-[var(--t2)] transition-colors hover:bg-[rgba(var(--wb-neutral-rgb),0.08)] hover:text-foreground disabled:opacity-40";
  const composeSubtleButtonClass =
    "h-10 rounded-full px-3 text-sm font-medium text-[var(--t2)] transition-colors hover:bg-[rgba(var(--wb-neutral-rgb),0.06)] hover:text-foreground disabled:opacity-40";
  const quickSnoozeOptions = buildQuickSnoozeOptions(new Date());

  function clearSnoozeMetadata(threadId: string) {
    setMessages((previous) =>
      previous.map((message) =>
        message.threadId === threadId
          ? { ...message, snoozeState: undefined, snoozedUntil: undefined }
          : message
      )
    );
    setThreadMessages((previous) =>
      previous.map((message) =>
        message.threadId === threadId
          ? { ...message, snoozeState: undefined, snoozedUntil: undefined }
          : message
      )
    );
    setExpandedMsg((previous) =>
      previous?.threadId === threadId
        ? { ...previous, snoozeState: undefined, snoozedUntil: undefined }
        : previous
    );
  }

  async function clearDueSnooze(threadId: string) {
    clearSnoozeMetadata(threadId);
    try {
      await fetch(`/api/email/snooze?threadId=${encodeURIComponent(threadId)}`, {
        method: "DELETE",
      });
    } catch {
      // Keep due-snooze cleanup silent during thread open.
    }
  }

  async function handleSnoozeThread(until: Date) {
    const currentMessage = expandedMsg;
    if (!currentMessage || snoozeLoading) return;

    if (Number.isNaN(until.getTime()) || until.getTime() <= Date.now()) {
      setError("Pick a future time to snooze this email.");
      setSnoozeProblem("Pick a future time to snooze this email.");
      return;
    }

    setSnoozeLoading(true);
    setSnoozeProblem(null);
    const nextLoadedMessage =
      activeFolder === "inbox" &&
      !activeLabelId &&
      expandedThreadId === currentMessage.threadId
        ? getAdjacentLoadedMessage({
            messageId: currentMessage.id,
            threadId: currentMessage.threadId,
            scope: "thread",
          })
        : null;

    try {
      const res = await fetch("/api/email/snooze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId: currentMessage.threadId,
          messageId: currentMessage.id,
          subject: currentMessage.subject || "(No subject)",
          snoozeUntil: until.toISOString(),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? "Failed to snooze email");
      }

      setError(null);
      setCustomSnoozeOpen(false);
      clearSnoozeMetadata(currentMessage.threadId);
      invalidateEmailCaches();

      if (activeFolder === "inbox" && !activeLabelId) {
        setMessages((previous) =>
          previous.filter((message) => message.threadId !== currentMessage.threadId)
        );
        if (expandedThreadId === currentMessage.threadId) {
          // The next email opens in its place. A phone keeps the reader up to
          // show it: opened behind the list, it would be marked read unseen.
          if (nextLoadedMessage) {
            if (!phone) resetExpandedThread();
            void handleExpand(nextLoadedMessage);
          } else {
            resetExpandedThread();
            setMode("idle");
          }
        }
      }

      await refreshCurrentInbox({ silent: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to snooze email");
      setSnoozeProblem(err instanceof Error ? err.message : "Failed to snooze email");
    } finally {
      setSnoozeLoading(false);
    }
  }

  function openCustomSnoozeDialog() {
    setCustomSnoozeValue(toDateTimeLocalValue(buildQuickSnoozeOptions(new Date())[0].until));
    setSnoozeProblem(null);
    setCustomSnoozeOpen(true);
  }

  async function handleCustomSnoozeSubmit() {
    const parsed = parseDateTimeLocalValue(customSnoozeValue);
    if (!parsed || parsed.getTime() <= Date.now()) {
      setError("Pick a future time to snooze this email.");
      setSnoozeProblem("Pick a future time to snooze this email.");
      return;
    }

    await handleSnoozeThread(parsed);
  }

  async function openOriginalDialog(msgOverride?: FullMessage) {
    const msg = msgOverride ?? expandedMsg;
    if (!msg || originalLoading) return;

    setOriginalDialogOpen(true);
    setOriginalMessageSubject(msg.subject || "(No subject)");

    if (originalMessageId === msg.id && originalMessageRaw) {
      return;
    }

    setOriginalLoading(true);
    setOriginalError(null);
    setOriginalMessageId(msg.id);
    setOriginalMessageRaw("");

    try {
      const res = await fetch(`/api/email/${msg.id}/original`);
      const data = (await res.json().catch(() => null)) as
        | { raw?: string; error?: string }
        | null;
      if (!res.ok) {
        throw new Error(data?.error ?? "Failed to load original email");
      }

      setOriginalMessageRaw(data?.raw ?? "");
    } catch (err) {
      setOriginalError(err instanceof Error ? err.message : "Failed to load original email");
    } finally {
      setOriginalLoading(false);
    }
  }

  /** Saves the message byte for byte as Gmail holds it. Not built from the
   * dialog's text copy: decoding to text corrupts non-UTF-8 8-bit bodies. */
  async function downloadEmailAsEml(message: { id: string; subject: string }) {
    try {
      const res = await fetch(`/api/email/${message.id}/original?format=eml`);
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? "Failed to download email");
      }

      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `${sanitizeDownloadFilename(message.subject || "email")}.eml`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Revoked a moment later: revoking in the same tick as the click can
      // cancel the download in Firefox and Safari.
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to download email");
    }
  }

  function handlePrintEmail(msgOverride?: FullMessage) {
    const msg = msgOverride ?? expandedMsg;
    if (!msg || typeof window === "undefined") return;

    const printWindow = window.open("", "_blank", "width=960,height=720");
    if (!printWindow) {
      setError("Allow pop-ups in your browser to print or save this email as PDF.");
      return;
    }

    const bodyHtml =
      msg.id === expandedMsg?.id
        ? sanitizedExpandedBody
        : sanitizeEmailHtmlForDisplay(msg.body);

    printWindow.document.open();
    printWindow.document.write(buildPrintableEmailDocument(msg, bodyHtml));
    printWindow.document.close();
    printWindow.focus();
    printWindow.onafterprint = () => {
      printWindow.close();
    };
    window.setTimeout(() => {
      printWindow.print();
    }, 250);
  }

  function handleExpandedAction(action: string) {
    if (!expandedActionTarget) return;
    void handleMessageAction(expandedActionTarget, action);
  }

  function handleOpenExpandedMoveDialog() {
    if (!expandedActionTarget) return;
    openMoveDialog(expandedActionTarget);
  }
  /* Where the open conversation sits in the list. A row is its conversation's
     newest email, so its id moves on while the conversation stays open: a reply
     goes out, a draft is saved, or Home opened it at the last email received.
     The row is then found by its conversation, so Newer/Older, the list's
     highlight and a tap on the open row all stay with it. */
  const expandedRowIndex = expandedRowMessageId
    ? messages.findIndex((message) => message.id === expandedRowMessageId)
    : -1;
  const expandedMessageIndex =
    expandedRowIndex === -1 && expandedRowMessageId && expandedThreadId
      ? messages.findIndex((message) => message.threadId === expandedThreadId)
      : expandedRowIndex;
  const expandedListRowId =
    expandedMessageIndex === -1 ? expandedRowMessageId : messages[expandedMessageIndex].id;
  const canOpenPreviousMessage = expandedMessageIndex > 0;
  const canOpenNextMessage =
    expandedMessageIndex !== -1 &&
    (expandedMessageIndex < messages.length - 1 || Boolean(nextPageToken));
  /* The pinned card's To line, for the parts of it that take a person rather
     than sending — its meeting times and AI writing. */
  const quickReplyTo = expandedMsg ? buildReplyRecipients(expandedMsg, myEmail).join(", ") : "";
  const replyAllRecipients = expandedMsg
    ? buildReplyAllRecipients(expandedMsg, myEmail)
    : { to: "", cc: "" };
  const canReplyAll =
    splitAddressHeader(replyAllRecipients.to).length +
      splitAddressHeader(replyAllRecipients.cc).length >
    1;
  /* Display strings resolved here so ThreadStack stays presentational — it owns
     layout and expand/collapse, not header formatting. */
  const boundDraftId = quickReplyDraftBinding?.draftId ?? null;
  const threadStackMessages = useMemo<ThreadStackMessage[]>(
    () =>
      threadFullMessages
        // A draft open in the reply card or the composer shows there, not twice.
        .filter(
          (message) =>
            !message.draftId ||
            (message.draftId !== boundDraftId && message.draftId !== editingDraftId)
        )
        .map((message) => ({
          id: message.id,
          senderName: formatSender(message.from),
          isDraft: isDraftMessage(message.labels),
          canEditDraft: Boolean(message.draftId),
          senderEmail: extractEmail(message.from),
          fromHeader: message.from,
          toHeader: message.to,
          ccHeader: message.cc,
          toLine: formatToLine(message.to, myEmail),
          time: formatDate(message.date),
          snippet: cleanSnippet(message.snippet),
          body: message.body,
          attachments: message.attachments,
        })),
    [boundDraftId, editingDraftId, myEmail, threadFullMessages]
  );
  /* Replies to this conversation still in Outbox, or just out of it, drawn as
     its newest messages from the moment Outbox takes them — as Gmail draws a
     reply the moment Send is pressed — until the sent email replaces them. */
  const waitingReplies = useMemo(() => {
    type Waiting = { item: ScheduledEmail; landing: boolean; canceling: boolean };
    if (!expandedThreadId) return new Map<string, Waiting>();
    const landing = landingReplies.filter((reply) => reply.item.threadId === expandedThreadId);
    const landingIds = new Set(landing.map((reply) => reply.item.id));
    const waiting: Waiting[] = outboxItems
      .filter(
        (item) =>
          item.threadId === expandedThreadId &&
          (item.status === "queued" || item.status === "sending" || item.status === "failed") &&
          !landingIds.has(item.id)
      )
      .map((item) => ({ item, landing: false, canceling: false }));
    return new Map(
      [
        ...waiting,
        ...landing.map((reply) => ({ item: reply.item, landing: true, canceling: Boolean(reply.canceling) })),
      ]
        .sort((a, b) => Date.parse(a.item.createdAt) - Date.parse(b.item.createdAt))
        .map((reply) => [`outbox:${reply.item.id}`, reply] as const)
    );
  }, [expandedThreadId, landingReplies, outboxItems]);
  const conversationMessages = useMemo<ThreadStackMessage[]>(() => {
    if (waitingReplies.size === 0) return threadStackMessages;
    // Sent as the user, named as their own earlier mail here names them.
    const mine = myEmail.toLowerCase();
    const myFrom =
      threadFullMessages.find((message) => extractEmail(message.from).toLowerCase() === mine)?.from ??
      myEmail;
    const waiting = [...waitingReplies].map(([id, { item, landing, canceling }]): ThreadStackMessage => ({
      id,
      senderName: formatSender(myFrom),
      senderEmail: extractEmail(myFrom),
      fromHeader: myFrom,
      toHeader: item.to,
      ccHeader: item.cc ?? undefined,
      toLine: formatToLine(item.to, myEmail),
      time: "",
      snippet: cleanSnippet(htmlToPlainText(item.htmlBody ?? "").slice(0, 200)),
      body: item.htmlBody ?? "",
      // Named and counted like a sent email's files; there's nothing to open yet.
      attachments: item.attachments.map((file, index) => ({
        attachmentId: `${id}:${index}`,
        filename: file.filename,
        mimeType: file.mimeType,
        size: file.size,
      })),
      pending: {
        tone:
          landing || item.status === "sending"
            ? "sending"
            : item.status === "failed" || item.lastError
              ? "failed"
              : "waiting",
        status: canceling ? "Canceling…" : landing ? "Sending now..." : <OutboxCountdown item={item} />,
      },
    }));
    return [...threadStackMessages, ...waiting];
  }, [myEmail, threadFullMessages, threadStackMessages, waitingReplies]);
  /* A lone message is not a conversation: it keeps the plain reading pane, with
     the sender header the pane has always drawn. */
  const showThreadStack = conversationMessages.length > 1;
  const detailSubject = detailMessage?.subject || (showExpandedDetail ? "Loading message..." : "(No subject)");
  const detailSenderName = detailMessage ? formatSender(detailMessage.from) : "Loading…";
  const detailFromAddress = detailMessage ? extractEmail(detailMessage.from) : "";
  /* "Reply to {FirstName}" on the pinned card, naming whoever its Send reaches:
     the sender, or on the user's own message the people it went to ("Ana +1"
     when there are more). The design source carries an explicit `firstName`
     per sender; real mail does not, so derive it — and trim the trailing
     punctuation a company sender leaves behind ("Anthropic, PBC" would
     otherwise read "Reply to Anthropic,"). */
  const [replyLead, ...replyOthers] = detailMessage
    ? buildReplyRecipients(detailMessage, myEmail)
    : [];
  const replyName = replyLead ? formatSender(replyLead) : detailSenderName;
  const replyFirstName =
    (replyName.split(/\s+/)[0]?.replace(/[,;:.]+$/, "") || replyName) +
    (replyOthers.length > 0 ? ` +${replyOthers.length}` : "");
  /* ─── EmailListPane (Task 7) view-model adapter ───────
     EmailListPane is presentational; every handler below just adapts the pane's
     id-based callbacks to the real state/handlers that already own the logic. */

  function closeFolderMenu() {
    setFolderMenuOpen(false);
    folderTriggerRef.current?.focus();
  }

  function handleSelectRow(id: string) {
    const msg = messages.find((m) => m.id === id);
    if (!msg) return;
    if (compact) setEmailListCollapsed(true);
    // Returning from the mobile list to the open conversation must retain its
    // reply. Treat selecting the current row as focus, not a close toggle.
    if (!msg.draftId && expandedThreadId === msg.threadId && expandedListRowId === msg.id) {
      if (!msg.isRead) void markThreadRead(msg.threadId);
      return;
    }
    // On a phone the reader covers the list at once; clear the last
    // conversation so it never shows, even for a moment, in the new one's place.
    if (phone && expandedThreadId && expandedThreadId !== msg.threadId) {
      resetExpandedThread({ keepListVisibility: true });
    }
    void handleExpand(msg);
  }

  function handleToggleSelectedEmail(id: string) {
    setSelectedEmailIds((current) =>
      current.includes(id)
        ? current.filter((selectedId) => selectedId !== id)
        : [...current, id]
    );
  }

  function handleToggleSelectAllVisible() {
    const visibleIds = filteredMessages.map((message) => message.id);
    const visibleIdSet = new Set(visibleIds);
    const allVisibleSelected =
      visibleIds.length > 0 && visibleIds.every((id) => selectedEmailIds.includes(id));

    if (allVisibleSelected) {
      setSelectedEmailIds((current) =>
        current.filter((id) => !visibleIdSet.has(id))
      );
      return;
    }

    const nextVisibleIds = visibleIds.slice(0, MAX_BULK_EMAIL_TARGETS);
    setSelectedEmailIds(nextVisibleIds);
    if (visibleIds.length > MAX_BULK_EMAIL_TARGETS) {
      setError(`Selected the first ${MAX_BULK_EMAIL_TARGETS} visible emails.`);
    }
  }

  async function handleBulkTrash() {
    if (actionPendingRef.current || bulkActionLoading || activeFolder === "trash") return;

    const selectedIdSet = new Set(selectedEmailIds);
    const targetsByThread = new Map<string, EmailActionTarget>();
    for (const message of filteredMessages) {
      if (!selectedIdSet.has(message.id) || targetsByThread.has(message.threadId)) continue;
      targetsByThread.set(message.threadId, buildActionTarget(message, "thread"));
    }
    const targets = [...targetsByThread.values()];

    if (targets.length === 0) return;
    if (targets.length > MAX_BULK_EMAIL_TARGETS) {
      setError(`Select no more than ${MAX_BULK_EMAIL_TARGETS} emails at a time.`);
      return;
    }

    actionPendingRef.current = true;
    setBulkActionLoading(true);
    try {
      const res = await gmailRequest.fetch("/api/email/actions/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "trash", targets }),
      }, { timeoutMs: BULK_EMAIL_ACTION_TIMEOUT_MS });
      const data = await res.json().catch(() => null);

      if (!res.ok) {
        setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
        setError(data?.error ?? "Failed to move selected emails to Trash");
        return;
      }

      const succeededThreadIds = new Set<string>(data?.succeededThreadIds ?? []);
      const succeededTargets = targets.filter((target) =>
        succeededThreadIds.has(target.threadId)
      );
      const failedTargets = targets.filter(
        (target) => !succeededThreadIds.has(target.threadId)
      );

      if (succeededTargets.length === 0) {
        setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
        setError("The selected emails could not be moved to Trash. Please try again.");
        return;
      }

      const fallbackMessage = filteredMessages.find(
        (message) => !succeededThreadIds.has(message.threadId)
      );

      succeededTargets.forEach((target) => {
        suppressTargetInCurrentView(target);
        removeThreadFromCurrentView(target.threadId);
      });

      const failedThreadIds = new Set(failedTargets.map((target) => target.threadId));
      setSelectedEmailIds(
        filteredMessages
          .filter((message) => failedThreadIds.has(message.threadId))
          .map((message) => message.id)
      );
      setUndoState({
        label: `Moved ${succeededTargets.length} email${succeededTargets.length === 1 ? "" : "s"} to Trash`,
        targets: succeededTargets,
        action: "untrash",
        bulk: true,
      });

      if (failedTargets.length > 0) {
        setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
        setError(
          data?.code === "GMAIL_QUOTA_EXCEEDED"
            ? `${failedTargets.length} emails remain selected. Gmail needs a pause; wait ${data.retryAfterSeconds} seconds, then retry.`
            : `${failedTargets.length} email${failedTargets.length === 1 ? "" : "s"} could not be moved. They remain selected.`
        );
      } else {
        setRequiresGoogleReconnect(false);
        setError(null);
      }

      if (expandedThreadId && succeededThreadIds.has(expandedThreadId)) {
        resetExpandedThread();
        if (fallbackMessage && !phone && !gmailRequest.isCoolingDown()) void handleExpand(fallbackMessage);
      }

      scheduleUnreadCounts();
      if (!fallbackMessage && failedTargets.length === 0) {
        void fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, undefined, { silent: true });
      }
    } catch (err) {
      setRequiresGoogleReconnect(false);
      setError(err instanceof Error ? err.message : "Failed to move selected emails to Trash");
      if (err instanceof GmailRequestTimeoutError) void refreshCurrentInbox({ silent: true, fresh: true });
    } finally {
      actionPendingRef.current = false;
      nextBackgroundCheckRef.current = Date.now() + 5000;
      setBulkActionLoading(false);
    }
  }

  async function handleBulkAction(action: "read" | "unread") {
    if (actionPendingRef.current || bulkActionLoading) return;
    const selectedIdSet = new Set(selectedEmailIds);
    const targetsByThread = new Map<string, EmailActionTarget>();
    for (const message of filteredMessages) {
      if (!selectedIdSet.has(message.id) || targetsByThread.has(message.threadId)) continue;
      targetsByThread.set(message.threadId, buildActionTarget(message, "thread"));
    }
    const targets = [...targetsByThread.values()];
    if (targets.length === 0 || targets.length > MAX_BULK_EMAIL_TARGETS) return;
    actionPendingRef.current = true;
    setBulkActionLoading(true);
    try {
      const res = await gmailRequest.fetch("/api/email/actions/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, targets }),
      }, { timeoutMs: BULK_EMAIL_ACTION_TIMEOUT_MS });
      const data = await res.json().catch(() => null);
      const succeeded = new Set<string>(data?.succeededThreadIds ?? []);
      if (!res.ok || succeeded.size === 0) {
        setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
        setError(data?.error ?? `Failed to ${action} selected emails`);
        return;
      }
      setSelectedEmailIds(filteredMessages.filter((message) => selectedIdSet.has(message.id) && !succeeded.has(message.threadId)).map((message) => message.id));
      setRequiresGoogleReconnect(false);
      setError(data?.failedThreadIds?.length ? `${data.failedThreadIds.length} selected emails could not be updated.` : null);
      void fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, undefined, { silent: true });
    } catch (error) {
      setError(error instanceof Error ? error.message : `Failed to ${action} selected emails`);
      if (error instanceof GmailRequestTimeoutError) void refreshCurrentInbox({ silent: true, fresh: true });
    } finally {
      actionPendingRef.current = false;
      nextBackgroundCheckRef.current = Date.now() + 5000;
      setBulkActionLoading(false);
    }
  }
  function handleBulkMove() {
    if (bulkActionLoading) return;
    const selected = new Set(selectedEmailIds);
    const byThread = new Map<string, EmailActionTarget>();
    filteredMessages.filter((message) => selected.has(message.id)).forEach((message) => {
      byThread.set(message.threadId, buildActionTarget(message, "thread"));
    });
    const targets = [...byThread.values()];
    if (!targets.length || targets.length > MAX_BULK_EMAIL_TARGETS) return;
    openMoveDialog(targets[0]);
    setMoveDialogMessage({ ...targets[0], subject: `${targets.length} selected conversation${targets.length === 1 ? "" : "s"}`, targets });
  }

  /** The phone sheet moves on the tap that picks the folder. */
  async function submitMove(picked?: MoveDestination) {
    const destination = picked ?? selectedMoveDestination;
    if (!moveDialogMessage || !destination || movePendingRef.current) return;
    const message = moveDialogMessage;
    movePendingRef.current = true;
    setMovePending(true);
    setMoveDialogError(null);
    let complete = false;
    try {
      if (!message.targets) {
        // On a phone a swipe may still be on its way to Gmail; wait for it
        // rather than reporting a move that was never tried.
        const outcome = phone && !(await waitForEmailActionSlot())
          ? "busy"
          : await handleMessageAction(message, `move:${destination.id}`);
        complete = outcome === true;
        if (complete) setRecentMoveDestinationIds(rememberMoveFolder(myEmail, destination.id));
        if (outcome === "busy") {
          setMoveDialogError("Gmail is still working on your last change. Try again in a moment.");
        } else if (outcome === "unconfirmed") {
          setMoveDialogError("Gmail didn't answer in time, so it may have moved anyway. Check the list, and try again if it's still there.");
        } else if (!outcome) {
          setMoveDialogError("This email could not be moved. Please try again.");
        }
      } else {
        setBulkActionLoading(true);
        const response = await gmailRequest.fetch("/api/email/actions/bulk", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "move", labelId: destination.id, targets: message.targets }),
        }, { timeoutMs: BULK_EMAIL_ACTION_TIMEOUT_MS });
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(data?.error ?? "Could not move the selected conversations.");
        const succeeded = new Set<string>(data?.succeededThreadIds ?? []);
        const failed = message.targets.filter((target) => !succeeded.has(target.threadId));
        if (message.targets.some((target) => succeeded.has(target.threadId))) {
          setRecentMoveDestinationIds(rememberMoveFolder(myEmail, destination.id));
        }
        setSelectedEmailIds(failed.map((target) => target.messageId));
        setRequiresGoogleReconnect(data?.code === "GOOGLE_REAUTH_REQUIRED");
        complete = failed.length === 0;
        if (!complete) {
          setMoveDialogMessage({ ...message, targets: failed, subject: `${failed.length} remaining conversation${failed.length === 1 ? "" : "s"}` });
          setMoveDialogError(`${succeeded.size} moved. ${failed.length} could not be moved and remain selected. Try again to retry only these conversations.`);
        }
        void fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, undefined, { silent: true });
      }
    } catch (error) {
      setMoveDialogError(error instanceof Error ? error.message : "Could not move these emails.");
      if (error instanceof GmailRequestTimeoutError) void refreshCurrentInbox({ silent: true, fresh: true });
    } finally {
      movePendingRef.current = false;
      setMovePending(false);
      setBulkActionLoading(false);
      if (complete) closeMoveDialog();
    }
  }

  function handleRowHover(id: string) {
    if (actionPendingRef.current || gmailRequest.isCoolingDown() || Date.now() < nextBackgroundCheckRef.current) return;
    const msg = messages.find((m) => m.id === id);
    if (!msg || msg.draftId) return;
    void fetchThreadFull(msg.threadId).catch(() => {
      // Hover warmup is optional; the visible loader handles a click failure.
    });
  }

  function registerMessageRowRef(id: string, node: HTMLDivElement | null) {
    messageRowRefs.current[id] = node;
  }

  function handleCreateTaskForRow(id: string) {
    const msg = messages.find((m) => m.id === id);
    if (msg) void handleCreateTaskFromMessage(msg);
  }

  /* ─── Phone list: swipes and stars ───────────────────
     Gmail takes one change at a time (`actionPendingRef`). A swipe made while
     the last one is on its way waits its turn rather than being dropped, so
     working down the inbox with the thumb loses nothing. */
  const phoneRowQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  // A queued swipe runs with the newest handler, which sees what is open now.
  const handleMessageActionRef = useRef(handleMessageAction);
  useEffect(() => {
    handleMessageActionRef.current = handleMessageAction;
  });

  /** Waits while another change is on its way to Gmail; false if it never lands. */
  async function waitForEmailActionSlot(): Promise<boolean> {
    for (let waited = 0; actionPendingRef.current; waited += 150) {
      if (waited >= EMAIL_ACTION_TIMEOUT_MS) return false;
      await new Promise((resolve) => window.setTimeout(resolve, 150));
    }
    return true;
  }

  function runPhoneRowAction(msg: InboxMessage, action: string): Promise<boolean> {
    const target = buildActionTarget(msg, "thread");
    const run = phoneRowQueueRef.current.then(async () => {
      if (!(await waitForEmailActionSlot())) {
        setError("Gmail is still working on your last change. Try again in a moment.");
        return false;
      }
      // "unconfirmed" counts as not done: the row comes back, and the list
      // re-reads Gmail to show whether it went after all.
      return (await handleMessageActionRef.current(target, action)) === true;
    });
    phoneRowQueueRef.current = run.catch(() => false);
    return run;
  }

  function handlePhoneTrash(id: string): Promise<boolean> {
    const msg = messages.find((m) => m.id === id);
    return msg ? runPhoneRowAction(msg, "trash") : Promise.resolve(false);
  }

  function handlePhoneMove(id: string) {
    const msg = messages.find((m) => m.id === id);
    if (msg) openMoveDialog(buildActionTarget(msg, "thread"));
  }

  function handlePhoneStar(id: string) {
    const msg = messages.find((m) => m.id === id);
    if (!msg) return;
    const starred = !msg.isStarred;
    const show = (value: boolean) =>
      setMessages((previous) => previous.map((message) =>
        message.threadId === msg.threadId ? { ...message, isStarred: value } : message));
    // The star answers the tap at once and goes back if Gmail refuses.
    show(starred);
    void runPhoneRowAction(msg, starred ? "star" : "unstar").then((done) => {
      if (!done) show(!starred);
    });
  }

  function askKittAboutOpenEmail() {
    if (!onAskKitt) return;
    const msg = expandedMsg;
    onAskKitt(msg ? emailKittContext({
      messageId: msg.id,
      threadId: msg.threadId,
      subject: msg.subject,
      from: msg.from,
      to: msg.to,
      cc: msg.cc,
      date: formatDate(msg.date),
      text: htmlToPlainText(msg.body),
    }) : null);
  }

  function askKittAboutDraft() {
    if (!onAskKitt) return;
    onAskKitt(draftKittContext({
      to: replyTo,
      subject: replySubject,
      text: htmlToPlainText(splitEmailDraft(replyBody).body),
      replyingTo: mode !== "compose" && expandedMsg
        ? { from: expandedMsg.from, text: htmlToPlainText(expandedMsg.body) }
        : undefined,
    }));
  }

  /** Draft reply with AI: open the editor on the reply, then let the editor's
   * own Write with AI draft into it, steered by his guidance if he gave any. */
  function startPhoneAiReply(guidance: string) {
    setPhoneAiSheetOpen(false);
    if (!expandedMsg) return;
    openFullReplyFromQuickDraft(phoneReplyMode);
    setPhoneAiRequest({ id: crypto.randomUUID(), notes: guidance });
  }

  function handleSuggestionSelect(index: number) {
    const suggestion = searchSuggestions[index];
    if (suggestion) applySuggestion(suggestion);
  }

  function handleClearSearch() {
    setSelectedEmailIds([]);
    setSearchInput("");
    setSearchQuery("");
  }

  function handleLoadMoreMessages() {
    setLoadingMore(true);
    fetchInbox(activeFolder, activeTab, searchQuery, activeLabelId, nextPageToken);
  }

  const emailListRows = useMemo(
    () =>
      filteredMessages.map((msg) => ({
        id: msg.id,
        name: msg.draftId ? formatDraftRecipients(msg.to) : formatSender(msg.from),
        time: formatDate(msg.date),
        subject: msg.subject || "(No subject)",
        snippet: cleanSnippet(msg.snippet),
        draft: Boolean(msg.draftId) || isDraftMessage(msg.labels),
        unread: !msg.isRead,
        starred: msg.isStarred,
        labelBadges: getRowLabelBadges(msg.labels, labelNameById),
        crmEmail:extractEmail(msg.from),
        snoozeRevisitLabel:
          msg.snoozeState === "due" && msg.snoozedUntil
            ? formatSnoozeTimestamp(msg.snoozedUntil)
            : undefined,
        taskState: taskCreationState[msg.id],
      })),
    [filteredMessages, labelNameById, taskCreationState]
  );
  const visibleSelectedEmailIds = selectedEmailIds.filter((id) =>
    emailListRows.some((row) => row.id === id)
  );
  const allVisibleEmailsSelected =
    emailListRows.length > 0 &&
    emailListRows.every((row) => visibleSelectedEmailIds.includes(row.id));

  const emailListOutboxItems = useMemo(
    () =>
      outboxItems.map((item) => ({
        id: item.id,
        subject: item.subject,
        to: item.to,
        attachmentsCount: item.attachments.length,
        statusText: outboxStatusText(item, outboxNow),
        isFailed: item.status === "failed",
        isSending: item.status === "sending",
      })),
    [outboxItems, outboxNow]
  );

  const emailListSearchSuggestions = useMemo(
    () => searchSuggestions.map((s) => ({ kind: s.type, label: s.label })),
    [searchSuggestions]
  );

  const emailListEmptyStateMessage = searchesAllMail
    ? `No mail matches "${searchQuery.trim()}"`
    : listFilter === "unread"
      ? "No unread messages"
      : listFilter === "flagged"
        ? "No flagged messages"
        : activeFolder === "inbox"
          ? activeTab === "all"
            ? "No messages in inbox"
            : `No messages in ${activeTab}`
          : `No messages in ${folderLabel}`;

  const mailboxControls: EmailMailboxControlsProps = {
    hasMessages: emailListRows.length > 0,
    selectionEnabled: activeFolder !== "trash" && activeFolder !== "drafts",
    selectedIds: visibleSelectedEmailIds,
    allVisibleSelected: allVisibleEmailsSelected,
    onToggleSelectAll: handleToggleSelectAllVisible,
    onClearSelection: () => setSelectedEmailIds([]),
    onBulkTrash: handleBulkTrash,
    onBulkMove: handleBulkMove,
    onBulkAction: (action) => void handleBulkAction(action),
    bulkActionLoading,
    searchInput,
    onSearchChange: (v) => {
      setSearchInput(v);
      setHighlightedIdx(0);
      setSearchFocused(true);
    },
    onSearchKeyDown: handleSearchKeyDown,
    onSearchSubmit: (event) => { setEmailListCollapsed(false); handleSearch(event); },
    onSearchFocus: () => {
      setSearchFocused(true);
      void warmContactSearch();
    },
    onSearchBlur: () => {
      setTimeout(() => setSearchFocused(false), 150);
    },
    searchActive: Boolean(searchQuery),
    searchesAllMail,
    onClearSearch: () => { setEmailListCollapsed(false); handleClearSearch(); },
    searchFocused,
    searchSuggestions: emailListSearchSuggestions,
    highlightedSuggestionIdx: highlightedIdx,
    onSuggestionSelect: handleSuggestionSelect,
    onSuggestionHover: setHighlightedIdx,
    refreshing,
    onRefresh: handleRefresh,
    listFilter,
    onListFilterChange: (filter) => { setEmailListCollapsed(false); setSelectedEmailIds([]); setListFilter(filter); },
  };

  const emailListFolderMenu = (
    <FolderMenu
      open={folderMenuOpen}
      activeFolder={activeFolder}
      activeLabelId={activeLabelId}
      activeCategory={activeTab}
      counts={{ inbox: unreadCount }}
      labels={userLabels.map((label) => ({
        id: label.id,
        name: label.name,
        color: labelDotColor(label.id, label.color),
      }))}
      onSelectFolder={(folder) => handleFolderChange(folder as GmailFolder)}
      onSelectLabel={handleLabelChange}
      onSelectCategory={(category) => handleCategoryChange(category as GmailTab)}
      onClose={closeFolderMenu}
      activeListFilter={listFilter}
      onSelectListFilter={(filter) => {
        setSelectedEmailIds([]);
        setListFilter(filter);
      }}
      onRefresh={handleRefresh}
      refreshing={refreshing}
      onEditSignature={() => { setSignatureDraft(signature); setEditingSignature(true); }}
    />
  );

  /* ─── ReadingPane (Task 8) view-model adapter ─────────
     ReadingPane is presentational; the chrome (toolbar/subject/sender row/
     reply-pills/composer shell) is real Ledger markup inside the component
     itself, while the carried-over regions (thread history, calendar invite,
     HTML body, attachments, the inline composer) are built here exactly as
     the pre-extraction JSX did and handed down as slots — restyled to Ledger
     tokens where they held off-brand colors, not reimplemented. */

  const readingPaneMessage: ReadingPaneMessage | null = showExpandedDetail
    ? {
        id: detailMessage?.id ?? "",
        subject: detailSubject,
        senderName: detailSenderName,
        senderEmail: detailFromAddress,
        toHeader: detailMessage?.to ?? "",
        myEmail,
        time: detailMessage?.date ? formatDate(detailMessage.date) : "",
        starred: detailMessage?.isStarred,
        isRead: detailMessage?.isRead,
        isDraft: Boolean(detailMessage?.draftId) || isDraftMessage(detailMessage?.labels),
        ccLine: expandedMsg?.cc || undefined,
      }
    : null;

  /* A new email saved as a draft is a conversation of one, shown as the
     message itself; it needs the same way back into editing. */
  const detailDraft =
    detailMessage && isDraftMessage(detailMessage.labels)
      ? threadFullMessages.find(
          (message) => message.id === detailMessage.id && message.draftId
        ) ?? null
      : null;
  const readingPaneNextLoading = loadingMore && expandedMessageIndex === messages.length - 1;
  const readingPaneMetaActionsDisabled = !expandedActionTarget || expandedActionBusy;
  const readingPaneContentActionsDisabled = !expandedMsg;


  const readingPaneInviteSlot =
    calendarInviteActions.length > 0 ? (
      <div
        style={{
          marginBottom: 16,
          borderRadius: "var(--rad-sm)",
          border: "0.5px solid var(--line-strong)",
          background: "var(--fill-1)",
          padding: "10px 12px",
          fontSize: 11,
          color: "var(--t3)",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span style={{ marginRight: 4, color: "var(--t4)" }}>Respond here:</span>
          {calendarInviteActions.map((action) => (
            <button
              key={action.responseStatus}
              type="button"
              className="act-btn"
              disabled={inviteResponseLoading !== null}
              onClick={() => void handleCalendarInviteResponse(action)}
            >
              {inviteResponseLoading === action.responseStatus ? "Saving..." : inviteResponseLabel(action.responseStatus)}
            </button>
          ))}
        </div>
        {inviteResponseResult && (
          <div
            style={{
              marginTop: 8,
              display: "flex",
              alignItems: "center",
              gap: 8,
              color: inviteResponseResult.ok ? "var(--green)" : "var(--red)",
            }}
          >
            {inviteResponseResult.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
            {inviteResponseResult.message}
          </div>
        )}
      </div>
    ) : hasGoogleCalendarInviteLinks ? (
      <div
        style={{
          marginBottom: 16,
          borderRadius: "var(--rad-sm)",
          border: "0.5px solid var(--line-strong)",
          background: "var(--fill-1)",
          padding: "10px 12px",
          fontSize: 11,
          color: "var(--t3)",
        }}
      >
        This invite uses a Google Calendar link format Motion does not recognize yet.
      </div>
    ) : null;

  const readingPaneBodySlot = showThreadStack ? (
    /* Keyed by thread: moving to another conversation starts it fresh, with its
       newest message open, rather than inheriting the last thread's state. */
    <ThreadStack
      key={expandedThreadId ?? "none"}
      messages={conversationMessages}
      onLinkClick={handleExpandedBodyLinkClick}
      onEditDraft={(messageId) => void editThreadDraft(messageId)}
      onMessageToggled={(messageId, isExpanded) => {
        // A reply still in Outbox isn't in Gmail, so HubSpot can't log it yet.
        if (waitingReplies.has(messageId)) return;
        setHubspotMessageId((current) =>
          isExpanded ? messageId : current === messageId ? null : current
        );
      }}
      renderAttachments={(message) =>
        // A reply still in Outbox has no files in Gmail to open yet.
        waitingReplies.has(message.id)
          ? null
          : renderAttachmentList(message.id, message.attachments, message.body)
      }
      renderPendingActions={(message) => {
        const reply = waitingReplies.get(message.id);
        // On its way in, or mid-send: nothing left to change.
        if (!reply || reply.landing || reply.item.status === "sending") return null;
        const { item } = reply;
        // Its minute is up: it is going to Gmail now, past undoing.
        const dueAt = Math.max(
          Date.parse(item.sendAt),
          item.nextRetryAt ? Date.parse(item.nextRetryAt) : 0
        );
        if (item.status === "queued" && dueAt <= outboxNow) return null;
        const busy = Boolean(outboxActionLoading);
        const failed = item.status === "failed";
        const undo = sentWriting.has(item.id);
        return (
          <>
            {/* A failed reply's Retry sends it now, as Send now does. */}
            <button
              type="button"
              className="act-btn"
              disabled={busy}
              onClick={() => void handleOutboxAction(item.id, "send_now")}
            >
              {outboxActionLoading === `send_now:${item.id}`
                ? "Sending…"
                : failed
                  ? "Retry"
                  : "Send now"}
            </button>
            <button
              type="button"
              className="act-btn"
              disabled={busy}
              title={undo ? "Don't send it, and put it back in the reply box" : "Don't send it"}
              onClick={() => void handleOutboxAction(item.id, "cancel")}
            >
              {outboxActionLoading === `cancel:${item.id}` ? "Canceling…" : undo ? "Undo" : "Cancel"}
            </button>
          </>
        );
      }}
    />
  ) : loadingBody ? (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="animate-pulse" style={{ height: 12, width: "100%", borderRadius: 4, background: "var(--fill-2)" }} />
      <div className="animate-pulse" style={{ height: 12, width: "85%", borderRadius: 4, background: "var(--fill-2)" }} />
      <div className="animate-pulse" style={{ height: 12, width: "70%", borderRadius: 4, background: "var(--fill-2)" }} />
      <div className="animate-pulse" style={{ height: 12, width: "90%", borderRadius: 4, background: "var(--fill-2)" }} />
    </div>
  ) : expandedMsg?.body && sanitizedExpandedBody ? (
    <EmailBody
      body={expandedMsg.body}
      messageId={expandedMsg.id}
      attachments={expandedMsg.attachments}
      onLinkClick={handleExpandedBodyLinkClick}
    />
  ) : expandedMsg?.body ? (
    /* The body loaded but carried no prose (an image-only or all-markup send).
       Say so and point at the escape hatch rather than rendering an empty void —
       a message that silently reads as blank is indistinguishable from a bug. */
    <div
      style={{
        borderRadius: "var(--rad-sm)",
        border: "0.5px solid var(--line-strong)",
        background: "var(--fill-1)",
        padding: "10px 12px",
        fontSize: 11,
        color: "var(--t3)",
      }}
    >
      This message has no readable text — it is images or markup only. Use ⋮ → View original to see
      the raw source.
    </div>
  ) : expandedMsg ? (
    <p style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--t4)" }}>
      No content
    </p>
  ) : (
    <div
      style={{
        borderRadius: "var(--rad-sm)",
        border: "0.5px solid var(--line-strong)",
        background: "var(--fill-1)",
        padding: "10px 12px",
        fontSize: 11,
        color: "var(--t3)",
      }}
    >
      Could not load the full email body yet.
    </div>
  );

  /* Per message rather than per pane: a stacked thread shows the attachments of
     each message it has open, not only the newest one's. */
  function renderAttachmentList(
    messageId: string,
    attachments: GmailMessageAttachment[],
    body: string
  ) {
    return (
      <MessageAttachmentList
        messageId={messageId}
        attachments={attachments}
        body={body}
      />
    );
  }

  /* The stack draws each open message's attachments itself, so the pane-level
     slot only applies to the single-message case. */
  const readingPaneAttachmentsSlot =
    !showThreadStack && expandedMsg
      ? renderAttachmentList(
          expandedMsg.id,
          expandedMsg.attachments,
          expandedMsg.body
        )
      : null;

  const retainedDraftAttachmentChips =
    retainedDraftAttachments.length > 0 ? (
      <div className="flex flex-wrap gap-2">
        {retainedDraftAttachments.map((attachment) => (
          <div
            key={attachment.attachmentId}
            className="flex items-center gap-2 rounded-sm border border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-neutral-rgb),0.03)] px-3 py-2 text-xs text-foreground"
          >
            <Paperclip className="h-3.5 w-3.5 text-[var(--t3)]" />
            <span className="max-w-[220px] truncate">{attachment.filename}</span>
            <span className="font-mono text-[10px] text-[var(--t3)]">
              {formatAttachmentSize(attachment.size)}
            </span>
            <button
              type="button"
              onClick={() => removeRetainedDraftAttachment(attachment.attachmentId)}
              className="rounded-full p-0.5 text-[var(--t3)] transition-colors hover:text-foreground"
              aria-label={`Remove ${attachment.filename}`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    ) : null;

  const aiHoldStatus = aiCreatedHold ? (
    <div
      aria-live="polite"
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 8,
        borderRadius: "var(--rad-sm)",
        border: "0.5px solid var(--green)",
        background: "color-mix(in srgb, var(--green) 12%, transparent)",
        padding: "8px 11px",
        fontSize: 12,
        color: "var(--green)",
      }}
    >
      <CalendarClock size={14} style={{ flexShrink: 0 }} />
      <strong>
        {aiCreatedHold.proposedCount} calendar holds created
      </strong>
      <span>
        {aiCreatedHold.meetingTypeName} · {aiCreatedHold.durationMinutes} minutes.
        They release when one is accepted or after the final option passes.
      </span>
      <button
        type="button"
        onClick={() => void handleReleaseAiCreatedHold()}
        disabled={aiHoldReleasing || sending}
        style={{
          marginLeft: "auto",
          border: 0,
          background: "transparent",
          color: "inherit",
          fontWeight: 600,
          cursor: aiHoldReleasing ? "wait" : "pointer",
          textDecoration: "underline",
          textUnderlineOffset: 3,
        }}
      >
        {aiHoldReleasing ? "Releasing…" : "Undo holds"}
      </button>
    </div>
  ) : null;

  const aiDraftNoticeBanner = aiDraftNotice ? (
    <div
      role="status"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        borderRadius: "var(--rad-sm)",
        border: "0.5px solid var(--amber)",
        background: "color-mix(in srgb, var(--amber) 12%, transparent)",
        padding: "8px 11px",
        fontSize: 12,
        color: "var(--amber)",
      }}
    >
      <AlertCircle size={14} style={{ flexShrink: 0 }} />
      {aiDraftNotice}
    </div>
  ) : null;

  const fullWritingTools = <EmailWritingTools key={`${writingSession}:${replyTo}`}
    value={replyBody} onChange={setReplyBody} onBusyChange={setWritingBusy}
    onHoldCreated={(hold) => { if (composerSessionRef.current === writingSession) setAiCreatedHold(hold); }}
    allowThreadDraft={mode === "reply" || mode === "reply-all"}
    startRequest={phone ? phoneAiRequest : null}
    onStartRequestTaken={() => setPhoneAiRequest(null)}
    penIcon={phone}
    disabled={writingBusy || sending || aiHoldReleasing}
    loadContext={async () => ({
      mode: mode === "compose" ? "new" : mode === "forward" ? "forward" : "reply",
      recipientHeader: replyTo,
      holdsInPlace: Boolean(aiCreatedHold),
      replyingTo: mode === "compose" ? undefined : expandedMsg ?? undefined,
      thread: mode !== "compose" && expandedMsg ? await fetchThreadFull(expandedMsg.threadId) : undefined,
    })} />;
  const composeFormatting = <button type="button" className="read-reply-ghost" aria-label="Formatting" aria-pressed={composeFormatOpen}
    disabled={writingBusy || sending} onClick={() => setComposeFormatOpen((open) => !open)}><Type size={16} /></button>;

  const readingPaneComposerSlot = isInlineMode ? (
    <div className="composer">
      <div className="workbench-scroll" style={{ maxHeight: "min(30vh, 320px)", overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--t4)" }}>
            {inlineComposerLabel}
          </span>
          <button type="button" onClick={() => void closeComposer()} className="rt-ico" aria-label="Close and save draft">
            <X size={14} />
          </button>
        </div>

        <div className="email-compose-address">
          <label htmlFor="email-inline-to">To</label>
          <RecipientInput
            id="email-inline-to"
            value={replyTo}
            onChange={setReplyTo}
            placeholder="To: person@company.com"
            className="h-9 rounded-sm border-[rgba(var(--wb-neutral-rgb),0.10)] bg-[rgba(var(--wb-neutral-rgb),0.05)] text-sm"
            autoFocus
          />
          {!showInlineCopyFields && <button type="button" onClick={() => setShowCopyRecipients(true)}>Cc / Bcc</button>}
        </div>

        {showInlineCopyFields && <div className="email-compose-copies">
          <div className="email-compose-field">
            <label htmlFor="email-inline-cc">Cc</label>
            <RecipientInput id="email-inline-cc" value={replyCc} onChange={setReplyCc} placeholder="Cc" className="h-9 rounded-sm text-sm" />
          </div>
          <div className="email-compose-field">
            <label htmlFor="email-inline-bcc">Bcc</label>
            <RecipientInput id="email-inline-bcc" value={replyBcc} onChange={setReplyBcc} placeholder="Bcc" className="h-9 rounded-sm text-sm" />
          </div>
        </div>}

        <EmailRichTextEditor
          value={replyBody}
          showToolbar={composeFormatOpen}
          disabled={writingBusy || sending}
          onChange={setReplyBody}
          placeholder={mode === "forward" ? "Add a note…" : "Write your reply, or choose Write with AI to draft it for you…"}
          editorClassName="max-h-[min(20vh,220px)]"
          onTabForward={() =>
            window.setTimeout(() => inlineSendButtonRef.current?.focus(), 0)
          }
        />

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <button type="button" className="act-btn" onClick={openAttachmentPicker} disabled={writingBusy || sending || aiHoldReleasing}>
            <Paperclip size={14} /> Attach files
          </button>
          {composerAttachments.length > 0 && (
            <span style={{ fontSize: 11, color: "var(--t3)" }}>
              {composerAttachments.length} file{composerAttachments.length === 1 ? "" : "s"} • {formatAttachmentSize(composerAttachmentBytes)}
            </span>
          )}
        </div>
        {composerAttachments.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {composerAttachments.map((file) => (
              <div
                key={attachmentKey(file)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  borderRadius: "var(--rad-sm)",
                  border: "0.5px solid var(--line-strong)",
                  background: "var(--fill-1)",
                  padding: "7px 11px",
                  fontSize: 12,
                  color: "var(--t1)",
                }}
              >
                <Paperclip size={14} style={{ color: "var(--t4)" }} />
                <span style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.name}</span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--t4)" }}>{formatAttachmentSize(file.size)}</span>
                <button
                  type="button"
                  onClick={() => removeComposerAttachment(file)}
                  aria-label={`Remove ${file.name}`}
                  style={{ display: "flex", border: 0, background: "transparent", color: "var(--t4)", cursor: "pointer", padding: 2 }}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        {retainedDraftAttachmentChips}

        {sendResult && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              borderRadius: "var(--rad-sm)",
              border: `0.5px solid ${sendResult.ok ? "var(--green)" : "var(--red)"}`,
              background: sendResult.ok
                ? "color-mix(in srgb, var(--green) 12%, transparent)"
                : "color-mix(in srgb, var(--red) 12%, transparent)",
              padding: "8px 11px",
              fontSize: 12,
              color: sendResult.ok ? "var(--green)" : "var(--red)",
            }}
          >
            {sendResult.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
            {sendResult.message}
          </div>
        )}

        {aiHoldStatus}
        {aiDraftNoticeBanner}

        {aiDraftError && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              borderRadius: "var(--rad-sm)",
              border: "0.5px solid var(--red)",
              background: "color-mix(in srgb, var(--red) 12%, transparent)",
              padding: "8px 11px",
              fontSize: 12,
              color: "var(--red)",
            }}
          >
            <AlertCircle size={14} style={{ flexShrink: 0 }} />
            {aiDraftError}
          </div>
        )}
      </div>

      <div className="composer-bar" style={{ flexWrap: "wrap", gap: 12 }}>
        <div className="composer-left" style={{ flexWrap: "wrap" }}>
          <button
            ref={inlineSendButtonRef}
            type="button"
            className="send-btn"
            onClick={handleSend}
            disabled={!replyTo.trim() || !replySubject.trim() || !replyPlainBody || writingBusy || sending || aiHoldReleasing}
          >
            <Send size={14} /> {sending ? "Scheduling..." : "Send"}
          </button>
          <button
            type="button"
            className="act-btn"
            onClick={handleSaveDraft}
            disabled={writingBusy || sending || aiHoldReleasing}
          >
            <FileEdit size={14} /> {draftSaveState === "saving" ? "Saving…" : "Save draft"}
          </button>
          {fullWritingTools}
          {composeFormatting}
          <button
            type="button"
            className="act-btn"
            onClick={() => { setHoldDialogTarget("full"); setHoldDialogOpen(true); }}
            disabled={writingBusy || sending || aiHoldReleasing || Boolean(aiCreatedHold)}
            title="Create three calendar holds and insert the times into this email. Nothing sends automatically."
          >
            <CalendarClock size={14} /> Add meeting times
          </button>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button type="button" className="act-btn" onClick={() => void discardComposer()}>
            Discard
          </button>
          <button
            type="button"
            className="rt-ico"
            onClick={() => {
              void openNextMessage();
            }}
            disabled={!canOpenNextMessage || loadingMore}
            aria-label="Next message"
            title="Next message"
          >
            {loadingMore && expandedMessageIndex === messages.length - 1 ? (
              <RefreshCw size={14} className="animate-spin" />
            ) : (
              <ArrowRight size={14} />
            )}
          </button>
        </div>
      </div>
      <p style={{ margin: 0, fontFamily: "var(--font-mono)", fontSize: 9, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--t4)" }}>
        Emails stay in outbox 60s before sending. Cancel or send immediately from the list panel.
      </p>
    </div>
  ) : undefined;

  const readingPaneTasksPopover = (
    <TasksPopover
      open={tasksMenuOpen}
      messageId={hubspotMessage?.id ?? null}
      createState={hubspotMessage ? (taskCreationState[hubspotMessage.id] ?? "idle") : "idle"}
      createdTask={hubspotMessage ? createdEmailTasks[hubspotMessage.id] : undefined}
      onCreateFromEmail={() => {
        // This is the exact email opened in the stack, even when a later reply
        // remains the conversation's default reply target.
        if (hubspotMessage) void handleCreateTaskFromMessage(hubspotMessage);
      }}
      onEditTask={(task, allTasks) => {
        // Close the popover as the modal opens: it would otherwise render on
        // top of the dialog, and its full-screen click-catcher would swallow
        // clicks meant for the form. Reopening refetches, so nothing goes stale.
        setTasksMenuOpen(false);
        setEditingTaskPool(allTasks);
        setEditingTask(task);
      }}
      onClose={() => setTasksMenuOpen(false)}
    />
  );

  const hubspotContact = hubspotProfile?.contact ?? null;
  const hubspotFirstDeal = hubspotProfile?.deals?.[0] ?? null;
  const readingPaneHubspotDeal =
    hubspotContact || hubspotFirstDeal
      ? {
          stage: hubspotFirstDeal?.stage,
          amount: hubspotFirstDeal?.amount != null ? formatHubSpotCurrency(hubspotFirstDeal.amount) : undefined,
          lifecycle: hubspotContact?.lifecycleStage ? formatHubSpotLifecycleStage(hubspotContact.lifecycleStage) : undefined,
          lastActivity: hubspotContact?.lastContactedAt ? formatHubSpotRelativeDate(hubspotContact.lastContactedAt) : undefined,
        }
      : undefined;

  const readingPaneHubspotPopover = (
    <HubSpotPopover
      key={hubspotCounterparty?.email ?? "none"}
      open={hubspotOpen}
      senderName={hubspotCounterparty?.name || hubspotCounterparty?.email || ""}
      senderEmail={hubspotCounterparty?.email ?? ""}
      found={hubspotProfile?.found}
      deal={readingPaneHubspotDeal}
      deals={hubspotProfile?.deals}
      recentActivity={hubspotProfile?.recentActivity}
      contact={
        hubspotContact
          ? {
              jobTitle: hubspotContact.jobTitle || undefined,
              phone: hubspotContact.phone || undefined,
              createDate: hubspotContact.createDate || undefined,
            }
          : undefined
      }
      logging={hubspotLogging}
      logResult={statusForThread(hubspotResult, hubspotMessage?.threadId)}
      error={hubspotProfileError}
      creatingContact={hubspotCreatingContact}
      onLog={() => void handleLogThreadToHubSpot()}
      threadEmailCount={hubspotThreadMessages.length}
      onOpenInHubSpot={() => {
        const url = hubspotContact?.hubspotUrl;
        if (url && typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
      }}
      onCreateContact={handleCreateHubSpotContact}
      onClose={() => setHubspotOpen(false)}
      associationsOpen={assocOpen}
      onToggleAssociations={() => setAssocOpen((v) => !v)}
      preListedCompany={hubspotProfile?.company ?? undefined}
      preListedDeals={(hubspotProfile?.deals ?? []).map((d) => ({ id: d.id, name: d.name, stage: d.stage }))}
      selectedAssociationIds={selectedAssoc}
      onToggleAssociation={toggleAssociation}
      assocQuery={assocQuery}
      onAssocQueryChange={setAssocQuery}
      assocSearching={assocSearching}
      assocSearchError={assocSearchError}
      contactResults={contactResults.filter((contact) => contact.id !== hubspotContact?.id)}
      emailParticipants={emailParticipants.filter(
        (participant) =>
          participant.email.trim().toLowerCase() !==
          (hubspotCounterparty?.email ?? "").trim().toLowerCase()
      )}
      emailParticipantError={emailParticipantError}
      participantsToAdd={participantsToAdd}
      onToggleParticipantToAdd={toggleParticipantToAdd}
      companyResults={companyResults}
      dealResults={dealResults}
      creatingCompany={creatingCompany}
      onCreateCompany={handleCreateCompany}
      createCompanyError={createCompanyError}
      onSuggest={() => void handleSuggestAssociations()}
      suggesting={suggesting}
      suggestError={suggestError}
      suggestReasons={suggestReasons}
    />
  );

  /* ─── Phone screens ──────────────────────────────────
     The reader, composer and list below run on the same state and handlers as
     the panes above; the phone only lays them out one screen at a time. */
  const phoneReaderLabels = detailMessage
    ? [...new Set([
        conversationLocation(detailMessage.labels, resolveLabelName).name,
        ...getRowLabelBadges(detailMessage.labels, labelNameById),
      ].filter(Boolean))]
    : [];
  // A reply already in the card (a resumed Gmail draft, typed words, files or
  // holds) keeps its own recipients: the bar resumes it rather than widening
  // it to everyone. Reply all stays one tap away under More.
  const quickReplyHasDraft =
    Boolean(quickReplyDraftBinding) || Boolean(quickReplyPlainBody) || quickReplyAttachments.length > 0 || Boolean(replyCardAi.hold);
  const phoneReplyMode: "reply" | "reply-all" = canReplyAll && !quickReplyHasDraft ? "reply-all" : "reply";
  const phoneReader: ReadingPanePhone = {
    onBack: () => {
      setMenuOpen(false);
      setEmailListCollapsed(false);
      // Back where they were: the list kept its place, and focus returns to
      // the row that was opened once the reader has let go of the screen.
      const rowId = expandedRowMessageId;
      window.requestAnimationFrame(() => {
        if (rowId) messageRowRefs.current[rowId]?.querySelector<HTMLElement>(".email-phone-open")?.focus({ preventScroll: true });
      });
    },
    onDraftWithAi: () => setPhoneAiSheetOpen(true),
    onReplyManually: (replyMode) => openFullReplyFromQuickDraft(replyMode),
    onKitt: askKittAboutOpenEmail,
    replyAllByDefault: phoneReplyMode === "reply-all",
    labels: phoneReaderLabels,
    textSize: <EmailTextSize size={emailTextSize} onChange={setEmailTextSize} />,
    onTurn: (towards) => (towards === "older" ? openNextMessage({ paged: true }) : openPreviousMessage({ paged: true })),
    onWarmTurn: (towards) => {
      const neighbour = messages[expandedMessageIndex + (towards === "older" ? 1 : -1)];
      if (neighbour) handleRowHover(neighbour.id);
    },
  };
  // A message is open, or one is on its way from the CRM: the reader covers
  // the list, which stays mounted underneath so its scroll position survives.
  const phoneReading = emailListCollapsed && (showExpandedDetail || Boolean(crmOpening));
  // Browser/Android Back uses the same save and navigation guards as the UI.
  // Store screen identifiers only; email bodies and draft text never enter history.
  useNavigationHistory<EmailNavigationSnapshot>("email", {
    folder: activeFolder, label: activeLabelId, category: activeTab, filter: listFilter, search: searchQuery,
    thread: phoneReading ? expandedThreadId : null,
    message: phoneReading ? expandedRowMessageId : null,
    composer: mode !== "idle" ? composerSessionRef.current : null,
    signature: editingSignature,
  }, async (next) => {
    // A completed/saved editor session must not be resurrected from history.
    if (next.composer !== null && (mode === "idle" || next.composer !== composerSessionRef.current)) return false;
    if (writingBusy || sending || aiHoldReleasing || movePendingRef.current) return false;
    let restored = next;
    let messageToOpen: InboxMessage | undefined;
    if (next.thread && (expandedThreadId !== next.thread || expandedRowMessageId !== next.message)) {
      messageToOpen = messages.find(message => message.id === next.message && message.threadId === next.thread);
      if (!messageToOpen) {
        try {
          const thread = await fetchThreadFull(next.thread);
          messageToOpen = thread.find(message => message.id === next.message);
        } catch {
          setError("Couldn't reopen that email. You can open it again from the list.");
        }
      }
      // A deleted/stale historical email must not trap Back forever. Return
      // to its list and normalize that history entry instead of substituting
      // an unrelated message from the conversation.
      if (!messageToOpen) restored = { ...next, thread: null, message: null };
    }
    if (mode !== "idle" && next.composer === null && !(await closeComposer())) return false;
    const scopeChanged = activeFolder !== next.folder || activeLabelId !== next.label || activeTab !== next.category || searchQuery !== next.search;
    // Merely revealing the list keeps its reader and quick reply mounted,
    // just like the on-screen Back button. Save only when replacing context.
    if ((scopeChanged || messageToOpen) && !(await flushQuickReplyDraftBeforeNavigation())) return false;
    if (scopeChanged) {
      resetExpandedThread();
      setActiveFolder(next.folder); setActiveLabelId(next.label); setActiveTab(next.category);
      setSearchQuery(next.search); setSearchInput(next.search); setNextPageToken(undefined);
    }
    setListFilter(next.filter);
    setSelectedEmailIds([]);
    setEditingSignature(next.signature);
    setMenuOpen(false);
    if (messageToOpen) await handleExpand(messageToOpen, { auto: true, navigationPrepared: true });
    setEmailListCollapsed(Boolean(restored.thread));
    if (!restored.thread) {
      const rowId = expandedRowMessageId;
      window.requestAnimationFrame(() => {
        if (rowId) messageRowRefs.current[rowId]?.querySelector<HTMLElement>(".email-phone-open")?.focus({ preventScroll: true });
      });
    }
    return restored === next ? true : { value: restored };
  }, {
    enabled: phone, priority: 10, initialValue: INITIAL_EMAIL_NAVIGATION,
    // The email opened after Move, Trash or Remind me takes the place of the
    // one that left the list, so Back returns to the list rather than to it.
    // So does one a swipe turned to: as in Gmail, Back goes to the list, not
    // through every email swiped past. Older and Newer leave it listed, and
    // Back steps through them in turn.
    mode: (next, previous) => {
      if (!next.thread || !previous.thread || next.thread === previous.thread) return "push";
      const paged = pagedToThreadRef.current === next.thread;
      if (paged) pagedToThreadRef.current = null;
      return paged || !messages.some((message) => message.threadId === previous.thread) ? "replace" : "push";
    },
  });
  const phoneViewUnread =
    activeFolder === "inbox" && !activeLabelId && !searchQuery
      ? unreadCounts?.[CATEGORY_UNREAD_LABEL[activeTab]]
      : undefined;
  const phoneComposerAttachments =
    composerAttachments.length > 0 || retainedDraftAttachments.length > 0 ? (
      <div className="email-phone-attachments" aria-label="Attached files">
        {composerAttachments.map((file) => (
          <span key={attachmentKey(file)} className="email-phone-attachment">
            <Paperclip aria-hidden />
            <span>{file.name}</span>
            <small>{formatAttachmentSize(file.size)}</small>
            <button type="button" aria-label={`Remove ${file.name}`} onClick={() => removeComposerAttachment(file)}>
              <X aria-hidden />
            </button>
          </span>
        ))}
        {retainedDraftAttachments.map((attachment) => (
          <span key={attachment.attachmentId} className="email-phone-attachment">
            <Paperclip aria-hidden />
            <span>{attachment.filename}</span>
            <small>{formatAttachmentSize(attachment.size)}</small>
            <button type="button" aria-label={`Remove ${attachment.filename}`} onClick={() => removeRetainedDraftAttachment(attachment.attachmentId)}>
              <X aria-hidden />
            </button>
          </span>
        ))}
      </div>
    ) : null;
  const phoneComposer = (
    <EmailPhoneComposer
      title={editingDraftId ? "Edit draft" : mode === "compose" ? "New message" : mode === "forward" ? "Forward" : mode === "reply-all" ? "Reply all" : "Reply"}
      from={myEmail}
      to={replyTo}
      onToChange={setReplyTo}
      cc={replyCc}
      onCcChange={setReplyCc}
      bcc={replyBcc}
      onBccChange={setReplyBcc}
      showCopies={showCopyRecipients}
      onShowCopies={() => setShowCopyRecipients(true)}
      subject={replySubject}
      onSubjectChange={setReplySubject}
      body={replyBody}
      onBodyChange={setReplyBody}
      bodyPlaceholder={mode === "forward" ? "Add a note…" : mode === "compose" ? "Write your message, or jot a few points for AI…" : "Write your reply, or choose Write with AI to draft it for you…"}
      formatOpen={composeFormatOpen}
      onToggleFormat={() => setComposeFormatOpen((open) => !open)}
      editorLocked={writingBusy || sending}
      attachments={phoneComposerAttachments}
      onAttach={openAttachmentPicker}
      attachDisabled={writingBusy || sending || aiHoldReleasing}
      writingTools={fullWritingTools}
      onKitt={askKittAboutDraft}
      kittDisabled={writingBusy}
      status={<>
        {templatePreviewError && <p role="alert" className="email-phone-compose-alert">Template preview failed: {templatePreviewError}</p>}
        {templateMissingVars && templateMissingVars.length > 0 && (
          <p role="status" className="email-phone-compose-alert is-warn">
            {templateMissingVars.length} {templateMissingVars.length === 1 ? "placeholder" : "placeholders"} not resolved: {templateMissingVars.map((name) => `{{${name}}}`).join(", ")}
          </p>
        )}
        {sendResult && <p role="status" className={`email-phone-compose-alert${sendResult.ok ? " is-ok" : ""}`}>{sendResult.message}</p>}
        {aiHoldStatus}
        {aiDraftNoticeBanner}
        {aiDraftError && <p role="alert" className="email-phone-compose-alert">{aiDraftError}</p>}
      </>}
      draftState={draftSaveState}
      sendLabel={sending ? "Scheduling…" : scheduledSendAt ? "Schedule" : "Send"}
      canSend={Boolean(replyTo.trim() && replySubject.trim() && replyPlainBody) && !writingBusy && !sending && !aiHoldReleasing}
      onSend={() => void handleSend()}
      onClose={() => void closeComposer()}
      onSaveDraft={() => void handleSaveDraft()}
      saveDisabled={writingBusy || sending || aiHoldReleasing}
      onDiscard={() => void discardComposer()}
      onAddMeetingTimes={() => { setHoldDialogTarget("full"); setHoldDialogOpen(true); }}
      meetingTimesDisabled={writingBusy || sending || aiHoldReleasing || Boolean(aiCreatedHold)}
      extras={mode === "compose" ? (
        <>
          <div className="email-phone-sheet-row">
            <TemplatePicker recipientEmail={replyTo.trim()} onApply={applyTemplate} disabled={writingBusy || sending || aiHoldReleasing} />
          </div>
          <div className="email-phone-sheet-row">
            <label htmlFor="email-phone-send-later" className="email-phone-label">Send later <span>Your local time</span></label>
            <input id="email-phone-send-later" className="email-phone-field" type="datetime-local" value={scheduledSendAt}
              min={new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16)}
              onChange={(event) => setScheduledSendAt(event.target.value)} disabled={writingBusy || sending || aiHoldReleasing} />
            {scheduledSendAt && <button type="button" className="email-empty-action" onClick={() => setScheduledSendAt("")}>Clear schedule</button>}
          </div>
        </>
      ) : null}
      sendNote={scheduledSendAt ? "Your email will wait in Outbox until the scheduled time." : "After you press Send you have 60 seconds to undo it from Outbox."}
    />
  );

  const signatureEditor = (
    <div className="border-b border-[rgba(var(--wb-neutral-rgb),0.05)] p-6">
      <div className="mb-3 flex items-center justify-between">
        <span className="font-[Sora,sans-serif] text-sm font-semibold text-foreground">Email Signature</span>
        <button
          type="button"
          onClick={() => setEditingSignature(false)}
          className="rounded-full p-1 text-[var(--t3)] hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <Textarea
        value={signatureDraft}
        onChange={(e) => setSignatureDraft(e.target.value)}
        placeholder="Your name, title, company..."
        className="mb-3 min-h-[100px] rounded-sm border-[rgba(var(--wb-neutral-rgb),0.10)] bg-[rgba(var(--wb-neutral-rgb),0.05)] px-4 py-3 font-mono text-sm leading-6"
        autoFocus
      />
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          className="rounded-sm bg-[var(--wb-accent)] font-mono text-[10px] tracking-widest uppercase hover:bg-[var(--wb-accent)]/85"
          onClick={() => {
            saveSignature(signatureDraft);
            setSignature(signatureDraft);
            setEditingSignature(false);
          }}
        >
          Save
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="rounded-sm border border-[rgba(var(--wb-neutral-rgb),0.10)] font-mono text-[10px] tracking-widest uppercase"
          onClick={() => setSignatureDraft(DEFAULT_SIGNATURE)}
        >
          Reset
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="rounded-sm border border-[rgba(var(--wb-neutral-rgb),0.10)] font-mono text-[10px] tracking-widest uppercase"
          onClick={() => setEditingSignature(false)}
        >
          Cancel
        </Button>
      </div>
    </div>
  );

  const snoozeChoices = (
    <div className="space-y-3">
      {/* Quick presets — previously the toolbar's snooze dropdown items
          (Clock icon), now that the reading pane's kebab collapsed
          straight to this dialog's "Snooze" action. Kept here rather
          than dropped: each still snoozes immediately via the same
          handleSnoozeThread the dropdown used to call. */}
      <div className="flex flex-wrap gap-2">
        {quickSnoozeOptions.map((option) => (
          <Button
            key={option.id}
            type="button"
            size="sm"
            variant="ghost"
            className="rounded-full border border-border px-3 text-xs"
            disabled={snoozeLoading}
            onClick={() => {
              void handleSnoozeThread(option.until);
            }}
            title={option.description}
          >
            {option.label}
          </Button>
        ))}
      </div>
      <Input
        type="datetime-local"
        value={customSnoozeValue}
        min={toDateTimeLocalValue(new Date())}
        onChange={(event) => setCustomSnoozeValue(event.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        It returns to the top of Motion&apos;s inbox when the snooze expires.
      </p>
      <div className="flex items-center justify-end gap-2 border-t border-border/50 pt-3">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="rounded-full border border-border px-3 text-xs"
          onClick={() => setCustomSnoozeOpen(false)}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          className="rounded-full px-3 text-xs"
          disabled={snoozeLoading}
          onClick={() => {
            void handleCustomSnoozeSubmit();
          }}
        >
          {snoozeLoading ? "Snoozing..." : "Snooze email"}
        </Button>
      </div>
    </div>
  );

  const emailListPane = (
    <EmailListPane
      {...mailboxControls}
      phone={phone}
      onToggleStar={handlePhoneStar}
      onSwipeTrash={mailboxControls.selectionEnabled ? handlePhoneTrash : undefined}
      onSwipeMove={mailboxControls.selectionEnabled ? handlePhoneMove : undefined}
      controlsExternal
      newMailAvailable={newMailAvailable}
      onShowNewMail={() => { messageListRef.current?.scrollTo({ top: 0 }); void refreshCurrentInbox({ silent: true, fresh: true }); }}
      folderLabel={folderLabel}
      unreadCount={unreadCount}
      messages={emailListRows}
      selectedId={expandedListRowId}
      onSelect={handleSelectRow}
      onToggleSelected={handleToggleSelectedEmail}
      onRowHover={handleRowHover}
      registerRowRef={registerMessageRowRef}
      registerScrollContainer={(node) => {
        messageListRef.current = node;
      }}
      onPointerPresenceChange={handleListPointer}
      onCreateTask={handleCreateTaskForRow}
      loading={loading}
      error={error}
      requiresGoogleReconnect={requiresGoogleReconnect}
      reconnectingGoogle={reconnectingGoogle}
      onReconnectGoogle={handleReconnectGoogle}
      emptyStateMessage={emailListEmptyStateMessage}
      searchPeople={searchPeople.search === searchQuery ? searchPeople.names : undefined}
      hasMore={Boolean(nextPageToken)}
      loadingMore={loadingMore}
      onLoadMore={handleLoadMoreMessages}
      registerLoadMoreSentinel={(node) => {
        loadMoreSentinelRef.current = node;
      }}
      // While a phone reads, Undo shows over the reader instead; this list is inert under it.
      undoState={phone && phoneReading ? null : undoState}
      undoLoading={undoLoading}
      onUndo={handleUndoLastAction}
      onDismissUndo={() => setUndoState(null)}
    />
  );

  const readingPane = (
    <ReadingPane
      phone={phone ? phoneReader : null}
      toolbarContainer={mailToolbarContainer}
      message={readingPaneMessage}
      opening={Boolean(crmOpening)}
      hubspotConfigured={hubspotConfigured}
      onDelete={() => handleExpandedAction("trash")}
      onToggleTasks={openTasksPopover}
      onToggleHubSpot={openHubspotPopover}
      onPrev={() => {
        void openPreviousMessage();
      }}
      onNext={() => {
        void openNextMessage();
      }}
      canPrev={canOpenPreviousMessage}
      canNext={canOpenNextMessage}
      nextLoading={readingPaneNextLoading}
      onToggleStar={() => handleExpandedAction(detailMessage?.isStarred ? "unstar" : "star")}
      onMarkReadUnread={() => handleExpandedAction(detailMessage?.isRead ? "unread" : "read")}
      metaActionsDisabled={readingPaneMetaActionsDisabled}
      onAttachFiles={openQuickReplyAttachmentPicker}
      onHolds={openQuickReplyHolds}
      onSaveDraft={() => void handleQuickReplySaveDraft()}
      savingDraft={quickReplySavingDraft}
      onDiscard={discardQuickReply}
      replyHasSavedDraft={Boolean(quickReplyDraftBinding)}
      onEditDraft={detailDraft ? () => void editThreadDraft(detailDraft.id) : undefined}
      onEditRecipients={() => openFullReplyFromQuickDraft()}
      onReplyAll={() => openFullReplyFromQuickDraft("reply-all")}
      canReplyAll={canReplyAll}
      onForward={() => { void (async () => {
        const message = expandedMsg;
        if (!message || !(await flushQuickReplyDraftBeforeNavigation())) return;
        if (!(await closeComposer())) return;
        startForward(message);
      })(); }}
      writingTools={<EmailWritingTools key={readingPaneMessage?.id ?? "empty"}
        allowThreadDraft
        onHoldCreated={(hold) => { if (expandedMsgRef.current?.id === expandedMsg?.id) replyCardAi.adoptHold(hold); }}
        value={quickReplyDraft} onChange={(html) => { setQuickReplyDraft(html); setQuickReplyResult(null); }} onBusyChange={setQuickWritingBusy}
        disabled={readingPaneContentActionsDisabled || quickReplySending || quickReplySavingDraft || replyCardAi.releasingHold}
        loadContext={async () => ({ mode: "reply", recipientHeader: quickReplyTo,
          holdsInPlace: Boolean(replyCardAi.hold),
          replyingTo: expandedMsg ?? undefined,
          thread: expandedMsg ? await fetchThreadFull(expandedMsg.threadId) : undefined,
        })} />}
      writingBusy={quickWritingBusy}
      aiAction={replyCardAi.action}
      replyHold={
        replyCardAi.hold
          ? {
              count: replyCardAi.hold.proposedCount,
              meetingTypeName: replyCardAi.hold.meetingTypeName,
              durationMinutes: replyCardAi.hold.durationMinutes,
            }
          : null
      }
      onUndoHolds={() => { setQuickReplyResult(null); void replyCardAi.undoHolds(); }}
      undoingHolds={replyCardAi.releasingHold}
      replyAiNotice={
        replyCardAi.error
          ? { tone: "error", message: replyCardAi.error }
          : replyCardAi.notice
            ? { tone: "warn", message: replyCardAi.notice }
            : null
      }
      replyFirstName={replyFirstName}
      replyDraft={quickReplyDraft}
      replyAttachments={quickReplyAttachments}
      onRemoveReplyAttachment={removeQuickReplyAttachment}
      replyDraftEmpty={!quickReplyPlainBody}
      formatOpen={quickReplyFormatOpen}
      onToggleFormat={() => setQuickReplyFormatOpen((open) => !open)}
      onReplyDraftChange={(value) => {
        setQuickReplyDraft(value);
        if (quickReplyResult) setQuickReplyResult(null);
      }}
      onReplySend={() => {
        void handleQuickReplySend();
      }}
      replySending={quickReplySending}
      replyResult={quickReplyResult}
      onSnooze={openCustomSnoozeDialog}
      onMove={handleOpenExpandedMoveDialog}
      onPrint={() => handlePrintEmail()}
      onViewOriginal={() => {
        void openOriginalDialog();
      }}
      onDownloadEml={() => {
        if (expandedMsg) void downloadEmailAsEml(expandedMsg);
      }}
      contentActionsDisabled={readingPaneContentActionsDisabled}
      moreOpen={menuOpen}
      onToggleMore={openMoreMenu}
      onCloseMore={() => setMenuOpen(false)}
      isComposing={isInlineMode}
      composerSlot={readingPaneComposerSlot}
      bodyScrollRef={expandedBodyRef}
      hideSenderRow={showThreadStack}
      inviteSlot={readingPaneInviteSlot}
      bodySlot={readingPaneBodySlot}
      attachmentsSlot={readingPaneAttachmentsSlot}
      tasksPopover={readingPaneTasksPopover}
      hubspotPopover={readingPaneHubspotPopover}
      pipeline={
        detailMessage && !readingPaneMessage?.isDraft
          ? (place) => (
              <AddToPipeline
                place={place}
                threadId={detailMessage.threadId}
                participants={pipelineCard.people}
                group={pipelineCard.group}
              />
            )
          : undefined
      }
      calendar={
        // A Google invitation is on the calendar already.
        detailMessage && !readingPaneMessage?.isDraft && !readingPaneInviteSlot
          ? (place) => <AddToCalendar place={place} messageId={detailMessage.id} />
          : undefined
      }
    />
  );

  const phoneScreen = (
    <div className="email-phone-screen">
      <input ref={attachmentInputRef} type="file" multiple className="hidden" onChange={handleAttachmentSelection} />
      <input ref={quickReplyAttachmentInputRef} type="file" multiple className="hidden" onChange={handleQuickReplyAttachmentSelection} />
      <div className="email-phone-inbox" inert={phoneReading || mode !== "idle" || editingSignature}>
        <EmailPhoneHeader
          controls={mailboxControls}
          selectionHasUnread={filteredMessages.some((message) => visibleSelectedEmailIds.includes(message.id) && !message.isRead)}
          foldersOpen={phoneDrawerOpen}
          onOpenFolders={() => setPhoneDrawerOpen(true)}
          onAskKitt={() => onAskKitt?.(null)}
          account={{ name: session?.user?.name || myEmail, image: session?.user?.image }}
          onOpenAccount={() => onNavigate?.("settings")}
        />
        <div className="email-phone-title">
          <h1>{searchQuery ? "Search results" : folderLabel}</h1>
          {searchQuery ? (
            <span className="email-phone-pill">{searchesAllMail ? "All mail" : folderLabel}</span>
          ) : phoneViewUnread ? (
            <span className="email-phone-pill">{phoneViewUnread} unread</span>
          ) : null}
        </div>
        {searchQuery && searchPeople.search === searchQuery && searchPeople.names.length > 0 ? (
          <p className="email-phone-search-people" title={searchPeople.names.join(", ")}>
            {alsoSearchedMailWith(searchPeople.names)}
          </p>
        ) : null}
        <div className="email-phone-filters" role="group" aria-label="Filter conversations">
          {(["all", "unread", "flagged"] as const).map((filter) => (
            <button key={filter} type="button" aria-pressed={listFilter === filter} onClick={() => mailboxControls.onListFilterChange(filter)}>
              {filter === "flagged" ? "Starred" : filter === "all" ? "All" : "Unread"}
            </button>
          ))}
        </div>
        {error && messages.length > 0 && !requiresGoogleReconnect && (
          <p role="alert" className="email-phone-alert">{error}</p>
        )}
        <div className="email-phone-outbox">
          <EmailOutboxStatus items={emailListOutboxItems} actionLoading={outboxActionLoading}
            error={outboxActionError} notice={outboxNotice} onAction={handleOutboxAction} />
        </div>
        {emailListPane}
        <button type="button" className="email-phone-compose" onClick={() => void handleComposeRequested()}>
          <PenLine aria-hidden />
          Compose
        </button>
      </div>
      {phoneReading && <div className="email-phone-layer" inert={mode !== "idle" || editingSignature}>{readingPane}</div>}
      {mode !== "idle" && <div className="email-phone-layer">{phoneComposer}</div>}
      {editingSignature && <div className="email-phone-layer email-phone-signature">{signatureEditor}</div>}
      {error && (phoneReading || mode !== "idle") && (
        <div role="alert" className="email-phone-alert is-over">
          <span>{error}</span>
          {requiresGoogleReconnect && (
            <button type="button" className="email-phone-alert-action" onClick={handleReconnectGoogle} disabled={reconnectingGoogle}>
              {reconnectingGoogle ? "Reconnecting…" : "Reconnect Google"}
            </button>
          )}
          <button type="button" className="email-phone-alert-close" aria-label="Dismiss" onClick={() => setError(null)}>
            <X aria-hidden />
          </button>
        </div>
      )}
      {undoState && phoneReading && mode === "idle" && (
        <div className="email-phone-toast is-over" role="status">
          <span>{undoState.label}</span>
          <button type="button" onClick={() => void handleUndoLastAction()} disabled={undoLoading}>
            {undoLoading ? "Undoing…" : "Undo"}
          </button>
          <button type="button" className="email-phone-toast-close" aria-label="Dismiss undo" onClick={() => setUndoState(null)}>
            <X aria-hidden />
          </button>
        </div>
      )}
      <EmailPhoneDrawer
        open={phoneDrawerOpen}
        onClose={() => setPhoneDrawerOpen(false)}
        activeFolder={activeFolder}
        activeLabelId={activeLabelId}
        activeCategory={activeTab}
        inboxUnread={unreadCounts?.INBOX}
        labels={userLabels.map((label) => ({
          id: label.id,
          name: label.name,
          color: labelDotColor(label.id, label.color),
        }))}
        onSelectFolder={(folder) => void handleFolderChange(folder as GmailFolder)}
        onSelectLabel={(labelId) => void handleLabelChange(labelId)}
        onSelectCategory={(category) => void handleCategoryChange(category as GmailTab)}
        onNavigate={onNavigate}
        onRefresh={handleRefresh}
        refreshing={refreshing}
        onEditSignature={() => { setSignatureDraft(signature); setEditingSignature(true); }}
      />
      <EmailPhoneAiSheet
        open={phoneAiSheetOpen}
        replyingTo={replyFirstName}
        onDraft={startPhoneAiReply}
        onClose={() => setPhoneAiSheetOpen(false)}
      />
    </div>
  );

  return (
    <section className={`email-workspace${compact ? " email-workspace-compact" : ""}${phone ? " email-phone" : ""}`} aria-label="Email workspace" style={{ "--email-text-size": `${emailTextSize}px` } as CSSProperties}>
      <EmailHoldDialog
        open={holdDialogOpen}
        onOpenChange={setHoldDialogOpen}
        recipientHeader={holdDialogTarget === "quick" ? quickReplyTo : replyTo}
        draftText={holdDialogOpen ? htmlToPlainText(splitEmailDraft(holdDialogTarget === "quick" ? quickReplyDraft : replyBody).body) : ""}
        subject={holdDialogTarget === "quick" ? expandedMsg?.subject : replySubject}
        loadContext={async () => ({
          mode: holdDialogTarget === "quick" ? "reply" : mode === "compose" ? "new" : mode === "forward" ? "forward" : "reply",
          recipientHeader: holdDialogTarget === "quick" ? quickReplyTo : replyTo,
          replyingTo: holdDialogTarget === "quick" || mode !== "compose" ? expandedMsg ?? undefined : undefined,
          thread: (holdDialogTarget === "quick" || mode !== "compose") && expandedMsg ? await fetchThreadFull(expandedMsg.threadId) : undefined,
        })}
        onCreated={handleHoldEmailCreated}
      />
      {phone ? (
        <EmailPhoneMoveSheet
          open={moveDialogMessage !== null}
          subject={moveDialogMessage?.subject ?? ""}
          location={phoneMoveLocation.name}
          currentId={phoneMoveLocation.id}
          destinations={phoneMoveDestinations}
          recentDestinationIds={recentMoveDestinationIds}
          query={moveDialogQuery}
          onQueryChange={(query) => {
            setMoveDialogQuery(query);
            setMoveDialogHighlightedIdx(0);
          }}
          pending={movePending}
          error={moveDialogError}
          onMove={(destinationId) => {
            const destination = moveDestinations.find((candidate) => candidate.id === destinationId);
            if (destination) void submitMove(destination);
          }}
          onClose={closeMoveDialog}
        />
      ) : (
      <Dialog
        open={moveDialogMessage !== null}
        onOpenChange={(open) => {
          if (!open) closeMoveDialog();
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Move Email</DialogTitle>
            <DialogDescription>
              Choose a destination. A custom folder keeps the conversation out of Inbox.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={moveDialogQuery}
                onChange={(event) => {
                  setMoveDialogQuery(event.target.value);
                  setMoveDialogHighlightedIdx(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    closeMoveDialog();
                    return;
                  }

                  if (!filteredMoveDestinations.length || !moveDialogMessage) return;

                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    selectMoveDestinationAt(
                      (moveDialogHighlightedIdx + 1) % filteredMoveDestinations.length
                    );
                    return;
                  }

                  if (event.key === "ArrowUp") {
                    event.preventDefault();
                    selectMoveDestinationAt(
                      moveDialogHighlightedIdx <= 0
                        ? filteredMoveDestinations.length - 1
                        : moveDialogHighlightedIdx - 1
                    );
                    return;
                  }

                  if (event.key === "Enter") {
                    event.preventDefault();
                    void submitMove();
                  }
                }}
                placeholder="Search folders and labels..."
                className="pl-9"
                autoFocus
              />
            </div>

            <div className="max-h-72 overflow-y-auto rounded-xl border border-border/60 bg-card/60">
              {filteredMoveDestinations.length > 0 ? (
                filteredMoveDestinations.slice(0, 12).map((destination, index) => (
                  <button
                    key={destination.id}
                    type="button"
                    className={cn(
                      "flex w-full items-center justify-between gap-3 border-b border-border/40 px-3 py-2.5 text-left text-sm transition-colors last:border-b-0",
                      moveDialogSelectedId === destination.id
                        ? "bg-primary/10 text-foreground"
                        : index === moveDialogHighlightedIdx
                          ? "bg-muted/60 text-foreground"
                          : "hover:bg-muted/60"
                    )}
                    onMouseEnter={() => {
                      setMoveDialogHighlightedIdx(index);
                    }}
                    onClick={() => {
                      selectMoveDestinationAt(index);
                    }}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">{destination.name}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {destination.type === "system" ? "System folder" : "Gmail label"}
                      </p>
                    </div>
                    {moveDialogSelectedId === destination.id ? (
                      <span className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                        Selected
                      </span>
                    ) : index === 0 && moveDialogQuery.trim() ? (
                      <span className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                        Best match
                      </span>
                    ) : null}
                  </button>
                ))
              ) : (
                <div className="px-3 py-4 text-sm text-muted-foreground">
                  No folders matched
                  {moveDialogQuery.trim() ? ` "${moveDialogQuery.trim()}"` : ""}.
                </div>
              )}
            </div>

            {moveDialogError && <p role="alert" className="text-sm text-red-500">{moveDialogError}</p>}
            {moveDialogMessage && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-3">
                <p className="text-xs text-muted-foreground">
                  Moving:
                  {" "}
                  <span className="font-medium text-foreground">
                    {moveDialogMessage.subject}
                  </span>
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="rounded-full border border-border px-3 text-xs"
                    disabled={movePending}
                    onClick={closeMoveDialog}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    className="rounded-full px-3 text-xs"
                    disabled={!selectedMoveDestination || movePending}
                    onClick={() => void submitMove()}
                  >
                    {movePending
                      ? "Moving..."
                      : `Move to ${selectedMoveDestination?.name ?? "selected folder"}`}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
      )}

      {phone ? (
        <EmailPhoneSheet
          open={customSnoozeOpen}
          onClose={() => setCustomSnoozeOpen(false)}
          title="Remind me"
          description="Motion hides this conversation until the time you choose, then brings it back to the top of your inbox. Nothing changes in Gmail."
        >
          <div className="email-phone-snooze">{snoozeChoices}</div>
          {snoozeProblem && <p role="alert" className="email-phone-sheet-error">{snoozeProblem}</p>}
        </EmailPhoneSheet>
      ) : (
      <Dialog open={customSnoozeOpen} onOpenChange={setCustomSnoozeOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Snooze Email</DialogTitle>
            <DialogDescription>
              Hide this conversation from Motion until later. Gmail has no snooze
              in its API, so this is Motion&apos;s own — the thread stays in your
              Gmail inbox and still reaches you on your phone.
            </DialogDescription>
          </DialogHeader>
          {snoozeChoices}
        </DialogContent>
      </Dialog>
      )}

      <Dialog open={originalDialogOpen} onOpenChange={setOriginalDialogOpen}>
        <DialogContent className="max-w-5xl">
          <DialogHeader>
            <DialogTitle>Original email source</DialogTitle>
            <DialogDescription>
              Raw MIME for {originalMessageSubject || "the selected email"}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Download the raw message or use Print / Save PDF from the browser dialog.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="rounded-full border border-border px-3 text-xs"
                  onClick={() => handlePrintEmail()}
                  disabled={!expandedMsg}
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print / Save PDF
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="rounded-full border border-border px-3 text-xs"
                  onClick={() => {
                    if (originalMessageId) {
                      void downloadEmailAsEml({ id: originalMessageId, subject: originalMessageSubject });
                    }
                  }}
                  disabled={!originalMessageId}
                >
                  <Download className="h-3.5 w-3.5" />
                  Download .eml
                </Button>
              </div>
            </div>

            <div className="max-h-[60vh] overflow-auto rounded-xl border border-border/60 bg-card/60">
              {originalLoading ? (
                <div className="space-y-2 p-4">
                  <Skeleton className="h-4 w-full rounded bg-[rgba(var(--wb-neutral-rgb),0.05)]" />
                  <Skeleton className="h-4 w-[94%] rounded bg-[rgba(var(--wb-neutral-rgb),0.05)]" />
                  <Skeleton className="h-4 w-[88%] rounded bg-[rgba(var(--wb-neutral-rgb),0.05)]" />
                  <Skeleton className="h-4 w-[82%] rounded bg-[rgba(var(--wb-neutral-rgb),0.05)]" />
                </div>
              ) : originalError ? (
                <div className="p-4 text-sm text-[var(--red)]">{originalError}</div>
              ) : (
                <pre className="overflow-x-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-6 text-[var(--t2)]">
                  {originalMessageRaw || "No raw source available."}
                </pre>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {editingTask && (
        <EditTaskDialog
          task={editingTask}
          open={!!editingTask}
          onOpenChange={(open) => {
            if (!open) setEditingTask(null);
          }}
          // Other callers refetch a list they own; the email view has none —
          // the popover refetches whenever it reopens, so just drop the task.
          onSaved={() => setEditingTask(null)}
          allTasks={editingTaskPool}
        />
      )}

      {phone ? phoneScreen : (<>
      <EmailWorkspaceHeader
        textSizeControl={<EmailTextSize size={emailTextSize} onChange={setEmailTextSize} />}
        folderLabel={folderLabel}
        listHidden={emailListCollapsed}
        canToggleList={!compact || emailListCollapsed}
        onToggleList={() => { setEmailListCollapsed((hidden) => !hidden); setFolderMenuOpen(false); }}
        onCompose={() => void handleComposeRequested()}
        folderMenu={emailListFolderMenu}
        folderMenuOpen={folderMenuOpen}
        onToggleFolderMenu={() => setFolderMenuOpen((open) => !open)}
        registerFolderTrigger={(node) => { folderTriggerRef.current = node; }}
      />
      <div className="email-workspace-card">
        <div className="email-mailbox-toolbar" role="region" aria-label="Mail toolbar">
          <div className="email-mailbox-controls">
            <EmailMailboxControls {...mailboxControls} />
            <EmailOutboxStatus items={emailListOutboxItems} actionLoading={outboxActionLoading}
              error={outboxActionError} notice={outboxNotice} onAction={handleOutboxAction} />
          </div>
          {emailListCollapsed && newMailAvailable && <button type="button" className="email-new-mail" onClick={() => { setEmailListCollapsed(false); void refreshCurrentInbox({ silent: true, fresh: true }); }}>Show new mail</button>}
          <div className="email-reading-actions" ref={setMailToolbarContainer} hidden={visibleSelectedEmailIds.length > 0} />
        </div>
        {error && messages.length > 0 && !requiresGoogleReconnect && (
          <div role="alert" style={{ padding: "10px 14px", color: "var(--red)", fontSize: 13, overflowWrap: "anywhere" }}>{error}</div>
        )}
        {activeFolder === "inbox" && !activeLabelId && !searchQuery && <EmailCategoryTabs
          activeCategory={activeTab} counts={unreadCounts}
          onSelect={(category) => { if (category !== activeTab) void handleCategoryChange(category); }}
        />}

        <div className="email-workspace-panes">
          <input
            ref={attachmentInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleAttachmentSelection}
          />
          <input
            ref={quickReplyAttachmentInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleQuickReplyAttachmentSelection}
          />

          {/* ═══ LEFT PANEL: Email List (EmailListPane, Task 7) ═══ */}
          {!emailListCollapsed && emailListPane}
          {/* ═══ END LEFT PANEL ═══ */}

          {/* ═══ RIGHT PANEL: Email Detail ═══ */}
          {(!compact || emailListCollapsed) && (
            <div className="email-detail-pane">
            {compact && (
              <div className="email-compact-back">
                <button
                  type="button"
                  onClick={() => {
                    setEmailListCollapsed(false);
                    setFolderMenuOpen(false);
                  }}
                  aria-label="Back to message list"
                >
                  <ArrowLeft aria-hidden="true" />
                  Back to {folderLabel}
                </button>
              </div>
            )}
            {/* Signature editor overlay */}
            {editingSignature && signatureEditor}

            {/* Compose new email (standalone) */}
            {mode === "compose" && !expandedThreadId ? (
              <div className="email-new-message flex flex-1 flex-col p-6">
                <div className="mb-4 flex items-center justify-between">
                  <div>
                    <span className="font-[Sora,sans-serif] text-lg font-bold text-foreground">
                      {editingDraftId ? "Edit Draft" : "New Message"}
                    </span>
                    {draftSaveState !== "idle" && (
                      <span className="ml-3 font-mono text-[9px] tracking-widest text-[var(--t3)] uppercase">
                        {draftSaveState === "saving"
                          ? "Saving to Gmail…"
                          : draftSaveState === "saved"
                            ? "Saved to Gmail"
                            : "Save failed"}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void closeComposer()}
                    className="rounded-full p-1 text-[var(--t3)] hover:text-foreground"
                    aria-label="Close and save draft"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="email-compose-fields">
                  <div className="email-compose-address">
                    <label htmlFor="email-compose-to">To</label>
                    <RecipientInput id="email-compose-to" value={replyTo} onChange={setReplyTo} placeholder="Name or email address" className="h-10 rounded-lg text-sm" autoFocus />
                    {!showCopyRecipients && <button type="button" onClick={() => setShowCopyRecipients(true)}>Cc / Bcc</button>}
                  </div>
                  {showCopyRecipients && <div className="email-compose-copies">
                    <div className="email-compose-field">
                      <label htmlFor="email-compose-cc">Cc</label>
                      <RecipientInput id="email-compose-cc" value={replyCc} onChange={setReplyCc} placeholder="Copy recipients" className="h-10 rounded-lg text-sm" />
                    </div>
                    <div className="email-compose-field">
                      <label htmlFor="email-compose-bcc">Bcc</label>
                      <RecipientInput id="email-compose-bcc" value={replyBcc} onChange={setReplyBcc} placeholder="Hidden copy recipients" className="h-10 rounded-lg text-sm" />
                    </div>
                  </div>}
                  <div className="email-compose-address email-compose-subject">
                    <label htmlFor="email-compose-subject">Subject</label>
                    <Input id="email-compose-subject" value={replySubject} onChange={(e) => setReplySubject(e.target.value)} placeholder="What’s this about?" className="h-10 rounded-lg text-sm" />
                  </div>
                  <EmailRichTextEditor
                    className="email-compose-editor"
                    value={replyBody}
                    showToolbar={composeFormatOpen}
                    disabled={writingBusy || sending}
                    onChange={setReplyBody}
                    placeholder="Write your message, or jot a few points for AI…"
                    onTabForward={() =>
                      window.setTimeout(
                        () => standaloneSendButtonRef.current?.focus(),
                        0
                      )
                    }
                  />
                  {templatePreviewError && (
                    <div
                      className="flex items-start gap-2 rounded-sm px-3 py-2 text-xs"
                      style={{
                        border: "0.5px solid var(--red)",
                        background: "color-mix(in srgb, var(--red) 12%, transparent)",
                        color: "var(--red)",
                      }}
                    >
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <div className="flex-1">
                        <div className="font-medium">Template preview failed</div>
                        <div className="mt-0.5 opacity-80">{templatePreviewError}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setTemplatePreviewError(null)}
                        className="opacity-70 hover:opacity-100"
                        aria-label="Dismiss template preview error"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  {templateMissingVars && templateMissingVars.length > 0 && (
                    <div
                      className="flex items-start gap-2 rounded-sm px-3 py-2 text-xs"
                      style={{
                        border: "0.5px solid #f59e0b",
                        background: "color-mix(in srgb, #f59e0b 12%, transparent)",
                        color: "#f59e0b",
                      }}
                    >
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <div className="flex-1">
                        <div className="font-medium">
                          {templateMissingVars.length}{" "}
                          {templateMissingVars.length === 1 ? "placeholder" : "placeholders"} not resolved
                        </div>
                        <div className="mt-0.5">
                          {templateMissingVars.map((v) => `{{${v}}}`).join(", ")}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setTemplateMissingVars(null)}
                        className="opacity-70 hover:opacity-100"
                        aria-label="Dismiss missing placeholders warning"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        className="rounded-sm border border-[rgba(var(--wb-neutral-rgb),0.10)]"
                        onClick={openAttachmentPicker}
                        disabled={writingBusy || sending || aiHoldReleasing}
                      >
                        <Paperclip className="h-3.5 w-3.5" />
                        Attach files
                      </Button>
                      {composerAttachments.length > 0 && (
                        <span className="text-[11px] text-[var(--t3)]">
                          {composerAttachments.length} file{composerAttachments.length === 1 ? "" : "s"} • {formatAttachmentSize(composerAttachmentBytes)}
                        </span>
                      )}
                    </div>
                    {composerAttachments.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {composerAttachments.map((file) => (
                          <div
                            key={attachmentKey(file)}
                            className="flex items-center gap-2 rounded-sm border border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-neutral-rgb),0.03)] px-3 py-2 text-xs text-foreground"
                          >
                            <Paperclip className="h-3.5 w-3.5 text-[var(--t3)]" />
                            <span className="max-w-[220px] truncate">{file.name}</span>
                            <span className="font-mono text-[10px] text-[var(--t3)]">
                              {formatAttachmentSize(file.size)}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeComposerAttachment(file)}
                              className="rounded-full p-0.5 text-[var(--t3)] transition-colors hover:text-foreground"
                              aria-label={`Remove ${file.name}`}
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {retainedDraftAttachmentChips}
                  </div>
                  {sendResult && (
                    <div
                      className="flex items-center gap-2 rounded-sm px-3 py-2 text-xs"
                      style={{
                        border: `0.5px solid ${sendResult.ok ? "var(--green)" : "var(--red)"}`,
                        background: sendResult.ok
                          ? "color-mix(in srgb, var(--green) 12%, transparent)"
                          : "color-mix(in srgb, var(--red) 12%, transparent)",
                        color: sendResult.ok ? "var(--green)" : "var(--red)",
                      }}
                    >
                      {sendResult.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertCircle className="h-3.5 w-3.5" />}
                      {sendResult.message}
                    </div>
                  )}
                  {aiHoldStatus}
                  {aiDraftNoticeBanner}
                  <details className="email-compose-send-later" open={scheduledSendAt ? true : undefined}>
                    <summary>{scheduledSendAt ? "Scheduled delivery" : "Send later"}</summary>
                    <div>
                      <label htmlFor="scheduled-send-at">Date and time (your local time)</label>
                      <Input id="scheduled-send-at" type="datetime-local" value={scheduledSendAt}
                        min={new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16)}
                        onChange={(event) => setScheduledSendAt(event.target.value)} disabled={writingBusy || sending || aiHoldReleasing}
                        className="h-9 w-auto rounded-lg text-xs" />
                      {scheduledSendAt && <Button type="button" variant="ghost" onClick={() => setScheduledSendAt("")}>Clear schedule</Button>}
                    </div>
                  </details>
                </div>
                <div className="email-compose-footer">
                    <Button
                      ref={standaloneSendButtonRef}
                      type="button"
                      className={composePrimaryButtonClass}
                      onClick={handleSend}
                      disabled={!replyTo.trim() || !replySubject.trim() || !replyPlainBody || writingBusy || sending || aiHoldReleasing}
                    >
                      <Send className="h-3.5 w-3.5" />
                      {sending ? "Scheduling..." : scheduledSendAt ? "Schedule" : "Send"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className={composeSecondaryButtonClass}
                      onClick={handleSaveDraft}
                      disabled={writingBusy || sending || aiHoldReleasing}
                    >
                      <FileEdit className="h-3.5 w-3.5" />
                      {draftSaveState === "saving" ? "Saving…" : "Save draft"}
                    </Button>
                    {fullWritingTools}
          {composeFormatting}
                    <TemplatePicker
                      recipientEmail={replyTo.trim()}
                      onApply={applyTemplate}
                      disabled={writingBusy || sending || aiHoldReleasing}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      className={composeSecondaryButtonClass}
                      onClick={() => { setHoldDialogTarget("full"); setHoldDialogOpen(true); }}
                      disabled={writingBusy || sending || Boolean(aiCreatedHold)}
                      title="Create three calendar holds and insert the times into this email. Nothing sends automatically."
                    >
                      <CalendarClock className="h-3.5 w-3.5" />
                      Add meeting times
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className={composeSubtleButtonClass}
                      onClick={() => void discardComposer()}
                    >
                      Discard
                    </Button>
                  </div>
                  <p className="text-xs leading-5 text-[var(--t3)]">
                    {scheduledSendAt ? "Your email will wait in Outbox until the scheduled time." : "After sending, you have 60 seconds to cancel from Outbox."}
                  </p>
              </div>

            ) : readingPane}
          </div>
          )}
          {/* ═══ END RIGHT PANEL ═══ */}

        </div>
      </div>
      </>)}
    </section>
  );
}
