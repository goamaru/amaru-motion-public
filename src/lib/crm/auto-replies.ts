// Automatic replies: an out-of-office, or any email a mail system sends by
// itself. One is never a reply. The user's own say nothing about the person
// they went to, so the sorter never reads them and they set no date. A
// contact's can say when they'll be back (deriveFollowup). Nothing here
// imports anything, so a Today card's preview can use it in the browser.

/** A subject that marks an automatic reply. messageKind (filters.ts) reads
 * it with the email's headers; a card's preview has only the subject. */
export const AUTO_REPLY_SUBJECT =
  /out of (the )?office|automatic reply|auto.?reply|away from|on leave/i;

/** The user's own automatic replies, over crm_messages `m`. */
export const OWN_AUTO_REPLY_SQL =
  "m.direction='out' AND m.message_kind IN ('out_of_office','automated')";

/** Over crm_conversations `x`: its time away was read while the user's own
 * automatic reply was the newest message, as sorts read them before they
 * were left out. That time away is the user's, not theirs. */
export const WAIT_FROM_OWN_AUTO_REPLY_SQL = `CASE WHEN x.wait_reason='out_of_office' THEN EXISTS(SELECT 1 FROM crm_messages m WHERE m.user_id=x.user_id AND m.conversation_id=x.id AND m.sent_at=x.wait_based_on AND ${OWN_AUTO_REPLY_SQL}) ELSE false END`;
