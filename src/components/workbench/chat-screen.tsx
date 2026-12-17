"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { AlertCircle, ArrowDown, ArrowRight, Loader2, Mail, X } from "lucide-react";
import { KittSessionControls } from "./kitt-session-controls";
import { KittOrb } from "./kitt-orb";
import { KittVoiceControls } from "./kitt-voice-controls";
import { useKittChat, type KittChatMessage } from "@/lib/use-kitt-chat";
import type { KittContext } from "@/lib/kitt-handoff";
import { usePhoneWidth } from "@/lib/use-media-query";
import {
  markdownToHtml,
  CHAT_MARKDOWN_ALLOWED_TAGS,
  CHAT_MARKDOWN_ALLOWED_ATTR,
} from "@/lib/chat-markdown";
import { CHAT_SUGGESTED_CHIPS, getChipPrompt } from "@/lib/chat-helpers";
import { useKittVoice, voiceStatus } from "./kitt-voice-provider";
import { cn } from "@/lib/utils";

/**
 * KITT (assistant) messages render left, in a serif bubble with a small orb
 * avatar; user messages render right, in an ember DM Sans bubble. Both run
 * through the same shared `markdownToHtml` + DOMPurify the Command rail uses
 * (see chat-panel.tsx's SidebarMessage) so a real reply with a table/list/
 * bold renders identically wherever the shared thread is shown.
 *
 * `thinking` swaps the KITT bubble's content for the typing dots — true only
 * for the empty assistant placeholder `useKittChat` appends the instant a
 * send starts, before the first streamed chunk arrives. An empty bubble
 * would read as a broken reply, not a quiet one.
 */
function ChatBubble({ message, thinking = false }: { message: KittChatMessage; thinking?: boolean }) {
  const isKitt = message.role === "assistant";
  const sanitizedHtml = useMemo(
    () =>
      DOMPurify.sanitize(markdownToHtml(message.content), {
        ALLOWED_TAGS: [...CHAT_MARKDOWN_ALLOWED_TAGS],
        ALLOWED_ATTR: [...CHAT_MARKDOWN_ALLOWED_ATTR],
      }),
    [message.content]
  );

  if (isKitt) {
    return (
      <div className="chat-row kitt">
        <KittOrb size="xs" showLabel={false} showGlow={false} />
        {thinking ? (
          <div className="chat-typing" role="status" aria-label="KITT is thinking">
            <span />
            <span />
            <span />
          </div>
        ) : (
          <div className="chat-bubble" dangerouslySetInnerHTML={{ __html: sanitizedHtml }} />
        )}
      </div>
    );
  }

  return (
    <div className="chat-row user">
      <div className="chat-bubble user" dangerouslySetInnerHTML={{ __html: sanitizedHtml }} />
    </div>
  );
}

const CONTEXT_PROMPTS = ["Summarize this", "What do I need to do?", "Make the next step a task"];

/**
 * The Chat screen — KITT's full conversation. Centred column, fixed
 * composer. Renders the exact same shared thread as Command's KITT rail
 * (`useKittChat` talks to the same `/api/chat` + `/api/chat/history`
 * endpoints `chat-panel.tsx` does) — sending here shows up in the rail, and
 * vice versa, the next time either mounts.
 *
 * `pendingMessage` is text another screen hands over (Home's KITT box): it is
 * sent into this conversation once it is ready, or lands in the composer, after
 * any draft, if KITT is paused or the conversation can't load. A draft is never
 * overwritten. `onPendingConsumed` fires once it has done either.
 *
 * `handoff` is what Email's KITT buttons were pressed on. It waits above the
 * box as a chip he can remove, and goes to KITT only inside his next message.
 */
