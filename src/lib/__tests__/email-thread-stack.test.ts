import { describe, expect, it } from "vitest";
import {
  THREAD_STACK_VISIBLE_LIMIT,
  buildThreadStack,
  defaultExpandedIds,
  messageParticipantEmails,
  toggleExpanded,
} from "@/lib/email-thread-stack";

/** Gmail hands a thread back oldest-first; the stack renders it in that order. */
function thread(count: number) {
  return Array.from({ length: count }, (_, index) => ({ id: `m${index + 1}` }));
}

const FOUR = thread(4);
const ids = <T extends { id: string }>(rows: { message: T }[]) =>
  rows.map((row) => row.message.id);

describe("defaultExpandedIds", () => {
  it("opens the newest message and leaves the rest closed", () => {
    expect(defaultExpandedIds(FOUR)).toEqual(["m4"]);
  });

  it("opens the only message of a one-message thread", () => {
    expect(defaultExpandedIds(thread(1))).toEqual(["m1"]);
  });

  it("opens nothing for an empty thread", () => {
    expect(defaultExpandedIds([])).toEqual([]);
  });
});

describe("buildThreadStack", () => {
  it("renders oldest first, newest last", () => {
    const { rows } = buildThreadStack(FOUR, new Set(["m4"]));

    expect(ids(rows)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  /* The whole point of the rewrite: expanding or collapsing a message must
     never move it, or any other message, in the thread. */
  it("keeps identical order whatever is expanded", () => {
    const order = ["m1", "m2", "m3", "m4"];

    expect(ids(buildThreadStack(FOUR, new Set()).rows)).toEqual(order);
    expect(ids(buildThreadStack(FOUR, new Set(["m1"])).rows)).toEqual(order);
    expect(ids(buildThreadStack(FOUR, new Set(["m2", "m4"])).rows)).toEqual(order);
    expect(ids(buildThreadStack(FOUR, new Set(order)).rows)).toEqual(order);
  });

  it("marks exactly the expanded messages as expanded", () => {
    const { rows } = buildThreadStack(FOUR, new Set(["m2", "m4"]));

    expect(rows.filter((row) => row.expanded).map((row) => row.message.id)).toEqual([
      "m2",
      "m4",
    ]);
  });

  it("does not mutate the thread it was given", () => {
    const messages = [...FOUR];
    buildThreadStack(messages, new Set(["m1"]));

    expect(messages.map((message) => message.id)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("shows every message of a short thread", () => {
    const { rows, hiddenCount } = buildThreadStack(
      thread(THREAD_STACK_VISIBLE_LIMIT),
      new Set()
    );

    expect(rows).toHaveLength(THREAD_STACK_VISIBLE_LIMIT);
    expect(hiddenCount).toBe(0);
  });

  it("hides the middle of a long thread, keeping the oldest and the newest", () => {
    const { rows, hiddenCount } = buildThreadStack(thread(10), new Set());

    expect(ids(rows)).toEqual(["m1", "m6", "m7", "m8", "m9", "m10"]);
    expect(hiddenCount).toBe(4);
  });

  it("reveals the whole thread once earlier messages are asked for", () => {
    const { rows, hiddenCount } = buildThreadStack(thread(10), new Set(), {
      showEarlier: true,
    });

    expect(rows).toHaveLength(10);
    expect(hiddenCount).toBe(0);
  });

  /* A message the reader opened must not disappear when newer mail arrives and
     pushes it into the collapsed middle. */
  it("never hides a message that is expanded", () => {
    const { rows, hiddenCount } = buildThreadStack(thread(10), new Set(["m3"]));

    expect(ids(rows)).toContain("m3");
    expect(ids(rows)).toEqual(["m1", "m3", "m6", "m7", "m8", "m9", "m10"]);
    expect(hiddenCount).toBe(3);
  });

  it("renders nothing for an empty thread", () => {
    const { rows, hiddenCount } = buildThreadStack([], new Set());

    expect(rows).toEqual([]);
    expect(hiddenCount).toBe(0);
  });
});

describe("toggleExpanded", () => {
  it("opens a closed message", () => {
    expect([...toggleExpanded(new Set(["m4"]), "m2")]).toEqual(["m4", "m2"]);
  });

  it("closes an open message", () => {
    expect([...toggleExpanded(new Set(["m2", "m4"]), "m2")]).toEqual(["m4"]);
  });

  it("leaves the other messages alone", () => {
    const before = new Set(["m1", "m4"]);
    const after = toggleExpanded(before, "m2");

    expect(after.has("m1")).toBe(true);
    expect(after.has("m4")).toBe(true);
  });

  it("does not mutate the set it was given", () => {
    const before = new Set(["m4"]);
    toggleExpanded(before, "m2");

    expect([...before]).toEqual(["m4"]);
  });
});

describe("messageParticipantEmails", () => {
  it("returns From, To, and Cc addresses once in header order", () => {
    expect(
      messageParticipantEmails({
        senderEmail: "sam_corbin@hms.crestmoor.edu",
        toHeader:
          'Arturo Natella <arturo@goamaru.com>, "Chen, Jules" <jules_chen@hms.crestmoor.edu>',
        ccHeader:
          '"Tarrant, Meaghan" <meaghan_tarrant@hms.crestmoor.edu>, SAM_CORBIN@hms.crestmoor.edu',
      })
    ).toEqual([
      "sam_corbin@hms.crestmoor.edu",
      "arturo@goamaru.com",
      "jules_chen@hms.crestmoor.edu",
      "meaghan_tarrant@hms.crestmoor.edu",
    ]);
  });

  it("ignores blank addresses", () => {
    expect(
      messageParticipantEmails({
        senderEmail: " ",
        toHeader: "",
        ccHeader: "",
      })
    ).toEqual([]);
  });
});
