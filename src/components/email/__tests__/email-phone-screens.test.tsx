/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ReadingPane, type ReadingPaneProps } from "../reading-pane";
import { EmailPhoneComposer, type EmailPhoneComposerProps } from "../email-phone-composer";
import { EmailPhoneAiSheet, EmailPhoneMoveSheet } from "../email-phone-sheets";
import { EmailPhoneHeader } from "../email-phone-header";
import type { EmailMailboxControlsProps } from "../email-mailbox-controls";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function readerProps(overrides: Partial<ReadingPaneProps> = {}): ReadingPaneProps {
  return {
    message: {
      id: "m1",
      subject: "Workshop dates for December",
      senderName: "Dana Whitfield",
      senderEmail: "dana@example.test",
      toHeader: "Arturo Natella <arturo@example.test>",
      myEmail: "arturo@example.test",
      time: "Oct 21, 8:24 PM",
      isRead: true,
    },
    hubspotConfigured: false,
    onDelete: vi.fn(),
    onToggleTasks: vi.fn(),
    onToggleHubSpot: vi.fn(),
    onPrev: vi.fn(),
    onNext: vi.fn(),
    canPrev: false,
    canNext: false,
    onToggleStar: vi.fn(),
    onMarkReadUnread: vi.fn(),
    metaActionsDisabled: false,
    onAttachFiles: vi.fn(),
    onEditRecipients: vi.fn(),
    onReplyAll: vi.fn(),
    canReplyAll: false,
    onForward: vi.fn(),
    aiAction: null,
    replyFirstName: "Dana",
    replyDraft: "",
    onReplyDraftChange: vi.fn(),
    replyAttachments: [],
    onRemoveReplyAttachment: vi.fn(),
    onReplySend: vi.fn(),
    replySending: false,
    formatOpen: false,
    onToggleFormat: vi.fn(),
    onHolds: vi.fn(),
    onSaveDraft: vi.fn(),
    onDiscard: vi.fn().mockResolvedValue(true),
    replyDraftEmpty: true,
    replyResult: null,
    onSnooze: vi.fn(),
    onMove: vi.fn(),
    onPrint: vi.fn(),
    onViewOriginal: vi.fn(),
    onDownloadEml: vi.fn(),
    contentActionsDisabled: false,
    moreOpen: false,
    onToggleMore: vi.fn(),
    onCloseMore: vi.fn(),
    isComposing: false,
    bodySlot: <p>Could you send the session outline?</p>,
    tasksPopover: null,
    hubspotPopover: null,
    phone: {
      onBack: vi.fn(),
      onDraftWithAi: vi.fn(),
      onReplyManually: vi.fn(),
      onKitt: vi.fn(),
      replyAllByDefault: false,
      labels: ["Inbox", "Lakeside University"],
      onTurn: vi.fn(async () => true),
    },
    ...overrides,
  };
}

