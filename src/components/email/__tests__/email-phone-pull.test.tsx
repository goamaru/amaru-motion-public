/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { EmailListPane, type EmailListPaneProps } from "../email-list-pane";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const noop = () => {};
function props(overrides: Partial<EmailListPaneProps> = {}): EmailListPaneProps {
  return {
    phone: true,
    folderLabel: "Inbox", unreadCount: 0,
    messages: [{ id: "m1", name: "Maya Lund", subject: "Proposal", time: "10:17 AM", snippet: "A proposal", unread: true, labelBadges: [] }],
    selectedId: null, onSelect: vi.fn(), selectionEnabled: true, selectedIds: [], allVisibleSelected: false,
    onToggleSelected: vi.fn(), onToggleSelectAll: noop, onClearSelection: noop, onBulkTrash: noop, onBulkMove: vi.fn(), onBulkAction: vi.fn(), bulkActionLoading: false,
    onRowHover: noop, registerRowRef: noop, registerScrollContainer: noop,
    searchInput: "", onSearchChange: noop, onSearchKeyDown: noop, onSearchSubmit: noop, onSearchFocus: noop, onSearchBlur: noop,
    searchActive: false, searchesAllMail: false, onClearSearch: noop, searchFocused: false, searchSuggestions: [], highlightedSuggestionIdx: 0,
    onSuggestionSelect: noop, onSuggestionHover: noop, refreshing: false, onRefresh: vi.fn(), listFilter: "all", onListFilterChange: noop,
    onCreateTask: noop, loading: false, error: null, requiresGoogleReconnect: false, reconnectingGoogle: false, onReconnectGoogle: noop,
    emptyStateMessage: "No messages", hasMore: false, loadingMore: false, onLoadMore: noop, registerLoadMoreSentinel: noop,
    undoState: null, undoLoading: false, onUndo: noop, onDismissUndo: noop,
    ...overrides,
  };
}

function setup(overrides: Partial<EmailListPaneProps> = {}) {
  const input = props(overrides);
  const view = render(<EmailListPane {...input} />);
  const list = view.container.querySelector<HTMLElement>(".email-phone-items")!;
  const pull = view.container.querySelector<HTMLElement>(".email-phone-pull")!;
  const disc = view.container.querySelector<HTMLElement>(".email-phone-pull-disc")!;
  return { input, view, list, pull, disc };
}

// jsdom has no Touch to build a TouchEvent from: an event carrying the same lists will do.
function touch(target: Element, type: "touchstart" | "touchmove" | "touchend", x: number, y: number) {
  const finger = { identifier: 7, clientX: x, clientY: y };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: { value: type === "touchend" ? [] : [finger] },
    changedTouches: { value: [finger] },
  });
  target.dispatchEvent(event);
  return event;
}

/** A finger lands on the first row, moves through `path` and lifts. Returns the moves. */
function drag(list: HTMLElement, path: Array<[number, number]>) {
  const row = list.querySelector(".email-swipe") ?? list;
  const [startX, startY] = path[0];
  touch(row, "touchstart", startX, startY);
  const moves = path.slice(1).map(([x, y]) => touch(row, "touchmove", x, y));
  const [endX, endY] = path.at(-1)!;
  act(() => { touch(row, "touchend", endX, endY); });
  return moves;
}

