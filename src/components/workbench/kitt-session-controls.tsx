"use client";
import { Plus } from "lucide-react";
import type { UseKittChatResult } from "@/lib/use-kitt-chat";
type Props = Pick<UseKittChatResult,"sessions"|"sessionId"|"newSession"|"selectSession"|"streaming"|"loadingHistory"|"switchingSession"|"hasMoreSessions"|"loadMoreSessions">;
export function KittSessionControls(chat: Props) {
  const busy=chat.streaming || chat.loadingHistory || chat.switchingSession;
  return <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-3">
    <select aria-label="KITT session" value={chat.sessionId ?? ""} disabled={busy} onChange={e=>void chat.selectSession(e.target.value)} className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-2 text-sm">
      {!chat.sessionId && <option value="">Loading sessions…</option>}
      {chat.sessions.map(session=><option key={session.id} value={session.id}>{session.title} · {new Date(session.created_at).toLocaleDateString(undefined,{month:"short",day:"numeric"})}</option>)}
    </select>
    <button type="button" disabled={busy} onClick={()=>void chat.newSession()} title="Start fresh context. Previous sessions are saved." className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-40"><Plus size={14}/>New session</button>
    {chat.hasMoreSessions && <button type="button" disabled={busy} onClick={()=>void chat.loadMoreSessions()} className="text-xs underline">Load older sessions</button>}
  </div>;
}
