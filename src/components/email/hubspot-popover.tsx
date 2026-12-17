"use client";

import { useRef, useState } from "react";
import {
  AlertCircle,
  Briefcase,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Mail,
  Phone,
  Sparkles,
  UserPlus,
} from "lucide-react";
import { getInitials, deriveCompanyFromEmail } from "@/lib/email-inbox-helpers";
import { usePopoverRoom } from "./use-popover-room";

// hubspot-sidebar.tsx fetches a full ContactProfile (contact + up to 3 deals +
// recent activity) from /api/integrations/hubspot/contact. This popover is
// presentational only: the parent (Task 8) owns that fetch/state and passes
// down a single summarized deal (stage/amount/lifecycle/lastActivity) to
// match the source design's 2x2 grid, plus the log-to-HubSpot state that the
// parent already tracks via handleLogThreadToHubSpot.
//
// Revision (more-expand): product decision is "source look + keep access" —
// the grid/avatar/actions above stay pixel-identical to the source design as
// the permanent default. The richer data the sidebar also shows (every deal,
// the recent-activity feed, and a few extra contact fields) is now
// reachable via an optional, default-collapsed "Show more" toggle instead of
// being dropped. `HubSpotPopoverDeal`/`HubSpotPopoverActivity` intentionally
// mirror hubspot-sidebar.tsx's own local `HubSpotDeal`/`HubSpotActivity`
// field names 1:1 (id/name/stage/amount/closeDate/hubspotUrl and
// id/type/subject/body/timestamp) so Task 8 can pass `profile.deals` /
// `profile.recentActivity` straight through with no remapping. Like the
// sidebar, these are local structural copies rather than importing from
// `@/lib/hubspot` (a server-side module with real API calls/secrets) — see
// task-6-report.md's "Revision: more-expand" section for the discrepancy
// note (the server type also has a `pipeline` field, unused by any UI).
export interface HubSpotPopoverDeal {
  id: string;
  name: string;
  stage: string;
  amount: number | null;
  closeDate: string | null;
  hubspotUrl: string;
}

export interface HubSpotPopoverActivity {
  id: string;
  type: "email" | "note" | "call" | "meeting" | "task";
  subject: string;
  body: string;
  timestamp: string;
}

// Associations section (Task 8 owns the fetch/search/selection state; this
// component only renders it). Refs are intentionally minimal — just enough
// to render a row and a selection key — not the full HubSpot contact/company/deal
// records used elsewhere in this file.
type HubSpotAssocContact = { id: string; name: string; email: string | null };
type HubSpotAssocCompany = { id: string; name: string; domain: string | null };
type HubSpotAssocDeal = { id: string; name: string; stage: string };
export interface HubSpotEmailParticipant {
  email: string;
  name: string;
  contactId?: string;
  status: "matching" | "matched" | "missing" | "error";
}

/** Someone HubSpot doesn't have — or couldn't look up — can be ticked: logging
 * creates them (or reuses their existing record) and links them. Matched people
 * are always linked automatically, so their rows stay fixed. */
export function canAddParticipant(participant: HubSpotEmailParticipant): boolean {
  return participant.status === "missing" || participant.status === "error";
}

