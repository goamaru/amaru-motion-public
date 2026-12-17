"use client";

import { useEffect, useId, useState } from "react";
import { ArrowUpRight, ChevronRight, FileText, Sparkles } from "lucide-react";
import { openCrmEmail } from "@/components/crm/api";
import { Skeleton } from "@/components/ui/skeleton";
import type { BriefingData } from "@/lib/briefing";
import { parseFirstAddress } from "@/lib/email-addresses";
import { displayPersonName } from "@/lib/person-names";
import type { DraftSummary } from "@/lib/google-gmail";
import type { AttentionTarget, LaterItem } from "@/lib/home/attention";
import { useOpenTarget } from "./use-open-target";

/** Drafts drawn, and drafts asked of Gmail (each costs a call): a few more than are drawn, so the newest can be picked and "See all drafts" offered. */
const SHOWN = 3;
const ASKED = 5;
/** How long a list of drafts is reused: Home starts over on every visit. */
const KEPT_MS = 60_000;

/** The last request for drafts, answered or still out, and when it was made. */
let kept: { at: number; list: Promise<DraftSummary[]> } | null = null;

/** Forgets the kept drafts, so the next Home asks Gmail again. Opening a draft does this; tests use it to start clean. */
export function resetSavedDraftsCache() {
  kept = null;
}

/**
 * The drafts Gmail lists. A request under a minute old is reused, in flight or answered, so Homes
 * opened one after another share a call. A failed one is dropped, so the next Home tries again.
 */
function loadDrafts(): Promise<DraftSummary[]> {
  if (kept && Date.now() - kept.at < KEPT_MS) return kept.list;
  const entry = {
    at: Date.now(),
    list: fetch(`/api/email/drafts?limit=${ASKED}`).then(async (res) => {
      const drafts: unknown = res.ok ? await res.json() : null;
      if (!Array.isArray(drafts)) throw new Error("Drafts unavailable");
      return drafts as DraftSummary[];
    }),
  };
  kept = entry;
  entry.list.catch(() => {
    if (kept === entry) kept = null;
  });
  return entry.list;
}

/** Asks Gmail for the drafts now. Home calls this as it opens, so the answer is on its way, or in, by the time the side column draws. */
export function prefetchSavedDrafts() {
  void loadDrafts();
}

/** When a draft was saved, as a moment. 0 when its date is missing or unreadable, which sorts it after every real one. */
const savedAt = (draft: DraftSummary) => Date.parse(draft.date) || 0;

/** Who a draft is to: the first recipient's name when the header gives one, else their address. Empty before it has a recipient. */
function recipient(to: string): string {
  const first = parseFirstAddress(to);
  if (!first) return "";
  // "Ellery, Danielle" reads "Danielle Ellery", as the attention cards show names.
  return first.displayName ? displayPersonName(first.displayName) : first.email;
}

/** A saved reply: who it is to, its subject, and that it hasn't been sent. */
function DraftCard({ draft, onOpen }: { draft: DraftSummary; onOpen(): void }) {
  const to = recipient(draft.to);
  return (
    <button type="button" className="continue-card" onClick={onOpen}>
      <span className="continue-type">
        <FileText size={12} aria-hidden="true" />
        {to && <span>{`To ${to}`}</span>}
      </span>
      <strong>{draft.subject.trim() || "(no subject)"}</strong>
      <small>Not sent</small>
      <ChevronRight size={14} aria-hidden="true" />
    </button>
  );
}

/**
 * Unsent replies from Gmail: the three newest, each opening the draft itself, and See all drafts
 * opening Email on its Drafts folder. Loading, none and failed read differently.
 */
