import { describe, expect, it } from "vitest";
import { deletedForGood, type ThreadEmail } from "../deleted-thread";

/* Delete means he is finished with the conversation (D36): what Gmail's Trash
   holds decides whether a later email in it stays quiet. */

/** An email on October `day`: in Trash, live in the mailbox, or in Spam. */
const e = (
  direction: "in" | "out",
  day: number,
  where: "trash" | "live" | "spam",
  human = true,
): ThreadEmail => ({
  sentAt: `2026-10-${String(day).padStart(2, "0")}T14:00:00.000Z`,
  direction,
  human,
  trashed: where === "trash",
  counts: where === "live",
});

describe("deletedForGood", () => {
  it("is true for a reply that arrives after he deleted their email", () =>
    expect(deletedForGood([e("in", 1, "trash"), e("in", 2, "live")])).toBe(true));

  it("is true while nothing has arrived since, and false with nothing deleted", () => {
    expect(deletedForGood([e("in", 1, "trash")])).toBe(true);
    expect(deletedForGood([])).toBe(false);
    expect(deletedForGood([e("in", 1, "live")])).toBe(false);
  });

  it("is false when he answered and then deleted: their reply is the answer he waits for", () =>
    expect(
      deletedForGood([e("in", 1, "trash"), e("out", 2, "trash"), e("in", 3, "live")]),
    ).toBe(false));

  it("is true when their word came after his in what he deleted", () =>
    expect(
      deletedForGood([e("out", 1, "trash"), e("in", 2, "trash"), e("in", 3, "live")]),
    ).toBe(true));

  it("is false once he has written after the delete", () =>
    expect(
      deletedForGood([e("in", 1, "trash"), e("in", 2, "live"), e("out", 3, "live")]),
    ).toBe(false));

  it("is false when only part of the conversation was deleted", () =>
    expect(
      deletedForGood([e("in", 1, "live"), e("in", 2, "trash"), e("in", 3, "live")]),
    ).toBe(false));

  it("is false for mail Gmail filed under Spam", () =>
    expect(deletedForGood([e("in", 1, "spam"), e("in", 2, "live")])).toBe(false));

  it("leaves automatic mail out: his out-of-office in Trash is nobody's word", () =>
    expect(
      deletedForGood([
        e("in", 1, "trash"),
        e("out", 2, "trash", false),
        e("in", 3, "live"),
      ]),
    ).toBe(true));

  it("counts his email as the later word when both carry the same second", () =>
    expect(
      deletedForGood([e("out", 1, "trash"), e("in", 1, "trash"), e("in", 2, "live")]),
    ).toBe(false));

  it("is false when he reached out another way after their deleted email", () => {
    const thread = [e("in", 1, "trash"), e("in", 3, "live")];
    // Replied elsewhere on the 2nd: their email on the 3rd is the answer.
    expect(deletedForGood(thread, "2026-10-02T09:00:00.000Z")).toBe(false);
    expect(deletedForGood(thread, new Date("2026-10-01T14:00:00.000Z"))).toBe(false);
    // Before their deleted email, it changes nothing.
    expect(deletedForGood(thread, "2026-09-30T09:00:00.000Z")).toBe(true);
    expect(deletedForGood(thread, null)).toBe(true);
  });

  it("doesn't depend on the order Gmail hands the emails over in", () =>
    expect(
      deletedForGood([e("in", 3, "live"), e("out", 2, "trash"), e("in", 1, "trash")]),
    ).toBe(false));
});
