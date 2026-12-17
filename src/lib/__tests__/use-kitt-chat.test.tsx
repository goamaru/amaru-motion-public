/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKittChat } from "../use-kitt-chat";
const first={id:"s1",title:"Earlier",created_at:"2026-10-07T00:00:00Z",updated_at:"2026-10-07T00:00:00Z"};
const second={...first,id:"s2",title:"New session"};
const history=[{id:"old",role:"assistant",content:"Earlier conversation"}];
function list() {return Response.json({sessions:[first,second],hasMore:false,nextOffset:2});}
function fetcher() {return vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(Response.json(history));}
const TEXT="Follow up with Dana tomorrow";
function chatPosts(network:ReturnType<typeof vi.fn>) {return network.mock.calls.filter(([url])=>url==="/api/chat");}
const settle=()=>act(async()=>{await new Promise(r=>setTimeout(r,20));});
type Handed={pending?:string|null;paused?:boolean};
function handOver(onMessageConsumed:()=>void,initialProps:Handed={}) {return renderHook(({pending,paused}:Handed)=>useKittChat({pendingMessage:pending,onMessageConsumed,paused}),{initialProps});}
beforeEach(()=>localStorage.clear());
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe("KITT sessions",()=>{
  it("sends only the selected session and speaks a newly completed reply once",async()=>{
    const onReply=vi.fn(); const network=fetcher().mockResolvedValueOnce(new Response("New reply"));vi.stubGlobal("fetch",network);
    const {result}=renderHook(()=>useKittChat({onReply}));await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    expect(onReply).not.toHaveBeenCalled(); await act(()=>result.current.sendMessage("Hello"));
    expect(JSON.parse(network.mock.calls[2][1].body)).toMatchObject({sessionId:"s1",message:"Hello"});
    expect(onReply).toHaveBeenCalledExactlyOnceWith("New reply");
  });
  it("keeps existing history and draft if New session fails",async()=>{
    vi.stubGlobal("fetch",fetcher().mockResolvedValueOnce(new Response("{}",{status:503})));
    const {result}=renderHook(()=>useKittChat());await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    act(()=>result.current.setInput("Unsent draft"));await act(()=>result.current.newSession());
    expect(result.current.messages).toEqual(history);expect(result.current.input).toBe("Unsent draft");expect(result.current.error).toContain("Could not start");
  });
  it("starts empty without deleting, restores old history and its unsent draft",async()=>{
    const network=fetcher().mockResolvedValueOnce(Response.json(second)).mockResolvedValueOnce(list()).mockResolvedValueOnce(Response.json(history));vi.stubGlobal("fetch",network);
    const {result}=renderHook(()=>useKittChat());await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    act(()=>result.current.setInput("Keep this"));await act(()=>result.current.newSession());
    expect(result.current.sessionId).toBe("s2");expect(result.current.messages).toEqual([]);expect(result.current.input).toBe("");
    await act(()=>result.current.selectSession("s1"));expect(result.current.messages).toEqual(history);expect(result.current.input).toBe("Keep this");
    expect(network.mock.calls.some(call=>call[1]?.method==="DELETE")).toBe(false);
  });
  it("blocks switching and snapshot reload while a reply is streaming",async()=>{
    let resolve!: (v:Response)=>void;const network=fetcher().mockImplementationOnce(()=>new Promise<Response>(r=>resolve=r)).mockResolvedValueOnce(list()).mockResolvedValueOnce(Response.json(history));vi.stubGlobal("fetch",network);
    const {result}=renderHook(()=>useKittChat());await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    let pending!:Promise<boolean>;act(()=>{pending=result.current.sendMessage("Plan");});
    await act(()=>result.current.newSession());await act(()=>result.current.selectSession("s2"));
    expect(network).toHaveBeenCalledTimes(3);expect(result.current.sessionId).toBe("s1");
    await act(async()=>{resolve(new Response("Plan reply"));await pending;});expect(result.current.messages.at(-1)?.content).toBe("Plan reply");
  });
  it("retries a failed history load and never sends blind context",async()=>{
    const network=vi.fn().mockResolvedValueOnce(new Response("{}",{status:503})).mockResolvedValueOnce(list()).mockResolvedValueOnce(Response.json(history));vi.stubGlobal("fetch",network);
    const {result}=renderHook(()=>useKittChat());await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    expect(result.current.historyError).toContain("Could not load");await act(()=>result.current.sendMessage("Hello"));expect(network).toHaveBeenCalledTimes(1);
    await act(()=>result.current.reloadHistory());expect(result.current.messages).toEqual(history);expect(result.current.historyError).toBeNull();
  });
  it("restores multiline input after an empty response",async()=>{
    vi.stubGlobal("fetch",fetcher().mockResolvedValueOnce(new Response("")));
    const {result}=renderHook(()=>useKittChat());await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    await act(()=>result.current.sendMessage("Line one\nLine two"));expect(result.current.input).toBe("Line one\nLine two");expect(result.current.messages).toEqual(history);
  });
  it("synchronizes session selection between the workspace and command rail",async()=>{
    const network=vi.fn(async(url:string,options?:RequestInit)=>url==="/api/chat/sessions" && options?.method==="POST" ? Response.json(second) : url.startsWith("/api/chat/sessions") ? list() : Response.json(url.includes("s2")?[]:history));vi.stubGlobal("fetch",network);
    const a=renderHook(()=>useKittChat());const b=renderHook(()=>useKittChat());await waitFor(()=>expect(a.result.current.loadingHistory || b.result.current.loadingHistory).toBe(false));
    await act(()=>a.result.current.newSession());await waitFor(()=>expect(b.result.current.sessionId).toBe("s2"));expect(b.result.current.messages).toEqual([]);
  });
});
describe("KITT hand-over from another screen",()=>{
  it("sends a pending message once the conversation is ready",async()=>{
    let finish!:(v:Response)=>void;const onMessageConsumed=vi.fn();
    const network=fetcher().mockImplementationOnce(()=>new Promise<Response>(r=>finish=r));vi.stubGlobal("fetch",network);
    // The owner never clears the prop, and the reply is held open so `streaming` really flips on and off:
    // the effect re-runs both times and must not send again.
    const {result}=handOver(onMessageConsumed,{pending:TEXT});
    await waitFor(()=>expect(result.current.streaming).toBe(true));
    await act(async()=>{finish(new Response("Noted"));});
    await waitFor(()=>expect(result.current.messages.at(-1)?.content).toBe("Noted"));await waitFor(()=>expect(result.current.streaming).toBe(false));await settle();
    expect(chatPosts(network)).toHaveLength(1);expect(JSON.parse(chatPosts(network)[0][1].body)).toMatchObject({message:TEXT,sessionId:"s1"});
    expect(onMessageConsumed).toHaveBeenCalledTimes(1);
  });
  it("keeps a pending message in the box when the conversation can't load",async()=>{
    const onMessageConsumed=vi.fn();const network=vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(new Response("{}",{status:500}));vi.stubGlobal("fetch",network);
    const {result}=handOver(onMessageConsumed,{pending:TEXT});
    await waitFor(()=>expect(result.current.input).toBe(TEXT));await settle();
    expect(result.current.historyError).toContain("Could not load");expect(chatPosts(network)).toHaveLength(0);expect(onMessageConsumed).toHaveBeenCalledTimes(1);
  });
  it("waits for a session switch to finish instead of dropping the message",async()=>{
    let finish!:(v:Response)=>void;const onMessageConsumed=vi.fn();
    const network=fetcher().mockImplementationOnce(()=>new Promise<Response>(r=>finish=r)).mockResolvedValueOnce(new Response("Noted"));vi.stubGlobal("fetch",network);
    const {result,rerender}=handOver(onMessageConsumed);await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    let switching!:Promise<void>;act(()=>{switching=result.current.newSession();});
    rerender({pending:TEXT});await settle();
    expect(chatPosts(network)).toHaveLength(0);expect(onMessageConsumed).not.toHaveBeenCalled();
    await act(async()=>{finish(Response.json(second));await switching;});
    await waitFor(()=>expect(onMessageConsumed).toHaveBeenCalledTimes(1));
    expect(chatPosts(network)).toHaveLength(1);expect(JSON.parse(chatPosts(network)[0][1].body)).toMatchObject({message:TEXT,sessionId:"s2"});
  });
  it("waits for a reply in progress, then sends",async()=>{
    let finish!:(v:Response)=>void;const onMessageConsumed=vi.fn();
    const network=fetcher().mockImplementationOnce(()=>new Promise<Response>(r=>finish=r)).mockResolvedValueOnce(new Response("Noted"));vi.stubGlobal("fetch",network);
    const {result,rerender}=handOver(onMessageConsumed);await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    let first!:Promise<boolean>;act(()=>{first=result.current.sendMessage("Plan");});
    rerender({pending:TEXT});await settle();
    expect(chatPosts(network)).toHaveLength(1);expect(onMessageConsumed).not.toHaveBeenCalled();
    await act(async()=>{finish(new Response("Plan reply"));await first;});
    await waitFor(()=>expect(onMessageConsumed).toHaveBeenCalledTimes(1));
    expect(chatPosts(network)).toHaveLength(2);expect(JSON.parse(chatPosts(network)[1][1].body)).toMatchObject({message:TEXT,sessionId:"s1"});
  });
  it("puts a pending message in the box while KITT is paused, and never sends it later",async()=>{
    const onMessageConsumed=vi.fn();const network=fetcher();vi.stubGlobal("fetch",network);
    const {result,rerender}=handOver(onMessageConsumed,{pending:TEXT,paused:true});await waitFor(()=>expect(result.current.loadingHistory).toBe(false));await settle();
    expect(result.current.input).toBe(TEXT);expect(chatPosts(network)).toHaveLength(0);expect(onMessageConsumed).toHaveBeenCalledTimes(1);
    rerender({pending:TEXT,paused:false});await settle();
    expect(chatPosts(network)).toHaveLength(0);expect(result.current.input).toBe(TEXT);expect(onMessageConsumed).toHaveBeenCalledTimes(1);
  });
  it("puts a pending message in the box once when KITT is paused and the conversation can't load",async()=>{
    const onMessageConsumed=vi.fn();const network=vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(new Response("{}",{status:500}));vi.stubGlobal("fetch",network);
    const {result}=handOver(onMessageConsumed,{pending:TEXT,paused:true});
    await waitFor(()=>expect(result.current.historyError).toContain("Could not load"));await settle();
    expect(result.current.input).toBe(TEXT);expect(chatPosts(network)).toHaveLength(0);expect(onMessageConsumed).toHaveBeenCalledTimes(1);
  });
  it("never sends while paused, even when asked directly",async()=>{
    const network=fetcher();vi.stubGlobal("fetch",network);
    const {result}=renderHook(()=>useKittChat({paused:true}));await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    await act(()=>result.current.sendMessage("Hello"));expect(chatPosts(network)).toHaveLength(0);
  });
  it("sends the same text again once its owner has cleared it",async()=>{
    const onMessageConsumed=vi.fn();const network=fetcher().mockResolvedValueOnce(new Response("One")).mockResolvedValueOnce(new Response("Two"));vi.stubGlobal("fetch",network);
    const {result,rerender}=handOver(onMessageConsumed,{pending:"Yes, do it."});
    await waitFor(()=>expect(result.current.messages.at(-1)?.content).toBe("One"));await waitFor(()=>expect(result.current.streaming).toBe(false));
    rerender({pending:null});rerender({pending:"Yes, do it."});
    await waitFor(()=>expect(result.current.messages.at(-1)?.content).toBe("Two"));await settle();
    expect(chatPosts(network)).toHaveLength(2);expect(onMessageConsumed).toHaveBeenCalledTimes(2);
  });
  it("adds a message that can't be sent to what was already typed",async()=>{
    vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(new Response("{}",{status:500})));
    const {result,rerender}=handOver(vi.fn());await waitFor(()=>expect(result.current.historyError).not.toBeNull());
    act(()=>result.current.setInput("Remind me about"));
    rerender({pending:TEXT});await waitFor(()=>expect(result.current.input).toBe(`Remind me about\n${TEXT}`));
  });
  it("keeps what was already typed when a handed-over message is sent",async()=>{
    const onMessageConsumed=vi.fn();const network=fetcher().mockResolvedValueOnce(new Response("Noted"));vi.stubGlobal("fetch",network);
    const {result,rerender}=handOver(onMessageConsumed);await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    act(()=>result.current.setInput("Remind me about"));
    rerender({pending:TEXT});await waitFor(()=>expect(result.current.messages.at(-1)?.content).toBe("Noted"));await settle();
    expect(JSON.parse(chatPosts(network)[0][1].body)).toMatchObject({message:TEXT});
    expect(result.current.input).toBe("Remind me about");expect(onMessageConsumed).toHaveBeenCalledTimes(1);
  });
  it("keeps both texts when a handed-over message fails to send",async()=>{
    const network=fetcher().mockResolvedValueOnce(Response.json({error:"Chat request failed"},{status:500}));vi.stubGlobal("fetch",network);
    const {result,rerender}=handOver(vi.fn());await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    act(()=>result.current.setInput("Remind me about"));
    rerender({pending:TEXT});await waitFor(()=>expect(result.current.error).toBe("Chat request failed"));await settle();
    expect(chatPosts(network)).toHaveLength(1);expect(result.current.input).toBe(`Remind me about\n${TEXT}`);expect(result.current.messages).toEqual(history);
  });
  it("keeps both texts when a pause cuts off a handed-over message",async()=>{
    const network=fetcher().mockImplementationOnce((_url:string,init:RequestInit)=>new Promise<Response>((_,reject)=>init.signal?.addEventListener("abort",()=>reject(Object.assign(new Error("Aborted"),{name:"AbortError"})))));vi.stubGlobal("fetch",network);
    const {result,rerender}=handOver(vi.fn());await waitFor(()=>expect(result.current.loadingHistory).toBe(false));
    act(()=>result.current.setInput("Remind me about"));
    rerender({pending:TEXT});await waitFor(()=>expect(result.current.streaming).toBe(true));
    rerender({pending:TEXT,paused:true});await waitFor(()=>expect(result.current.streaming).toBe(false));await settle();
    expect(result.current.input).toBe(`Remind me about\n${TEXT}`);expect(result.current.messages).toEqual(history);
  });
  it("keeps the message in the box when Try again succeeds",async()=>{
    const network=vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(new Response("{}",{status:500})).mockResolvedValueOnce(list()).mockResolvedValueOnce(Response.json(history));vi.stubGlobal("fetch",network);
    const {result}=handOver(vi.fn(),{pending:TEXT});await waitFor(()=>expect(result.current.input).toBe(TEXT));
    await act(()=>result.current.reloadHistory());await settle();
    expect(result.current.historyError).toBeNull();expect(result.current.messages).toEqual(history);
    expect(result.current.input).toBe(TEXT);expect(chatPosts(network)).toHaveLength(0);
  });
});
