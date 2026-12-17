/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EmailPhoneRow, type EmailPhoneRowProps } from "../email-phone-row";

afterEach(cleanup);

const row = {
  id: "m1",
  name: "Dana Whitfield",
  time: "8:24 PM",
  subject: "Workshop dates for December",
  snippet: "Thursday morning works for our team.",
  unread: true,
  starred: false,
  labelBadges: ["Lakeside University"],
};

function setup(overrides: Partial<EmailPhoneRowProps> = {}) {
  const props: EmailPhoneRowProps = {
    row,
    selected: false,
    selecting: false,
    selectable: true,
    busy: false,
    onOpen: vi.fn(),
    onToggleSelected: vi.fn(),
    onToggleStar: vi.fn(),
    onSwipeTrash: vi.fn(async () => true),
    onSwipeMove: vi.fn(),
    registerRowRef: vi.fn(),
    ...overrides,
  };
  const { container } = render(<EmailPhoneRow {...props} />);
  return { props, shell: container.querySelector<HTMLElement>(".email-swipe")! };
}

// jsdom lays nothing out, so a row is 0px wide and acts past 76px.
function drag(shell: HTMLElement, path: Array<[number, number]>) {
  const [startX, startY] = path[0];
  fireEvent.pointerDown(shell, { pointerId: 1, clientX: startX, clientY: startY, button: 0, isPrimary: true });
  for (const [x, y] of path.slice(1)) fireEvent.pointerMove(shell, { pointerId: 1, clientX: x, clientY: y });
  const [endX, endY] = path.at(-1)!;
  fireEvent.pointerUp(shell, { pointerId: 1, clientX: endX, clientY: endY });
}

