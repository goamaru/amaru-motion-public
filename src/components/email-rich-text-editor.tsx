"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bold, Eraser, Italic, Link2, List, ListOrdered, Mic } from "lucide-react";
import { Button } from "@/components/ui/button";
import { htmlToPlainText, plainTextToHtml } from "@/lib/email-format";
import { sanitizeEmailHtmlForComposer } from "@/lib/email-html";
import { cn } from "@/lib/utils";

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionErrorEventLike {
  error: string;
}
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

interface EmailRichTextEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Use 0 when native Back must save the very latest keystroke without a blur. */
  debounceMs?: number;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  editorClassName?: string;
  /** Show the formatting toolbar. Defaults to `true` so the full composer is
   * unaffected. The pinned reply card passes `false` and drives it from its own
   * "Aa" button (Gmail-style: the feature is present as an icon but collapsed
   * until asked for), so the card stays calm while you're only reading. */
  showToolbar?: boolean;
  /** Extra controls rendered on the toolbar's trailing edge — lets the reply
   * card keep one row of buttons rather than stacking its own under ours. */
  toolbarExtras?: React.ReactNode;
  /** Blocks editing (and dims the surface) while a send is in flight. The reply
   * card's `<textarea>` had this via the native `disabled` attribute; a
   * contentEditable div has no equivalent, so it has to be modelled here or
   * text typed mid-send would be silently discarded on reset. */
  disabled?: boolean;
  /** Optional fast path: Tab from the editor focuses the primary send action. */
  onTabForward?: () => void;
}

const CHANGE_DEBOUNCE_MS = 80;

function normalizeHtml(value: string): string {
  // Divs are valid email blocks. Rewriting their closing tags independently
  // breaks marked meeting offers and can pull the following signature inside.
  const normalized = value
    .replace(/\u200B/g, "")
    .trim();

  if (!normalized) return "";
  if (/^(?:<(?:p|div)><br><\/(?:p|div)>)+$/i.test(normalized)) {
    return "";
  }

  return normalized;
}

function insertHtmlAtSelection(html: string): void {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;

  const range = selection.getRangeAt(0);
  range.deleteContents();

  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = template.content;
  const lastNode = fragment.lastChild;

  range.insertNode(fragment);

  if (lastNode) {
    const nextRange = document.createRange();
    nextRange.setStartAfter(lastNode);
    nextRange.collapse(true);
    selection.removeAllRanges();
    selection.addRange(nextRange);
  }
}

function findScrollRoot(element: HTMLElement): HTMLElement | null {
  return element.closest<HTMLElement>('[data-email-scroll-root="true"]');
}

