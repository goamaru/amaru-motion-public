import { describe, it, expect } from "vitest";
import {
  closedForGood,
  deriveFollowup,
  type FollowupFacts,
} from "../followups";
import { businessDays, dayInNewYork, isDay } from "../dates";
const base: FollowupFacts = {
  is_business: true,
  hidden: false,
  archived_at: null,
  closed_at: null,
  last_inbound_at: null,
  last_outbound_at: "2026-10-02T15:00:00Z",
  human_outbound_count: 1,
  needs_reply: false,
  followup_needed: true,
  ai_status: "done",
  snoozed_until: null,
  wait_until: null,
  wait_reason: null,
};
const state = (patch: Partial<FollowupFacts> = {}, day = "2026-10-08") =>
  deriveFollowup(
    { ...base, ...patch },
    day,
    [4, 7, 14],
    90,
    new Date(day + "T16:00:00Z"),
  );
describe("CRM follow-up clock", () => {
  it("uses New York calendar dates through DST and validates impossible days", () => {
    expect(dayInNewYork("2026-11-01T03:30:00Z")).toBe("2026-10-31");
    expect(businessDays("2026-10-02", 4)).toBe("2026-10-08");
    expect(isDay("2026-02-30")).toBe(false);
    expect(isDay("2028-02-29")).toBe(true);
  });
  it.each([
    [1, "2026-10-08"],
    [2, "2026-10-13"],
    [3, "2026-10-22"],
  ])(
    "computes nudge %i from the last outbound, excluding weekends",
    (count, due) => {
      expect(state({ human_outbound_count: count }, due)).toMatchObject({
        due_on: due,
        bucket: "follow_up",
        nudge_number: count - 1,
      });
    },
  );
  it("moves into and out of Gone quiet by clock alone", () => {
    expect(state({ human_outbound_count: 4 }, "2026-10-22")).toMatchObject({
      state: "gone_quiet",
      bucket: null,
      due_on: "2026-12-31",
    });
    expect(state({ human_outbound_count: 4 }, "2026-12-31")).toMatchObject({
      bucket: "follow_up",
    });
  });
  it("keeps the early third-nudge wait out of Today", () =>
    expect(state({ human_outbound_count: 4 })).toMatchObject({
      state: "waiting",
      bucket: null,
    }));
  it("a fresh human reply defeats snooze and a previous closure", () =>
    expect(
      state({
        last_inbound_at: "2026-10-07T12:00:00Z",
        closed_at: "2026-10-06T12:00:00Z",
        snoozed_at: "2026-10-06T12:00:00Z",
        snoozed_until: "2026-11-01",
        needs_reply: true,
      }),
    ).toMatchObject({ bucket: "your_move" }));
  it("an old human reply cannot defeat a later OOO or wait", () =>
    expect(
      state({
        last_inbound_at: "2026-10-03T12:00:00Z",
        needs_reply: true,
        wait_based_on: "2026-10-04T12:00:00Z",
        wait_until: "2026-10-12",
        wait_reason: "out_of_office",
      }),
    ).toMatchObject({ bucket: "coming_up", due_on: "2026-10-12" }));
  it("resumes on the promised day without a mailbox event", () =>
    expect(
      state({ wait_until: "2026-10-08", resume_due: "2026-10-08" }),
    ).toMatchObject({ bucket: "follow_up", reason: "Time to resume contact" }));
  it("pauses outbound nudges until the upcoming meeting ends", () =>
    expect(state({ meeting_end: "2026-10-09T16:00:00Z" })).toMatchObject({
      bucket: "coming_up",
      reason: "Meeting scheduled",
    }));
  it("an actionable human question wins over a meeting", () =>
    expect(
      state({
        last_inbound_at: "2026-10-07T12:00:00Z",
        needs_reply: true,
        meeting_end: "2026-10-09T16:00:00Z",
      }),
    ).toMatchObject({ bucket: "your_move" }));
  it("keeps failed AI visible for review without claiming a reply is required", () =>
    expect(
      state({
        ai_status: "failed",
        needs_reply: false,
        last_inbound_at: "2026-10-07T12:00:00Z",
      }),
    ).toMatchObject({ bucket: "needs_review", due_on: null }));
  it("does not turn a completed exchange or thank-you into another nudge", () => {
    expect(state({ followup_needed: false }).bucket).toBeNull();
    expect(
      state({ followup_needed: false, resume_due: "2026-10-08" }).bucket,
    ).toBe("follow_up");
  });
  it("does not ask for a reply after the user has already responded", () => {
    expect(
      state({
        last_inbound_at: "2026-10-01T12:00:00Z",
        needs_reply: true,
        followup_needed: false,
      }).bucket,
    ).toBeNull();
  });
  it.each(["pending", "failed", "skipped"])(
    "routes %s outbound conversations that were never sorted to review",
    (ai_status) => {
      expect(
        state({ ai_status, needs_reply: null, followup_needed: null }),
      ).toMatchObject({
        bucket: "needs_review",
        due_on: null,
      });
    },
  );
  it("treats legacy classifications without follow-up evidence as uncertain", () => {
    expect(state({ followup_needed: null }).bucket).toBe("needs_review");
  });
  it.each([
    { hidden: true },
    { archived_at: "2026-10-01" },
    { is_business: false },
  ])("excludes hidden and personal records", (patch) =>
    expect(state(patch).state).toBe("none"),
  );
});
describe("while a conversation waits to be sorted again", () => {
  // Their question of Oct 7 was sorted that day: it needs a reply.
  const answered: Partial<FollowupFacts> = {
    last_inbound_at: "2026-10-07T12:00:00Z",
    needs_reply: true,
    followup_needed: true,
    wait_based_on: "2026-10-07T12:00:00Z",
  };
  it.each(["pending", "failed", "skipped"])(
    "keeps the last answer while the new sort is %s",
    (ai_status) =>
      expect(state({ ...answered, ai_status })).toMatchObject({
        state: "your_move",
        bucket: "your_move",
        due_on: "2026-10-08",
      }),
  );
  it("keeps Your move when they write again before it is sorted", () =>
    expect(
      state({
        ...answered,
        ai_status: "pending",
        last_inbound_at: "2026-10-08T09:00:00Z",
      }),
    ).toMatchObject({ bucket: "your_move", due_on: "2026-10-09" }));
  it("keeps the next follow-up after the user's own email", () =>
    expect(
      state({ ai_status: "pending", wait_based_on: "2026-10-02T15:00:00Z" }),
    ).toMatchObject({ bucket: "follow_up", reason: "Follow-up 1 of 3" }));
  it("sends a reply the last answer never saw to review", () =>
    expect(
      state({
        ai_status: "pending",
        last_inbound_at: "2026-10-08T09:00:00Z",
        wait_based_on: "2026-10-02T15:00:00Z",
      }),
    ).toMatchObject({ bucket: "needs_review" }));
});
describe("replies the user confirmed", () => {
  // A reply sent from Motion is stored with its Gmail time; the sorter has
  // not read it yet, so its classification is pending.
  const sentFromMotion: Partial<FollowupFacts> = {
    last_inbound_at: "2026-10-01T12:00:00Z",
    last_outbound_at: "2026-10-08T14:00:00Z",
    reply_confirmed_at: "2026-10-08T14:00:00Z",
    human_outbound_count: 1,
    ai_status: "pending",
    needs_reply: true,
    followup_needed: null,
  };
  it("waits on them with the first reminder instead of asking for review", () =>
    expect(state(sentFromMotion)).toMatchObject({
      state: "waiting",
      bucket: "coming_up",
      due_on: "2026-10-14",
      nudge_number: 0,
      reason: "Follow-up 1 of 3",
      user_confirmed: true,
    }));
  it("keeps the reminder when the sorter later sees no open request", () =>
    expect(
      state({ ...sentFromMotion, ai_status: "done", followup_needed: false }),
    ).toMatchObject({ bucket: "coming_up", due_on: "2026-10-14" }));
  it("comes due on the reminder day", () =>
    expect(state(sentFromMotion, "2026-10-14")).toMatchObject({
      state: "waiting",
      bucket: "follow_up",
      due_on: "2026-10-14",
    }));
  it("ends the wait when they write back", () => {
    const answered = {
      ...sentFromMotion,
      last_inbound_at: "2026-10-08T18:00:00Z",
    };
    expect(state(answered)).toMatchObject({ bucket: "needs_review" });
    expect(
      state({ ...answered, ai_status: "done", followup_needed: true }),
    ).toMatchObject({ bucket: "your_move" });
  });
  it("still closes when the user closes it after replying", () =>
    expect(
      state({ ...sentFromMotion, closed_at: "2026-10-08T16:00:00Z" }),
    ).toMatchObject({ state: "closed", bucket: null }));
  it("leaves a reply sent from Gmail to the sorter", () =>
    expect(
      state({ ...sentFromMotion, reply_confirmed_at: null }),
    ).toMatchObject({ bucket: "needs_review" }));
  it("starts the clock from the day they replied another way", () =>
    expect(
      state({
        last_inbound_at: "2026-10-06T12:00:00Z",
        human_outbound_count: 0,
        replied_elsewhere_at: "2026-10-07T14:00:00Z",
        reply_confirmed_at: "2026-10-07T14:00:00Z",
        needs_reply: true,
      }),
    ).toMatchObject({
      state: "waiting",
      bucket: "coming_up",
      due_on: "2026-10-13",
      nudge_number: 0,
      reason: "Follow-up 1 of 3",
    }));
  it("counts a reply made another way as one of the nudges", () =>
    expect(
      state({
        last_inbound_at: "2026-10-01T12:00:00Z",
        last_outbound_at: "2026-10-02T15:00:00Z",
        human_outbound_count: 1,
        replied_elsewhere_at: "2026-10-07T14:00:00Z",
        reply_confirmed_at: "2026-10-07T14:00:00Z",
      }),
    ).toMatchObject({
      due_on: "2026-10-16",
      nudge_number: 1,
      reason: "Follow-up 2 of 3",
    }));
  it("makes a reminder date picked after the reply come due that day, before the usual nudge", () => {
    const picked = {
      ...sentFromMotion,
      snoozed_at: "2026-10-08T15:00:00Z",
      snoozed_until: "2026-10-09",
    };
    expect(state(picked)).toMatchObject({
      bucket: "coming_up",
      due_on: "2026-10-09",
    });
    expect(state(picked, "2026-10-09")).toMatchObject({
      state: "waiting",
      bucket: "follow_up",
      due_on: "2026-10-09",
      reason: "Reminder date you picked",
    });
  });
  it("stays the user's own wait after they change the reminder", () => {
    const changed = {
      ...sentFromMotion,
      snoozed_at: "2026-10-08T15:00:00Z",
      snoozed_until: "2026-10-20",
    };
    expect(state(changed)).toMatchObject({
      bucket: "coming_up",
      due_on: "2026-10-20",
      user_confirmed: true,
    });
    expect(state(changed, "2026-10-20")).toMatchObject({
      bucket: "follow_up",
      user_confirmed: true,
    });
  });
  it("ignores an expired snooze from before the reply", () =>
    expect(
      state({
        ...sentFromMotion,
        snoozed_at: "2026-10-05T15:00:00Z",
        snoozed_until: "2026-10-07",
      }),
    ).toMatchObject({ bucket: "coming_up", due_on: "2026-10-14" }));
});
describe("auto-replies and time away", () => {
  // You wrote on Friday, Oct 2. Their auto-reply came straight back: away
  // until Monday, Oct 12. Sorting it saved that date and filed a reach-out
  // for it.
  const away: Partial<FollowupFacts> = {
    wait_until: "2026-10-12",
    wait_reason: "out_of_office",
    wait_based_on: "2026-10-02T15:00:05Z",
    resume_due: "2026-10-12",
  };
  it("holds a contact's time away in Coming up, with no nudges", () =>
    // The first nudge would have come due on Oct 8.
    expect(state(away, "2026-10-08")).toMatchObject({
      state: "scheduled",
      bucket: "coming_up",
      due_on: "2026-10-12",
      reason: "Away until this date",
    }));
  it("makes no card for three working days after they're back", () => {
    for (const day of ["2026-10-12", "2026-10-13", "2026-10-14"])
      expect(state(away, day)).toMatchObject({
        state: "waiting",
        bucket: null,
        due_on: "2026-10-15",
      });
  });
  it("brings a Follow up card on the third working day after they're back", () => {
    // Back on Monday, so the reminder is on Thursday.
    expect(state(away, "2026-10-15")).toEqual({
      state: "waiting",
      bucket: "follow_up",
      due_on: "2026-10-15",
      nudge_number: 0,
      reason: "Back from time away",
      back_on: "2026-10-12",
    });
    expect(state(away, "2026-10-20")).toMatchObject({
      bucket: "follow_up",
      due_on: "2026-10-15",
      reason: "Back from time away",
    });
  });
  it("counts working days over a weekend", () =>
    // Back on Friday, Oct 9: Monday, Tuesday, then Wednesday.
    expect(
      state(
        { ...away, wait_until: "2026-10-09", resume_due: "2026-10-09" },
        "2026-10-14",
      ),
    ).toMatchObject({
      bucket: "follow_up",
      due_on: "2026-10-14",
      back_on: "2026-10-09",
    }));
  it("is cancelled by a reply from them, as any reply is", () => {
    const wrote = { needs_reply: true, followup_needed: true };
    expect(
      state(
        { ...away, ...wrote, last_inbound_at: "2026-10-13T14:00:00Z" },
        "2026-10-15",
      ),
    ).toMatchObject({ bucket: "your_move" });
    // While they were still away, too.
    expect(
      state(
        { ...away, ...wrote, last_inbound_at: "2026-10-07T14:00:00Z" },
        "2026-10-08",
      ),
    ).toMatchObject({ bucket: "your_move" });
  });
  it("goes back to the usual timing once you write again", () =>
    // Your email on Oct 13 closed the reach-out filed for Oct 12.
    expect(
      state(
        {
          ...away,
          resume_due: null,
          last_outbound_at: "2026-10-13T15:00:00Z",
          human_outbound_count: 2,
        },
        "2026-10-15",
      ),
    ).toMatchObject({
      bucket: "coming_up",
      due_on: "2026-10-22",
      reason: "Follow-up 2 of 3",
    }));
  it("keeps the usual timing once you write after they're back, though a sort reads their date again", () =>
    // You followed up on Thursday, Oct 15. Their auto-reply came back with
    // the old date, and the next sort read it again.
    expect(
      state(
        {
          ...away,
          last_outbound_at: "2026-10-15T15:00:00Z",
          human_outbound_count: 2,
          wait_based_on: "2026-10-15T15:00:05Z",
        },
        "2026-10-16",
      ),
    ).toMatchObject({
      bucket: "coming_up",
      due_on: "2026-10-26",
      reason: "Follow-up 2 of 3",
    }));
  it("gives the usual timing when an auto-reply answers you after the day it gave", () =>
    // Their out-of-office was never turned off: your first email, on
    // Wednesday, Oct 14, got back "away until Oct 12".
    expect(
      state(
        {
          ...away,
          last_outbound_at: "2026-10-14T15:00:00Z",
          wait_based_on: "2026-10-14T15:00:05Z",
        },
        "2026-10-15",
      ),
    ).toMatchObject({
      bucket: "coming_up",
      due_on: "2026-10-20",
      reason: "Follow-up 1 of 3",
    }));
  it("keeps a reminder you picked after their auto-reply", () => {
    // You pushed it to Oct 19; picking a date moves the reach-out too.
    const picked = {
      ...away,
      resume_due: "2026-10-19",
      snoozed_at: "2026-10-05T15:00:00Z",
      snoozed_until: "2026-10-19",
    };
    expect(state(picked, "2026-10-15")).toMatchObject({
      bucket: "coming_up",
      reason: "Snoozed",
    });
    expect(state(picked, "2026-10-19")).toMatchObject({
      bucket: "follow_up",
      due_on: "2026-10-19",
      reason: "Reminder date you picked",
    });
  });
  it("ignores an out-of-office with no date: the usual timing applies", () =>
    expect(
      state({
        wait_reason: "out_of_office",
        wait_based_on: "2026-10-02T15:00:05Z",
      }),
    ).toMatchObject({
      bucket: "follow_up",
      due_on: "2026-10-08",
      reason: "Follow-up 1 of 3",
    }));
  it("leaves a date they asked you to wait for as it was", () => {
    const agreed = { ...away, wait_reason: "asked_to_wait" };
    expect(state(agreed, "2026-10-08")).toMatchObject({
      bucket: "coming_up",
      due_on: "2026-10-12",
      reason: "Agreed follow-up date",
    });
    expect(state(agreed, "2026-10-12")).toMatchObject({
      bucket: "follow_up",
      due_on: "2026-10-12",
      reason: "Time to resume contact",
    });
  });
  it("makes no card from a contact's auto-reply on its own", () => {
    // No email from you: it answered mail sent some other way.
    const alone = { ...away, last_outbound_at: null, human_outbound_count: 0 };
    for (const day of ["2026-10-08", "2026-10-12", "2026-10-15"])
      expect(state(alone, day)).toMatchObject({ state: "none", bucket: null });
  });
  describe("the user's own auto-reply", () => {
    // Their email of Monday, Mar 2 needed nothing from you. Your
    // out-of-office answered it: away until Mar 9. Sorted before this rule,
    // that was saved as a wait, with a reach-out filed for Mar 9.
    const own: Partial<FollowupFacts> = {
      last_inbound_at: "2026-03-02T15:00:00Z",
      last_outbound_at: null,
      human_outbound_count: 0,
      needs_reply: false,
      followup_needed: false,
      wait_until: "2026-03-09",
      wait_reason: "out_of_office",
      wait_based_on: "2026-03-02T15:00:05Z",
      wait_from_own_auto_reply: true,
      resume_due: "2026-03-09",
    };
    it("as the latest message makes no card", () => {
      for (const day of [
        "2026-03-05",
        "2026-03-09",
        "2026-03-12",
        "2026-10-28",
      ])
        expect(state(own, day)).toMatchObject({ state: "none", bucket: null });
    });
    it("never holds back a reply you owe", () =>
      // You wrote first, on Feb 26; their question came on Mar 2.
      expect(
        state(
          {
            ...own,
            last_outbound_at: "2026-02-26T15:00:00Z",
            human_outbound_count: 1,
            needs_reply: true,
            followup_needed: true,
          },
          "2026-03-05",
        ),
      ).toMatchObject({ bucket: "your_move", due_on: "2026-03-03" }));
    it("never holds back the usual follow-up", () =>
      // You wrote on Thursday, Feb 26. Their mail system sent back a
      // receipt, and your out-of-office answered that.
      expect(
        state(
          {
            ...own,
            last_inbound_at: null,
            last_outbound_at: "2026-02-26T15:00:00Z",
            human_outbound_count: 1,
            wait_based_on: "2026-02-26T15:00:10Z",
            followup_needed: true,
          },
          "2026-03-04",
        ),
      ).toMatchObject({
        bucket: "follow_up",
        due_on: "2026-03-04",
        reason: "Follow-up 1 of 3",
      }));
  });
});