describe("a phone inbox row", () => {
  it("opens on a tap, ticks from its avatar and stars from its star", () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole("button", { name: /^Unread\. Workshop dates for December, from Dana Whitfield/ }));
    expect(props.onOpen).toHaveBeenCalledWith("m1");
    fireEvent.click(screen.getByRole("button", { name: "Select Workshop dates for December" }));
    expect(props.onToggleSelected).toHaveBeenCalledWith("m1");
    fireEvent.click(screen.getByRole("button", { name: "Star Workshop dates for December" }));
    expect(props.onToggleStar).toHaveBeenCalledWith("m1");
    expect(props.onOpen).toHaveBeenCalledTimes(1);
  });

  it("sends a long left swipe to Trash and leaves the list", async () => {
    const { props, shell } = setup();
    await act(async () => drag(shell, [[200, 50], [180, 51], [100, 52]]));
    expect(props.onSwipeTrash).toHaveBeenCalledWith("m1");
    expect(props.onSwipeMove).not.toHaveBeenCalled();
    expect(shell.classList.contains("is-leaving")).toBe(true);
  });

  it("comes back when Gmail refuses the Trash", async () => {
    const { shell } = setup({ onSwipeTrash: vi.fn(async () => false) });
    await act(async () => drag(shell, [[200, 50], [180, 51], [100, 52]]));
    expect(shell.classList.contains("is-leaving")).toBe(false);
    expect(shell.dataset.direction).toBeUndefined();
  });

  it("shows a row again if it is still in the list after a Trash that went through", async () => {
    vi.useFakeTimers();
    try {
      const { shell } = setup();
      await act(async () => drag(shell, [[200, 50], [180, 51], [100, 52]]));
      expect(shell.classList.contains("is-leaving")).toBe(true);
      await act(async () => { vi.advanceTimersByTime(2600); });
      expect(shell.classList.contains("is-leaving")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks where to move on a long right swipe, moving nothing itself", async () => {
    const { props, shell } = setup();
    await act(async () => drag(shell, [[40, 50], [60, 51], [140, 52]]));
    expect(props.onSwipeMove).toHaveBeenCalledWith("m1");
    expect(props.onSwipeTrash).not.toHaveBeenCalled();
  });

  it.each([
    "Select Workshop dates for December",
    "Star Workshop dates for December",
  ])("accepts a swipe starting on %s without activating that button", async (name) => {
    const { props } = setup();
    const button = screen.getByRole("button", { name });
    await act(async () => drag(button, [[40, 50], [60, 51], [140, 52]]));
    fireEvent.click(button);
    expect(props.onSwipeMove).toHaveBeenCalledWith("m1");
    expect(props.onToggleSelected).not.toHaveBeenCalled();
    expect(props.onToggleStar).not.toHaveBeenCalled();
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("uses the release position so pulling back before lifting cancels a delete", async () => {
    const { props, shell } = setup();
    fireEvent.pointerDown(shell, { pointerId: 1, clientX: 200, clientY: 50, button: 0, isPrimary: true });
    fireEvent.pointerMove(shell, { pointerId: 1, clientX: 90, clientY: 52 });
    await act(async () => fireEvent.pointerUp(shell, { pointerId: 1, clientX: 180, clientY: 52 }));
    expect(props.onSwipeTrash).not.toHaveBeenCalled();
    expect(shell.dataset.direction).toBeUndefined();
  });

  it.each(["pointerCancel", "lostPointerCapture"])("springs back when the browser sends %s", async (eventName) => {
    const { props, shell } = setup();
    fireEvent.pointerDown(shell, { pointerId: 1, clientX: 200, clientY: 50, button: 0, isPrimary: true });
    fireEvent.pointerMove(shell, { pointerId: 1, clientX: 90, clientY: 52 });
    fireEvent[eventName as "pointerCancel" | "lostPointerCapture"](shell, { pointerId: 1 });
    await act(async () => fireEvent.pointerUp(shell, { pointerId: 1, clientX: 90, clientY: 52 }));
    fireEvent.click(screen.getByRole("button", { name: /^Unread\. Workshop dates/ }));
    expect(props.onSwipeTrash).not.toHaveBeenCalled();
    expect(props.onOpen).not.toHaveBeenCalled();
    expect(shell.dataset.direction).toBeUndefined();
  });

  it("keeps a finger's swipe when the row takes the finger from the text it landed on", async () => {
    // A phone gives the text under the finger the pointer first; when the row
    // captures it, the text's lost capture bubbles up to the row.
    const { props, shell } = setup();
    const text = screen.getByText("Workshop dates for December");
    fireEvent.pointerDown(text, { pointerId: 1, clientX: 200, clientY: 50, button: 0, isPrimary: true });
    fireEvent.pointerMove(text, { pointerId: 1, clientX: 180, clientY: 51 });
    fireEvent.lostPointerCapture(text, { pointerId: 1 });
    fireEvent.pointerMove(shell, { pointerId: 1, clientX: 100, clientY: 52 });
    await act(async () => fireEvent.pointerUp(shell, { pointerId: 1, clientX: 100, clientY: 52 }));
    expect(props.onSwipeTrash).toHaveBeenCalledWith("m1");
  });

  it("restores the row when the delete promise rejects", async () => {
    const { shell } = setup({ onSwipeTrash: vi.fn().mockRejectedValue(new Error("Offline")) });
    await act(async () => drag(shell, [[200, 50], [180, 51], [100, 52]]));
    expect(shell.classList.contains("is-leaving")).toBe(false);
    expect(shell.dataset.direction).toBeUndefined();
  });

  it("springs back from a short swipe and ignores up-and-down drags", async () => {
    const { props, shell } = setup();
    await act(async () => drag(shell, [[200, 50], [180, 51], [150, 52]]));
    await act(async () => drag(shell, [[200, 50], [202, 80], [120, 140]]));
    expect(props.onSwipeTrash).not.toHaveBeenCalled();
    expect(props.onSwipeMove).not.toHaveBeenCalled();
    expect(shell.dataset.direction).toBeUndefined();
  });

  it("does not open the conversation from the click a swipe leaves behind", async () => {
    const { props, shell } = setup();
    await act(async () => drag(shell, [[200, 50], [180, 51], [150, 52]]));
    fireEvent.click(screen.getByRole("button", { name: /^Unread\. Workshop dates/ }));
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("holds still while conversations are ticked, where a tap ticks", async () => {
    const { props, shell } = setup({ selecting: true });
    await act(async () => drag(shell, [[200, 50], [180, 51], [60, 52]]));
    expect(props.onSwipeTrash).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Unread\. Workshop dates/ }));
    expect(props.onToggleSelected).toHaveBeenCalledWith("m1");
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("marks drafts as not sent and gives them no star", () => {
    setup({ row: { ...row, draft: true, labelBadges: [] } });
    expect(screen.getByText("Draft · Not sent")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Star / })).toBeNull();
  });
});
