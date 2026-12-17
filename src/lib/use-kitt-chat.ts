"use client";

import { useState, useRef, useEffect, useCallback } from "react";

import type { KittSession } from "./kitt-sessions";
const SESSION_KEY = "motion.kitt.selected-session";
const SESSION_EVENT = "motion:kitt-session";
function savedSession(): string | null { try { return localStorage.getItem(SESSION_KEY); } catch { return null; } }
/** Puts `text` in a composer that may already hold a draft: both are kept, the draft first. */
function withDraft(draft: string, text: string) { return draft.trim() ? `${draft}\n${text}` : text; }

export interface KittChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

export interface UseKittChatOptions {
  /** Text handed over from outside the composer: a quick-action prompt (Command
   *  rail's QUICK_ACTIONS / qa-btn pattern) or Home's KITT box. It is sent as
   *  soon as the conversation can take it, waiting while a reply, a session
   *  switch or a history load is in the way. If KITT is paused or the
   *  conversation can't load it goes into the composer instead, after any draft
   *  already there; it is never sent later. Sending it leaves a draft alone. */
  pendingMessage?: string | null;
  /** Called once the pending message has been sent or put in the composer. */
  onMessageConsumed?: () => void;
  /** While true: sending is disabled and any in-flight stream is aborted. */
  paused?: boolean;
  /** Called only for a newly completed reply, never loaded history. */
  onReply?: (text: string) => void;
}

export interface UseKittChatResult {
  messages: KittChatMessage[];
  input: string;
  setInput: (value: string) => void;
  streaming: boolean;
  error: string | null;
  loadingHistory: boolean;
  historyError: string | null;
  reloadHistory: () => Promise<void>;
  /** `context` (an email handed over from another screen) goes ahead of the
   * typed text. Resolves false when nothing was sent or the send failed. */
  sendMessage: (text: string, context?: string) => Promise<boolean>;
  sessions: KittSession[];
  sessionId: string | null;
  switchingSession: boolean;
  hasMoreSessions: boolean;
  loadMoreSessions: () => Promise<void>;
  newSession: () => Promise<void>;
  selectSession: (id: string) => Promise<void>;
}

/** Session selection is shared by the full KITT workspace and command rail.
 * Requests capture their session before streaming; older history never replaces
 * an active reply. Drafts survive switching within this mounted workspace.
 */
