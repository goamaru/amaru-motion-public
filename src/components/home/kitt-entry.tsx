"use client";

import { useId, useRef, useState } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";

/**
 * The KITT box at the top of Home. It is a way into the existing KITT conversation, not a second
 * assistant: it writes nothing itself and hands over exactly what was typed.
 */
export function KittEntry({ onAsk, onOpen }: { onAsk(text: string): void; onOpen(): void }) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();

  function ask() {
    const thought = text.trim();
    if (!thought) {
      inputRef.current?.focus();
      return;
    }
    onAsk(thought);
    setText("");
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    // An Enter that finishes an accented or IME word belongs to the keyboard, not to KITT.
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      ask();
    }
  }

  return (
    <section className="kitt-entry" aria-label="KITT">
      <div className="kitt-entry-head">
        <span className="kitt-orb-mini" aria-hidden="true" />
        <strong>KITT</strong>
        <span className="kitt-entry-prompt">{"What's on your mind?"}</span>
        <button type="button" onClick={onOpen}>
          Open KITT
          <ArrowUpRight size={12} aria-hidden="true" />
        </button>
      </div>
      <div className="kitt-input-row">
        <label htmlFor={inputId} className="sr-only">Tell KITT what you need to do</label>
        <input
          ref={inputRef}
          id={inputId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="I need to follow up with…"
          autoComplete="off"
          enterKeyHint="send"
        />
        <button type="button" className="kitt-ask" aria-label="Ask KITT" onClick={ask}>
          <span className="kitt-send-label">Ask KITT</span>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
      </div>
      <p className="kitt-entry-hint">Turn a thought into a task.</p>
    </section>
  );
}