/* Closed for good (D36): No action needed, and a conversation deleted while
   their word was last. Their later emails in it remind him of nothing. */
describe("Closed for good", () => {
  // Closed on Oct 6; they wrote again on Oct 7 and he has sent nothing.
  const forGood: Partial<FollowupFacts> = {
    closed_at: "2026-10-06T12:00:00Z",
    last_outbound_at: null,
    last_inbound_at: "2026-10-07T12:00:00Z",
    needs_reply: true,
  };
  it.each(["no_action", "deleted"])(
    "stays closed when they write again after %s",
    (closed_reason) =>
      expect(state({ ...forGood, closed_reason })).toMatchObject({
        state: "closed",
        bucket: null,
      }),
  );
  it("comes back after Done when they write again, as before", () =>
    expect(state({ ...forGood, closed_reason: "done" })).toMatchObject({
      bucket: "your_move",
    }));
  it("stays closed while the AI sort is pending", () =>
    expect(
      state({
        ...forGood,
        closed_reason: "no_action",
        ai_status: "pending",
        needs_reply: null,
        followup_needed: null,
      }),
    ).toMatchObject({ state: "closed" }));
  it("gives way once he has reached out after closing", () =>
    expect(
      state({
        ...forGood,
        closed_reason: "no_action",
        reply_confirmed_at: "2026-10-06T13:00:00Z",
      }).state,
    ).not.toBe("closed"));
  it("closedForGood needs both the time and the reason", () => {
    expect(
      closedForGood({ closed_at: "2026-10-06T12:00:00Z", closed_reason: "deleted" }),
    ).toBe(true);
    expect(closedForGood({ closed_at: null, closed_reason: "deleted" })).toBe(false);
    expect(
      closedForGood({ closed_at: "2026-10-06T12:00:00Z", closed_reason: "done" }),
    ).toBe(false);
    expect(closedForGood({ closed_at: "2026-10-06T12:00:00Z" })).toBe(false);
  });
});
