"use client";

import DOMPurify from "dompurify";
import { useRef, useEffect, useMemo } from "react";
import { Send, Loader2, AlertCircle } from "lucide-react";
import { useKittChat, type KittChatMessage } from "@/lib/use-kitt-chat";
import {
  markdownToHtml,
  CHAT_MARKDOWN_ALLOWED_TAGS,
  CHAT_MARKDOWN_ALLOWED_ATTR,
} from "@/lib/chat-markdown";

import { KittSessionControls } from "./workbench/kitt-session-controls";
import { useKittVoice } from "./workbench/kitt-voice-provider";

type Message = KittChatMessage;

function SidebarMessage({ message }: { message: Message }) {
  const isUser = message.role === "user";
  const sanitizedHtml = useMemo(
    () =>
      DOMPurify.sanitize(markdownToHtml(message.content), {
        ALLOWED_TAGS: [...CHAT_MARKDOWN_ALLOWED_TAGS],
        ALLOWED_ATTR: [...CHAT_MARKDOWN_ALLOWED_ATTR],
      }),
    [message.content]
  );

  return (
    <div className={`flex flex-col gap-1 ${isUser ? "items-end" : "items-start"}`}>
      <span className="text-[9px] tracking-wider text-[rgba(255,255,255,0.20)]">
        {isUser ? "YOU" : "KITT"}
      </span>
      <div
        className={`max-w-[90%] rounded-xl px-3 py-2 text-[12px] leading-relaxed ${
          isUser
            ? "bg-[rgba(220,38,38,0.08)] text-[rgba(255,255,255,0.70)]"
            : "bg-[rgba(255,255,255,0.03)] text-[rgba(255,255,255,0.60)]"
        }`}
        dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
      />
    </div>
  );
}

export function ChatPanel({
  pendingMessage,
  onMessageConsumed,
  paused = false,
}: {
  pendingMessage?: string | null;
  onMessageConsumed?: () => void;
  paused?: boolean;
}) {
  const voice = useKittVoice();
  const chat = useKittChat({ pendingMessage, onMessageConsumed, paused, onReply: (text) => { void voice.speak(text); } });
  const { messages,input,setInput,streaming,error,loadingHistory,sendMessage } = chat;
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
      });
    }
  }, [messages]);

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      sendMessage(input);
    }
  }

  const hasMessages = messages.length > 0;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Chat header */}
      <div className="flex items-center justify-between px-4 pt-3 pb-2">
        <span className="text-[10px] tracking-[0.2em] text-[rgba(255,255,255,0.25)]">
          {paused ? "KITT PAUSED" : streaming ? "KITT IS THINKING..." : "TALK TO KITT"}
        </span>
      </div>
      <KittSessionControls {...chat}/>
      {chat.historyError && <div role="alert" className="px-3 text-sm">{chat.historyError}<button type="button" onClick={()=>void chat.reloadHistory()}>Try again</button></div>}

      {/* Messages */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 workbench-scroll"
      >
        {loadingHistory ? (
          <div className="flex items-center justify-center py-6">
            <Loader2 className="h-3 w-3 animate-spin text-[rgba(255,255,255,0.20)]" />
          </div>
        ) : hasMessages ? (
          <div className="flex flex-col gap-2 py-1">
            {messages.map((message) => (
              <SidebarMessage key={message.id} message={message} />
            ))}
            {streaming && messages[messages.length - 1]?.content === "" && (
              <div className="flex items-center gap-1 py-1 pl-1">
                <div className="h-1 w-1 animate-bounce rounded-full bg-[rgba(220,38,38,0.5)] [animation-delay:0ms]" />
                <div className="h-1 w-1 animate-bounce rounded-full bg-[rgba(220,38,38,0.5)] [animation-delay:150ms]" />
                <div className="h-1 w-1 animate-bounce rounded-full bg-[rgba(220,38,38,0.5)] [animation-delay:300ms]" />
              </div>
            )}
          </div>
        ) : (
          <p className="py-4 text-center text-[11px] text-[rgba(255,255,255,0.18)]">
            {paused
              ? "KITT is paused. Resume to ask about your schedule, tasks, or clients."
              : "Ask KITT anything about your schedule, tasks, or clients."}
          </p>
        )}
      </div>

      {/* Error */}
      {error && (
        <div className="mx-4 mb-2 flex items-center gap-1.5 rounded-lg bg-[rgba(239,68,68,0.08)] px-2.5 py-1.5 text-[10px] text-red-400">
          <AlertCircle className="h-3 w-3 shrink-0" />
          <span className="truncate">{error}</span>
        </div>
      )}

      {/* Input */}
      <div className="flex items-center gap-1.5 border-t border-[rgba(255,255,255,0.04)] px-3 py-2.5">
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={paused ? "KITT is paused" : "Reply to KITT..."}
          disabled={streaming || paused}
          className="flex-1 rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.03)] px-2.5 py-1.5 text-[12px] text-[rgba(255,255,255,0.70)] placeholder:text-[rgba(255,255,255,0.20)] focus:border-[rgba(220,38,38,0.25)] focus:outline-none disabled:opacity-40"
        />
        <button
          onClick={() => sendMessage(input)}
          disabled={!input.trim() || streaming || paused || loadingHistory || chat.switchingSession || !!chat.historyError}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[rgba(220,38,38,0.1)] text-[#DC2626] transition-all hover:bg-[rgba(220,38,38,0.2)] disabled:opacity-30"
        >
          {streaming ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Send className="h-3 w-3" />
          )}
        </button>
      </div>
    </div>
  );
}
