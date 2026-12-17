import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const emailMailboxControlsSource = readFileSync(new URL("../../components/email/email-mailbox-controls.tsx", import.meta.url), "utf8");
const emailInboxSource = readFileSync(
  new URL("../../components/email-inbox.tsx", import.meta.url),
  "utf8"
);
const hubStyles = readFileSync(new URL("../../app/motion-hub.css", import.meta.url), "utf8");
const globalStyles = readFileSync(
  new URL("../../app/globals.css", import.meta.url),
  "utf8"
);
const emailListPaneSource = readFileSync(
  new URL("../../components/email/email-list-pane.tsx", import.meta.url),
  "utf8"
);
// The reading pane's reply box lives in reply-card.tsx, shared with CRM Today.
const readingPaneSource = [
  "../../components/email/reading-pane.tsx",
  "../../components/email/reply-card.tsx",
]
  .map((path) => readFileSync(new URL(path, import.meta.url), "utf8"))
  .join("\n");
const threadStackSource = readFileSync(
  new URL("../../components/email/thread-stack.tsx", import.meta.url),
  "utf8"
);
const recipientDetailsSource = readFileSync(
  new URL("../../components/email/message-recipient-details.tsx", import.meta.url),
  "utf8"
);

describe("email reading-pane layout", () => {
  it("defaults the inbox to Gmail Primary instead of merging every category", () => {
    expect(emailInboxSource).toContain(
      'const [activeTab, setActiveTab] = useState<GmailTab>("primary");'
    );
    expect(emailInboxSource).toContain('GMAIL_CATEGORY_LABELS[activeTab]');
  });

  it("lets the detail column shrink when sender content has a large intrinsic width", () => {
    expect(emailInboxSource).toContain(
      '<div className="email-detail-pane">'
    );
    expect(hubStyles).toMatch(/\.email-detail-pane \{[^}]*min-width: 0;[^}]*min-height: 0;/);
  });

  it("uses a list-to-detail flow on compact screens with an explicit way back", () => {
    expect(emailInboxSource).toContain(
      "export function EmailInbox({ compact = false,crmRequest,onNavigate,onAskKitt }: EmailInboxProps = {})"
    );
    expect(emailInboxSource).toContain("!emailListCollapsed &&");
    expect(emailInboxSource).toContain("(!compact || emailListCollapsed)");
    expect(emailInboxSource).toContain('aria-label="Back to message list"');
    expect(globalStyles).toMatch(
      /@media \(max-width: 900px\) \{[\s\S]*?\.wb\.email-kitt-hidden \.mail-list \{ width: 100%; border-right: 0; \}/
    );
  });

  it("wraps preformatted diagnostic headers instead of pushing toolbar actions off-screen", () => {
    expect(globalStyles).toMatch(
      /\.read-html pre \{[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere;[^}]*word-break: break-word;[^}]*\}/
    );
  });

  it("renders received email lists and body typography the way Gmail composed them", () => {
    expect(globalStyles).toMatch(
      /\.read-html \{[^}]*font-family: var\(--font-body\);/
    );
    expect(globalStyles).toMatch(
      /\.read-html ol \{[^}]*list-style: decimal;/
    );
    expect(globalStyles).toMatch(
      /\.read-html ul \{[^}]*list-style: disc;/
    );
  });

  it("offers recoverable bulk Trash controls for visible email rows", () => {
    expect(emailMailboxControlsSource).toContain("Select all visible emails");
    expect(emailMailboxControlsSource).toContain("Move selected conversations to Trash");
    expect(emailInboxSource).toContain('fetch("/api/email/actions/bulk"');
    expect(emailInboxSource).toContain('action: "untrash"');
    expect(emailInboxSource).toContain(
      'selectionEnabled: activeFolder !== "trash" && activeFolder !== "drafts"'
    );
  });

  it("keeps attachments in the pinned quick-reply composer", () => {
    expect(readingPaneSource).toContain('aria-label="Attach files"');
    expect(readingPaneSource).toContain("onClick={props.onAttachFiles}");
    expect(readingPaneSource).toContain("replyAttachments: File[]");
    expect(readingPaneSource).toContain('className="read-reply-attachments"');
    expect(readingPaneSource).toContain("props.onRemoveReplyAttachment(file)");
    expect(emailInboxSource).toContain("function openQuickReplyAttachmentPicker()");
    const attachHandler = emailInboxSource.match(
      /function openQuickReplyAttachmentPicker\(\) \{([\s\S]*?)\n  \}/
    )?.[1];
    expect(attachHandler).toContain("quickReplyAttachmentInputRef.current?.click();");
    expect(attachHandler).not.toContain("openFullReplyFromQuickDraft");
    // Send and Save draft both carry the card's files.
    expect(emailInboxSource).toContain("attachments: quickReplyAttachments");
    expect(emailInboxSource).toContain(
      "replyDraftForm(envelope, htmlBody, quickReplyAttachments, options)"
    );
    expect(emailInboxSource).toContain("onAttachFiles={openQuickReplyAttachmentPicker}");
    expect(emailInboxSource).toContain(
      "onRemoveReplyAttachment={removeQuickReplyAttachment}"
    );
  });

  it("surfaces Reply all in the pinned composer without losing its draft", () => {
    expect(readingPaneSource).toContain('title="Reply to everyone on this email"');
    expect(readingPaneSource).toContain("onClick={props.onReplyAll}");
    expect(readingPaneSource).toContain("<ReplyAll size={15} /> Reply all");
    expect(emailInboxSource).toContain(
      'onReplyAll={() => openFullReplyFromQuickDraft("reply-all")}'
    );
    expect(emailInboxSource).toContain('if (replyMode === "reply-all")');
  });

  it("offers separate writing and meeting-time actions in the reply", () => {
    expect(readingPaneSource).toContain("props.writingTools");
    expect(emailInboxSource).toContain("<EmailWritingTools");
    expect(readingPaneSource).toContain("Add meeting times");
    expect(readingPaneSource).not.toContain("> Create hold\n");
    expect(globalStyles).toMatch(
      /\.read-reply-ghost\.ai \{[^}]*background: var\(--wb-accent-12\);[^}]*font-weight: 600;/
    );
  });

  it("opens full selectable recipient headers from both email header layouts", () => {
    expect(readingPaneSource).toContain("<MessageRecipientDetails");
    expect(threadStackSource).toContain("<MessageRecipientDetails");
    expect(recipientDetailsSource).toContain("Message recipient details");
    expect(recipientDetailsSource).toContain("Copy all ${participantEmails.length} participant emails");
    expect(globalStyles).toMatch(
      /\.message-recipient-popover \{[^}]*user-select: text;/
    );
  });

  it("opens Gmail drafts as editable drafts and saves them when the composer closes", () => {
    expect(emailListPaneSource).toContain("m.draft &&");
    expect(emailListPaneSource).toContain("Draft");
    expect(emailInboxSource).toContain("async function openGmailDraft");
    expect(emailInboxSource).toContain(
      "`/api/email/drafts/${encodeURIComponent(msg.draftId)}`"
    );
    expect(emailInboxSource).toContain("await enqueueComposerDraftSave(snapshot");
    expect(emailInboxSource).toContain('aria-label="Close and save draft"');
    expect(emailInboxSource).toContain(
      'const wasStandaloneDraft = mode === "compose" && editingDraftIdRef.current !== null'
    );
    expect(emailInboxSource).toContain("setExpandedRowMessageId(null)");
    expect(emailInboxSource).toContain(
      'selectionEnabled: activeFolder !== "trash" && activeFolder !== "drafts"'
    );
  });

  it("keeps Motion's send-delay outbox when sending an edited Gmail draft", () => {
    expect(emailInboxSource).toContain(
      "`/api/email/drafts/${encodeURIComponent(draftId)}/schedule`"
    );
    expect(emailInboxSource).toContain("await fetchOutbox()");
  });

  it("cancels late autosaves before permanently discarding a draft", () => {
    expect(emailInboxSource).toContain("discardingComposerSessionsRef");
    expect(emailInboxSource).toContain(
      "discardingComposerSessionsRef.current.has(sessionId)"
    );
    expect(emailInboxSource).toContain(
      "discardingComposerSessionsRef.current.add(sessionId)"
    );
    expect(emailInboxSource).toContain(
      "A successful background refresh should heal a transient folder error"
    );
  });

  it("loads one full thread on demand instead of flooding the inbox with prefetches", () => {
    expect(emailInboxSource).toContain(
      'new URLSearchParams({ limit: "20" })'
    );
    expect(emailInboxSource).not.toContain("INBOX_MESSAGE_PREFETCH_COUNT");
    expect(emailInboxSource).not.toContain("INBOX_THREAD_PREFETCH_COUNT");
    expect(emailInboxSource).not.toContain(
      "fetch(`/api/email/${messageId}`)"
    );
    expect(emailInboxSource).toContain("void fetchThreadFull(msg.threadId)");
    expect(emailInboxSource).toContain(
      "One full-thread request drives every reading surface"
    );
  });

  it("keeps HubSpot reads behind the HubSpot popover", () => {
    expect(emailInboxSource).toContain("if (!hubspotOpen)");
    expect(emailInboxSource).toContain(
      "if (!hubspotConfigured || !hubspotOpen || !participantMessageId)"
    );
    expect(emailInboxSource).toContain("hubspotProfileCacheRef");
    expect(emailInboxSource).toContain("hubspotParticipantCacheRef");
  });

  it("scrolls a long More menu in the room it's given instead of running past the card", () => {
    expect(globalStyles).toMatch(/\.rt-more > \.kebab-menu \{[^}]*overflow-y: auto;[^}]*\}/);
  });
});