export function ChatScreen({ pendingMessage, onPendingConsumed, handoff = null }: {
  pendingMessage?: string | null;
  onPendingConsumed?: () => void;
  handoff?: KittContext | null;
} = {}) {
  const voice = useKittVoice();
  const phone = usePhoneWidth();
  const chat = useKittChat({ pendingMessage, onMessageConsumed: onPendingConsumed, paused: voice.paused, onReply: (text) => { void voice.speak(text); } });
  const { messages, input, setInput, streaming, error, loadingHistory, historyError, reloadHistory, sendMessage, sessionId } = chat;
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [attached, setAttached] = useState<KittContext | null>(handoff);
  const [seenHandoff, setSeenHandoff] = useState(handoff?.id ?? null);
  // A new hand-off replaces the chip; KITT opened afresh (from the inbox,
  // about no email in particular) drops one left unsent.
  if ((handoff?.id ?? null) !== seenHandoff) {
    setSeenHandoff(handoff?.id ?? null);
    setAttached(handoff);
  }
  // Once per hand-off: KITT coming back into view must not pop the keyboard.
  const focusedHandoff = useRef<string | null>(null);
  useEffect(() => {
    if (!handoff || focusedHandoff.current === handoff.id) return;
    focusedHandoff.current = handoff.id;
    inputRef.current?.focus();
  }, [handoff]);

  const nearBottom = useRef(true);
  const [latestPrompt, setLatestPrompt] = useState<{ session: string | null; visible: boolean }>({ session: null, visible: false });
  const showLatest = latestPrompt.session === sessionId && latestPrompt.visible;
  function setShowLatest(visible: boolean) { setLatestPrompt({ session: sessionId, visible }); }

  useEffect(() => {
    if (scrollRef.current && nearBottom.current) {
      requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
      });
    }
  }, [messages]);

  // A phone opens KITT from its bottom bar many times a day; the keyboard
  // waits for a tap there (or an email handed over), rather than covering
  // half the screen on every visit.
  useEffect(() => {
    nearBottom.current = true;
    if (!phone) inputRef.current?.focus();
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [sessionId, phone]);

  useEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, 180)}px`;
  }, [input]);

  async function sendCurrentMessage() {
    nearBottom.current = true;
    setShowLatest(false);
    const context = attached;
    if (!context) {
      void sendMessage(input);
      return;
    }
    setAttached(null);
    // A message that did not go keeps its email attached for the retry.
    if (!(await sendMessage(input, context.text))) setAttached((current) => current ?? context);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      void sendCurrentMessage();
    }
  }

  // Suggested chips prefill the composer rather than auto-send. Their wording
  // remains safe and useful regardless of the thread's last message.
  function handleChipClick(chipId: string) {
    const prompt = getChipPrompt(chipId);
    if (!prompt) return;
    setInput(prompt);
    inputRef.current?.focus();
  }

  const hasMessages = messages.length > 0;
  const lastIndex = messages.length - 1;
  const voiceState = !voice.available || voice.error ? "offline" : !voice.enabled || voice.paused ? "muted" : "live";

  return (
    <div className="chat kitt-workspace">
      <header className="hub-workspace-heading"><div><h1>KITT</h1><p>Talk through your work and decide what comes next.</p></div>{phone ? <KittVoiceControls /> : <KittOrb size="xs" showLabel={false} showGlow={false} />}</header>
      <div className="kitt-workspace-card">
      <KittSessionControls {...chat} />
      <div className="chat-scroll scroll" ref={scrollRef} onScroll={(event) => {
        const pane = event.currentTarget;
        nearBottom.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80;
        setShowLatest(!nearBottom.current);
      }}>
        <div className="chat-col">


          {loadingHistory && !hasMessages && (
            <div className="chat-loading">
              <Loader2 className="animate-spin" aria-hidden="true" />
              Loading conversation…
            </div>
          )}

          {historyError && <div className="chat-error" role="alert"><AlertCircle size={16} /><span>{historyError}</span><button type="button" onClick={() => void reloadHistory()} disabled={streaming || voice.paused || chat.switchingSession}>Try again</button></div>}
          {!loadingHistory && !hasMessages && !historyError && (
            <div className="kitt-empty"><h2>What would you like to work through?</h2><p>This session starts fresh. Your previous sessions are saved in the menu above.</p></div>
          )}

          {messages.map((message, i) => (
              <ChatBubble
                key={message.id}
                message={message}
                thinking={streaming && i === lastIndex && message.role === "assistant" && message.content === ""}
              />
            ))}
        </div>
      </div>

      {showLatest && <button type="button" className="kitt-jump" onClick={() => { nearBottom.current = true; setShowLatest(false); scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight }); }}><ArrowDown size={14} />Latest message</button>}
      <div className="chat-composer">
        <div className="chat-composer-inner">
          {error && (
            <div className="chat-error" role="alert">
              <AlertCircle aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {attached && (
            <div className="kitt-context" role="group" aria-label="Shared with KITT when you send">
              <div className="kitt-context-chip">
                <Mail aria-hidden="true" />
                <span><small>Sends with your message</small>{attached.label}</span>
                <button type="button" onClick={() => setAttached(null)} aria-label={`Don't share ${attached.label} with KITT`}>
                  <X aria-hidden="true" />
                </button>
              </div>
              <div className="chat-chips">
                {CONTEXT_PROMPTS.map((prompt) => (
                  <button key={prompt} type="button" className="chat-chip" onClick={() => { setInput(prompt); inputRef.current?.focus(); }}>
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          <details className="kitt-suggestions" open={!hasMessages && !attached}><summary>Suggested prompts</summary><div className="chat-chips">
            {CHAT_SUGGESTED_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                className={cn("chat-chip", chip.tone === "ember" && "is-ember")}
                onClick={() => handleChipClick(chip.id)}
              >
                {chip.label}
              </button>
            ))}
          </div></details>

          <div className="chat-input-row">
            <textarea
              ref={inputRef}
              rows={2}
              aria-label="Message KITT"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={attached ? "Ask KITT about this…" : "Message KITT…"}
              disabled={streaming || voice.paused || chat.switchingSession}
            />
            <button
              type="button"
              className={cn("chat-voice", `is-${voiceState}`)}
              onClick={() => voice.setEnabled(!voice.enabled)}
              aria-pressed={voice.enabled}
              title={voice.enabled ? "Mute KITT" : "Unmute KITT"}
            >
              <span className="dot" aria-hidden="true" />
              {voiceStatus(voice)}
            </button>
            <button
              type="button"
              className="chat-send"
              onClick={() => void sendCurrentMessage()}
              disabled={!input.trim() || streaming || loadingHistory || voice.paused || chat.switchingSession || !!historyError || !sessionId}
              aria-label="Send message"
            >
              {streaming ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <ArrowRight aria-hidden="true" />
              )}
            </button>
          </div>
          <p className="kitt-input-help">Enter to send · Shift + Enter for a new line</p>
        </div>
      </div>
      </div>
    </div>
  );
}
