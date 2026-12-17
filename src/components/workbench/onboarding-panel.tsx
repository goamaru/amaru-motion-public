"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileText,
  Loader2,
  Paperclip,
  Search,
  ArrowRight,
  Send,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import type { Client, CreateClientInput } from "@/lib/types";
import {
  ENGAGEMENT_TYPES,
  getEngagementCopy,
  buildContractFilename,
  buildOnboardingEmailCopy,
  buildOnboardingEmailPlainText,
  type EngagementType,
} from "@/lib/engagement-copy";
import { BOOKING_LINK_KEY, findSettingValue, type SettingsByCategory } from "@/lib/settings-helpers";
import { useMotionProfile } from "@/lib/use-motion-profile";
import { DUR, EASE } from "@/lib/motion";
import { getOnboardingReadiness } from "@/lib/onboarding-readiness";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

type ClientFilter = "all" | "prospect" | "onboarding" | "active" | "inactive";

const CLIENT_STATUS_LABEL: Record<Client["status"], string> = {
  prospect: "Prospect",
  onboarding: "Onboarding",
  active: "Active",
  inactive: "Inactive",
};

/* ─── Fetch-error + display helpers (mirrors holds-panel.tsx / settings
   -panel.tsx's local convention — every panel owns its own tiny "read the
   API's { error } body" helper rather than sharing one) ──────────────── */

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (
    payload &&
    typeof payload === "object" &&
    "error" in payload &&
    typeof (payload as { error?: unknown }).error === "string"
  ) {
    return (payload as { error: string }).error;
  }
  return fallback;
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  return extractErrorMessage(body, fallback);
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 1) return "just now";
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

/** Textual progress summary for a Recent Clients row — replaces the old
 *  three-icon StepIndicator strip with one quiet line, matching how Holds'
 *  rows favour a text sub-line over icon clusters. */
function clientProgressNote(client: Client): string {
  if (client.status === "active") return "Active client";
  const parts: string[] = [];
  if (client.agreement_generated_at) parts.push("Agreement generated");
  if (client.onboarding_email_sent_at) parts.push("Email sent");
  if (parts.length === 0) return "Not yet contacted";
  return parts.join(" · ");
}

function missingFieldsCopy(fields: string[]): string {
  if (fields.length === 0) return "";
  if (fields.length === 1) return `Add the ${fields[0]} to continue.`;
  return `Add ${fields.slice(0, -1).join(", ")} and ${fields.at(-1)} to continue.`;
}

/* ─── Component ──────────────────────────────────────────────────────── */

