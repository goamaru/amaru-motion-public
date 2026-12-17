/**
 * Only the writer's own notes can request calendar mutations. Keep this
 * client-safe: quoted mail and generated replies must never be passed here.
 */
export function explicitlyRequestsHolds(text: string): boolean {
  if (rulesOutHolds(text)) return false;
  return /\b(?:put|place|create|make|add|set|reserve)\b[^.!?\n]{0,60}\bholds?\b|\bhold\s+(?:those|these|the|some|a few|three|3|two|2)\s+(?:times?|dates?|slots?|options?)\b|\bblock\s+(?:off\s+|out\s+)?(?:those|these|the|some|three|3)\s+(?:times?|dates?|slots?)\b/i.test(text);
}

/**
 * Whether notes that don't say "put holds" might still be asking this reply to
 * offer times ("propose a few dates", "I need it to book me some lunches").
 * Words can't tell that apart from "send the invite with the time", so this
 * only decides whether to ask: the server's AI reads the notes and decides
 * (email-scheduling-intent.ts). Notes that rule holds out never get that far.
 */
export function mayAskForMeetingTimes(text: string): boolean {
  if (rulesOutHolds(text)) return false;
  return /\b(?:times?|dates?|days?|options|slots|windows|availab\w*|free|schedul\w*|reschedul\w*|book\w*|calendar|holds?|meet\w*|lunch(?:es)?|coffees?|dinners?|breakfasts?|drinks|calls?|zoom|in[- ]?person|catch[- ]?up|get together|(?:mon|tues|wednes|thurs|fri)days?|weeks?|months?|january|february|march|april|june|july|august|september|october|november|december)\b/i.test(text);
}

/**
 * Notes that say not to hold anything. Negation applies to the hold action,
 * including its intervening objects ("don't put those dates on hold"). Stop at
 * clause punctuation so a separate instruction such as "Don't send the email,
 * just put holds" can still authorize the calendar action.
 */
function rulesOutHolds(text: string): boolean {
  const prohibitedAction = /\b(?:don['’]?t|do not|never)\s+(?:(?:please|ever|actually)\s+)*(?:(?:want|need)\s+(?:you\s+)?to\s+)?(?:(?:put|place|create|make|add|set|reserve)\b[^.!?,;\n]{0,100}\bholds?\b|hold\b|block\b[^.!?,;\n]{0,60}\b(?:times?|dates?|slots?|options?)\b)/i;
  const avoidedAction = /\b(?:without|avoid|skip|cancel|remove|release)\b[^.!?,;\n]{0,80}\b(?:holds?|block(?:ing)?\s+(?:(?:off|out)\s+)?(?:those|these|the|some|three|3)\s+(?:times?|dates?|slots?|options?))\b|\bno\s+(?:(?:new|additional|calendar)\s+)*holds?\b/i;
  return prohibitedAction.test(text) || avoidedAction.test(text);
}
