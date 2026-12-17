/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EmailOutboxStatus } from "../email-outbox-status";
import { EmailListPane, type EmailListPaneProps } from "../email-list-pane";

afterEach(cleanup);
const noop = () => {};
function props(overrides: Partial<EmailListPaneProps> = {}): EmailListPaneProps {
  return {
    folderLabel: "Inbox", unreadCount: 0,
    messages: [{ id: "m1", name: "Maya", subject: "Proposal", time: "Today", snippet: "A proposal", unread: false, labelBadges: [] }],
    selectedId: null, onSelect: vi.fn(), selectionEnabled: true, selectedIds: [], allVisibleSelected: false,
    onToggleSelected: vi.fn(), onToggleSelectAll: noop, onClearSelection: noop, onBulkTrash: noop, onBulkMove: vi.fn(), onBulkAction: vi.fn(), bulkActionLoading: false,
    onRowHover: noop, registerRowRef: noop, registerScrollContainer: noop,
    searchInput: "", onSearchChange: noop, onSearchKeyDown: noop, onSearchSubmit: noop, onSearchFocus: noop, onSearchBlur: noop,
    searchActive: false, searchesAllMail: false, onClearSearch: noop, searchFocused: false, searchSuggestions: [], highlightedSuggestionIdx: 0,
    onSuggestionSelect: noop, onSuggestionHover: noop, refreshing: false, onRefresh: noop, listFilter: "all", onListFilterChange: noop,
    onCreateTask: noop, loading: false, error: null, requiresGoogleReconnect: false, reconnectingGoogle: false, onReconnectGoogle: noop,
    emptyStateMessage: "No messages", hasMore: false, loadingMore: false, onLoadMore: noop, registerLoadMoreSentinel: noop,
    undoState: null, undoLoading: false, onUndo: noop, onDismissUndo: noop,
    ...overrides,
  };
}

describe("whose mail a search also covered", () => {
  it.each([
    [["Ana Ruiz", "Ben Cho"], "Also searched mail with Ana Ruiz and Ben Cho"],
    [["Ana Ruiz", "Ben Cho", "Cy Ode"], "Also searched mail with Ana Ruiz and 2 others"],
  ])("names a few people and counts the rest: %j", (people, line) => {
    render(<EmailListPane {...props({ searchActive: true, searchesAllMail: true, searchPeople: people })} />);
    expect(screen.getByText(line)).toBeTruthy();
  });

  it("says nothing about people when the list is not a search", () => {
    render(<EmailListPane {...props({ searchActive: false, searchPeople: ["Ana Ruiz"] })} />);
    expect(screen.queryByText(/Also searched mail with/)).toBeNull();
  });
});

describe("conversation selection actions", () => {
  it("offers move and read actions for selected messages even with an empty outbox, and no Archive", () => {
    const input = props({ selectedIds: ["m1"] });
    render(<EmailListPane {...input} />);
    expect(screen.queryByRole("button", { name: /archive/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mark selected conversations as read" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark selected conversations as unread" }));
    fireEvent.click(screen.getByRole("button", { name: "Move selected conversations to folder" }));
    expect(input.onBulkMove).toHaveBeenCalledOnce();
    expect(input.onBulkAction).toHaveBeenNthCalledWith(1, "read");
    expect(input.onBulkAction).toHaveBeenNthCalledWith(2, "unread");
  });

  it("does not show selection actions just because there is an outgoing email", () => {
    render(<><EmailListPane {...props()} /><EmailOutboxStatus items={[{ id: "out-1", subject: "Follow-up", to: "maya@example.test", attachmentsCount: 0, statusText: "Sending in 45s", isFailed: false, isSending: false }]} actionLoading={null} onAction={noop} /></>);
    expect(screen.queryByRole("button", { name: "Move selected conversations to folder" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark selected conversations as read" })).toBeNull();
  });

  it("does not open a conversation when the selection button receives keyboard input", () => {
    const input = props();
    render(<EmailListPane {...input} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Select email: Proposal" }), { key: "Enter" });
    expect(input.onSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Select email: Proposal" }));
    expect(input.onToggleSelected).toHaveBeenCalledWith("m1");
    fireEvent.keyDown(screen.getByRole("button", { name: "Proposal" }), { key: "Enter" });
    expect(input.onSelect).toHaveBeenCalledWith("m1");
  });
});