export interface HubSpotPopoverProps {
  open: boolean;
  senderName: string;
  senderEmail: string;
  /** `profile.found` from the parent's fetch — `false` means the sender isn't a HubSpot
   * contact yet (renders the "Add to HubSpot" CTA instead of the empty grid); `undefined`
   * (no profile fetched, or the fetch failed — see `error`) keeps the grid as-is. */
  found?: boolean;
  deal?: { stage?: string; amount?: string; lifecycle?: string; lastActivity?: string };
  /** Full deals list (sidebar's `profile.deals`) — optional; powers the "Show more" expand only. */
  deals?: HubSpotPopoverDeal[];
  /** Recent-activity feed (sidebar's `profile.recentActivity`) — optional; "Show more" expand only. */
  recentActivity?: HubSpotPopoverActivity[];
  /** Extra contact fields the sidebar fetches beyond the grid above — optional; "Show more" expand only. */
  contact?: { jobTitle?: string; phone?: string; createDate?: string };
  logging: boolean;
  logResult: string | null;
  /** Set when the parent's profile fetch (or create-contact call) failed — a non-OK response
   * or thrown/network error, never swallowed. Rendered instead of the grid/CTA so a fetch
   * failure never looks like "connected, no data". */
  error?: string | null;
  creatingContact?: boolean;
  onLog: () => void;
  /** Emails in the open conversation, drafts excluded. Above one, Log covers the thread. */
  threadEmailCount?: number;
  onOpenInHubSpot: () => void;
  onCreateContact?: () => void;
  onClose: () => void;
  /** Associations section: open/closed state and its toggle, owned by the parent (Task 8)
   * like `expanded` above is owned locally — this one lives in the parent because the
   * search/selection state underneath it does too. */
  associationsOpen: boolean;
  onToggleAssociations: () => void;
  /** Company/deals already known to be associated with this contact — shown ahead of
   * search results in their respective groups, deduped against `companyResults`/`dealResults`. */
  preListedCompany?: HubSpotAssocCompany;
  preListedDeals?: HubSpotAssocDeal[];
  /** Selected association keys, formatted `"<objectType>:<id>"` (e.g. `"company:123"`). */
  selectedAssociationIds: Set<string>;
  onToggleAssociation: (objectType: "contact" | "company" | "deal", id: string) => void;
  /** Associations search box — value/handler owned by the parent (debounced fetch lives there). */
  assocQuery: string;
  onAssocQueryChange: (value: string) => void;
  assocSearching?: boolean;
  assocSearchError?: string | null;
  contactResults?: HubSpotAssocContact[];
  /** Other non-owner people found directly in the email's From/To/CC fields. */
  emailParticipants?: HubSpotEmailParticipant[];
  emailParticipantError?: string | null;
  /** Addresses of participants ticked to be added to HubSpot when the email is logged. */
  participantsToAdd: Set<string>;
  onToggleParticipantToAdd: (email: string) => void;
  companyResults?: HubSpotAssocCompany[];
  dealResults?: HubSpotAssocDeal[];
  creatingCompany?: boolean;
  onCreateCompany: (name: string) => void;
  createCompanyError?: string | null;
  /** AI-suggested tagging: asks the assistant which of the listed records this
   * email relates to and pre-ticks them. A suggestion is only ever a pre-tick —
   * the user still confirms before Log writes anything to the CRM. */
  onSuggest: () => void;
  suggesting?: boolean;
  suggestError?: string | null;
  /** Reason per suggested row, keyed `"<objectType>:<id>"`. */
  suggestReasons?: Record<string, string>;
}

const ACTIVITY_ICONS = {
  email: Mail,
  note: Briefcase,
  call: Phone,
  meeting: Calendar,
  task: CheckCircle2,
} as const;

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

