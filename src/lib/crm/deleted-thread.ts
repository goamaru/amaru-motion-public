/** One email of a Gmail conversation, as Delete's rule sees it. */
export interface ThreadEmail {
  sentAt: string;
  direction: "in" | "out";
  /** A person wrote it: not an out-of-office, a delivery report or other
   * automatic mail. */
  human: boolean;
  /** In Gmail's Trash, and it would count if it weren't. */
  trashed: boolean;
  /** It counts today: not in Trash, and nothing else leaves it out. */
  counts: boolean;
}
/**
 * Whether what Trash holds says he is finished with this conversation (D36).
 * Deleting a whole conversation whose last word was theirs ends it: a later
 * email of theirs brings nothing back. It ends nothing when only part of the
 * conversation was deleted, when the last word in Trash is his (he was
 * waiting on them), or when he has written since. Automatic mail is nobody's
 * word, and mail in Spam is not deleted. `reachedOutAt` is his latest
 * reach-out that is no email ("Replied elsewhere", a reply Motion confirmed):
 * at or after their last deleted email, it is his word, and their next email
 * is the answer to it.
 */
export function deletedForGood(
  emails: ThreadEmail[],
  reachedOutAt: string | Date | null = null,
): boolean {
  const words = emails
    .filter((m) => m.human && (m.trashed || m.counts))
    .sort(
      (a, b) =>
        Date.parse(a.sentAt) - Date.parse(b.sentAt) ||
        // In the same second his is the later word, so their next one shows.
        Number(a.direction === "out") - Number(b.direction === "out"),
    );
  const last = words.map((m) => m.trashed).lastIndexOf(true);
  if (last < 0) return false;
  if (
    reachedOutAt &&
    new Date(reachedOutAt).getTime() >= Date.parse(words[last].sentAt)
  )
    return false;
  // An email from before it is still in the mailbox: part was deleted.
  if (words.slice(0, last).some((m) => !m.trashed)) return false;
  return (
    words[last].direction === "in" &&
    !words.slice(last + 1).some((m) => m.direction === "out")
  );
}