export function OnboardingPanel() {
  const { reduced } = useMotionProfile();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<"details" | "preview">("details");
  const [clientSearch, setClientSearch] = useState("");
  const [changingClient, setChangingClient] = useState<string | null>(null);

  /* ── Generator form state — mirrors the design's state model exactly
     (README §"State Management": engType, clientName, clientEmail,
     clientCompany, engFee, engScope, invoiceLink, calLink) ── */
  const [engType, setEngType] = useState<EngagementType>("coaching");
  const [clientName, setClientName] = useState("");
  const [clientEmail, setClientEmail] = useState("");
  const [clientCompany, setClientCompany] = useState("");
  const [engFee, setEngFee] = useState("");
  const [engScope, setEngScope] = useState("");
  const [invoiceLink, setInvoiceLink] = useState("");
  const [calLink, setCalLink] = useState("");
  const calLinkTouchedRef = useRef(false);
  const bookingLinkDefaultRef = useRef<string | null>(null);

  const [bookingLinkError, setBookingLinkError] = useState<string | null>(null);

  // The one DB-backed client this form is currently generating for. Created
  // lazily on the first Download/Send; every later Download/Send for the
  // same in-progress form PATCHes the same record instead of creating a
  // duplicate.
  const [clientId, setClientId] = useState<string | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);

  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);

  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  /* ── Real data: default the Calendar link from the live
     default_booking_link setting (GET /api/settings) — never clobbers a
     value the user already typed. ── */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/settings");
        if (!res.ok) {
          if (!cancelled) setBookingLinkError(await readErrorMessage(res, "Could not load your default booking link"));
          return;
        }
        const settings: SettingsByCategory = await res.json();
        const value = findSettingValue(settings, BOOKING_LINK_KEY);
        if (cancelled || !value || !value.trim()) return;
        bookingLinkDefaultRef.current = value.trim();
        if (!calLinkTouchedRef.current) setCalLink(value.trim());
      } catch (err) {
        if (!cancelled) {
          setBookingLinkError(err instanceof Error ? err.message : "Could not load your default booking link");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* ── Recent clients — the previous build's real, DB-backed client list
     (create/status/delete). The source screen (07-onboarding.png) doesn't
     depict a list — it's a single-engagement generator — but this data has
     no other screen to live on in the 8-screen design, so it survives here
     rather than being silently dropped. ── */
  const [clients, setClients] = useState<Client[] | null>(null);
  const [clientsLoading, setClientsLoading] = useState(true);
  const [clientsError, setClientsError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ClientFilter>("all");
  const [actionError, setActionError] = useState<string | null>(null);

  const fetchClients = useCallback(async () => {
    try {
      const res = await fetch("/api/clients");
      if (!res.ok) {
        setClientsError(await readErrorMessage(res, "Failed to load clients"));
        return;
      }
      setClients(await res.json());
      setClientsError(null);
    } catch (err) {
      setClientsError(err instanceof Error ? err.message : "Failed to load clients");
    } finally {
      setClientsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchClients();
  }, [fetchClients]);

  /* ── Derived, fully-reactive copy (README: "Onboarding is fully reactive
     — every keystroke/selection re-renders the contract name + email
     copy") — cheap pure calls, recomputed each render like the rest of the
     app's inline copy helpers. ── */
  const emailFields = { clientName, engagementType: engType, invoiceLink, calendarLink: calLink };
  const emailCopy = buildOnboardingEmailCopy(emailFields);
  const plainTextEmail = buildOnboardingEmailPlainText(emailFields);
  const contractFilename = buildContractFilename(engType, clientName);
  const readiness = getOnboardingReadiness({
    clientName,
    clientEmail,
    scope: engScope,
    fee: engFee,
    invoiceLink,
    calendarLink: calLink,
  });

  /* ── Client record lifecycle ── */

  function buildClientPayload(): CreateClientInput | null {
    const name = clientName.trim();
    const email = clientEmail.trim();
    if (!name || !email) return null;
    const company = clientCompany.trim();
    return {
      name,
      email,
      notes: company ? `Company: ${company}` : undefined,
      invoice_link: invoiceLink.trim() || undefined,
      scheduling_link: calLink.trim() || undefined,
    };
  }

  // Creates the client on first use, then PATCHes the same record on every
  // later call — so a Download followed by a Send (or a second Download
  // after edits) always targets one consistent row, never a duplicate.
  async function ensureClient(): Promise<string | null> {
    const payload = buildClientPayload();
    if (!payload) {
      setClientError("Add the client's full name and email address first.");
      return null;
    }
    setClientError(null);
    try {
      if (clientId) {
        const res = await fetch(`/api/clients/${clientId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          setClientError(await readErrorMessage(res, "Could not save this client's details"));
          return null;
        }
        return clientId;
      }
      const res = await fetch("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setClientError(await readErrorMessage(res, "Could not create this client"));
        return null;
      }
      const created: Client = await res.json();
      setClientId(created.id);
      void fetchClients();
      return created.id;
    } catch (err) {
      setClientError(err instanceof Error ? err.message : "Could not save this client");
      return null;
    }
  }

  function goToStep(next: "details" | "preview") {
    setStep(next);
    scrollRef.current?.scrollTo({ top: 0 });
  }

  function handleResetForm() {
    if (downloading || sending) return;
    setStep("details");
    setClientId(null);
    setEngType("coaching");
    setClientName("");
    setClientEmail("");
    setClientCompany("");
    setEngFee("");
    setEngScope("");
    setInvoiceLink("");
    calLinkTouchedRef.current = false;
    setCalLink(bookingLinkDefaultRef.current ?? "");
    setClientError(null);
    setDownloadError(null);
    setSendError(null);
    setSent(false);
    setReviewOpen(false);
    setCopied(false);
    setCopyError(null);
  }

  /* ── Contract generation + download (real backend: POST
     /api/clients/:id/agreement, unchanged). Always requests the "coaching"
     template — the only one generic enough for arbitrary scope/fee text;
     recruiting/aifsg are narrower templates this screen's four engagement
     types don't map onto. The download's filename follows the engagement
     -type-driven doc name regardless of the server's own suggested name. ── */
  async function handleDownload() {
    if (downloading || sending) return;
    if (!readiness.agreementReady) {
      setDownloadError(missingFieldsCopy(readiness.missingAgreement));
      return;
    }
    setDownloadError(null);
    setDownloading(true);
    try {
      const id = await ensureClient();
      if (!id) return;
      const res = await fetch(`/api/clients/${id}/agreement`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          template: "coaching",
          scope_of_work: engScope.trim() || undefined,
          fees: engFee.trim() || undefined,
        }),
      });
      if (!res.ok) {
        setDownloadError(await readErrorMessage(res, "Could not generate the contract"));
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = contractFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      void fetchClients();
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : "Could not generate the contract");
    } finally {
      setDownloading(false);
    }
  }

  /* ── Onboarding email — real backend: POST
     /api/clients/:id/onboarding-email, unchanged. custom_body carries the
     exact live-previewed copy so what's sent always matches what's shown. ── */
  async function handleSendEmail(): Promise<boolean> {
    if (downloading || sending) return false;
    if (!readiness.emailReady) {
      setSendError(missingFieldsCopy(readiness.missingEmail));
      return false;
    }
    setSendError(null);
    setSending(true);
    try {
      const id = await ensureClient();
      if (!id) return false;
      const res = await fetch(`/api/clients/${id}/onboarding-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send",
          custom_body: plainTextEmail,
          scope_of_work: engScope.trim(),
          fees: engFee.trim(),
          agreement_filename: contractFilename,
        }),
      });
      if (!res.ok) {
        setSendError(await readErrorMessage(res, "Could not send this email"));
        return false;
      }
      setSent(true);
      window.setTimeout(() => setSent(false), 2500);
      void fetchClients();
      return true;
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not send this email");
      return false;
    } finally {
      setSending(false);
    }
  }

  async function handleCopyEmail() {
    try {
      if (!navigator.clipboard) {
        throw new Error("Clipboard access isn't available here — copy the email manually.");
      }
      await navigator.clipboard.writeText(plainTextEmail);
      setCopyError(null);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : "Could not copy the email");
    }
  }

  /* ── Recent clients actions (preserved from the previous build) ── */

  async function handleMarkActive(id: string) {
    if (changingClient) return;
    setChangingClient(id);
    setActionError(null);
    try {
      const res = await fetch(`/api/clients/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "active" }),
      });
      if (!res.ok) {
        setActionError(await readErrorMessage(res, "Could not update this client"));
        return;
      }
      await fetchClients();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not update this client");
    } finally { setChangingClient(null); }
  }

  async function handleDeleteClient(id: string) {
    if (changingClient) return;
    const client = clients?.find((item) => item.id === id);
    const confirmed = window.confirm(
      `Remove ${client?.name ?? "this client"} from Motion? This cannot be undone.`
    );
    if (!confirmed) return;
    setChangingClient(id);
    setActionError(null);
    try {
      const res = await fetch(`/api/clients/${id}`, { method: "DELETE" });
      if (!res.ok) {
        setActionError(await readErrorMessage(res, "Could not remove this client"));
        return;
      }
      if (id === clientId) setClientId(null);
      await fetchClients();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not remove this client");
    } finally { setChangingClient(null); }
  }

  const visibleClients = (clients ?? []).filter((client) =>
    (filter === "all" || client.status === filter) && `${client.name} ${client.email}`.toLowerCase().includes(clientSearch.trim().toLowerCase())
  );
  const busy = downloading || sending;
  const clientsPhase: "skeleton" | "error" | "content" = clientsLoading
    ? "skeleton"
    : clientsError
      ? "error"
      : "content";

  return (
    <div className="onb-scroll scroll onboarding-workspace" ref={scrollRef}>
      <motion.div
        className="onb-page"
        initial={{ opacity: 0, y: reduced ? 0 : 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
      >
        <header className="hub-workspace-heading"><div><h1>Onboarding</h1><p>Prepare the agreement and welcome email for a new engagement.</p></div></header>
        <nav className="hub-section-nav" aria-label="Onboarding steps">
          <button type="button" aria-pressed={step === "details"} onClick={() => goToStep("details")} disabled={busy}>1 · Engagement details</button>
          <button type="button" aria-pressed={step === "preview"} onClick={() => goToStep("preview")} disabled={busy}>2 · Preview & delivery</button>
        </nav>
            {clientError && (
              <div className="onb-error" role="alert">
                <AlertCircle />
                <span>{clientError}</span>
              </div>
            )}
        <div className="onb-shell">
          {/* ── Form ── */}
          <fieldset className="onb-form" hidden={step !== "details"} disabled={busy}>
            <h2>Engagement details</h2>
            <p className="onb-desc">Add the person, scope, fee, and links. Review everything before sending.</p>

            {clientId && (
              <div className="onb-active-note">
                Editing <strong>{clientName || "this client"}</strong>&apos;s engagement.{" "}
                <button type="button" className="onb-reset-link" onClick={handleResetForm}>
                  Start a new one
                </button>
              </div>
            )}


            <div className="onb-section-kicker onb-section-kicker--first">Engagement type</div>
            <div className="onb-pills" role="group" aria-label="Engagement type">
              {ENGAGEMENT_TYPES.map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={engType === t}
                  className={cn("onb-pill", engType === t && "is-active")}
                  onClick={() => setEngType(t)}
                >
                  {getEngagementCopy(t).pillLabel}
                </button>
              ))}
            </div>

            <div className="onb-section-kicker">Client</div>
            <div className="onb-fields">
              <label className="onb-visible-label">Full name
              <input
                type="text"
                className="onb-input"
                placeholder="Full name"
                aria-label="Full name"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
              />
              </label>
              <label className="onb-visible-label">Email address
              <input
                type="email"
                className="onb-input"
                placeholder="Email address"
                aria-label="Email address"
                value={clientEmail}
                onChange={(e) => setClientEmail(e.target.value)}
              />
              </label>
              <label className="onb-visible-label">Company (optional)
              <input
                type="text"
                className="onb-input"
                placeholder="Company (optional)"
                aria-label="Company (optional)"
                value={clientCompany}
                onChange={(e) => setClientCompany(e.target.value)}
              />
              </label>
            </div>

            <label htmlFor="onb-scope" className="onb-section-kicker">Scope of work</label>
            <textarea
              className="onb-textarea"
              placeholder="Describe the scope of work…"
              id="onb-scope" aria-label="Scope of work"
              rows={4}
              value={engScope}
              onChange={(e) => setEngScope(e.target.value)}
            />

            <label htmlFor="onb-fee" className="onb-section-kicker">Fee</label>
            <input
              type="text"
              className="onb-input"
              placeholder="$2,400 / month · 6 months"
              id="onb-fee" aria-label="Fee"
              value={engFee}
              onChange={(e) => setEngFee(e.target.value)}
            />

            <label className="onb-field-label" htmlFor="onb-invoice-link">
              Invoice link
            </label>
            <input
              id="onb-invoice-link"
              type="text"
              className="onb-input onb-input--mono"
              placeholder="https://…"
              value={invoiceLink}
              onChange={(e) => setInvoiceLink(e.target.value)}
            />

            <label className="onb-field-label" htmlFor="onb-cal-link">
              Calendar link
            </label>
            <input
              id="onb-cal-link"
              type="text"
              className="onb-input onb-input--mono"
              placeholder="https://…"
              value={calLink}
              onChange={(e) => {
                calLinkTouchedRef.current = true;
                setCalLink(e.target.value);
              }}
            />
            {bookingLinkError && (
              <p className="onb-field-hint is-error">{bookingLinkError} — enter it manually.</p>
            )}
            <div className="onb-step-footer"><span>Your draft stays here while you visit other workspaces.</span><button type="button" className="hub-primary-action" onClick={() => goToStep("preview")}>Preview agreement & email <ArrowRight size={15} /></button></div>
          </fieldset>

          {/* ── Generated output ── */}
          <div className="onb-output" hidden={step !== "preview"}>
            <div className="onb-preview-heading"><div><h2>Review your engagement</h2><p>Download the agreement or review the email before sending.</p></div><button type="button" className="hub-secondary-action" onClick={() => goToStep("details")} disabled={busy}>Edit details</button></div>

            {!readiness.identityReady ? (
              <div className="onb-output-empty">
                <span className="onb-contract-icon" aria-hidden="true">
                  <FileText />
                </span>
                <h2>Your agreement and email will appear here</h2>
                <p>{missingFieldsCopy(readiness.missingIdentity)}</p>
              </div>
            ) : (
              <>
                <div className="onb-card onb-contract-card">
                  <div className="onb-contract-row">
                    <span className="onb-contract-icon" aria-hidden="true">
                      <FileText />
                    </span>
                    <div className="onb-contract-text">
                      <div className="onb-contract-title">{contractFilename}</div>
                      <div className="onb-contract-sub">
                        Word document · generated from the scope and fee above
                      </div>
                    </div>
                    <button
                      type="button"
                      className="onb-download-btn"
                      onClick={handleDownload}
                      disabled={!readiness.agreementReady || busy}
                    >
                      {downloading ? <Loader2 className="animate-spin" /> : <Download />}
                      Download
                    </button>
                  </div>
                  {!readiness.agreementReady && (
                    <p className="onb-readiness-hint">
                      {missingFieldsCopy(readiness.missingAgreement)}
                    </p>
                  )}
                  {downloadError && (
                    <div className="onb-error" role="alert">
                      <AlertCircle />
                      <span>{downloadError}</span>
                    </div>
                  )}
                </div>

                <div className="onb-kicker onb-kicker--email">ONBOARDING EMAIL</div>
                <div className="onb-card onb-email-card">
                  <div className="onb-email-row">
                    <span className="onb-email-label">To</span>
                    <span className="onb-email-value">
                      {clientName.trim()}
                      <span className="onb-email-addr">&lt;{clientEmail.trim()}&gt;</span>
                    </span>
                  </div>
                  <div className="onb-email-row">
                    <span className="onb-email-label">Subject</span>
                    <span className="onb-email-value is-subject">{emailCopy.subject}</span>
                  </div>

                  <div className="onb-email-body">
                    <p>{emailCopy.greeting}</p>
                    <p>{emailCopy.intro}</p>
                    <p>{emailCopy.leadIn}</p>
                    <div className="onb-email-steps">
                      {emailCopy.steps.map((step) => (
                        <div key={step.n} className="onb-email-step">
                          <span className="onb-step-num" aria-hidden="true">
                            {step.n}
                          </span>
                          <p className="onb-step-body">
                            <span className="onb-step-title">{step.title}</span> {step.body}{" "}
                            {step.linkHref ? (
                              <a href={step.linkHref} className="onb-email-link" target="_blank" rel="noreferrer">
                                {step.linkLabel}
                              </a>
                            ) : step.n !== 1 ? (
                              <span className="onb-email-link-empty">not set yet</span>
                            ) : null}
                          </p>
                        </div>
                      ))}
                    </div>
                    <p>{emailCopy.closing}</p>
                    <p>{emailCopy.signoff}</p>
                  </div>

                  <div className="onb-email-footer">
                    <button
                      type="button"
                      className="onb-send-btn"
                      onClick={() => setReviewOpen(true)}
                      disabled={!readiness.emailReady || busy}
                    >
                      <Send />
                      {sent ? "Sent" : "Review & send"}
                    </button>
                    <button
                      type="button"
                      className={cn("onb-copy-btn", copied && "is-copied")}
                      onClick={handleCopyEmail}
                      disabled={!readiness.emailReady}
                    >
                      <Copy />
                      {copied ? "Copied" : "Copy"}
                    </button>
                    <span className="onb-attachment-chip" title={contractFilename}>
                      <Paperclip />
                      {contractFilename}
                    </span>
                  </div>
                  {!readiness.emailReady && (
                    <p className="onb-readiness-hint">
                      {missingFieldsCopy(readiness.missingEmail)}
                    </p>
                  )}
                  {sendError && (
                    <div className="onb-error" role="alert">
                      <AlertCircle />
                      <span>{sendError}</span>
                    </div>
                  )}
                  {copyError && (
                    <div className="onb-error" role="alert">
                      <AlertCircle />
                      <span>{copyError}</span>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* ── Recent clients ── */}
        <details className="onb-recent">
          <summary>Client records <span>{clientsLoading ? "Loading…" : `${clients?.length ?? 0} clients`}</span></summary>
          <AnimatePresence mode="wait">
            <motion.div
              key={clientsPhase}
              initial={{ opacity: 0, y: reduced ? 0 : 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
            >
              {clientsPhase === "skeleton" && (
                <div aria-busy="true" aria-label="Loading clients">
                  <Skeleton className="onb-skel-row" />
                  <Skeleton className="onb-skel-row" />
                </div>
              )}

              {clientsPhase === "error" && (
                <div className="onb-error" role="alert">
                  <AlertCircle />
                  <span>{clientsError}</span><button type="button" onClick={() => void fetchClients()}>Try again</button>
                </div>
              )}

              {clientsPhase === "content" && (
                <>
                  <div className="onb-recent-toolbar">
                    <div className="onb-recent-filters" role="group" aria-label="Filter clients">
                      {(["all", "prospect", "onboarding", "active", "inactive"] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          aria-pressed={filter === f}
                          className={cn("onb-recent-filter", filter === f && "is-active")}
                          onClick={() => setFilter(f)}
                        >
                          {f.charAt(0).toUpperCase() + f.slice(1)}
                        </button>
                      ))}
                    </div>
                    <label className="hub-search"><Search size={15} /><input value={clientSearch} onChange={(event) => setClientSearch(event.target.value)} aria-label="Search clients" placeholder="Find a client" /></label>
                  </div>

                  {actionError && (
                    <div className="onb-error" role="alert">
                      <AlertCircle />
                      <span>{actionError}</span>
                    </div>
                  )}

                  {visibleClients.length === 0 ? (
                    <div className="onb-recent-empty"><p>{clientSearch || filter !== "all" ? "No clients match this view." : "No clients yet. Prepare an engagement above to get started."}</p>{(clientSearch || filter !== "all") && <button type="button" className="hub-text-action" onClick={() => { setClientSearch(""); setFilter("all"); }}>Show all clients</button>}</div>
                  ) : (
                    <div className="onb-recent-list">
                      {visibleClients.map((c) => (
                        <div key={c.id} className="onb-recent-row">
                          <div className="onb-recent-body">
                            <div className="onb-recent-name">{c.name}</div>
                            <div className="onb-recent-meta">
                              {c.email} · {clientProgressNote(c)} · Added {timeAgo(c.created_at)}
                            </div>
                          </div>
                          <div className="onb-recent-side">
                            <span className={cn("onb-recent-status", `is-${c.status}`)}>
                              {CLIENT_STATUS_LABEL[c.status]}
                            </span>
                            {c.status === "onboarding" && (
                              <button
                                type="button"
                                className="onb-recent-action is-active"
                                onClick={() => handleMarkActive(c.id)}
                                disabled={Boolean(changingClient) || busy}
                                title="Mark active"
                                aria-label={`Mark ${c.name} active`}
                              >
                                <Check /><span>Mark active</span>
                              </button>
                            )}
                            <button
                              type="button"
                              className="onb-recent-action"
                              onClick={() => handleDeleteClient(c.id)}
                              disabled={Boolean(changingClient) || busy}
                              title="Remove"
                              aria-label={`Remove ${c.name}`}
                            >
                              <X /><span>Remove</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </motion.div>
          </AnimatePresence>
        </details>
      </motion.div>

      <Dialog open={reviewOpen} onOpenChange={(open) => { if (!sending) setReviewOpen(open); }}>
        <DialogContent showCloseButton={!sending} className="gap-0 overflow-hidden rounded-2xl border border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-surface-rgb),0.98)] p-0 text-[var(--t2)] sm:max-w-lg">
          <DialogHeader className="border-b border-[rgba(var(--wb-neutral-rgb),0.08)] px-5 py-4">
            <DialogTitle>Review before sending</DialogTitle>
            <DialogDescription>
              This sends an external email immediately. Confirm the recipient and attachment first.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 px-5 py-4">
            <div className="onb-review-row">
              <span>To</span>
              <strong>{clientName.trim()} &lt;{clientEmail.trim()}&gt;</strong>
            </div>
            <div className="onb-review-row">
              <span>Subject</span>
              <strong>{emailCopy.subject}</strong>
            </div>
            <div className="onb-review-row">
              <span>Attachment</span>
              <strong>{contractFilename}</strong>
            </div>
            {(clientError || sendError) && (
              <div className="onb-error" role="alert">
                <AlertCircle />
                <span>{clientError || sendError}</span>
              </div>
            )}
          </div>
          <DialogFooter className="m-0 flex-row justify-end rounded-none border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-neutral-rgb),0.02)] px-5 py-4">
            <DialogClose
              render={
                <Button type="button" variant="ghost" className="rounded-xl" disabled={sending}>
                  Cancel
                </Button>
              }
            />
            <Button
              type="button"
              className="rounded-xl bg-[rgba(220,38,38,0.18)] text-[var(--red)] hover:bg-[rgba(220,38,38,0.26)]"
              disabled={sending}
              onClick={async () => {
                if (await handleSendEmail()) setReviewOpen(false);
              }}
            >
              {sending ? <Loader2 className="animate-spin" /> : <Send />}
              {sending ? "Sending…" : "Send onboarding email"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