// For past, "how long ago" timestamps (activity feed only — mirrors
// hubspot-sidebar.tsx's formatRelativeDate exactly).
function formatRelativeDate(dateStr: string): string {
  const d = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// For absolute reference dates that may be in the future (deal close date)
// or are just a fixed point in time (contact create date) — relative "Xd
// ago" phrasing would misread for these, so format as a plain calendar date.
function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function HubSpotPopover(props: HubSpotPopoverProps) {
  const [expanded, setExpanded] = useState(false);
  const popRef = useRef<HTMLDivElement>(null);
  usePopoverRoom(popRef, props.open);

  if (!props.open) return null;
  const company = deriveCompanyFromEmail(props.senderEmail);
  const d = props.deal ?? {};
  const deals = props.deals ?? [];
  const recentActivity = props.recentActivity ?? [];
  const contact = props.contact ?? {};
  const emailParticipants = props.emailParticipants ?? [];
  const isTickedToAdd = (participant: HubSpotEmailParticipant) =>
    canAddParticipant(participant) && props.participantsToAdd.has(participant.email);
  const associationCount =
    (props.found !== false ? 1 : 0) +
    emailParticipants.filter(
      (participant) => participant.status === "matched" || isTickedToAdd(participant)
    ).length +
    props.selectedAssociationIds.size;
  const hasMore =
    deals.length > 0 ||
    recentActivity.length > 0 ||
    Boolean(contact.jobTitle || contact.phone || contact.createDate);

  return (
    <>
      <div style={{ position: "fixed", inset: 0, zIndex: 59 }} onClick={props.onClose} aria-hidden />
      <div className="email-pop" role="dialog" aria-label="HubSpot" ref={popRef}>
        <div className="email-pop-head">
          <span className="hs-accent">HubSpot</span>
          <span className="hs-status"><span className="dot" /> Connected</span>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <span className="read-av" aria-hidden>{getInitials(props.senderName || props.senderEmail)}</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontFamily: "var(--font-serif)", fontSize: 14, color: "var(--t1)" }}>{props.senderName}</div>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--t4)" }}>
              {company ? `${company} · ` : ""}{props.senderEmail}
            </div>
          </div>
        </div>

        {props.error ? (
          // Fetch (or create-contact) failed — must look different from both the
          // normal grid and the "not a contact" CTA below, not silently blend in.
          <div className="hs-error" role="alert">
            <AlertCircle size={13} aria-hidden />
            <span>{props.error}</span>
          </div>
        ) : props.found === false ? (
          // Fetch succeeded; sender just isn't a HubSpot contact yet.
          <div className="hs-add">
            <p className="hs-add-copy">
              <strong>{props.senderEmail}</strong> isn&apos;t in HubSpot yet.
            </p>
            <button
              type="button"
              className="act-btn ai"
              onClick={props.onCreateContact}
              disabled={props.creatingContact}
            >
              {props.creatingContact ? <Loader2 className="animate-spin" size={13} /> : <UserPlus size={13} />}
              {props.creatingContact ? "Adding…" : "Add to HubSpot"}
            </button>
          </div>
        ) : (
          <div className="hs-grid">
            <div className="hs-cell"><div className="k">Deal stage</div><div className="v">{d.stage ?? "—"}</div></div>
            <div className="hs-cell"><div className="k">Amount</div><div className="v">{d.amount ?? "—"}</div></div>
            <div className="hs-cell"><div className="k">Lifecycle</div><div className="v">{d.lifecycle ?? "—"}</div></div>
            <div className="hs-cell"><div className="k">Last activity</div><div className="v">{d.lastActivity ?? "—"}</div></div>
          </div>
        )}

        {hasMore && (
          <>
            <button
              type="button"
              className="hs-more"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              {expanded ? "Show less" : "Show more"}
            </button>

            {expanded && (
              <div className="hs-more-content">
                {(contact.jobTitle || contact.phone || contact.createDate) && (
                  <div className="hs-more-section">
                    <div className="hs-more-label">Contact</div>
                    <div className="hs-grid">
                      {contact.jobTitle && (
                        <div className="hs-cell"><div className="k">Job title</div><div className="v">{contact.jobTitle}</div></div>
                      )}
                      {contact.phone && (
                        <div className="hs-cell"><div className="k">Phone</div><div className="v">{contact.phone}</div></div>
                      )}
                      {contact.createDate && (
                        <div className="hs-cell"><div className="k">Created</div><div className="v">{formatDate(contact.createDate)}</div></div>
                      )}
                    </div>
                  </div>
                )}

                {deals.length > 0 && (
                  <div className="hs-more-section">
                    <div className="hs-more-label">Deals ({deals.length})</div>
                    {deals.map((deal) => (
                      <a
                        key={deal.id}
                        href={deal.hubspotUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hs-deal-row"
                      >
                        <div style={{ minWidth: 0 }}>
                          <div className="nm">{deal.name}</div>
                          <div className="meta">
                            {deal.stage}
                            {deal.closeDate ? ` · closes ${formatDate(deal.closeDate)}` : ""}
                          </div>
                        </div>
                        {deal.amount !== null && <span className="amt">{formatCurrency(deal.amount)}</span>}
                      </a>
                    ))}
                  </div>
                )}

                {recentActivity.length > 0 && (
                  <div className="hs-more-section">
                    <div className="hs-more-label">Recent activity</div>
                    {recentActivity.map((activity) => {
                      const Icon = ACTIVITY_ICONS[activity.type] ?? Mail;
                      return (
                        <div key={activity.id} className="hs-activity-row">
                          <Icon size={12} aria-hidden />
                          <div style={{ minWidth: 0 }}>
                            <div className="txt">{activity.subject}</div>
                            <div className="ts">{formatRelativeDate(activity.timestamp)}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {(props.found !== false || emailParticipants.length > 0) && (
          <div className="hs-assoc">
            <button type="button" className="hs-more" aria-expanded={props.associationsOpen} onClick={props.onToggleAssociations}>
              {props.associationsOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              Associations{associationCount ? ` (${associationCount})` : ""}
            </button>
            {props.associationsOpen && (
              <div className="hs-assoc-body">
                <input className="hs-assoc-search" placeholder="Search contacts, companies & deals…" value={props.assocQuery}
                  onChange={(e) => props.onAssocQueryChange(e.target.value)} aria-label="Search contacts, companies, and deals" />
                {props.assocSearchError && (
                  <div className="hs-error" role="alert"><AlertCircle size={13} aria-hidden /><span>{props.assocSearchError}</span></div>
                )}
                {props.emailParticipantError && (
                  <div className="hs-error" role="alert"><AlertCircle size={13} aria-hidden /><span>{props.emailParticipantError}</span></div>
                )}
                <div className="hs-assoc-suggest">
                  <button type="button" className="act-btn ai" onClick={props.onSuggest} disabled={props.suggesting}>
                    {props.suggesting ? <Loader2 className="animate-spin" size={13} /> : <Sparkles size={13} />}
                    {props.suggesting ? "Thinking…" : "Suggest tags"}
                  </button>
                  {props.suggestError && (
                    <div className="hs-error" role="alert"><AlertCircle size={13} aria-hidden /><span>{props.suggestError}</span></div>
                  )}
                </div>
                {props.found !== false && (
                  <label className="hs-assoc-row is-fixed">
                    <input type="checkbox" checked readOnly disabled />
                    <span className="nm">{props.senderName || props.senderEmail}</span>
                    <span className="tag">On this email</span>
                  </label>
                )}
                {emailParticipants.length > 0 && (
                  <div className="hs-assoc-group">
                    <div className="hs-more-label">People in this thread</div>
                    {emailParticipants.map((participant) => {
                      const addable = canAddParticipant(participant);
                      const ticked = isTickedToAdd(participant);
                      return (
                        <label
                          key={participant.email}
                          className={`hs-assoc-row${addable ? "" : " is-fixed"}`}
                          title={addable ? "Tick to add to HubSpot and link to the emails they're on when you log it" : undefined}
                        >
                          <input
                            type="checkbox"
                            checked={participant.status === "matched" || ticked}
                            readOnly={!addable}
                            disabled={!addable}
                            onChange={addable ? () => props.onToggleParticipantToAdd(participant.email) : undefined}
                          />
                          <span className="nm">{participant.name}</span>
                          <span className="meta">{participant.email}</span>
                          <span className="tag">
                            {participant.status === "matching"
                              ? "Finding…"
                              : participant.status === "matched"
                                ? "Contact"
                                : ticked
                                  ? "Added on log"
                                  : participant.status === "missing"
                                    ? "Not in HubSpot"
                                    : "Lookup failed"}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
                {(props.contactResults ?? []).length > 0 && (
                  <div className="hs-assoc-group">
                    <div className="hs-more-label">Contacts</div>
                    {(props.contactResults ?? []).map((contact) => {
                      const why = props.suggestReasons?.[`contact:${contact.id}`];
                      return (
                        <label key={contact.id} className={`hs-assoc-row${why ? " is-suggested" : ""}`} title={why || undefined}>
                          <input type="checkbox" checked={props.selectedAssociationIds.has(`contact:${contact.id}`)}
                            onChange={() => props.onToggleAssociation("contact", contact.id)} />
                          <span className="nm">{contact.name}</span>
                          {why && <span className="why"><Sparkles size={10} aria-hidden /> {why}</span>}
                          {contact.email && <span className="meta">{contact.email}</span>}
                        </label>
                      );
                    })}
                  </div>
                )}
                {(() => {
                  const companies = [
                    ...(props.preListedCompany ? [props.preListedCompany] : []),
                    ...(props.companyResults ?? []).filter((c) => c.id !== props.preListedCompany?.id),
                  ];
                  return companies.length ? (
                    <div className="hs-assoc-group">
                      <div className="hs-more-label">Companies</div>
                      {companies.map((c) => {
                        const why = props.suggestReasons?.[`company:${c.id}`];
                        return (
                          <label key={c.id} className={`hs-assoc-row${why ? " is-suggested" : ""}`} title={why || undefined}>
                            <input type="checkbox" checked={props.selectedAssociationIds.has(`company:${c.id}`)}
                              onChange={() => props.onToggleAssociation("company", c.id)} />
                            <span className="nm">{c.name}</span>
                            {why && <span className="why"><Sparkles size={10} aria-hidden /> {why}</span>}
                            {c.domain && <span className="meta">{c.domain}</span>}
                          </label>
                        );
                      })}
                    </div>
                  ) : null;
                })()}
                {(() => {
                  const preDeals = props.preListedDeals ?? [];
                  const deals = [...preDeals, ...(props.dealResults ?? []).filter((d) => !preDeals.some((p) => p.id === d.id))];
                  return deals.length ? (
                    <div className="hs-assoc-group">
                      <div className="hs-more-label">Deals</div>
                      {deals.map((d) => {
                        const why = props.suggestReasons?.[`deal:${d.id}`];
                        return (
                          <label key={d.id} className={`hs-assoc-row${why ? " is-suggested" : ""}`} title={why || undefined}>
                            <input type="checkbox" checked={props.selectedAssociationIds.has(`deal:${d.id}`)}
                              onChange={() => props.onToggleAssociation("deal", d.id)} />
                            <span className="nm">{d.name}</span>
                            {why && <span className="why"><Sparkles size={10} aria-hidden /> {why}</span>}
                            {d.stage && <span className="meta">{d.stage}</span>}
                          </label>
                        );
                      })}
                    </div>
                  ) : null;
                })()}
                {props.assocQuery.trim() && !props.assocSearching && (props.companyResults ?? []).length === 0 && (
                  <div className="hs-assoc-create">
                    <button type="button" className="act-btn ai" onClick={() => props.onCreateCompany(props.assocQuery.trim())} disabled={props.creatingCompany}>
                      {props.creatingCompany ? <Loader2 className="animate-spin" size={13} /> : <UserPlus size={13} />}
                      {props.creatingCompany ? "Creating…" : `Create company "${props.assocQuery.trim()}"`}
                    </button>
                    {props.createCompanyError && (
                      <div className="hs-error" role="alert"><AlertCircle size={13} aria-hidden /><span>{props.createCompanyError}</span></div>
                    )}
                  </div>
                )}
                {props.assocSearching && <div className="hs-assoc-loading">Searching…</div>}
              </div>
            )}
          </div>
        )}

        {props.logResult && <div style={{ fontSize: 11, color: "var(--t3)", marginBottom: 8 }}>{props.logResult}</div>}

        <div style={{ display: "flex", gap: 8 }}>
          <button className="act-btn ai" style={{ flex: 1, justifyContent: "center" }} disabled={props.logging || !props.senderEmail} onClick={props.onLog}>
            {props.logging ? <Loader2 className="animate-spin" size={13} /> : <Building2 size={13} />}{" "}
            {(props.threadEmailCount ?? 1) > 1
              ? `Log thread to HubSpot (${props.threadEmailCount} emails)`
              : "Log email to HubSpot"}
          </button>
          <button className="act-btn" onClick={props.onOpenInHubSpot}><ExternalLink size={13} /> Open</button>
        </div>
      </div>
    </>
  );
}
