"use client";

import { useEffect, useRef, useState } from "react";
import { useCrm } from "@/components/crm/CrmProvider";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HoldDecision } from "@/components/workbench/hold-decision";
import { confirmHold, releaseHold, type HoldOutcome } from "@/lib/hold-actions";
import { holdExpiryLabel } from "@/lib/holds-helpers";
import type { Hold } from "@/lib/types";

/** What the box has found out. Only a pending hold has anything to decide. */
type Found =
  | { state: "loading" | "failed" | "confirmed" | "released" | "missing" }
  | { state: "pending"; hold: Hold };

/** The line the box says in each state that has no hold to decide. */
const SAY = {
  loading: "Getting the hold…",
  failed: "Couldn't load this hold.",
  confirmed: "This hold was already confirmed.",
  released: "This hold was already released.",
  missing: "This hold isn't in your list any more.",
};

/**
 * How long a confirm or release is out before the box can be closed on it. The calendar work behind one can hang, and
 * a box that can't be closed would leave nothing to do but reload.
 */
const PATIENCE_MS = 60_000;

/** What the box says of a hold that is no longer pending. A declined hold and an expired one both had their times released. */
const SETTLED: Record<Exclude<Hold["status"], "pending">, "confirmed" | "released"> = {
  confirmed: "confirmed",
  declined: "released",
  expired: "released",
};

/** The hold in an answer's body, or null when the body isn't a hold the box can show. */
function holdIn(body: unknown): Hold | null {
  if (!body || typeof body !== "object") return null;
  const hold = body as Partial<Hold>;
  const known = hold.status === "pending" || (typeof hold.status === "string" && Object.hasOwn(SETTLED, hold.status));
  return known && typeof hold.prospect_name === "string" && Array.isArray(hold.proposed_times) ? (hold as Hold) : null;
}

/**
 * What GET /api/holds/:id answered. The route answers only the user's own holds, so a 404 is a hold that has gone.
 * Throws when the answer is anything else that isn't a hold: another status, or a body that can't be read as one.
 */
async function foundIn(res: Response): Promise<Found> {
  if (res.status === 404) return { state: "missing" };
  const hold = res.ok ? holdIn(await res.json()) : null;
  if (!hold) throw new Error("Hold unavailable");
  return hold.status === "pending" ? { state: "pending", hold } : { state: SETTLED[hold.status] };
}

interface HoldBoxProps {
  holdId: string; onClose(): void; onChanged(key: string): void; onOpenHolds(): void;
}

