/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EmailPhonePager, type EmailPhonePagerProps } from "../email-phone-pager";

afterEach(cleanup);

function setup(overrides: Partial<EmailPhonePagerProps> = {}) {
  const props: EmailPhonePagerProps = {
    messageId: "m-dana",
    canOlder: true,
    canNewer: true,
    onTurn: vi.fn(async () => true),
    onWarm: vi.fn(),
    children: null,
    ...overrides,
  };
  const onPress = vi.fn();
  const page = (properties: EmailPhonePagerProps) => (
    <EmailPhonePager {...properties}>
      <div className="read-body">
        <h1>Workshop dates for December</h1>
        <button type="button" onClick={onPress}>Show quoted text</button>
      </div>
    </EmailPhonePager>
  );
  const view = render(page(props));
  return {
    props,
    onPress,
    frame: view.container.querySelector<HTMLElement>(".email-phone-pager")!,
    page: view.container.querySelector<HTMLElement>(".email-phone-pager-page")!,
    show: (next: Partial<EmailPhonePagerProps>) => view.rerender(page({ ...props, ...next })),
  };
}

// jsdom lays nothing out, so the page is 0px wide and turns past 76px. Its
// events all land within a millisecond, too soon to read a flick from.
const finger = { pointerId: 1, button: 0, isPrimary: true, pointerType: "touch" };
function drag(target: HTMLElement, path: Array<[number, number]>, options: { lift?: boolean; pointerType?: string } = {}) {
  const pointer = { ...finger, pointerType: options.pointerType ?? "touch" };
  const [startX, startY] = path[0];
  fireEvent.pointerDown(target, { ...pointer, clientX: startX, clientY: startY });
  for (const [x, y] of path.slice(1)) fireEvent.pointerMove(target, { ...pointer, clientX: x, clientY: y });
  if (options.lift === false) return;
  const [endX, endY] = path.at(-1)!;
  fireEvent.pointerUp(target, { ...pointer, clientX: endX, clientY: endY });
}

