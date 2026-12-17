/* Swipe rules for the phone inbox. A row moves only once the finger has
   clearly gone sideways, so scrolling the list never trashes or moves mail,
   and a short drag springs back without doing anything. */

/** Sideways travel before a row starts to follow the finger. */
export const SWIPE_LOCK_PX = 12;
/** Downward or upward travel that hands the gesture to the list's scroll. */
export const SWIPE_SCROLL_PX = 9;
/** How much more sideways than up-and-down a drag must be. */
export const SWIPE_RATIO = 1.35;

export type SwipeIntent = "undecided" | "horizontal" | "vertical";

export function swipeIntent(dx: number, dy: number): SwipeIntent {
  const across = Math.abs(dx);
  const along = Math.abs(dy);
  if (along > SWIPE_SCROLL_PX && along > across) return "vertical";
  if (across < SWIPE_LOCK_PX || across < along * SWIPE_RATIO) return "undecided";
  return "horizontal";
}

/** Distance past which letting go acts: a quarter of the row, at least 76px. */
export function swipeCommitDistance(rowWidth: number): number {
  return Math.max(76, rowWidth * 0.24);
}

/** Left is Trash, right is Move to folder; anything shorter does nothing. */
export function swipeOutcome(dx: number, rowWidth: number): "trash" | "move" | null {
  if (Math.abs(dx) < swipeCommitDistance(rowWidth)) return null;
  return dx < 0 ? "trash" : "move";
}

/** How far the row is drawn: it follows the finger up to three quarters of its width. */
export function swipeOffset(dx: number, rowWidth: number): number {
  const limit = rowWidth * 0.75;
  return Math.max(-limit, Math.min(limit, dx));
}

/* An open email turns to its neighbour in the list, as in Gmail: dragged left
   the older one comes in, dragged right the newer one. Letting go as far out
   as a row's swipe acts turns it, and so does a short flick. With no email
   that way the page only gives a little and comes back. */

export type TurnDirection = "older" | "newer";

/** Speed, in px per ms, at which a short flick turns the page. */
export const TURN_FLICK_SPEED = 0.5;
/** Travel a flick needs, so a twitch of the thumb never turns the page. */
export const TURN_FLICK_PX = 32;
/** The furthest the page gives when there is no email that way. */
export const TURN_GIVE_PX = 56;
/** How recent the finger's positions are that count toward its speed. */
export const FLICK_WINDOW_MS = 100;

/** The finger's speed along x in px per ms, over its last FLICK_WINDOW_MS;
 * 0 when that is too short a time to tell. */
export function releaseSpeed(trail: ReadonlyArray<{ x: number; t: number }>): number {
  const last = trail.at(-1);
  if (!last) return 0;
  const first = trail.find((point) => last.t - point.t <= FLICK_WINDOW_MS) ?? last;
  const elapsed = last.t - first.t;
  return elapsed < 8 ? 0 : (last.x - first.x) / elapsed;
}

/** Where a drag let go `dx` from its start, at `speed`, turns: a flick back
 * toward the start keeps the email open however far the drag went. */
export function turnOutcome(dx: number, pageWidth: number, speed: number): TurnDirection | null {
  const flick = Math.abs(speed) >= TURN_FLICK_SPEED ? Math.sign(speed) : 0;
  if (flick !== 0 && flick !== Math.sign(dx)) return null;
  const far = Math.abs(dx) >= swipeCommitDistance(pageWidth);
  if (!far && !(flick !== 0 && Math.abs(dx) >= TURN_FLICK_PX)) return null;
  return dx < 0 ? "older" : "newer";
}

/** How far the page is drawn: with the finger when there is an email that
 * way, otherwise a third of the way, up to TURN_GIVE_PX. */
export function turnOffset(dx: number, open: boolean): number {
  if (open) return dx;
  return Math.max(-TURN_GIVE_PX, Math.min(TURN_GIVE_PX, dx / 3));
}

/* Pulling the list down from its top asks Gmail again. The spinner comes down
   at half the finger's pace, and at half that again past the mark, so it
   lags the finger and stops short of the middle of the screen. */

/** How far the spinner must come down before letting go refreshes. */
export const PULL_REFRESH_PX = 64;
/** The furthest the spinner comes down, however far the finger goes. */
export const PULL_MAX_PX = 96;

/** How far the spinner is drawn for a finger `dy` below where it landed. */
export function pullDistance(dy: number): number {
  const half = Math.max(0, dy) / 2;
  if (half <= PULL_REFRESH_PX) return half;
  return Math.min(PULL_MAX_PX, PULL_REFRESH_PX + (half - PULL_REFRESH_PX) / 2);
}
