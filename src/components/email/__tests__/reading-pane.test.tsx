/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ReadingPane, type ReadingPaneProps } from "../reading-pane";

afterEach(cleanup);

function paneProps(overrides: Partial<ReadingPaneProps> = {}): ReadingPaneProps {
  return {
    message: {
      id: "m1",
      subject: "Proposal",
      senderName: "Nara Kim",
      senderEmail: "nara@example.org",
      toHeader: "Arturo Natella <arturo@goamaru.com>",
      myEmail: "arturo@goamaru.com",
      time: "Tue, Sep 15, 5:59 PM",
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
    replyFirstName: "Nara",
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
    bodySlot: <p>Can you revise the budget?</p>,
    tasksPopover: null,
    hubspotPopover: null,
    ...overrides,
  };
}

function replyEditor(): HTMLElement {
  const editor = document.querySelector<HTMLElement>(".read-reply-card [contenteditable]");
  if (!editor) throw new Error("reply editor not rendered");
  return editor;
}

describe("ReadingPane reply card AI", () => {
  it("gives reading priority and opens, minimizes and resumes a reply", () => {
    const props = paneProps();
    const { rerender } = render(<ReadingPane {...props} />);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(replyEditor()).toBe(document.activeElement);
    rerender(<ReadingPane {...props} replyDraft="<p>Keep my thoughts</p>" replyDraftEmpty={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Minimize reply" }));
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resume reply" }));
    expect(replyEditor().innerHTML).toContain("Keep my thoughts");
    rerender(<ReadingPane {...props} message={{ ...props.message!, id: "m2" }} />);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(props.onReplyDraftChange).not.toHaveBeenCalled();
  });

  it("offers meeting times independently of AI writing", () => {
    const props = paneProps();
    render(<ReadingPane {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    fireEvent.click(screen.getByRole("button", { name: "Add meeting times" }));
    expect(props.onHolds).toHaveBeenCalledOnce();
  });

  it("locks the reply while the AI writes into it", () => {
    render(
      <ReadingPane
        {...paneProps({
          writingBusy: true,
          replyDraft: "<p>decline, offer Q1</p>",
          replyDraftEmpty: false,
        })}
      />
    );

    expect(replyEditor().getAttribute("contenteditable")).toBe("false");
    for (const name of ["Add meeting times", "Send", "Save this reply as a draft", "Discard this reply"]) {
      expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
    }
  });

  it("keeps More-menu actions that leave the card from taking a reply mid-write", () => {
    render(
      <ReadingPane
        {...paneProps({
          writingBusy: true,
          canReplyAll: true,
          moreOpen: true,
          replyDraft: "<p>decline, offer Q1</p>",
          replyDraftEmpty: false,
        })}
      />
    );

    for (const name of ["Reply all", "Forward"]) {
      expect(
        screen.getByRole("menuitem", { name }).getAttribute("aria-disabled")
      ).toBe("true");
    }
  });

  it("keeps Download .eml visibly unavailable until the message has loaded", () => {
    const props = paneProps({ moreOpen: true, contentActionsDisabled: true });
    render(<ReadingPane {...props} />);

    const item = screen.getByRole("menuitem", { name: "Download .eml" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(props.onDownloadEml).not.toHaveBeenCalled();
  });

  it("keeps the AI from writing while the reply is sent, saved, or its holds released", () => {
    const hold = { count: 3, meetingTypeName: "Strategy meeting", durationMinutes: 60 };
    for (const busy of [
      { replySending: true },
      { savingDraft: true },
      { undoingHolds: true, replyHold: hold, onUndoHolds: vi.fn() },
    ]) {
      cleanup();
      render(
        <ReadingPane
          {...paneProps({ replyDraft: "<p>thanks</p>", replyDraftEmpty: false, ...busy })}
        />
      );

      expect(screen.getByRole("button", { name: "Add meeting times" })).toHaveProperty(
        "disabled",
        true
      );
    }
  });

  it("holds Send and Save while the reply's holds are being released", () => {
    render(
      <ReadingPane
        {...paneProps({
          replyDraft: "<p>Hi Nara, I'm holding three times.</p>",
          replyDraftEmpty: false,
          replyHold: { count: 3, meetingTypeName: "Strategy meeting", durationMinutes: 60 },
          onUndoHolds: vi.fn(),
          undoingHolds: true,
        })}
      />
    );

    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Save this reply as a draft" })
    ).toHaveProperty("disabled", true);
  });

  it("prevents opening another writing task during an existing polish", () => {
    render(
      <ReadingPane
        {...paneProps({
          aiAction: "polish",
          replyDraft: "<p>thanks, sounds good</p>",
          replyDraftEmpty: false,
        })}
      />
    );

    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
  });

  it("shows the holds created with the reply in the card, with a way to undo them", () => {
    const props = paneProps({
      replyDraft: "<p>Hi Nara, I'm holding three times.</p>",
      replyDraftEmpty: false,
      replyHold: { count: 3, meetingTypeName: "Strategy meeting", durationMinutes: 60 },
      onUndoHolds: vi.fn(),
    });
    render(<ReadingPane {...props} />);

    const status = document.querySelector(".read-reply-holds");
    expect(status?.textContent).toContain("3 calendar holds created");
    expect(status?.textContent).toContain("Strategy meeting · 60 minutes");

    fireEvent.click(screen.getByRole("button", { name: "Undo holds" }));
    expect(props.onUndoHolds).toHaveBeenCalledTimes(1);
  });

  it("says in the card why the AI created no holds", () => {
    render(
      <ReadingPane
        {...paneProps({
          replyAiNotice: {
            tone: "warn",
            message: "No holds were created: your calendar couldn't be read.",
          },
        })}
      />
    );

    expect(screen.getByRole("status").textContent).toContain(
      "No holds were created: your calendar couldn't be read."
    );
  });
});


it("keeps the reply open if discarding fails or is cancelled", async () => {
  const props = paneProps({ onDiscard: vi.fn().mockResolvedValue(false) });
  render(<ReadingPane {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  fireEvent.click(screen.getByRole("button", { name: "Discard this reply" }));
  await waitFor(() => expect(props.onDiscard).toHaveBeenCalledOnce());
  expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
});

describe("ReadingPane pipeline button", () => {
  it("sits beside the sender, and moves to the toolbar when a thread hides the sender row", () => {
    const pipeline = (place: "row" | "toolbar") => (
      <button type="button">{`Pipeline in ${place}`}</button>
    );
    const { rerender } = render(<ReadingPane {...paneProps({ pipeline })} />);
    expect(
      screen
        .getByRole("button", { name: "Pipeline in row" })
        .closest(".read-from-row"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Pipeline in toolbar" })).toBeNull();
    rerender(<ReadingPane {...paneProps({ pipeline, hideSenderRow: true })} />);
    expect(
      screen
        .getByRole("button", { name: "Pipeline in toolbar" })
        .closest(".read-toolbar"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Pipeline in row" })).toBeNull();
  });
});

describe("ReadingPane Add to calendar", () => {
  afterEach(() => window.localStorage.clear());

  it("sits in the toolbar after the pipeline button's place, and arranges like the others", () => {
    const calendar = (place: "toolbar" | "phone") => <button type="button" aria-label={`Calendar in ${place}`} />;
    render(<ReadingPane {...paneProps({ calendar, moreOpen: true })} />);
    const toolbar = document.querySelector(".read-toolbar");
    if (!toolbar) throw new Error("toolbar not rendered");
    expect(Array.from(toolbar.querySelectorAll("button")).map((button) => button.getAttribute("aria-label"))).toEqual([
      "Move to folder", "Delete", "Calendar in toolbar", "Tasks", "More actions", "Newer message", "Older message",
    ]);

    fireEvent.click(screen.getByRole("menuitem", { name: /Arrange buttons/ }));
    expect(screen.getByRole("button", { name: /Add to calendar/ })).toBeTruthy();
  });

  it("isn't drawn when the inbox leaves it out", () => {
    render(<ReadingPane {...paneProps()} />);
    expect(screen.queryByRole("button", { name: /calendar/i })).toBeNull();
  });
});

describe("ReadingPane pipeline button on a phone", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("sits in the toolbar, so the sender's address keeps its room", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 600px)",
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const pipeline = (place: "row" | "toolbar") => (
      <button type="button">{`Pipeline in ${place}`}</button>
    );
    render(<ReadingPane {...paneProps({ pipeline })} />);
    expect(
      screen
        .getByRole("button", { name: "Pipeline in toolbar" })
        .closest(".read-toolbar"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Pipeline in row" })).toBeNull();
    // The sender row is still there; only the button moved.
    expect(document.querySelector(".read-from-row")).not.toBeNull();
  });
});

describe("ReadingPane toolbar arranging", () => {
  afterEach(() => window.localStorage.clear());

  const FIRST_ORDER = ["Move to folder", "Delete", "Tasks", "More actions", "Newer message", "Older message"];

  function toolbarButtons(): string[] {
    const toolbar = document.querySelector(".read-toolbar");
    if (!toolbar) throw new Error("toolbar not rendered");
    return Array.from(toolbar.querySelectorAll("button")).map((button) => button.getAttribute("aria-label") ?? "");
  }

  function startArranging(props: ReadingPaneProps) {
    const view = render(<ReadingPane {...props} moreOpen />);
    fireEvent.click(screen.getByRole("menuitem", { name: /Arrange buttons/ }));
    expect(props.onCloseMore).toHaveBeenCalled();
    view.rerender(<ReadingPane {...props} moreOpen={false} />);
    return view;
  }

  it("arranges the buttons from the More menu, and keeps the order once it's locked", () => {
    const props = paneProps();
    const { unmount } = startArranging(props);

    const trash = screen.getByRole("button", { name: "Delete" });
    // While arranging, a button only moves; it doesn't act.
    fireEvent.click(trash);
    expect(props.onDelete).not.toHaveBeenCalled();
    fireEvent.keyDown(trash, { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Delete" }), { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("button", { name: "Lock order" }));

    expect(screen.queryByRole("button", { name: "Lock order" })).toBeNull();
    const arranged = ["Move to folder", "Tasks", "More actions", "Delete", "Newer message", "Older message"];
    expect(toolbarButtons()).toEqual(arranged);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(props.onDelete).toHaveBeenCalledOnce();

    // The next email, or the next visit, opens with the same order.
    unmount();
    render(<ReadingPane {...paneProps()} />);
    expect(toolbarButtons()).toEqual(arranged);
  });

  /** jsdom lays nothing out, so this places the arranging buttons 50px apart
   *  on one 32px row in the order they're drawn: their middles land at 20,
   *  70, 120, 170 and 220. */
  function withChipRow(run: () => void) {
    const realRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const row = Array.from(this.parentElement?.querySelectorAll(":scope > [data-slot]") ?? []);
      const index = row.indexOf(this);
      if (index < 0) return realRect.call(this);
      return { left: index * 50, width: 40, right: index * 50 + 40, top: 0, bottom: 32, height: 32, x: index * 50, y: 0, toJSON: () => ({}) } as DOMRect;
    };
    try {
      run();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = realRect;
    }
  }

  it("moves a button dragged past another", () => {
    withChipRow(() => {
      startArranging(paneProps());
      const drag = { pointerId: 1, button: 0, pointerType: "mouse", clientY: 16 };
      fireEvent.pointerDown(screen.getByRole("button", { name: "Delete" }), { ...drag, clientX: 70 });
      fireEvent.pointerMove(document, { ...drag, clientX: 180 });
      // Nothing else on the page gets selected on the way.
      expect(document.body.style.userSelect).toBe("none");
      fireEvent.pointerUp(document, { ...drag, clientX: 180 });
      expect(document.body.style.userSelect).toBe("");
      fireEvent.click(screen.getByRole("button", { name: "Lock order" }));

      expect(toolbarButtons()).toEqual(["Move to folder", "Tasks", "More actions", "Delete", "Newer message", "Older message"]);
    });
  });

  it("keeps a dragged button in its place along the row when the pointer drifts above or below it", () => {
    withChipRow(() => {
      startArranging(paneProps());
      const drag = { pointerId: 1, button: 0, pointerType: "mouse" };
      fireEvent.pointerDown(screen.getByRole("button", { name: "Delete" }), { ...drag, clientX: 70, clientY: 16 });
      fireEvent.pointerMove(document, { ...drag, clientX: 180, clientY: -12 });
      fireEvent.pointerUp(document, { ...drag, clientX: 180, clientY: -12 });
      fireEvent.click(screen.getByRole("button", { name: "Lock order" }));

      expect(toolbarButtons()).toEqual(["Move to folder", "Tasks", "More actions", "Delete", "Newer message", "Older message"]);
    });
  });

  it("puts the keyboard on the first button when arranging starts, and back on More once it's locked", () => {
    startArranging(paneProps());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Move to folder" }));

    fireEvent.click(screen.getByRole("button", { name: "Lock order" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More actions" }));
  });

  it("keeps the arranged order for this visit when the browser won't save it", () => {
    const props = paneProps();
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    let view: ReturnType<typeof startArranging>;
    try {
      view = startArranging(props);
      fireEvent.keyDown(screen.getByRole("button", { name: "Move to folder" }), { key: "End" });
      fireEvent.click(screen.getByRole("button", { name: "Lock order" }));
      expect(toolbarButtons()).toEqual(["Delete", "Tasks", "More actions", "Newer message", "Older message", "Move to folder"]);
    } finally {
      setItem.mockRestore();
    }
    // Reset, so the next test doesn't start from this visit's order.
    view.rerender(<ReadingPane {...props} moreOpen />);
    fireEvent.click(screen.getByRole("menuitem", { name: /Arrange buttons/ }));
    view.rerender(<ReadingPane {...props} moreOpen={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  });

  it("puts the buttons back in their first order with Reset", () => {
    const props = paneProps();
    const { rerender } = startArranging(props);
    fireEvent.keyDown(screen.getByRole("button", { name: "Move to folder" }), { key: "End" });
    fireEvent.click(screen.getByRole("button", { name: "Lock order" }));
    expect(toolbarButtons()).toEqual(["Delete", "Tasks", "More actions", "Newer message", "Older message", "Move to folder"]);

    rerender(<ReadingPane {...props} moreOpen />);
    fireEvent.click(screen.getByRole("menuitem", { name: /Arrange buttons/ }));
    rerender(<ReadingPane {...props} moreOpen={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    fireEvent.click(screen.getByRole("button", { name: "Lock order" }));

    expect(toolbarButtons()).toEqual(FIRST_ORDER);
  });

  it("locks the order with Escape", () => {
    startArranging(paneProps());
    fireEvent.keyDown(screen.getByRole("button", { name: "Tasks" }), { key: "Escape" });

    expect(screen.queryByRole("button", { name: "Lock order" })).toBeNull();
    expect(toolbarButtons()).toEqual(FIRST_ORDER);
  });

  describe("between the toolbar and the More menu", () => {
    const FIRST_MENU = ["Reply all", "Forward", "Mark as unread", "|", "Snooze", "|", "View original", "Download .eml", "Print", "|", "Arrange buttons"];

    /** The open menu's items, with "|" for each line between them. */
    function menuLayout(): string[] {
      const menu = document.querySelector(".kebab-menu");
      if (!menu) throw new Error("menu not open");
      return Array.from(menu.children).map((child) => (child.classList.contains("kebab-sep") ? "|" : child.textContent?.trim() ?? ""));
    }

    /** The chips in one place while arranging. */
    function chips(place: "On the toolbar" | "In the More menu"): string[] {
      return Array.from(screen.getByRole("group", { name: place }).querySelectorAll("[data-slot]")).map((chip) => chip.getAttribute("aria-label") ?? "");
    }

    function spoken(): string {
      return document.querySelector('.read-toolbar [aria-live="polite"]')?.textContent ?? "";
    }

    /** A toolbar button by name: the reply bar below has Reply all and Forward too. */
    function onToolbar(name: string): HTMLButtonElement {
      const button = Array.from(document.querySelectorAll<HTMLButtonElement>(".read-toolbar button")).find((each) => each.getAttribute("aria-label") === name);
      if (!button) throw new Error(`${name} isn't on the toolbar`);
      return button;
    }

    function save(order: string[], menu?: string[]) {
      window.localStorage.setItem("amaru-email-toolbar-order-v1", JSON.stringify(menu ? [...order, "menu", ...menu] : order));
    }

    /** Like withChipRow, with the menu's chips on a second row 48px down:
     *  the toolbar's at 0 to 32, the menu's at 48 to 80. */
    function withTwoRows(run: () => void) {
      const realRect = HTMLElement.prototype.getBoundingClientRect;
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        const row = Array.from(this.parentElement?.querySelectorAll(":scope > [data-slot]") ?? []);
        const index = row.indexOf(this);
        if (index < 0) return realRect.call(this);
        const top = this.closest('[aria-label="In the More menu"]') ? 48 : 0;
        return { left: index * 50, width: 40, right: index * 50 + 40, top, bottom: top + 32, height: 32, x: index * 50, y: top, toJSON: () => ({}) } as DOMRect;
      };
      try {
        run();
      } finally {
        HTMLElement.prototype.getBoundingClientRect = realRect;
      }
    }

    it("draws the toolbar and the menu as before for anyone who never arranges", () => {
      render(<ReadingPane {...paneProps({ canReplyAll: true, moreOpen: true })} />);
      expect(toolbarButtons()).toEqual(FIRST_ORDER);
      expect(menuLayout()).toEqual(FIRST_MENU);
    });

    it("keeps an order saved before buttons could move, with nothing moved into or out of the menu", () => {
      save(["nav", "more", "move", "trash", "star", "pipeline", "tasks", "hubspot"]);
      render(<ReadingPane {...paneProps({ canReplyAll: true, moreOpen: true })} />);
      expect(toolbarButtons()).toEqual(["Newer message", "Older message", "More actions", "Move to folder", "Delete", "Tasks"]);
      expect(menuLayout()).toEqual(FIRST_MENU);
    });

    it("shows the menu's items as chips in their own labelled row while arranging", () => {
      startArranging(paneProps({ canReplyAll: true }));
      expect(chips("On the toolbar")).toEqual(["Move to folder", "Delete", "Tasks", "More actions", "Newer and older"]);
      expect(chips("In the More menu")).toEqual(["Reply all", "Forward", "Mark as unread", "Snooze", "View original", "Download .eml", "Print"]);
      // Its label shows More's own ⋮ between the words.
      const label = screen.getByRole("group", { name: "In the More menu" }).querySelector(".rt-arrange-label");
      expect(label?.textContent?.replace(/\s+/g, " ")).toBe("In the menu");
      expect(label?.querySelector("svg")).not.toBeNull();
    });

    it("moves a button into the menu with Down and out with Up, says where it went, and keeps it there once locked", () => {
      const props = paneProps({ hubspotConfigured: true });
      const { rerender } = startArranging(props);
      fireEvent.keyDown(screen.getByRole("button", { name: "HubSpot" }), { key: "ArrowDown" });
      expect(chips("In the More menu")).toEqual(["Forward", "Mark as unread", "Snooze", "View original", "Download .eml", "Print", "HubSpot"]);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "HubSpot" }));
      expect(spoken()).toBe("HubSpot, in the More menu, 7 of 7");
      // Left, Right, Home and End move it along the menu's row.
      fireEvent.keyDown(screen.getByRole("button", { name: "HubSpot" }), { key: "ArrowLeft" });
      expect(spoken()).toBe("HubSpot, in the More menu, 6 of 7");
      fireEvent.keyDown(screen.getByRole("button", { name: "HubSpot" }), { key: "End" });
      expect(chips("In the More menu")).toEqual(["Forward", "Mark as unread", "Snooze", "View original", "Download .eml", "Print", "HubSpot"]);

      // Out of the menu, it lands just before More.
      fireEvent.keyDown(screen.getByRole("button", { name: "Snooze" }), { key: "ArrowUp" });
      expect(chips("On the toolbar")).toEqual(["Move to folder", "Delete", "Tasks", "Snooze", "More actions", "Newer and older"]);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Snooze" }));
      expect(spoken()).toBe("Snooze, on the toolbar, 4 of 6");

      // Escape locks from the menu's row too.
      fireEvent.keyDown(screen.getByRole("button", { name: "Print" }), { key: "Escape" });
      expect(screen.queryByRole("button", { name: "Lock order" })).toBeNull();
      expect(toolbarButtons()).toEqual(["Move to folder", "Delete", "Tasks", "Snooze", "More actions", "Newer message", "Older message"]);
      rerender(<ReadingPane {...props} moreOpen />);
      expect(menuLayout()).toEqual(["Forward", "Mark as unread", "|", "View original", "Download .eml", "Print", "|", "HubSpot", "|", "Arrange buttons"]);
    });

    it("keeps More, the arrows and the pipeline button on the toolbar", () => {
      const pipeline = () => <button type="button" aria-label="Pipeline control" />;
      startArranging(paneProps({ hideSenderRow: true, pipeline }));
      for (const name of ["More actions", "Newer and older", "Pipeline"]) {
        fireEvent.keyDown(screen.getByRole("button", { name }), { key: "ArrowDown" });
        expect(chips("On the toolbar")).toContain(name);
        expect(chips("In the More menu")).not.toContain(name);
        expect(spoken()).toBe(`${name} stays on the toolbar.`);
      }
      // Dragged down to the menu's row, it keeps to the toolbar.
      withTwoRows(() => {
        const drag = { pointerId: 1, button: 0, pointerType: "mouse" };
        const before = chips("On the toolbar");
        fireEvent.pointerDown(screen.getByRole("button", { name: "More actions" }), { ...drag, clientX: 270, clientY: 16 });
        fireEvent.pointerMove(document, { ...drag, clientX: 270, clientY: 64 });
        fireEvent.pointerUp(document, { ...drag, clientX: 270, clientY: 64 });
        expect(chips("On the toolbar")).toEqual(before);
      });
    });

    it("drags a chip from the toolbar into the menu, and from the menu onto the toolbar", () => {
      withTwoRows(() => {
        startArranging(paneProps({ hubspotConfigured: true }));
        const drag = { pointerId: 1, button: 0, pointerType: "mouse" };
        // HubSpot is fourth on the toolbar, its middle at 170. It goes down to
        // the menu's row, past the middles of its first two chips (20 and 70).
        fireEvent.pointerDown(screen.getByRole("button", { name: "HubSpot" }), { ...drag, clientX: 170, clientY: 16 });
        fireEvent.pointerMove(document, { ...drag, clientX: 80, clientY: 70 });
        fireEvent.pointerUp(document, { ...drag, clientX: 80, clientY: 70 });
        expect(chips("On the toolbar")).toEqual(["Move to folder", "Delete", "Tasks", "More actions", "Newer and older"]);
        expect(chips("In the More menu")).toEqual(["Forward", "Mark as unread", "HubSpot", "Snooze", "View original", "Download .eml", "Print"]);

        // Print, seventh in the menu (middle 320), goes up past Delete's middle.
        fireEvent.pointerDown(screen.getByRole("button", { name: "Print" }), { ...drag, clientX: 320, clientY: 64 });
        fireEvent.pointerMove(document, { ...drag, clientX: 100, clientY: 10 });
        fireEvent.pointerUp(document, { ...drag, clientX: 100, clientY: 10 });
        expect(chips("On the toolbar")).toEqual(["Move to folder", "Delete", "Print", "Tasks", "More actions", "Newer and older"]);
        expect(chips("In the More menu")).toEqual(["Forward", "Mark as unread", "HubSpot", "Snooze", "View original", "Download .eml"]);
      });
    });

    it("draws a menu item moved onto the toolbar as an icon button that acts, and waits, as its menu item did", () => {
      save(["move", "trash", "replyAll", "forward", "read", "snooze", "original", "download", "print", "tasks", "more", "nav"], []);
      const props = paneProps({ canReplyAll: true });
      const { rerender } = render(<ReadingPane {...props} />);
      const actions = {
        "Reply all": props.onReplyAll,
        Forward: props.onForward,
        "Mark as unread": props.onMarkReadUnread,
        Snooze: props.onSnooze,
        "View original": props.onViewOriginal,
        "Download .eml": props.onDownloadEml,
        Print: props.onPrint,
      };
      expect(toolbarButtons()).toEqual(["Move to folder", "Delete", ...Object.keys(actions), "Tasks", "More actions", "Newer message", "Older message"]);
      for (const [name, action] of Object.entries(actions)) {
        const button = onToolbar(name);
        expect(button.getAttribute("title")).toBe(name);
        expect(button.querySelector("svg")).not.toBeNull();
        fireEvent.click(button);
        expect(action).toHaveBeenCalledOnce();
      }

      const waiting = () => Object.keys(actions).filter((name) => onToolbar(name).disabled);
      rerender(<ReadingPane {...props} contentActionsDisabled />);
      expect(waiting()).toEqual(["Reply all", "Forward", "Snooze", "View original", "Download .eml", "Print"]);
      rerender(<ReadingPane {...props} metaActionsDisabled />);
      expect(waiting()).toEqual(["Mark as unread"]);
      rerender(<ReadingPane {...props} writingBusy />);
      expect(waiting()).toEqual(["Reply all", "Forward"]);
      rerender(<ReadingPane {...props} replySending />);
      expect(waiting()).toEqual(["Forward"]);
      rerender(<ReadingPane {...props} message={{ ...props.message!, isRead: false }} />);
      expect(onToolbar("Mark as read").title).toBe("Mark as read");
      // With all of them out, the menu holds only Arrange buttons.
      rerender(<ReadingPane {...props} moreOpen />);
      expect(menuLayout()).toEqual(["Arrange buttons"]);
    });

    it("draws a toolbar button moved into the menu as an item that acts, and waits, as the button did", () => {
      save(["more", "nav"], ["move", "trash", "star", "tasks", "hubspot", "replyAll", "forward", "read", "snooze", "original", "download", "print"]);
      const tasksPopover = <div role="dialog" aria-label="Tasks for this email" />;
      const props = paneProps({ hideSenderRow: true, hubspotConfigured: true, moreOpen: true, tasksPopover });
      const { rerender } = render(<ReadingPane {...props} />);
      expect(toolbarButtons()).toEqual(["More actions", "Newer message", "Older message"]);
      expect(menuLayout()).toEqual(["Move to folder", "Delete", "Star", "Tasks", "HubSpot", "|", "Forward", "Mark as unread", "|", "Snooze", "|", "View original", "Download .eml", "Print", "|", "Arrange buttons"]);
      const actions = { "Move to folder": props.onMove, Delete: props.onDelete, Star: props.onToggleStar, Tasks: props.onToggleTasks, HubSpot: props.onToggleHubSpot };
      for (const [name, action] of Object.entries(actions)) {
        expect(screen.getByRole("menuitem", { name }).querySelector("svg")).not.toBeNull();
        fireEvent.click(screen.getByRole("menuitem", { name }));
        expect(action).toHaveBeenCalledOnce();
      }
      expect(props.onCloseMore).toHaveBeenCalledTimes(5);
      // Tasks opens its popover from the toolbar, wherever its button is.
      expect(screen.getByRole("dialog", { name: "Tasks for this email" }).closest(".read-toolbar")).not.toBeNull();

      const waiting = () => Object.keys(actions).filter((name) => screen.getByRole("menuitem", { name }).getAttribute("aria-disabled") === "true");
      rerender(<ReadingPane {...props} metaActionsDisabled />);
      expect(waiting()).toEqual(["Move to folder", "Delete", "Star"]);
      rerender(<ReadingPane {...props} contentActionsDisabled />);
      expect(waiting()).toEqual([]);
      rerender(<ReadingPane {...props} message={{ ...props.message!, starred: true }} />);
      expect(screen.getByRole("menuitem", { name: "Unstar" })).toBeTruthy();

      // Star and HubSpot keep their conditions in the menu, and their places.
      rerender(<ReadingPane {...props} hideSenderRow={false} hubspotConfigured={false} />);
      expect(menuLayout().slice(0, 4)).toEqual(["Move to folder", "Delete", "Tasks", "|"]);
      rerender(<ReadingPane {...props} />);
      expect(menuLayout().slice(0, 6)).toEqual(["Move to folder", "Delete", "Star", "Tasks", "HubSpot", "|"]);
    });

    it("keeps a hidden button's place while the others move around it", () => {
      // Reply all sits after Move; an email only to you has none.
      save(["move", "replyAll", "trash", "tasks", "more", "nav"], ["forward", "read", "snooze", "original", "download", "print"]);
      const props = paneProps();
      const { rerender } = startArranging(props);
      fireEvent.keyDown(screen.getByRole("button", { name: "Delete" }), { key: "Home" });
      fireEvent.click(screen.getByRole("button", { name: "Lock order" }));
      rerender(<ReadingPane {...props} canReplyAll />);
      expect(toolbarButtons()).toEqual(["Delete", "Move to folder", "Reply all", "Tasks", "More actions", "Newer message", "Older message"]);
    });

    it("lists the menu in its saved order, with Arrange buttons last", () => {
      save(["move", "trash", "tasks", "more", "nav"], ["print", "snooze", "forward", "read", "replyAll", "original", "download"]);
      render(<ReadingPane {...paneProps({ canReplyAll: true, moreOpen: true })} />);
      expect(menuLayout()).toEqual(["Print", "|", "Snooze", "|", "Forward", "Mark as unread", "Reply all", "|", "View original", "Download .eml", "|", "Arrange buttons"]);
    });

    it("can draw in the menu every button allowed there", () => {
      const pipeline = () => <button type="button" aria-label="Pipeline control" />;
      save(["pipeline", "more", "nav"], ["move", "trash", "star", "tasks", "hubspot", "replyAll", "forward", "read", "snooze", "original", "download", "print"]);
      render(<ReadingPane {...paneProps({ hideSenderRow: true, hubspotConfigured: true, canReplyAll: true, pipeline, moreOpen: true })} />);
      expect(toolbarButtons()).toEqual(["Pipeline control", "More actions", "Newer message", "Older message"]);
      // Twelve buttons and Arrange buttons.
      expect(screen.getAllByRole("menuitem")).toHaveLength(13);
    });

    it("puts back the first toolbar and the first menu with Reset", () => {
      const props = paneProps({ canReplyAll: true, hubspotConfigured: true });
      const { rerender } = startArranging(props);
      fireEvent.keyDown(screen.getByRole("button", { name: "HubSpot" }), { key: "ArrowDown" });
      fireEvent.keyDown(screen.getByRole("button", { name: "Snooze" }), { key: "ArrowUp" });
      fireEvent.click(screen.getByRole("button", { name: "Reset" }));
      fireEvent.click(screen.getByRole("button", { name: "Lock order" }));
      expect(toolbarButtons()).toEqual(["Move to folder", "Delete", "Tasks", "HubSpot", "More actions", "Newer message", "Older message"]);
      rerender(<ReadingPane {...props} moreOpen />);
      expect(menuLayout()).toEqual(FIRST_MENU);
    });

    it("fits the open menu in the room the card leaves under it, so Arrange buttons can always be reached", () => {
      // The inbox's card cuts off what runs past its bottom edge. jsdom lays
      // nothing out: the card ends 600px down and the menu opens 200px down.
      const card = document.body.appendChild(document.createElement("div"));
      card.style.overflowY = "hidden";
      const realRect = HTMLElement.prototype.getBoundingClientRect;
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        if (this === card) return { top: 0, bottom: 600 } as DOMRect;
        if (this.classList.contains("kebab-menu")) return { top: 200, bottom: 760 } as DOMRect;
        return realRect.call(this);
      };
      try {
        save(["more", "nav"], ["move", "trash", "tasks", "hubspot", "replyAll", "forward", "read", "snooze", "original", "download", "print"]);
        const toolbarContainer = card.appendChild(document.createElement("div"));
        render(<ReadingPane {...paneProps({ hubspotConfigured: true, canReplyAll: true, moreOpen: true, toolbarContainer })} />);
        expect(document.querySelector<HTMLElement>(".kebab-menu")?.style.maxHeight).toBe("392px");
      } finally {
        HTMLElement.prototype.getBoundingClientRect = realRect;
        card.remove();
      }
    });

    it("ends a drag that's still going when arranging ends, and moves nothing", () => {
      withTwoRows(() => {
        startArranging(paneProps({ canReplyAll: true }));
        const drag = { pointerId: 1, button: 0, pointerType: "mouse" };
        // Print, seventh in the menu (middle 320), is mid-drag when Escape
        // locks the order.
        const print = screen.getByRole("button", { name: "Print" });
        fireEvent.pointerDown(print, { ...drag, clientX: 320, clientY: 64 });
        fireEvent.pointerMove(document, { ...drag, clientX: 326, clientY: 66 });
        fireEvent.keyDown(print, { key: "Escape" });
        fireEvent.pointerMove(document, { ...drag, clientX: 330, clientY: 67 });
        fireEvent.pointerUp(document, { ...drag, clientX: 330, clientY: 67 });

        expect(toolbarButtons()).toEqual(FIRST_ORDER);
        expect(window.localStorage.getItem("amaru-email-toolbar-order-v1")).toBeNull();
        expect(document.body.style.userSelect).toBe("");
      });
    });

    it("keeps the keyboard on More when HubSpot opens from the menu, since its popover doesn't take it", () => {
      save(["move", "trash", "tasks", "more", "nav"], ["hubspot", "forward", "read", "snooze", "original", "download", "print"]);
      const props = paneProps({ hubspotConfigured: true });
      const { rerender } = render(<ReadingPane {...props} moreOpen />);
      const hubspot = screen.getByRole("menuitem", { name: "HubSpot" });
      hubspot.focus();
      // Enter is used up here: its keypress would otherwise land on More and
      // click it, opening the menu again and closing HubSpot.
      expect(fireEvent.keyDown(hubspot, { key: "Enter" })).toBe(false);
      expect(props.onToggleHubSpot).toHaveBeenCalledOnce();
      // The inbox closes the menu as HubSpot opens.
      rerender(<ReadingPane {...props} moreOpen={false} />);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "More actions" }));
    });

    it("names Star's chip Unstar on a starred email, as its button and its menu item are named", () => {
      save(["move", "trash", "tasks", "more", "nav"], ["star", "forward", "read", "snooze", "original", "download", "print"]);
      startArranging(paneProps({ hideSenderRow: true, message: { ...paneProps().message!, starred: true } }));
      const chip = screen.getByRole("button", { name: "Unstar" });
      expect(chip.closest('[aria-label="In the More menu"]')).not.toBeNull();
      expect(chip.textContent?.trim()).toBe("Unstar");
      // Out on the toolbar it keeps the same name.
      fireEvent.keyDown(chip, { key: "ArrowUp" });
      expect(chips("On the toolbar")).toEqual(["Move to folder", "Delete", "Tasks", "Unstar", "More actions", "Newer and older"]);
    });
  });
});