function Box({ holdId, onClose, onChanged, onOpenHolds }: HoldBoxProps) {
  const crm = useCrm();
  const [found, setFound] = useState<Found>({ state: "loading" });
  // The box owns the picker's state, as the Holds screen's row does: the time ticked ("" while none is), what is on its
  // way, and why the last try failed.
  const [selectedTime, setSelectedTime] = useState("");
  const [busy, setBusy] = useState<"confirming" | "releasing" | null>(null);
  // The confirm or release that is out has been out a minute: the box can be closed on it now, and says so.
  const [waitedLong, setWaitedLong] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const message = useRef<HTMLHeadingElement>(null);
  // The box itself. Focus on it is on no control of its own.
  const popup = useRef<HTMLDivElement>(null);
  // Whether the box is still on screen. A confirm or release can finish after it has gone: when it was closed once the
  // answer had taken a minute, or when Home itself went first.
  const mounted = useRef(false);
  const loading = found.state === "loading";

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Each confirm or release gets its own minute.
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setWaitedLong(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [busy]);

  // The hold is asked for when the box opens, not taken from the briefing: it may have been confirmed or released on the
  // Holds screen, or booked by the person, since Home loaded, and the box has to say so. A box that has its answer, or
  // its failure, is left as it is.
  useEffect(() => {
    if (!loading) return;
    const abort = new AbortController();
    const { signal } = abort;
    void (async () => {
      // Adopt what the person booked outside Motion first, as the Holds screen does, so a booked meeting never reads as
      // a hold to decide. Best effort: the hold loads all the same, and the hourly check covers it.
      try {
        await fetch("/api/holds/reconcile", { method: "POST", signal });
      } catch {
        // Nothing to say: the hold is still worth showing.
      }
      if (signal.aborted) return;
      try {
        const next = await foundIn(await fetch(`/api/holds/${holdId}`, { signal }));
        // An answer to a request that was dropped (the box closed, or React ran this effect again) ends here.
        if (!signal.aborted) setFound(next);
      } catch {
        // A dropped request is not a failure.
        if (!signal.aborted) setFound({ state: "failed" });
      }
    })();
    return () => abort.abort();
  }, [loading, holdId]);

  // Confirm and Release. What failed is said in the box, which stays open; what worked goes to Home and the box closes.
  // The box stays while one is out (see closeWhenAsked) until it has been out a minute, when it can be closed; and Home
  // itself can go first, when another tab is opened. Either way a decision that worked still tells Home, since the
  // invitation went out or the times came off the calendar, and one that failed says why in a notice, there being no
  // box to say it in. Neither sets anything or closes anything.
  async function decide(hold: Hold, doing: "confirming" | "releasing", run: () => Promise<HoldOutcome>) {
    setBusy(doing);
    setError(null);
    // The picker disables the pressed button while the request is out, and a browser can take focus off a disabled
    // button to the page, where nothing in the box holds it. The title holds it, as on Try again.
    message.current?.focus();
    const outcome = await run();
    if (outcome.ok) {
      onChanged(`hold-${hold.id}`);
      // A confirm whose answer doesn't say how is still a confirmed hold. A release says what it did.
      const note = doing === "confirming" ? outcome.note ?? "Hold confirmed." : outcome.note;
      if (note) crm.notify(note);
      if (mounted.current) onClose();
    } else if (mounted.current) {
      setBusy(null);
      setWaitedLong(false);
      setError(outcome.error);
      // Focus went to the title as the request went out, but it can have left the box since, or landed on the box
      // itself. Unless it is still on the title or one of the box's controls, it comes back to the title.
      const focus = document.activeElement;
      if (!focus || focus === popup.current || !popup.current?.contains(focus)) message.current?.focus();
    } else {
      crm.notify(outcome.error);
    }
  }

  // The owner takes the box away when it is asked to close: by the close button, Escape or a click outside. Not while a
  // confirm or release is out, which can't be called back: closed then, the box would let the hold be opened again and
  // decided a second time beside the first. It closes itself once the answer is in, or gives its buttons back. Once one
  // has been out a minute it can be closed all the same, with its picker still locked: the answer may never come.
  function closeWhenAsked(open: boolean, details: { cancel(): void }) {
    if (open) return;
    // Refused outright, so Base UI doesn't begin to close either.
    if (busy && !waitedLong) details.cancel();
    else onClose();
  }

  function retry() {
    setFound({ state: "loading" });
    // The button goes away with the message it sat beside; focus would fall to the page behind the box.
    message.current?.focus();
  }

  // The one thing each small state offers: Try again when the hold wouldn't load, else Open Holds. While loading there is
  // nothing to do: the hold isn't known yet. A pending hold's own buttons are the picker's.
  const offer = found.state === "loading" || found.state === "pending" ? null : found.state === "failed" ? "Try again" : "Open Holds";

  return (
    <Dialog open onOpenChange={closeWhenAsked}>
      {/* finalFocus is left out on purpose. Base UI then gives focus back to what had it before the box opened, unless
          focus has moved on outside the box as it goes, such as to the button Home focuses in onClose, which stands.
          A finalFocus function would drop that rule (task-box.tsx keeps it by hand, for its hand-over). The close
          button goes while a confirm or release is out, when Escape and a click outside do nothing either, and comes
          back with them once it has been out a minute. */}
      <DialogContent ref={popup} className="motion-home-box" showCloseButton={!busy || waitedLong} initialFocus={message} aria-busy={loading}>
        {/* Live, so a screen reader hears the message change when the answer comes in; focus is on it, not on a button. */}
        <DialogHeader aria-live="polite">
          <DialogTitle ref={message} tabIndex={-1} className="outline-none">
            {found.state === "pending" ? `Hold for ${found.hold.prospect_name}` : SAY[found.state]}
          </DialogTitle>
          {found.state === "pending" && <DialogDescription>{holdExpiryLabel(found.hold.expires_at)}</DialogDescription>}
        </DialogHeader>
        {found.state === "pending" && (
          <HoldDecision
            hold={found.hold}
            busy={busy}
            selectedTime={selectedTime}
            onSelectTime={setSelectedTime}
            // The picker hands over the time it shows ticked, and that is the one confirmed.
            onConfirm={(time) => void decide(found.hold, "confirming", () => confirmHold(found.hold, time))}
            onRelease={() => void decide(found.hold, "releasing", () => releaseHold(found.hold))}
          />
        )}
        {busy && waitedLong && <p className="home-wait" role="status">Still waiting on the calendar. You can close this box.</p>}
        {error && <p className="home-fail" role="alert">{error}</p>}
        {offer && (
          <DialogFooter className="box-actions">
            <button type="button" className="home-btn" onClick={() => (found.state === "failed" ? retry() : onOpenHolds())}>{offer}</button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The box Review hold opens over Home: the hold's own times with Confirm and Release, the picker the Holds screen uses,
 * under the hold's name and when it runs out. When there is nothing to decide, it says why instead: the hold was already
 * confirmed or released, isn't in the list any more, or wouldn't load (with Try again). It checks the calendar for
 * meetings booked outside Motion before it asks for the hold. A confirm or release that works calls `onChanged` with
 * the hold's card key, tells the person what happened, and closes the box; one that fails says why in the box. Focus
 * stays in the box while one is out. The box can't be closed then until it has been out a minute, and says so when it
 * can. If the box or Home has gone when the answer lands, one that worked still reaches `onChanged` and a notice, and
 * one that failed a notice of its own.
 * "Open Holds" calls `onOpenHolds`, and the owner decides what that does to the box. Closing calls `onClose`. Focus
 * moves onto the box's title; as the box closes, Base UI gives focus back to what had it before, unless `onClose` has
 * already put focus somewhere else, which stands.
 */
export function HoldBox(props: HoldBoxProps) {
  // One box per hold. Given another, it starts over with that hold's own lookup and never shows the last one's.
  return <Box key={props.holdId} {...props} />;
}