function SavedDrafts() {
  // Null until Gmail answers.
  const [drafts, setDrafts] = useState<DraftSummary[] | "failed" | null>(null);

  useEffect(() => {
    let live = true;
    loadDrafts().then(
      (list) => {
        if (live) setDrafts(list);
      },
      () => {
        if (live) setDrafts("failed");
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // Opening a draft, or the whole list, is how one is sent or deleted: Home must not call it Not sent after.
  function leave(open: () => void) {
    resetSavedDraftsCache();
    open();
  }

  const newest = Array.isArray(drafts) ? [...drafts].sort((a, b) => savedAt(b) - savedAt(a)) : [];

  return (
    <div className="home-drafts">
      <h2 className="home-section-title">Saved drafts</h2>
      <p className="saved-draft-note">{"Emails you started but haven't sent."}</p>
      {drafts === null ? (
        <div role="status" aria-busy="true" aria-label="Loading drafts">
          <Skeleton className="home-skel-draft" />
        </div>
      ) : drafts === "failed" ? (
        <p className="home-drafts-state">{"Couldn't load drafts."}</p>
      ) : newest.length === 0 ? (
        <p className="home-drafts-state">No saved drafts.</p>
      ) : (
        <>
          <div className="continue-grid">
            {newest.slice(0, SHOWN).map((draft) => (
              <DraftCard key={draft.draftId} draft={draft} onOpen={() => leave(() => openCrmEmail({ draftId: draft.draftId }))} />
            ))}
          </div>
          {newest.length > SHOWN && (
            <div className="home-drafts-more">
              <button type="button" className="home-link" onClick={() => leave(() => openCrmEmail({ folder: "drafts" }))}>
                See all drafts
                <ChevronRight size={12} aria-hidden="true" />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** What isn't for today, folded away until asked for. Each row opens the list it lives in. */
function WaitingAndLater({ later, onOpen }: { later: LaterItem[]; onOpen(target: AttentionTarget): void }) {
  return (
    <details className="home-later">
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        {/* Screen readers need the spaces; the flex summary doesn't draw them. */}
        Waiting and later{" "}
        <span className="home-count">{later.length}</span>{" "}
        <small>Nothing to do now</small>
      </summary>
      <div className="home-later-body">
        {/* Each row carries its item's key, as a card's button does, so Home can give it focus back when its box closes. */}
        {later.map((item) => (
          <button key={item.key} type="button" className="home-later-row" data-item-key={item.key} onClick={() => onOpen(item.target)}>
            <span className="home-later-title">{item.title}</span>
            {item.when && <span className="home-later-when">{item.when}</span>}
          </button>
        ))}
      </div>
    </details>
  );
}

/**
 * How much the CRM is holding: reminders always, the ones too old for Home when there are any, and
 * suggestions to review when there are any. Each opens the CRM.
 */
function CrmLinks({ counts, older, onOpenCrm }: { counts: Record<string, number>; older: number; onOpenCrm(): void }) {
  const reminders = (counts.your_move ?? 0) + (counts.follow_up ?? 0);
  const suggestions = counts.needs_review ?? 0;
  // The button says where it goes; the count beside it says what is there.
  const remindersId = useId();
  const olderId = useId();
  const ageId = useId();
  return (
    <>
      <div className="home-crm-link">
        <span id={remindersId}>{`${reminders} CRM ${reminders === 1 ? "reminder" : "reminders"}`}</span>
        <button type="button" aria-describedby={remindersId} onClick={onOpenCrm}>
          Open CRM
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </div>
      {older > 0 && (
        <div className="home-crm-link">
          <div>
            <span id={olderId}>{`${older} older CRM ${older === 1 ? "reminder" : "reminders"}`}</span>
            <small id={ageId}>More than two weeks old.</small>
          </div>
          <button type="button" aria-describedby={`${olderId} ${ageId}`} onClick={onOpenCrm}>
            Open CRM
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        </div>
      )}
      {suggestions > 0 && (
        <button type="button" className="home-review-link" onClick={onOpenCrm}>
          <span>
            <Sparkles size={13} aria-hidden="true" />
            {`${suggestions} CRM ${suggestions === 1 ? "suggestion" : "suggestions"} to review`}
          </span>
          <ChevronRight size={13} aria-hidden="true" />
        </button>
      )}
    </>
  );
}

/**
 * The side column beside Needs your attention (below it on phones): saved drafts, what is waiting
 * for later, and the CRM's own counts. The CRM links need the briefing's `followUps`, which is
 * missing when the CRM couldn't load, so then they aren't drawn rather than drawn as zero.
 */
export function HomeSide({ later, followUps, onOpenHold, onOpenTask, onOpenCrm }: {
  later: LaterItem[]; followUps?: BriefingData["followUps"];
  onOpenHold(id: string): void; onOpenTask(id: string): void; onOpenCrm(): void;
}) {
  const open = useOpenTarget({ onOpenHold, onOpenTask, onOpenCrm });

  return (
    <aside className="home-side" aria-label="Other work">
      <SavedDrafts />
      {later.length > 0 && <WaitingAndLater later={later} onOpen={open} />}
      {followUps && <CrmLinks counts={followUps.counts} older={followUps.older} onOpenCrm={onOpenCrm} />}
    </aside>
  );
}
