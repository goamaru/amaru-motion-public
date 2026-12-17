import { query, queryOne, pool } from "./db";
import { ensureKittSessions } from "./kitt-session-schema";
export interface KittSession { id: string; title: string; created_at: string; updated_at: string; }
export interface ChatScope { userId: string; sessionId: string; }
export class ChatSessionError extends Error { constructor(message: string, public status = 404) { super(message); } }
export async function requireChatSession(userId: string, sessionId: unknown): Promise<ChatScope> {
  if (typeof sessionId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
    throw new ChatSessionError("Choose a KITT session before sending. Refresh if this page was already open.", 400);
  }
  await ensureKittSessions();
  const row = await queryOne("SELECT id FROM kitt_sessions WHERE id=$1 AND user_id=$2", [sessionId, userId]);
  if (!row) throw new ChatSessionError("Session not found.");
  return { userId, sessionId };
}
export async function createChatSession(userId: string): Promise<KittSession> {
  await ensureKittSessions();
  const row = await queryOne<KittSession>("INSERT INTO kitt_sessions(user_id) VALUES($1) RETURNING id,title,created_at,updated_at", [userId]);
  return row!;
}
export async function listChatSessions(userId: string, offset = 0, selectedId?: string | null) {
  await ensureKittSessions();
  // Serialize first-session creation across tabs without creating empty duplicates.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 731))", [userId]);
    await client.query("INSERT INTO kitt_sessions(user_id) SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM kitt_sessions WHERE user_id=$1)", [userId]);
    await client.query("COMMIT");
  } catch(error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
  const rows = await query<KittSession>("SELECT id,title,created_at,updated_at FROM kitt_sessions WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET $2", [userId, offset]);
  const sessions=rows.slice(0,50);
  if (selectedId && /^[0-9a-f-]{36}$/i.test(selectedId) && !sessions.some(s=>s.id===selectedId)) {
    const selected=await queryOne<KittSession>("SELECT id,title,created_at,updated_at FROM kitt_sessions WHERE id=$1 AND user_id=$2",[selectedId,userId]);
    if(selected) sessions.push(selected);
  }
  return { sessions, hasMore: rows.length > 50, nextOffset: offset+Math.min(rows.length,50), userId };
}
