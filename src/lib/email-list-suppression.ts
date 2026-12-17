type Target = { scope: "thread" | "message"; threadId: string; messageId: string };
type Message = { id: string; threadId: string };

/** Hide completed triage actions from older list responses, only until a fresh
 * Gmail snapshot reconciles them. A later reply or move back to Inbox must not
 * stay hidden for the lifetime of the workspace.
 */
export function createEmailListSuppression() {
  const entries = new Map<string, number>();
  let revision = 0;
  const key = (target: Target) => target.scope === "thread"
    ? `thread:${target.threadId}` : `message:${target.messageId}`;
  return {
    suppress(target: Target) { entries.set(key(target), ++revision); },
    restore(target: Target) { entries.delete(key(target)); },
    clear() { entries.clear(); },
    capture: () => new Map(entries),
    reconcile(snapshot: Map<string, number>) {
      // Keep any actions completed while this Gmail read was in flight.
      for (const [id, version] of snapshot) {
        if (entries.get(id) === version) entries.delete(id);
      }
    },
    isSuppressed: (message: Message) =>
      entries.has(`thread:${message.threadId}`) || entries.has(`message:${message.id}`),
  };
}
