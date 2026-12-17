import { getOpenSlotsForDay } from "./calendar-busy";
import { HoldValidationError } from "./hold-manager";
import { currentTime } from "./draft-replay";
import type { CreateHoldInput } from "./types";

export class HoldAvailabilityChanged extends Error {}

/** Recheck the reviewed offer immediately before creating calendar events. */
export async function checkHoldAvailability(input: CreateHoldInput): Promise<void> {
  if (!Array.isArray(input.proposed_times) || input.proposed_times.length < 1 || input.proposed_times.length > 10) {
    throw new HoldValidationError("Choose between one and ten meeting times.");
  }
  const windows = input.proposed_times.map((slot) => {
    const start = Date.parse(slot?.start);
    const end = Date.parse(slot?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new HoldValidationError("Every hold needs a valid start and end time.");
    if (start <= currentTime().getTime()) throw new HoldAvailabilityChanged("These meeting times have passed. Find new times before creating holds.");
    return { on: new Date(start), start: input.meeting_mode === "in_person" ? start - 60 * 60_000 : start,
      end: input.meeting_mode === "in_person" ? start + 120 * 60_000 : end };
  });
  for (let i = 0; i < windows.length; i++) {
    if (windows.slice(i + 1).some((other) => windows[i].start < other.end && other.start < windows[i].end)) {
      throw new HoldValidationError("Proposed meeting times must not overlap.");
    }
  }
  // Each option is checked across its own hours, so a breakfast or dinner
  // outside the working day is not mistaken for a conflict.
  const results = await Promise.all(windows.map((window) => getOpenSlotsForDay({
    on: window.on, minDurationMinutes: 15, covering: { start: new Date(window.start), end: new Date(window.end) },
  })));
  if (windows.some((window, index) => !results[index].slots.some((slot) => Date.parse(slot.startIso) <= window.start && Date.parse(slot.endIso) >= window.end))) {
    throw new HoldAvailabilityChanged("Calendar availability changed. Find new times before creating holds.");
  }
}
