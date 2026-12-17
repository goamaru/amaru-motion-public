/** As long as the server keeps Google's contact search ready after a warm-up. */
const WARM_EVERY_MS = 5 * 60_000;
let lastWarmed = -Infinity;

/**
 * Ready Google's contact search for a search about to be typed: Google
 * readies it lazily, so a moment's head start helps. Quiet, and at most every
 * few minutes however often the box is focused.
 */
export async function warmContactSearch(): Promise<void> {
  if (Date.now() - lastWarmed < WARM_EVERY_MS) return;
  lastWarmed = Date.now();
  await fetch("/api/email/search-warmup", { method: "POST" }).catch(() => {});
}
