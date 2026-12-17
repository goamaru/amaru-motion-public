import { afterAll,beforeAll,describe,expect,it } from "vitest";
import {readFileSync} from "node:fs";
import {pool} from "../db";
import {ensureKittSessions,KITT_SESSION_SQL} from "../kitt-session-schema";
import {createChatSession,listChatSessions,requireChatSession} from "../kitt-sessions";
import {appendChatTurn,findCompletedChatTurnResponse,listConversationMessages,listChatMessages,clearChatMessages} from "../chat-memory";
import {runAsUser} from "../acting-user";
const A="00000000-0000-4000-8000-000000000001",B="00000000-0000-4000-8000-000000000002";
describe.skipIf(!process.env.KITT_TEST_DATABASE_URL)("KITT sessions on disposable PostgreSQL",()=>{
  beforeAll(async()=>{
    const target=new URL(process.env.KITT_TEST_DATABASE_URL!);
    if(process.env.DATABASE_URL!==target.toString() || target.username!=="crm_test" || !target.searchParams.get("host")?.includes("motion-kitt-pg-")) throw new Error("Refusing non-disposable DB");
    await pool.query("CREATE TABLE users(id UUID PRIMARY KEY); CREATE TABLE chat_messages(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),role TEXT,content TEXT,metadata JSONB,created_at TIMESTAMPTZ DEFAULT now()); CREATE ROLE anon; CREATE ROLE authenticated; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated;");
    await pool.query("INSERT INTO users VALUES($1)",[A]);
    await pool.query("INSERT INTO chat_messages(role,content,created_at) VALUES('user','Legacy question',now()-interval '1 second'),('assistant','Legacy answer',now())");
    await Promise.all([ensureKittSessions(),ensureKittSessions()]);
    await pool.query("INSERT INTO users VALUES($1)",[B]);
  });
  afterAll(()=>pool.end());
  it("runs the canonical migration and preserves existing single-owner history",async()=>{
    expect(KITT_SESSION_SQL).toBe(readFileSync("supabase/migrations/20261007225100_kitt_sessions.sql","utf8"));
    const {sessions}=await listChatSessions(A);expect(sessions).toHaveLength(1);expect(sessions[0].title).toBe("Earlier conversation");
    const scope=await requireChatSession(A,sessions[0].id);expect((await listConversationMessages(scope)).map(m=>m.content)).toEqual(["Legacy question","Legacy answer"]);
  });
  it("starts fresh and scopes replay, history and writes by both session and owner",async()=>{
    const one=await createChatSession(A),two=await createChatSession(A),other=await createChatSession(B);
    const first={userId:A,sessionId:one.id},second={userId:A,sessionId:two.id};
    await appendChatTurn("Remember apricot","Remembered","same-id",first);
    expect(await listConversationMessages(second)).toEqual([]);expect(await findCompletedChatTurnResponse("same-id",second)).toBeNull();
    await appendChatTurn("Fresh question","Fresh answer","same-id",second);
    expect((await listConversationMessages(first)).map(m=>m.content)).toEqual(["Remember apricot","Remembered"]);
    const foreign={userId:B,sessionId:one.id};expect(await listConversationMessages(foreign)).toEqual([]);expect(await findCompletedChatTurnResponse("same-id",foreign)).toBeNull();
    await expect(requireChatSession(B,one.id)).rejects.toThrow("Session not found");
    await expect(appendChatTurn("Intruder","No","x",foreign)).rejects.toThrow("Session not found");
    expect((await listChatSessions(B)).sessions.map(s=>s.id)).toEqual([other.id]);
  });
  it("deduplicates concurrently persisted turns and updates the title",async()=>{
    const session=await createChatSession(A);const scope={userId:A,sessionId:session.id};
    expect((await Promise.all([appendChatTurn("My plan","Yes","turn",scope),appendChatTurn("My plan","Yes","turn",scope)])).sort()).toEqual([false,true]);
    expect(await listConversationMessages(scope)).toHaveLength(2);
    expect((await listChatSessions(A)).sessions.find(s=>s.id===session.id)?.title).toBe("My plan");
  });
  it("does not expose new session tables through browser database roles",async()=>{
    const rows=await pool.query("SELECT has_table_privilege('anon','kitt_sessions','SELECT') AS anon,has_table_privilege('authenticated','kitt_sessions','SELECT') AS authenticated,relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='kitt_sessions'::regclass");
    expect(rows.rows[0]).toEqual({anon:false,authenticated:false,relrowsecurity:true,relforcerowsecurity:true});
  });
  it("agent memory cannot read or clear another owner's conversations",async()=>{
    const b=await createChatSession(B);await appendChatTurn("Private B","B reply","private",{userId:B,sessionId:b.id});
    expect((await runAsUser(A,()=>listChatMessages())).some(m=>m.content==="Private B")).toBe(false);
    await runAsUser(A,()=>clearChatMessages());expect(await listConversationMessages({userId:B,sessionId:b.id})).toHaveLength(2);
  });
  it("retains ambiguous unowned legacy rows without assigning them to a user",async()=>{
    await pool.query("INSERT INTO chat_messages(role,content) VALUES('user','Unowned')");await pool.query(KITT_SESSION_SQL);
    expect((await pool.query("SELECT session_id FROM chat_messages WHERE content='Unowned'")).rows[0].session_id).toBeNull();
    expect((await runAsUser(B,()=>listChatMessages())).some(m=>m.content==="Unowned")).toBe(false);
  });
});
