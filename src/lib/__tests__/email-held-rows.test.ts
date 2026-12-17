import { describe, expect, it } from "vitest";
import {
  KNOWN_THREADS_MAX,
  fillKeptRows,
  heldRowsFor,
  knownThreadsParam,
  parseKnownThreads,
  rememberServerRows,
} from "../email-held-rows";

type Row = { id: string; threadId: string; subject: string; threadHistoryId?: string; kept?: true };
const row = (thread: string, version?: string, subject = `Mail ${thread}`): Row => ({
  id: `m-${thread}`, threadId: thread, subject, ...(version ? { threadHistoryId: version } : {}),
});
const blank = (thread: string, version: string): Row => ({
  id: thread, threadId: thread, subject: "", threadHistoryId: version, kept: true,
});

describe("the conversations a screen holds, as it names them", () => {
  it("names each held conversation once, with the version its copy is at", () => {
    expect(knownThreadsParam([row("t1", "11"), row("t2"), row("t3", "31"), row("t1", "11")])).toBe("t1:11,t3:31");
  });

  it("names no more than the server reads", () => {
    const rows = Array.from({ length: KNOWN_THREADS_MAX + 5 }, (_, index) => row(`t${index}`, String(index)));
    expect(knownThreadsParam(rows).split(",")).toHaveLength(KNOWN_THREADS_MAX);
  });

  it("is read back only where it names a Gmail thread and historyId", () => {
    expect(parseKnownThreads("t1:11,bad,t2:,:22,t3:abc,t4:41,t5:5:5")).toEqual(new Map([["t1", "11"], ["t4", "41"]]));
    expect(parseKnownThreads(null)).toEqual(new Map());
    expect(parseKnownThreads("")).toEqual(new Map());
  });

  it("is read back no further than the server reads", () => {
    const value = Array.from({ length: KNOWN_THREADS_MAX + 5 }, (_, index) => `t${index}:${index}`).join(",");
    expect(parseKnownThreads(value).size).toBe(KNOWN_THREADS_MAX);
  });
});

describe("rows Gmail sent, kept on the screen", () => {
  it("keeps the newest copy of each conversation, and only copies that carry their version", () => {
    const store = new Map<string, Row>();
    rememberServerRows(store, [row("t1", "11"), row("t2"), blank("t3", "31")]);
    rememberServerRows(store, [row("t1", "12", "Mail t1, answered")]);
    expect([...store.values()]).toEqual([row("t1", "12", "Mail t1, answered")]);
  });

  it("lets the copies seen longest ago go first", () => {
    const store = new Map<string, Row>();
    rememberServerRows(store, [row("t1", "11"), row("t2", "21"), row("t3", "31")], 2);
    expect([...store.keys()]).toEqual(["t2", "t3"]);
    rememberServerRows(store, [row("t2", "21"), row("t4", "41")], 2);
    expect([...store.keys()]).toEqual(["t2", "t4"]);
  });

  it("offers Gmail the copies of the rows a view shows, in its order", () => {
    const store = new Map([["t1", row("t1", "11")], ["t2", row("t2", "21")], ["t9", row("t9", "91")]]);
    const held = heldRowsFor([{ threadId: "t2" }, { threadId: "t5" }, { threadId: "t1" }], store);
    expect([...held.keys()]).toEqual(["t2", "t1"]);
  });

  it("fills each blank row from its copy, and drops one it holds no copy of at that version", () => {
    const held = new Map([["t1", row("t1", "11")], ["t2", row("t2", "21")]]);
    const answer = [blank("t1", "11"), row("t3", "31"), blank("t2", "22"), blank("t4", "41")];
    expect(fillKeptRows(answer, held)).toEqual([row("t1", "11"), row("t3", "31")]);
  });
});