export const EmailRichTextEditor = memo(function EmailRichTextEditor({
  value,
  onChange,
  debounceMs = CHANGE_DEBOUNCE_MS,
  placeholder = "Write your message...",
  autoFocus = false,
  className,
  editorClassName,
  showToolbar = true,
  toolbarExtras,
  disabled = false,
  onTabForward,
}: EmailRichTextEditorProps) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const onChangeRef = useRef(onChange);
  const pendingValueRef = useRef(normalizeHtml(value));
  const lastCommittedValueRef = useRef(normalizeHtml(value));
  const emitTimeoutRef = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const dictationSessionIndexRef = useRef(0);
  const [isFocused, setIsFocused] = useState(false);
  const [isDictating, setIsDictating] = useState(false);
  const [dictationError, setDictationError] = useState<string | null>(null);
  const [speechSupported] = useState(() => getSpeechRecognitionCtor() !== null);
  const normalizedValue = useMemo(() => normalizeHtml(value), [value]);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const flushPendingChange = useCallback((nextValue?: string) => {
    if (emitTimeoutRef.current !== null) {
      window.clearTimeout(emitTimeoutRef.current);
      emitTimeoutRef.current = null;
    }

    const valueToEmit = nextValue ?? pendingValueRef.current;
    if (valueToEmit === lastCommittedValueRef.current) return;

    lastCommittedValueRef.current = valueToEmit;
    onChangeRef.current(valueToEmit);
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;

    if (emitTimeoutRef.current !== null) {
      window.clearTimeout(emitTimeoutRef.current);
      emitTimeoutRef.current = null;
    }

    const normalizedIncoming = normalizedValue;
    const normalizedCurrent = normalizeHtml(editor.innerHTML);
    const activeElement = typeof document !== "undefined" ? document.activeElement : null;
    const isFocusedEditor = activeElement === editor || editor.contains(activeElement);
    const isLocalEcho =
      normalizedIncoming === lastCommittedValueRef.current ||
      normalizedIncoming === pendingValueRef.current;

    if (normalizedCurrent !== normalizedIncoming && !(isFocusedEditor && isLocalEcho)) {
      editor.innerHTML = value || "";
    }

    pendingValueRef.current = normalizedIncoming;
    lastCommittedValueRef.current = normalizedIncoming;
  }, [normalizedValue, value]);

  useEffect(() => {
    if (autoFocus) {
      editorRef.current?.focus();
    }
  }, [autoFocus]);

  useEffect(() => {
    return () => {
      if (emitTimeoutRef.current !== null) {
        window.clearTimeout(emitTimeoutRef.current);
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
    };
  }, []);

  const stopDictation = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition) return;
    try {
      recognition.stop();
    } catch {
      // ignore
    }
  }, []);

  const startDictation = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setDictationError("Voice input is not supported in this browser");
      return;
    }

    if (recognitionRef.current) {
      stopDictation();
      return;
    }

    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang =
      (typeof navigator !== "undefined" && navigator.language) || "en-US";

    dictationSessionIndexRef.current = 0;

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      editorRef.current?.focus();
      let appended = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (!result?.isFinal) continue;
        const transcript = (result[0]?.transcript ?? "").trim();
        if (!transcript) continue;
        const needsLeadingSpace =
          dictationSessionIndexRef.current > 0 ||
          (editorRef.current?.innerText?.length ?? 0) > 0;
        appended += `${needsLeadingSpace ? " " : ""}${transcript}`;
        dictationSessionIndexRef.current += 1;
      }

      if (appended) {
        insertHtmlAtSelection(
          plainTextToHtml(appended).replace(/^<p>/, "").replace(/<\/p>$/, "")
        );
        flushPendingChange(normalizeHtml(editorRef.current?.innerHTML ?? ""));
      }
    };

    recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (event.error === "aborted" || event.error === "no-speech") return;
      setDictationError(`Voice input error: ${event.error}`);
    };

    recognition.onend = () => {
      recognitionRef.current = null;
      setIsDictating(false);
    };

    try {
      recognition.start();
      recognitionRef.current = recognition;
      setIsDictating(true);
      setDictationError(null);
    } catch (err) {
      setDictationError(
        err instanceof Error ? err.message : "Failed to start voice input"
      );
      recognitionRef.current = null;
      setIsDictating(false);
    }
  }, [flushPendingChange, stopDictation]);

  const isEmpty = useMemo(() => htmlToPlainText(normalizedValue).trim().length === 0, [normalizedValue]);

  function scheduleChange(nextValue: string) {
    pendingValueRef.current = nextValue;
    if (debounceMs <= 0) {
      flushPendingChange(nextValue);
      return;
    }

    if (emitTimeoutRef.current !== null) {
      window.clearTimeout(emitTimeoutRef.current);
    }

    emitTimeoutRef.current = window.setTimeout(() => {
      flushPendingChange(nextValue);
    }, debounceMs);
  }

  function handleInput() {
    scheduleChange(normalizeHtml(editorRef.current?.innerHTML ?? ""));
  }

  function handlePaste(event: React.ClipboardEvent<HTMLDivElement>) {
    const clipboard = event.clipboardData;
    if (!clipboard) return;

    const richHtml = clipboard.getData("text/html");
    const text = clipboard.getData("text/plain");
    const pasteHtml =
      (richHtml.trim() ? sanitizeEmailHtmlForComposer(richHtml) : "") ||
      (text.trim() ? plainTextToHtml(text) : "");

    if (!pasteHtml) return;

    event.preventDefault();
    editorRef.current?.focus();
    insertHtmlAtSelection(pasteHtml);
    flushPendingChange(normalizeHtml(editorRef.current?.innerHTML ?? ""));
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== "Tab" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !onTabForward
    ) {
      return;
    }
    event.preventDefault();
    flushPendingChange(normalizeHtml(editorRef.current?.innerHTML ?? ""));
    onTabForward();
  }

  function handleWheelCapture(event: React.WheelEvent<HTMLDivElement>) {
    if (Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;

    const editor = event.currentTarget;
    const maxScrollTop = Math.max(0, editor.scrollHeight - editor.clientHeight);

    if (maxScrollTop > 0) {
      const nextScrollTop = Math.max(0, Math.min(maxScrollTop, editor.scrollTop + event.deltaY));
      if (nextScrollTop !== editor.scrollTop) {
        editor.scrollTop = nextScrollTop;
        event.preventDefault();
        return;
      }
    }

    const scrollRoot = findScrollRoot(editor);
    if (!scrollRoot) return;

    scrollRoot.scrollTop += event.deltaY;
    event.preventDefault();
  }

  function runCommand(command: string, commandValue?: string) {
    editorRef.current?.focus();
    document.execCommand(command, false, commandValue);
    const nextValue = normalizeHtml(editorRef.current?.innerHTML ?? "");
    flushPendingChange(nextValue);
  }

  function handleLink() {
    const url = window.prompt("Enter link URL");
    if (!url) return;
    runCommand("createLink", url.trim());
  }

  function preventToolbarBlur(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
  }

  return (
    <div className={cn("rounded-[18px] border border-border bg-secondary", className)}>
      {showToolbar && (
      <div className="flex flex-wrap items-center gap-1 border-b border-border/60 px-2 py-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 rounded-lg"
          title="Bold"
          onMouseDown={preventToolbarBlur}
          onClick={() => runCommand("bold")}
        >
          <Bold className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 rounded-lg"
          title="Italic"
          onMouseDown={preventToolbarBlur}
          onClick={() => runCommand("italic")}
        >
          <Italic className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 rounded-lg"
          title="Bullets"
          onMouseDown={preventToolbarBlur}
          onClick={() => runCommand("insertUnorderedList")}
        >
          <List className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 rounded-lg"
          title="Numbered list"
          onMouseDown={preventToolbarBlur}
          onClick={() => runCommand("insertOrderedList")}
        >
          <ListOrdered className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 rounded-lg"
          title="Link"
          onMouseDown={preventToolbarBlur}
          onClick={handleLink}
        >
          <Link2 className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 rounded-lg"
          title="Clear formatting"
          onMouseDown={preventToolbarBlur}
          onClick={() => runCommand("removeFormat")}
        >
          <Eraser className="h-4 w-4" />
        </Button>
        {speechSupported && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(
              "h-8 w-8 rounded-lg transition-colors",
              isDictating && "bg-red-500/15 text-red-400 hover:bg-red-500/20"
            )}
            title={isDictating ? "Stop dictating" : "Dictate"}
            aria-pressed={isDictating}
            onMouseDown={preventToolbarBlur}
            onClick={isDictating ? stopDictation : startDictation}
          >
            <Mic
              className={cn(
                "h-4 w-4",
                isDictating && "animate-pulse"
              )}
            />
          </Button>
        )}
        {toolbarExtras}
      </div>
      )}
      {dictationError && (
        <div className="border-b border-red-500/20 bg-red-500/[0.06] px-3 py-1 text-[11px] text-red-300">
          {dictationError}
        </div>
      )}

      <div className="relative">
        {isEmpty && !isFocused && (
          <div className="pointer-events-none absolute left-4 top-3 text-sm text-muted-foreground">
            {placeholder}
          </div>
        )}
        <div
          ref={editorRef}
          contentEditable={!disabled}
          aria-disabled={disabled || undefined}
          suppressContentEditableWarning
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onWheelCapture={handleWheelCapture}
          onFocus={() => setIsFocused(true)}
          onBlur={() => {
            setIsFocused(false);
            flushPendingChange(normalizeHtml(editorRef.current?.innerHTML ?? ""));
          }}
          className={cn(
            "workbench-scroll min-h-[160px] max-h-[min(44vh,420px)] overflow-y-auto px-4 py-3 text-sm leading-6 text-foreground outline-none [overflow-anchor:none] [&_a]:text-primary [&_a]:underline [&_li]:ml-5 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-3 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-5",
            disabled && "cursor-not-allowed opacity-60",
            editorClassName
          )}
        />
      </div>
    </div>
  );
});
