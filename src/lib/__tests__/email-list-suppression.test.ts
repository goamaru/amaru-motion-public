import { describe, expect, it } from "vitest";
import { createEmailListSuppression } from "../email-list-suppression";

const target = { scope: "thread" as const, threadId: "thread", messageId: "old" };
const reply = { threadId: "thread", id: "new" };

describe("triage suppression reconciliation", () => {
  it("protects against old responses until a fresh snapshot permits later replies", () => {
    const state = createEmailListSuppression();
    state.suppress(target);
    expect(state.isSuppressed(reply)).toBe(true);
    state.reconcile(state.capture());
    expect(state.isSuppressed(reply)).toBe(false);
  });

  it("keeps a move completed during an in-flight refresh suppressed", () => {
    const state = createEmailListSuppression();
    state.suppress(target);
    const snapshot = state.capture();
    state.restore(target);
    state.suppress(target);
    state.reconcile(snapshot);
    expect(state.isSuppressed(reply)).toBe(true);
  });

  it("reconciles only actions captured before the fresh read", () => {
    const state = createEmailListSuppression();
    const snapshot = state.capture();
    state.suppress(target);
    state.reconcile(snapshot);
    expect(state.isSuppressed(reply)).toBe(true);
    state.clear();
    expect(state.isSuppressed(reply)).toBe(false);
  });

  it("supports individual-message actions without hiding other replies", () => {
    const state = createEmailListSuppression();
    const single = { ...target, scope: "message" as const };
    state.suppress(single);
    expect(state.isSuppressed({ ...reply, id: "old" })).toBe(true);
    expect(state.isSuppressed(reply)).toBe(false);
    state.restore(single);
    expect(state.isSuppressed({ ...reply, id: "old" })).toBe(false);
  });
});