describe("the phone reader's page turn", () => {
  it("turns to the older email on a left swipe, and to the newer on a right one", async () => {
    const { props, page, show } = setup();
    await act(async () => drag(page, [[300, 200], [280, 201], [160, 204]]));
    expect(props.onTurn).toHaveBeenCalledWith("older");
    expect(page.style.transform).toBe("translateX(-100%)");

    show({ messageId: "m-marcus" });
    expect(page.style.transform).toBe("");
    await act(async () => drag(page, [[60, 200], [80, 201], [200, 204]]));
    expect(props.onTurn).toHaveBeenLastCalledWith("newer");
    expect(page.style.transform).toBe("translateX(100%)");
  });

  it("follows the finger and names the way on, inked once letting go would turn", () => {
    const { frame, page } = setup();
    drag(page, [[300, 200], [280, 201], [250, 202]], { lift: false });
    expect(page.style.transform).toBe("translateX(-50px)");
    expect(frame.dataset.direction).toBe("older");
    expect(frame.dataset.ready).toBeUndefined();
    fireEvent.pointerMove(page, { ...finger, clientX: 200, clientY: 203 });
    expect(frame.dataset.ready).toBe("true");
  });

  it("springs back from a short swipe and leaves up-and-down drags to the scroll", async () => {
    const { props, frame, page } = setup();
    await act(async () => drag(page, [[300, 200], [280, 201], [250, 202]]));
    await act(async () => drag(page, [[300, 200], [302, 230], [200, 300]]));
    expect(props.onTurn).not.toHaveBeenCalled();
    expect(page.style.transform).toBe("");
    expect(frame.dataset.direction).toBeUndefined();
  });

  it("leaves a mouse drag to select text", async () => {
    const { props, page } = setup();
    await act(async () => drag(page, [[300, 200], [280, 201], [100, 202]], { pointerType: "mouse" }));
    expect(props.onTurn).not.toHaveBeenCalled();
  });

  it("gives a little with no email that way, and turns nowhere", async () => {
    const { props, frame, page } = setup({ canOlder: false });
    drag(page, [[300, 200], [280, 201], [150, 202]], { lift: false });
    expect(page.style.transform).toBe("translateX(-50px)");
    expect(frame.dataset.direction).toBeUndefined();
    await act(async () => fireEvent.pointerUp(page, { ...finger, clientX: 150, clientY: 202 }));
    expect(props.onTurn).not.toHaveBeenCalled();
    expect(page.style.transform).toBe("");
  });

  it("comes back when the reader won't open the email", async () => {
    const { frame, page } = setup({ onTurn: vi.fn(async () => false) });
    await act(async () => drag(page, [[300, 200], [280, 201], [160, 204]]));
    expect(page.style.transform).toBe("");
    expect(frame.dataset.direction).toBeUndefined();
  });

  it("comes back when the turn fails", async () => {
    const { page } = setup({ onTurn: vi.fn().mockRejectedValue(new Error("Offline")) });
    await act(async () => drag(page, [[300, 200], [280, 201], [160, 204]]));
    expect(page.style.transform).toBe("");
  });

  it("comes back if the email it is opening never shows", async () => {
    vi.useFakeTimers();
    try {
      const { page } = setup();
      await act(async () => drag(page, [[300, 200], [280, 201], [160, 204]]));
      expect(page.style.transform).toBe("translateX(-100%)");
      await act(async () => { vi.advanceTimersByTime(1600); });
      expect(page.style.transform).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds still while a turn is on its way", async () => {
    let finish: (opened: boolean) => void = () => {};
    const onTurn = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const { page } = setup({ onTurn });
    await act(async () => drag(page, [[300, 200], [280, 201], [160, 204]]));
    await act(async () => drag(page, [[300, 200], [280, 201], [160, 204]]));
    expect(onTurn).toHaveBeenCalledTimes(1);
    expect(page.style.transform).toBe("translateX(-100%)");
    await act(async () => finish(false));
    expect(page.style.transform).toBe("");
  });

  it("starts loading the email it is heading for, once", () => {
    const { props, page } = setup();
    drag(page, [[300, 200], [280, 201], [240, 202], [200, 203]], { lift: false });
    expect(props.onWarm).toHaveBeenCalledTimes(1);
    expect(props.onWarm).toHaveBeenCalledWith("older");
  });

  it("keeps a swipe that starts on a button, without pressing it", async () => {
    const { props, onPress } = setup();
    const button = screen.getByRole("button", { name: "Show quoted text" });
    await act(async () => drag(button, [[300, 200], [280, 201], [160, 204]]));
    fireEvent.click(button);
    expect(props.onTurn).toHaveBeenCalledWith("older");
    expect(onPress).not.toHaveBeenCalled();
  });

  it("drops the swipe when a second finger lands", async () => {
    const { props, page } = setup();
    drag(page, [[300, 200], [280, 201], [200, 202]], { lift: false });
    fireEvent.pointerDown(page, { ...finger, pointerId: 2, isPrimary: false, clientX: 100, clientY: 300 });
    await act(async () => fireEvent.pointerUp(page, { ...finger, clientX: 160, clientY: 204 }));
    expect(props.onTurn).not.toHaveBeenCalled();
    expect(page.style.transform).toBe("");
  });

  it("leaves a zoomed-in email to move around, and turns again once zoomed out", async () => {
    const viewport = Object.assign(new EventTarget(), { scale: 2 });
    vi.stubGlobal("visualViewport", viewport);
    try {
      const { props, frame, page } = setup();
      expect(frame.dataset.zoomed).toBe("true");
      await act(async () => drag(page, [[300, 200], [280, 201], [160, 204]]));
      expect(props.onTurn).not.toHaveBeenCalled();

      viewport.scale = 1;
      act(() => { viewport.dispatchEvent(new Event("resize")); });
      expect(frame.dataset.zoomed).toBeUndefined();
      await act(async () => drag(page, [[300, 200], [280, 201], [160, 204]]));
      expect(props.onTurn).toHaveBeenCalledWith("older");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["pointerCancel", "lostPointerCapture"])("springs back when the browser sends %s", async (eventName) => {
    const { props, page } = setup();
    drag(page, [[300, 200], [280, 201], [160, 202]], { lift: false });
    fireEvent[eventName as "pointerCancel" | "lostPointerCapture"](page, { pointerId: 1 });
    await act(async () => fireEvent.pointerUp(page, { ...finger, clientX: 160, clientY: 202 }));
    expect(props.onTurn).not.toHaveBeenCalled();
    expect(page.style.transform).toBe("");
  });
});
