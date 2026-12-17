import { pool, query, queryOne } from "./db";
import type { ChatMessage } from "./types";
import { requireActingUserId } from "./acting-user";
import { ensureKittSessions } from "./kitt-session-schema";
import { listChatSessions, type ChatScope } from "./kitt-sessions";
interface ChatTurnMetadata extends Record<string, unknown> {
  source: "chat";
  status: "complete";
  turn_id: string;
}

function isCompleteTurnMetadata(
  metadata: Record<string, unknown> | null | undefined
): metadata is ChatTurnMetadata {
  return (
    metadata?.source === "chat" &&
    metadata.status === "complete" &&
    typeof metadata.turn_id === "string" &&
    metadata.turn_id.length > 0
  );
}


// Agent memory remains separate from conversational context and is owner-scoped.
export async function appendChatMessage(role: "user" | "assistant", content: string): Promise<void> {
  const userId = await requireActingUserId();
  const { sessions } = await listChatSessions(userId);
  await query("INSERT INTO chat_messages(role,content,metadata,session_id) VALUES($1,$2,$3::jsonb,$4)", [role, content, JSON.stringify({ source: "agent_memory" }), sessions[0].id]);
}
export async function listChatMessages(limit=50): Promise<ChatMessage[]> {
  const userId = await requireActingUserId(); await ensureKittSessions();
  const rows = await query<ChatMessage>(`SELECT m.id,m.role,m.content,m.metadata,m.created_at FROM chat_messages m JOIN kitt_sessions s ON s.id=m.session_id WHERE s.user_id=$1 ORDER BY m.created_at DESC,m.id DESC LIMIT $2`, [userId, Math.min(Math.max(limit,1),100)]);
  return rows.reverse();
}
export async function clearChatMessages(): Promise<void> {
  const userId = await requireActingUserId(); await ensureKittSessions();
  await query("DELETE FROM chat_messages m USING kitt_sessions s WHERE m.session_id=s.id AND s.user_id=$1", [userId]);
}
/** Atomically append a complete turn to the request's captured session. */
export async function appendChatTurn(userContent: string, assistantContent: string, turnId: string, scope: ChatScope): Promise<boolean> {
  const client = await pool.connect();
  const metadata: ChatTurnMetadata = { source: "chat", status: "complete", turn_id: turnId };
  try {
    await client.query("BEGIN");
    const session = await client.query("SELECT id FROM kitt_sessions WHERE id=$1 AND user_id=$2 FOR UPDATE", [scope.sessionId, scope.userId]);
    if (!session.rowCount) throw new Error("Session not found.");
    const existing = await client.query("SELECT 1 FROM chat_messages WHERE session_id=$1 AND role='assistant' AND metadata->>'turn_id'=$2 AND metadata->>'source'='chat' LIMIT 1", [scope.sessionId, turnId]);
    if (existing.rowCount) { await client.query("ROLLBACK"); return false; }
    await client.query("INSERT INTO chat_messages(role,content,metadata,session_id) VALUES ('user',$1,$2::jsonb,$4),('assistant',$3,$2::jsonb,$4)", [userContent,JSON.stringify(metadata),assistantContent,scope.sessionId]);
    await client.query("UPDATE kitt_sessions SET updated_at=now(),title=CASE WHEN title='New session' THEN $3 ELSE title END WHERE id=$1 AND user_id=$2", [scope.sessionId,scope.userId,userContent.replace(/\s+/g,' ').slice(0,80)]);
    await client.query("COMMIT"); return true;
  } catch(error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
export async function findCompletedChatTurnResponse(turnId: string, scope: ChatScope): Promise<string|null> {
  const row = await queryOne<{ content: string }>(`SELECT m.content FROM chat_messages m JOIN kitt_sessions s ON s.id=m.session_id WHERE s.id=$1 AND s.user_id=$2 AND m.role='assistant' AND m.metadata->>'source'='chat' AND m.metadata->>'status'='complete' AND m.metadata->>'turn_id'=$3 LIMIT 1`,[scope.sessionId,scope.userId,turnId]);
  return row?.content ?? null;
}
/**
 * Keep only complete conversational turns. New rows are paired explicitly by
 * metadata. Legacy rows are accepted only when a user message is immediately
 * completed by an assistant message; consecutive orphaned user messages are
 * discarded rather than replayed into the model.
 */
export function selectCompletedConversationTurns(
  messages: ChatMessage[]
): ChatMessage[] {
  const explicitTurns = new Map<
    string,
    { user?: ChatMessage; assistant?: ChatMessage; createdAt: number }
  >();
  const completedChunks: Array<{ messages: ChatMessage[]; createdAt: number }> = [];
  let pendingLegacyUser: ChatMessage | null = null;

  for (const message of messages) {
    if (isCompleteTurnMetadata(message.metadata)) {
      pendingLegacyUser = null;
      const turnId = message.metadata.turn_id;
      const createdAt = new Date(message.created_at).getTime();
      const turn = explicitTurns.get(turnId) ?? { createdAt };
      turn.createdAt = Math.min(turn.createdAt, createdAt);
      turn[message.role] = message;
      explicitTurns.set(turnId, turn);
      continue;
    }

    if (message.metadata?.source) {
      pendingLegacyUser = null;
      continue;
    }

    if (message.role === "user") {
      pendingLegacyUser = message;
      continue;
    }

    if (pendingLegacyUser) {
      completedChunks.push({
        messages: [pendingLegacyUser, message],
        createdAt: new Date(pendingLegacyUser.created_at).getTime(),
      });
      pendingLegacyUser = null;
    }
  }

  for (const turn of explicitTurns.values()) {
    if (!turn.user || !turn.assistant) continue;
    completedChunks.push({
      messages: [turn.user, turn.assistant],
      createdAt: turn.createdAt,
    });
  }

  return completedChunks
    .sort((a, b) => a.createdAt - b.createdAt)
    .flatMap((chunk) => chunk.messages);
}


export async function listConversationMessages(scope: ChatScope, limit=50): Promise<ChatMessage[]> {
  const safeLimit = Math.min(Math.max(limit,1),100);
  const rows = await query<ChatMessage>(`SELECT m.id,m.role,m.content,m.metadata,m.created_at FROM chat_messages m JOIN kitt_sessions s ON s.id=m.session_id WHERE s.id=$1 AND s.user_id=$2 AND m.role IN ('user','assistant') AND (m.metadata IS NULL OR m.metadata->>'source'='chat') ORDER BY m.created_at DESC,m.id DESC LIMIT $3`, [scope.sessionId,scope.userId,Math.min(Math.max(safeLimit*4,50),400)]);
  const complete = selectCompletedConversationTurns(rows.reverse());
  const pairLimit = safeLimit-(safeLimit%2);
  return pairLimit > 0 ? complete.slice(-pairLimit) : [];
}