describe("pulling the phone inbox down", () => {
  it("asks Gmail again past the mark, and spins until Gmail has answered", () => {
    vi.useFakeTimers();
    const { input, view, list, pull, disc } = setup();
    const row = list.querySelector(".email-swipe")!;
    touch(row, "touchstart", 200, 100);
    const moves = [120, 180, 240].map((y) => touch(row, "touchmove", 202, y));
    // The browser gets none of it: no overscroll, no page reload.
    expect(moves.every((move) => move.defaultPrevented)).toBe(true);
    expect(disc.dataset.ready).toBe("true");
    act(() => { touch(row, "touchend", 202, 240); });

    expect(input.onRefresh).toHaveBeenCalledOnce();
    expect(pull.classList.contains("is-refreshing")).toBe(true);
    expect(disc.dataset.ready).toBeUndefined();

    view.rerender(<EmailListPane {...input} refreshing />);
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(pull.classList.contains("is-refreshing")).toBe(true);
    view.rerender(<EmailListPane {...input} refreshing={false} />);
    act(() => { vi.advanceTimersByTime(0); });
    expect(pull.classList.contains("is-refreshing")).toBe(false);
  });

  it("spins a moment however quickly Gmail answers", () => {
    vi.useFakeTimers();
    const { input, list, pull } = setup();
    drag(list, [[200, 100], [200, 160], [200, 260]]);
    expect(input.onRefresh).toHaveBeenCalledOnce();
    act(() => { vi.advanceTimersByTime(300); });
    expect(pull.classList.contains("is-refreshing")).toBe(true);
    act(() => { vi.advanceTimersByTime(300); });
    expect(pull.classList.contains("is-refreshing")).toBe(false);
  });

  it("springs back without asking when let go short of the mark", () => {
    const { input, list, pull, disc } = setup();
    drag(list, [[200, 100], [200, 140], [200, 200]]);
    expect(input.onRefresh).not.toHaveBeenCalled();
    expect(pull.classList.contains("is-refreshing")).toBe(false);
    expect(disc.style.getPropertyValue("--pull")).toBe("");
    expect(disc.dataset.dragging).toBeUndefined();
  });

  it("lets a list scrolled down scroll, without a spinner", () => {
    const { input, list, disc } = setup();
    Object.defineProperty(list, "scrollTop", { configurable: true, value: 320 });
    const moves = drag(list, [[200, 100], [200, 180], [200, 300]]);
    expect(moves.some((move) => move.defaultPrevented)).toBe(false);
    expect(disc.style.getPropertyValue("--pull")).toBe("");
    expect(input.onRefresh).not.toHaveBeenCalled();
  });

  it("leaves an upward drag to the list's scroll", () => {
    const { input, list } = setup();
    const moves = drag(list, [[200, 300], [200, 260], [200, 320], [200, 480]]);
    expect(moves.some((move) => move.defaultPrevented)).toBe(false);
    expect(input.onRefresh).not.toHaveBeenCalled();
  });

  it("leaves a sideways drag to the row's swipe, even if it then heads down", () => {
    const { input, list } = setup();
    const moves = drag(list, [[200, 100], [240, 104], [250, 260]]);
    expect(moves.some((move) => move.defaultPrevented)).toBe(false);
    expect(input.onRefresh).not.toHaveBeenCalled();
  });

  it("does nothing while the list is still loading", () => {
    const { input, list } = setup({ loading: true });
    drag(list, [[200, 100], [200, 180], [200, 300]]);
    expect(input.onRefresh).not.toHaveBeenCalled();
  });

  it("lets a refresh already on its way answer the pull", () => {
    const { input, list, pull } = setup({ refreshing: true });
    drag(list, [[200, 100], [200, 180], [200, 300]]);
    expect(input.onRefresh).not.toHaveBeenCalled();
    expect(pull.classList.contains("is-refreshing")).toBe(true);
  });

  it("ends a pull when a second finger lands", () => {
    const { input, list, disc } = setup();
    const row = list.querySelector(".email-swipe")!;
    touch(row, "touchstart", 200, 100);
    touch(row, "touchmove", 200, 260);
    expect(disc.dataset.ready).toBe("true");
    const second = new Event("touchstart", { bubbles: true, cancelable: true });
    Object.defineProperties(second, {
      touches: { value: [{ identifier: 7, clientX: 200, clientY: 260 }, { identifier: 8, clientX: 260, clientY: 300 }] },
      changedTouches: { value: [{ identifier: 8, clientX: 260, clientY: 300 }] },
    });
    row.dispatchEvent(second);
    expect(disc.dataset.ready).toBeUndefined();
    act(() => { touch(row, "touchend", 200, 260); });
    expect(input.onRefresh).not.toHaveBeenCalled();
  });
});