export function useKittChat({
  pendingMessage,
  onMessageConsumed,
  paused = false,
  onReply,
}: UseKittChatOptions = {}): UseKittChatResult {
  const [messages, setMessages] = useState<KittChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<KittSession[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [switchingSession, setSwitchingSession] = useState(false);
  const [hasMoreSessions, setHasMoreSessions] = useState(false);
  const nextOffset = useRef(0);
  const activeSession = useRef<string | null>(null);
  const switchingRef = useRef(false);
  const inputRef = useRef(input);
  const drafts = useRef(new Map<string,string>());
  const sourceId = useRef(crypto.randomUUID());
  const deferredReload = useRef(false);
  useEffect(() => { inputRef.current = input; }, [input]);
  const historyRequest = useRef<AbortController | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const consumed = useRef<string | null>(null);
  const onReplyRef = useRef(onReply);
  useEffect(() => { onReplyRef.current = onReply; }, [onReply]);

  const rememberSession = useCallback((id: string, broadcast = true) => {
    // Drafts move only between sessions: the first selection (no session yet) keeps whatever is already in the box.
    if (activeSession.current && activeSession.current !== id) {
      drafts.current.set(activeSession.current, inputRef.current);
      const draft = drafts.current.get(id) ?? "";
      inputRef.current = draft; setInput(draft);
    }
    activeSession.current = id; setSessionId(id);
    try { localStorage.setItem(SESSION_KEY,id); } catch { /* selection still works without storage */ }
    if (broadcast) window.dispatchEvent(new CustomEvent(SESSION_EVENT,{detail:{source:sourceId.current}}));
  }, []);

  const loadHistory = useCallback(async (preferredId?: string, broadcast = false) => {
    if (sendingRef.current) { deferredReload.current = true; return; }
    historyRequest.current?.abort();
    const request = new AbortController(); historyRequest.current = request;
    setLoadingHistory(true); setHistoryError(null);
    try {
      const selected = preferredId ?? savedSession() ?? activeSession.current;
      const listRes = await fetch(`/api/chat/sessions${selected ? `?selectedId=${encodeURIComponent(selected)}` : ""}`,{signal:request.signal});
      if (!listRes.ok) throw new Error("Could not load your sessions. Please try again.");
      const data = await listRes.json() as {sessions: KittSession[]; hasMore: boolean; nextOffset: number};
      if (!Array.isArray(data.sessions) || !data.sessions.length) throw new Error("Could not load your sessions.");
      const id = data.sessions.some(s=>s.id===selected) ? selected! : data.sessions[0].id;
      const res = await fetch(`/api/chat/history?limit=50&sessionId=${encodeURIComponent(id)}`,{signal:request.signal});
      if (!res.ok) throw new Error("Could not load your conversation. Please try again.");
      const history: KittChatMessage[] = await res.json();
      if (!Array.isArray(history)) throw new Error("Could not load your conversation.");
      if (!request.signal.aborted && !sendingRef.current) {
        setSessions(data.sessions); setHasMoreSessions(data.hasMore); nextOffset.current=data.nextOffset;
        setMessages(history.map(({id,role,content})=>({id,role,content})));
        setError(null); rememberSession(id,broadcast);
      }
    } catch(err) { if (!request.signal.aborted) setHistoryError(err instanceof Error ? err.message : "Could not load your conversation."); }
    finally { if (!request.signal.aborted) setLoadingHistory(false); }
  }, [rememberSession]);
  const reloadHistory = useCallback(() => loadHistory(),[loadHistory]);

  useEffect(() => {
    void reloadHistory();
    function changed(event: Event) {
      if (event instanceof CustomEvent && event.detail?.source === sourceId.current) return;
      if (event instanceof StorageEvent && event.key !== SESSION_KEY) return;
      void reloadHistory();
    }
    window.addEventListener(SESSION_EVENT,changed); window.addEventListener("storage",changed);
    return () => { historyRequest.current?.abort(); abortRef.current?.abort(); window.removeEventListener(SESSION_EVENT,changed); window.removeEventListener("storage",changed); };
  }, [reloadHistory]);

  async function selectSession(id: string) {
    if (sendingRef.current || switchingRef.current || loadingHistory || id===activeSession.current) return;
    switchingRef.current=true; setSwitchingSession(true);
    try { await loadHistory(id,true); }
    finally { switchingRef.current=false; setSwitchingSession(false); }
  }
  async function newSession() {
    if (sendingRef.current || switchingRef.current || loadingHistory) return;
    switchingRef.current=true; setSwitchingSession(true); setError(null);
    try {
      const res=await fetch("/api/chat/sessions",{method:"POST"});
      if(!res.ok) throw new Error("Could not start a new session. Your conversation is still here.");
      const session = await res.json() as KittSession;
      historyRequest.current?.abort(); setLoadingHistory(false); setHistoryError(null);
      nextOffset.current += 1; setSessions(prev=>[session,...prev]); setMessages([]); rememberSession(session.id);
    } catch(err) { setError(err instanceof Error ? err.message : "Could not start a new session."); }
    finally { switchingRef.current=false; setSwitchingSession(false); }
  }
  async function loadMoreSessions() {
    if (switchingRef.current || sendingRef.current || loadingHistory) return;
    switchingRef.current=true; setSwitchingSession(true);
    try {
      const res=await fetch(`/api/chat/sessions?offset=${nextOffset.current}`);
      if(!res.ok) throw new Error("Could not load older sessions.");
      const data=await res.json() as {sessions:KittSession[];hasMore:boolean;nextOffset:number};
      setSessions(prev=>[...prev,...data.sessions.filter(s=>!prev.some(p=>p.id===s.id))]); setHasMoreSessions(data.hasMore); nextOffset.current=data.nextOffset;
    } catch(err) { setError(err instanceof Error ? err.message : "Could not load older sessions."); }
    finally { switchingRef.current=false; setSwitchingSession(false); }
  }

  /** The one test for "a message can go out now": `sendMessage` and the pending-message effect both use it. */
  function canSend() {
    return !sendingRef.current && !switchingRef.current && !paused && !loadingHistory && !historyError && !!activeSession.current;
  }

  // Text handed over from another screen or the quick actions. It goes out when the conversation can take it, waiting while a reply, a switch or a load is in the way.
  // If KITT is paused or history failed to load it goes into the composer instead, after any draft. It is never dropped, and sending never clears a draft.
  useEffect(() => {
    if (!pendingMessage) { consumed.current = null; return; }
    // Sending flips `streaming`, which re-runs this effect: a message its owner hasn't cleared yet must not be handled twice.
    if (consumed.current === pendingMessage) return;
    const intoComposer = paused || !!historyError;
    if (!intoComposer && !canSend()) return;
    consumed.current = pendingMessage;
    if (intoComposer) setInput((current) => withDraft(current, pendingMessage));
    else {
      const draft = inputRef.current; // sendMessage empties the composer, but this text isn't what was typed in it
      void sendMessage(pendingMessage);
      if (draft.trim()) setInput(draft);
    }
    onMessageConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingMessage, loadingHistory, paused, streaming, historyError, switchingSession]);

  useEffect(() => {
    if (!paused || !abortRef.current) return;
    abortRef.current.abort();
  }, [paused]);

  async function sendMessage(text: string, context?: string): Promise<boolean> {
    if (!text.trim() || !canSend()) return false;
    const requestSessionId = activeSession.current;
    sendingRef.current = true;
    // Only his own words go back in the box after a failure, or name a session.
    const typed = text.trim();

    const userMessage: KittChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: context ? `${context}\n\n${typed}` : typed,
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setError(null);
    setStreaming(true);

    const assistantId = crypto.randomUUID();
    setMessages((prev) => [...prev, { id: assistantId, role: "assistant", content: "" }]);

    try {
      abortRef.current = new AbortController();

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: userMessage.content, requestId: userMessage.id, sessionId: requestSessionId }),
        signal: abortRef.current.signal,
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error ?? "Chat request failed");
      }

      if (!res.body) throw new Error("No response body");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let accumulated = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accumulated += decoder.decode(value, { stream: true });
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: accumulated } : m))
        );
      }

      const remaining = decoder.decode();
      if (remaining) {
        accumulated += remaining;
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: accumulated } : m))
        );
      }

      if (!accumulated.trim()) throw new Error("KITT returned an empty reply. Please try again.");
      if (!abortRef.current?.signal.aborted) onReplyRef.current?.(accumulated);
      return true;
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        setMessages((prev) =>
          prev.filter((m) => m.id !== userMessage.id && m.id !== assistantId)
        );
        setInput((current) => withDraft(current, typed));
        return false;
      }
      const errMsg = err instanceof Error ? err.message : "Chat request failed";
      setError(errMsg);
      setMessages((prev) =>
        prev.filter((m) => m.id !== userMessage.id && m.id !== assistantId)
      );
      setInput((current) => withDraft(current, typed));
      return false;
    } finally {
      sendingRef.current = false;
      setStreaming(false);
      abortRef.current = null;
      if (deferredReload.current) { deferredReload.current=false; void reloadHistory(); }
      else { setSessions(prev=>prev.map(s=>s.id===requestSessionId && s.title==="New session" ? {...s,title:typed.replace(/\s+/g," ").slice(0,80)} : s)); }
    }
  }

  return { messages, input, setInput, streaming, error, loadingHistory, historyError, reloadHistory, sendMessage,
    sessions, sessionId, switchingSession, hasMoreSessions, loadMoreSessions, newSession, selectSession };
}
