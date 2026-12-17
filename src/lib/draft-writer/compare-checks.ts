/**
 * The names of the comparison's automatic checks. No imports, so the page
 * can use them in the browser while compare.ts stays on the server.
 */
export const CHECKS = {
  strays: "No invented times or links",
  voice: "His voice",
  held: "Times used are the times held",
  matches: "Matches the case",
} as const;