describe("the phone reader", () => {
  it("keeps Draft reply with AI and KITT as separate, labelled actions", () => {
    const props = readerProps();
    render(<ReadingPane {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Draft reply with AI" }));
    expect(props.phone!.onDraftWithAi).toHaveBeenCalledTimes(1);
    expect(props.phone!.onKitt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ask KITT about this email" }));
    expect(props.phone!.onKitt).toHaveBeenCalledTimes(1);
    expect(props.phone!.onDraftWithAi).toHaveBeenCalledTimes(1);
  });

  it("replies by hand without the AI, to everyone when others are on the thread", () => {
    const props = readerProps();
    const { rerender } = render(<ReadingPane {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Reply manually" }));
    expect(props.phone!.onReplyManually).toHaveBeenLastCalledWith("reply");
    rerender(<ReadingPane {...props} canReplyAll phone={{ ...props.phone!, replyAllByDefault: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Reply all manually" }));
    expect(props.phone!.onReplyManually).toHaveBeenLastCalledWith("reply-all");
  });

  it("keeps Move in the bottom actions and Delete beside Back, with no Archive", () => {
    const props = readerProps();
    render(<ReadingPane {...props} />);
    expect(document.querySelector(".read-reply-card")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to inbox" }));
    fireEvent.click(within(screen.getByRole("contentinfo", { name: "Email actions" })).getByRole("button", { name: "Move to folder" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to trash" }));
    expect(props.phone!.onBack).toHaveBeenCalled();
    expect(props.onMove).toHaveBeenCalled();
    expect(props.onDelete).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Move to folder" }).textContent).toBe("Move");
    expect(screen.queryByRole("button", { name: "Older message" })).toBeNull();
    expect(screen.queryByRole("button", { name: /archive/i })).toBeNull();
    expect(screen.getByText("Lakeside University")).toBeTruthy();
  });

  it("puts Add to calendar in the top bar, ahead of Delete", () => {
    const calendar = (place: "toolbar" | "phone") => <button type="button">{`Calendar in ${place}`}</button>;
    render(<ReadingPane {...readerProps({ calendar })} />);
    const bar = screen.getByRole("banner", { name: "Conversation actions" });
    const names = within(bar).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(names.indexOf("Calendar in phone")).toBeGreaterThan(names.indexOf("Back to inbox"));
    expect(names.indexOf("Calendar in phone")).toBeLessThan(names.indexOf("Move to trash"));
  });

  it("keeps next/previous navigation and reminders in More while the reader toolbar stays calm", () => {
    const props = readerProps({ moreOpen: true, canNext: true, canPrev: true });
    render(<ReadingPane {...props} />);
    const sheet = screen.getByRole("dialog", { name: "Conversation actions" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Older message" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Newer message" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Remind me about this conversation" }));
    expect(props.onNext).toHaveBeenCalledOnce();
    expect(props.onPrev).toHaveBeenCalledOnce();
    expect(props.onSnooze).toHaveBeenCalledOnce();
    expect(props.onCloseMore).toHaveBeenCalledTimes(3);
  });

  it("keeps Move to folder and Move to trash under More for keyboards and screen readers", () => {
    const props = readerProps({ moreOpen: true, canReplyAll: true });
    render(<ReadingPane {...props} />);
    const sheet = screen.getByRole("dialog", { name: "Conversation actions" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Move to folder" }));
    expect(props.onMove).toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole("button", { name: "Move to trash" }));
    expect(props.onDelete).toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole("button", { name: "Reply all" }));
    expect(props.phone!.onReplyManually).toHaveBeenCalledWith("reply-all");
  });

  it("offers Edit draft instead of replying to an unsent draft", () => {
    const onEditDraft = vi.fn();
    const props = readerProps({ onEditDraft, message: { ...readerProps().message!, isDraft: true } });
    render(<ReadingPane {...props} />);
    expect(screen.queryByRole("button", { name: "Draft reply with AI" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Edit draft" }).at(-1)!);
    expect(onEditDraft).toHaveBeenCalled();
  });
});

describe("the phone selection bar", () => {
  it("files ticked conversations with Move to folder, in Archive's old place, and offers no Archive", () => {
    // Only what the bar uses while conversations are ticked.
    const controls = { selectedIds: ["a", "b"], bulkActionLoading: false, onClearSelection: vi.fn(), onBulkMove: vi.fn(), onBulkTrash: vi.fn(), onBulkAction: vi.fn() };
    render(<EmailPhoneHeader controls={controls as unknown as EmailMailboxControlsProps} selectionHasUnread foldersOpen={false}
      onOpenFolders={vi.fn()} onAskKitt={vi.fn()} account={{ name: "Reader Person" }} onOpenAccount={vi.fn()} />);
    expect(screen.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "Cancel selection", "Move selected conversations to folder", "Move 2 selected to Trash", "Mark selected as read",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Move selected conversations to folder" }));
    expect(controls.onBulkMove).toHaveBeenCalledOnce();
  });
});

describe("the phone Move to folder sheet", () => {
  const destinations = [
    { id: "INBOX", name: "Inbox" },
    { id: "Label_clients", name: "Clients" },
  ];
  function sheet(overrides: Partial<Parameters<typeof EmailPhoneMoveSheet>[0]> = {}) {
    const props = {
      open: true,
      subject: "Workshop dates for December",
      location: "Inbox",
      currentId: "INBOX",
      destinations,
      query: "",
      onQueryChange: vi.fn(),
      pending: false,
      error: null,
      onMove: vi.fn(),
      onClose: vi.fn(),
      ...overrides,
    };
    render(<EmailPhoneMoveSheet {...props} />);
    return props;
  }

  it("moves nothing until a folder is tapped", () => {
    const props = sheet();
    expect(screen.getByText("Currently in Inbox")).toBeTruthy();
    expect(props.onMove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Move to Clients" }));
    expect(props.onMove).toHaveBeenCalledWith("Label_clients");
  });

  it("leaves the email where it is on Cancel", () => {
    const props = sheet();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onMove).not.toHaveBeenCalled();
  });

  it("keeps the search focused until a folder tap completes, preventing a keyboard-driven layout shift", () => {
    const props = sheet();
    const search = screen.getByRole("textbox", { name: "Search folders" });
    act(() => search.focus());
    const folder = screen.getByRole("button", { name: "Move to Clients" });
    expect(fireEvent.pointerDown(folder, { pointerType: "touch" })).toBe(false);
    expect(document.activeElement).toBe(search);
    fireEvent.click(folder);
    expect(document.activeElement).not.toBe(search);
    expect(props.onMove).toHaveBeenCalledExactlyOnceWith("Label_clients");
  });

  it("keeps search manual so opening the folder chooser does not raise the phone keyboard", () => {
    sheet();
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Search folders" }));
  });

  it("shows available recent folders in last-used order, excluding the current or deleted folder", () => {
    sheet({ destinations: [...destinations, { id: "Label_meetings", name: "Amaru/Meetings" }], recentDestinationIds: ["INBOX", "deleted", "Label_meetings", "Label_clients", "Label_meetings"] });
    const recent = screen.getByRole("list", { name: "Recent folders" });
    expect(within(recent).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Move to Amaru/Meetings", "Move to Clients"]);
    expect(within(recent).getByText("Meetings")).toBeTruthy();
    expect(within(recent).getByText("Amaru")).toBeTruthy();
  });

  it("shows only matching results during search and dismisses the keyboard without moving or clearing the query", async () => {
    const props = sheet({ query: "Clients", destinations: [destinations[1]], recentDestinationIds: ["Label_clients"] });
    expect(screen.queryByRole("list", { name: "Recent folders" })).toBeNull();
    const search = screen.getByRole("textbox", { name: "Search folders" });
    act(() => search.focus());
    expect(document.activeElement).toBe(search);
    fireEvent.submit(screen.getByRole("search", { name: "Search folders" }));
    expect(document.activeElement).not.toBe(search);
    expect((search as HTMLInputElement).value).toBe("Clients");
    expect(props.onMove).not.toHaveBeenCalled();
    expect(props.onQueryChange).not.toHaveBeenCalled();
    act(() => search.focus());
    fireEvent.click(await screen.findByRole("button", { name: "Hide keyboard" }));
    expect(document.activeElement).not.toBe(search);
    expect((search as HTMLInputElement).value).toBe("Clients");
  });

  it("fits the keyboard viewport including browser panning, then restores the browsing layout", async () => {
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 });
    vi.stubGlobal("innerHeight", 844);
    vi.stubGlobal("visualViewport", viewport);
    const removeListener = vi.spyOn(viewport, "removeEventListener");
    sheet();
    const dialog = screen.getByRole("dialog", { name: "Move to folder" });
    act(() => { viewport.height = 410; viewport.offsetTop = 24; viewport.dispatchEvent(new Event("resize")); });
    await waitFor(() => expect(dialog.style.bottom).toBe("410px"));
    expect(dialog.style.getPropertyValue("--email-move-visible-height")).toBe("410px");
    expect(dialog.classList.contains("has-keyboard")).toBe(true);
    act(() => { viewport.offsetTop = 48; viewport.dispatchEvent(new Event("scroll")); });
    expect(dialog.style.bottom).toBe("386px");
    act(() => { viewport.height = 844; viewport.offsetTop = 0; viewport.dispatchEvent(new Event("resize")); });
    expect(dialog.style.bottom).toBe("0px");
    expect(dialog.classList.contains("has-keyboard")).toBe(false);
    cleanup();
    expect(removeListener).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(removeListener).toHaveBeenCalledWith("scroll", expect.any(Function));
  });

  it("distinguishes an empty folder list from no search matches", () => {
    sheet({ destinations: [] });
    expect(screen.getByText("No folders are available.")).toBeTruthy();
    expect(screen.queryByText(/No folders match/)).toBeNull();
  });

  it("shows the folder it is already in without offering it", () => {
    sheet();
    expect((screen.getByRole("button", { name: "Inbox, current folder" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("holds still while a move is on its way and says when it fails", () => {
    const props = sheet({ pending: true, error: "This email could not be moved. Please try again." });
    expect((screen.getByRole("button", { name: "Move to Clients" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("could not be moved");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe("the phone Draft a reply sheet", () => {
  it("drafts from the conversation, steered by his words when he gives any", () => {
    const onDraft = vi.fn();
    const { unmount } = render(<EmailPhoneAiSheet open replyingTo="Dana" onDraft={onDraft} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));
    expect(onDraft).toHaveBeenLastCalledWith("");
    unmount();
    render(<EmailPhoneAiSheet open replyingTo="Dana" onDraft={onDraft} onClose={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: /Anything to include/ }), { target: { value: " Thursday works " } });
    fireEvent.click(screen.getByRole("button", { name: "Draft reply" }));
    expect(onDraft).toHaveBeenLastCalledWith("Thursday works");
  });
});

describe("the phone composer", () => {
  function composer(overrides: Partial<EmailPhoneComposerProps> = {}) {
    const props: EmailPhoneComposerProps = {
      title: "Reply",
      from: "arturo@example.test",
      to: "dana@example.test",
      onToChange: vi.fn(),
      cc: "",
      onCcChange: vi.fn(),
      bcc: "",
      onBccChange: vi.fn(),
      showCopies: false,
      onShowCopies: vi.fn(),
      subject: "Re: Workshop dates for December",
      onSubjectChange: vi.fn(),
      body: "<p>Hi Dana,</p>",
      onBodyChange: vi.fn(),
      bodyPlaceholder: "Write your reply",
      formatOpen: false,
      onToggleFormat: vi.fn(),
      editorLocked: false,
      attachments: null,
      onAttach: vi.fn(),
      attachDisabled: false,
      writingTools: <button type="button">Write with AI</button>,
      onKitt: vi.fn(),
      status: null,
      draftState: "idle",
      sendLabel: "Send",
      canSend: true,
      onSend: vi.fn(),
      onClose: vi.fn(),
      onSaveDraft: vi.fn(),
      saveDisabled: false,
      onDiscard: vi.fn(),
      onAddMeetingTimes: vi.fn(),
      meetingTimesDisabled: false,
      sendNote: "After you press Send you have 60 seconds to undo it from Outbox.",
      ...overrides,
    };
    render(<EmailPhoneComposer {...props} />);
    return props;
  }

  it("puts Write with AI and KITT side by side as different buttons", () => {
    const props = composer();
    expect(screen.getByRole("button", { name: "Write with AI" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ask KITT about this email" }));
    expect(props.onKitt).toHaveBeenCalledTimes(1);
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it("holds KITT back while the AI is writing, so the draft isn't stopped", () => {
    const props = composer({ kittDisabled: true });
    const kitt = screen.getByRole("button", { name: "Ask KITT about this email" }) as HTMLButtonElement;
    expect(kitt.disabled).toBe(true);
    fireEvent.click(kitt);
    expect(props.onKitt).not.toHaveBeenCalled();
  });

  it("sends only from Send, and only when there is something to send", () => {
    const props = composer({ canSend: false });
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it("keeps To, Cc, Bcc and the subject, and saves the draft on close", () => {
    const props = composer();
    expect((screen.getByRole("textbox", { name: "Subject" }) as HTMLInputElement).value).toBe("Re: Workshop dates for December");
    fireEvent.click(screen.getByRole("button", { name: "Cc / Bcc" }));
    expect(props.onShowCopies).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close and save draft" }));
    expect(props.onClose).toHaveBeenCalled();
  });

  it("keeps Save draft, meeting times and Discard one tap away under More", () => {
    const props = composer();
    fireEvent.click(screen.getByRole("button", { name: "Draft options" }));
    const sheet = screen.getByRole("dialog", { name: "Draft options" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save draft" }));
    expect(props.onSaveDraft).toHaveBeenCalled();
  });
});
