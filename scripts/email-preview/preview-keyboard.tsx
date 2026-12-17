import { useEffect, useRef, useState } from "react";
import { ArrowUp, Delete, Search } from "lucide-react";

const channel = "motion-email-preview-keyboard";

/** Fixture-only bridge. The parent resizes this iframe, so the real picker
 * receives viewport resize events just as it would with a phone keyboard. */
export function usePreviewKeyboard() {
  useEffect(() => {
    if (window.parent === window) return;
    let input: HTMLInputElement | null = null;
    const isSearch = (target: EventTarget | null): target is HTMLInputElement =>
      target instanceof HTMLInputElement && Boolean(target.closest(".email-phone-move-search"));
    const publish = (open: boolean) => window.parent.postMessage({ channel, open }, location.origin);
    const prepare = (event: Event) => {
      // This preview provides its own keyboard, including on a real phone.
      if (isSearch(event.target)) event.target.inputMode = "none";
    };
    const focus = (event: FocusEvent) => {
      if (!isSearch(event.target)) return;
      input = event.target;
      input.inputMode = "none";
      publish(true);
    };
    const blur = (event: FocusEvent) => {
      if (event.target !== input) return;
      input = null;
      publish(false);
    };
    const key = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== window.parent || event.data?.channel !== channel || !input) return;
      const value: unknown = event.data.key;
      if (value === "Search") { input.form?.requestSubmit(); return; }
      if (typeof value !== "string" || (value.length !== 1 && value !== "Backspace")) return;
      let start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      if (value === "Backspace" && start === end) start = Math.max(0, start - 1);
      const text = value === "Backspace" ? "" : value;
      const next = input.value.slice(0, start) + text + input.value.slice(end);
      // Use the native setter so React receives the same change as real typing.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, next);
      input.setSelectionRange(start + text.length, start + text.length);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: value === "Backspace" ? "deleteContentBackward" : "insertText", data: text }));
    };
    document.addEventListener("pointerdown", prepare, true);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", blur);
    window.addEventListener("message", key);
    return () => {
      publish(false);
      document.removeEventListener("pointerdown", prepare, true);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", blur);
      window.removeEventListener("message", key);
    };
  }, []);
}

export function PreviewPhoneFrame({ width, view }: { width: number; view: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [keyboard, setKeyboard] = useState(false);
  const [shift, setShift] = useState(false);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin === location.origin && event.source === frame.current?.contentWindow && event.data?.channel === channel && typeof event.data.open === "boolean") setKeyboard(event.data.open);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  const press = (key: string) => frame.current?.contentWindow?.postMessage({ channel, key }, location.origin);
  const letter = (key: string) => <button type="button" key={key} aria-label={`Type ${key}`} onClick={() => { press(shift ? key.toUpperCase() : key); setShift(false); }}>{shift ? key.toUpperCase() : key}</button>;
  return <div className={`preview-device${keyboard ? " keyboard-open" : ""}`} style={{ width }}>
    <iframe ref={frame} title={`${width}px ${view === "task" ? "task emails" : "mobile email"}`} src={`?${view}`} onLoad={() => setKeyboard(false)} />
    {keyboard && <section className="preview-keyboard" aria-label="Simulated phone keyboard" onPointerDown={event => event.preventDefault()}>
      <div className="preview-keyboard-caption">Simulated keyboard · click keys or type</div>
      <div className="preview-keyboard-row preview-keyboard-numbers">{"1234567890".split("").map(letter)}</div>
      <div className="preview-keyboard-row">{"qwertyuiop".split("").map(letter)}</div>
      <div className="preview-keyboard-row preview-keyboard-middle">{"asdfghjkl".split("").map(letter)}</div>
      <div className="preview-keyboard-row">
        <button type="button" className="preview-keyboard-special" aria-label="Shift" aria-pressed={shift} onClick={() => setShift(value => !value)}><ArrowUp size={19} /></button>
        {"zxcvbnm".split("").map(letter)}
        <button type="button" className="preview-keyboard-special" aria-label="Backspace" onClick={() => press("Backspace")}><Delete size={20} /></button>
      </div>
      <div className="preview-keyboard-row preview-keyboard-bottom">
        {letter(",")}<button type="button" className="preview-keyboard-space" aria-label="Space" onClick={() => press(" ")}>English</button>{letter(".")}
        <button type="button" className="preview-keyboard-search" aria-label="Keyboard Search" onClick={() => press("Search")}><Search size={21} /></button>
      </div>
      <div className="preview-keyboard-navigation" aria-hidden><span>▾</span><span>●</span><span>■</span></div>
    </section>}
  </div>;
}
