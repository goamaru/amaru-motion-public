"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  Building2,
  Calendar,
  Check,
  Clock,
  Copy,
  MapPin,
  Video,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { MeetingTypesEditor } from "@/components/workbench/meeting-types-editor";
import { useMotionProfile } from "@/lib/use-motion-profile";
import { DUR, EASE } from "@/lib/motion";
import { getInitials } from "@/lib/email-inbox-helpers";
import { redirectToGoogleReconnect } from "@/lib/google-reauth-client";
import {
  ABOUT_YOU_MAX_WORDS,
  countWords,
  parseSharedLinks,
  validateAboutYou,
  type SharedLink,
} from "@/lib/about-you";
import { DEFAULT_SIGNATURE, loadSignature, saveSignature } from "@/lib/email-signature";
import {
  ABOUT_YOU_LINKS_KEY,
  ABOUT_YOU_TEXT_KEY,
  ASSISTANT_MEMORY_KEY,
  ASSISTANT_VOICE_KEY,
  BOOKING_LINK_KEY,
  DRAFT_VOICE_EXAMPLES_KEY,
  DRAFT_WRITER_EFFORT_KEY,
  DRAFT_WRITER_ENABLED_KEY,
  EMAIL_FROM_NAME_KEY,
  FIREFLIES_KEYS,
  GOOGLE_MAPS_KEYS,
  ZOOM_KEYS,
  findSettingValue,
  googleCalendarStatusFromResponse,
  isIntegrationConnected,
  parseBooleanSetting,
  withUpdatedSettingValue,
  type GoogleCalendarStatus,
  type SettingsByCategory,
} from "@/lib/settings-helpers";

/* ─── Fetch-error helpers (mirrors holds-panel.tsx's local convention —
   every panel owns its own tiny "read the API's { error } body" helper
   rather than sharing one, so no panel depends on another's internals) ── */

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

/* The new writer's keys have no row until their first save, and
   withUpdatedSettingValue only changes rows that exist, so add the row here. */
function withSavedSettingValue(
  settings: SettingsByCategory | null,
  key: string,
  value: string
): SettingsByCategory | null {
  if (!settings || findSettingValue(settings, key) !== undefined) {
    return withUpdatedSettingValue(settings, key, value);
  }
  return { ...settings, email: [...(settings.email ?? []), { key, value }] };
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  return extractErrorMessage(body, fallback);
}

const SETTINGS_SECTIONS = [
  ["profile", "Profile"], ["email", "Email"], ["scheduling", "Scheduling"],
  ["assistant", "Assistant"], ["connections", "Connections"],
] as const;
type SettingsSection = typeof SETTINGS_SECTIONS[number][0];

type Phase = "skeleton" | "error" | "content";

/* ─── Component ──────────────────────────────────────────────────────── */

export function SettingsPanel() {
  const { data: session } = useSession();
  const { reduced } = useMotionProfile();
  const [section, setSection] = useState<SettingsSection>("profile");
  const [editingBooking, setEditingBooking] = useState(false);
  const [bookingDraft, setBookingDraft] = useState("");
  const [savingBooking, setSavingBooking] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);

  const [settings, setSettings] = useState<SettingsByCategory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [savingKeys, setSavingKeys] = useState<Set<string>>(new Set());
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const [editingProfile, setEditingProfile] = useState(false);
  const [profileDraft, setProfileDraft] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [signature, setSignature] = useState(DEFAULT_SIGNATURE);
  const [editingSignature, setEditingSignature] = useState(false);
  const [signatureDraft, setSignatureDraft] = useState("");

  const [editingWritingVoice, setEditingWritingVoice] = useState(false);
  const [writingVoiceDraft, setWritingVoiceDraft] = useState("");
  const [savingWritingVoice, setSavingWritingVoice] = useState(false);
  const [writingVoiceError, setWritingVoiceError] = useState<string | null>(null);
  const [writingVoiceSaved, setWritingVoiceSaved] = useState(false);

  const [editingAboutYou, setEditingAboutYou] = useState(false);
  const [aboutYouTextDraft, setAboutYouTextDraft] = useState("");
  const [aboutYouLinksDraft, setAboutYouLinksDraft] = useState<SharedLink[]>([]);
  const [savingAboutYou, setSavingAboutYou] = useState(false);
  const [aboutYouError, setAboutYouError] = useState<string | null>(null);
  const [aboutYouSaved, setAboutYouSaved] = useState(false);

  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const [calendarStatus, setCalendarStatus] = useState<GoogleCalendarStatus | "checking">(
    "checking"
  );
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  // HubSpot's credential can come from the settings table OR from
  // process.env.HUBSPOT_ACCESS_TOKEN (see getAccessToken in src/lib/hubspot.ts),
  // and the env fallback is invisible to GET /api/settings. Deriving "connected"
  // from the settings payload therefore reports a working HubSpot as
  // disconnected. Ask the server the same question Email asks instead.
  const [hubspotStatus, setHubspotStatus] = useState<"checking" | "connected" | "disconnected" | "error">(
    "checking"
  );
  const [hubspotError, setHubspotError] = useState<string | null>(null);

  /* ─── Load: settings, signature (localStorage), Google Calendar status ── */

  const fetchSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/settings");
      if (!res.ok) {
        setError(await readErrorMessage(res, "Failed to load settings"));
        return;
      }
      setSettings(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load settings");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  useEffect(() => {
    setSignature(loadSignature());
  }, []);

  // Google Calendar has no settings-table credential — its "Connected"
  // status is the same live auth/session state Email already surfaces via
  // requiresGoogleReconnect (email-inbox.tsx), checked here the same way:
  // make the real call, read the real reauth signal.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/calendar/today");
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        const status = googleCalendarStatusFromResponse(res.ok, body);
        setCalendarStatus(status);
        setCalendarError(
          status === "error" ? extractErrorMessage(body, "Could not check Google Calendar") : null
        );
      } catch (err) {
        if (cancelled) return;
        setCalendarStatus("error");
        setCalendarError(err instanceof Error ? err.message : "Could not check Google Calendar");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Authoritative HubSpot status: GET /api/integrations/hubspot -> { configured },
  // which calls isHubSpotConfigured() server-side and so honours the env fallback.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/integrations/hubspot");
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) {
          setHubspotStatus("error");
          setHubspotError(extractErrorMessage(body, "Could not check HubSpot"));
          return;
        }
        setHubspotStatus(body?.configured ? "connected" : "disconnected");
        setHubspotError(null);
      } catch (err) {
        if (cancelled) return;
        setHubspotStatus("error");
        setHubspotError(err instanceof Error ? err.message : "Could not check HubSpot");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* ─── Derived display values ─────────────────────────────────────── */

  const sessionName = session?.user?.name ?? null;
  const sessionEmail = session?.user?.email ?? "";
  const fromNameSetting = findSettingValue(settings, EMAIL_FROM_NAME_KEY);
  const displayName = (fromNameSetting && fromNameSetting.trim()) || sessionName || "Arturo Natella";
  const initials = getInitials(displayName || sessionEmail);

  const bookingLink = findSettingValue(settings, BOOKING_LINK_KEY) ?? "";
  const writingVoiceExamples =
    findSettingValue(settings, DRAFT_VOICE_EXAMPLES_KEY) ?? "";
  const writingVoiceExampleCount = writingVoiceExamples.trim()
    ? writingVoiceExamples.split(/^\s*---\s*$/m).filter((example) => example.trim()).length
    : 0;
  const memoryEnabled = parseBooleanSetting(findSettingValue(settings, ASSISTANT_MEMORY_KEY), true);
  const voiceEnabled = parseBooleanSetting(findSettingValue(settings, ASSISTANT_VOICE_KEY), true);

  const aboutYouText = findSettingValue(settings, ABOUT_YOU_TEXT_KEY) ?? "";
  const aboutYouLinksValue = findSettingValue(settings, ABOUT_YOU_LINKS_KEY) ?? "[]";
  const aboutYouLinks = parseSharedLinks(aboutYouLinksValue);
  const aboutYouWords = countWords(aboutYouText);
  const aboutYouEmpty = !aboutYouText.trim() && aboutYouLinks.length === 0;
  const draftWriterEnabled = parseBooleanSetting(findSettingValue(settings, DRAFT_WRITER_ENABLED_KEY), false);
  const draftWriterEffort =
    findSettingValue(settings, DRAFT_WRITER_EFFORT_KEY) === "medium" ? "medium" : "low";

  const firefliesConnected = isIntegrationConnected(settings, FIREFLIES_KEYS);
  const zoomConnected = isIntegrationConnected(settings, ZOOM_KEYS);
  const mapsConnected = isIntegrationConnected(settings, GOOGLE_MAPS_KEYS);

  const phase: Phase = loading ? "skeleton" : error && !settings ? "error" : "content";

  /* ─── Actions ─────────────────────────────────────────────────────── */

  // Optimistic flip + revert-with-visible-error on failure (never a *silent*
  // revert — the row always shows why, per the task's hard rule).
  async function handleToggle(key: string, currentValue: boolean) {
    await saveChoice(key, currentValue ? "false" : "true", currentValue ? "true" : "false");
  }

  async function saveChoice(key: string, nextValue: string, prevValue: string) {
    if (savingKeys.has(key)) return;

    setSettings((prev) => withSavedSettingValue(prev, key, nextValue));
    setSavingKeys((prev) => new Set(prev).add(key));
    setRowErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates: [{ key, value: nextValue }] }),
      });
      if (!res.ok) {
        const message = await readErrorMessage(res, "Could not save this preference");
        setSettings((prev) => withSavedSettingValue(prev, key, prevValue));
        setRowErrors((prev) => ({ ...prev, [key]: message }));
        return;
      }
      // Apply the now-confirmed value locally rather than replacing the
      // whole payload with the response: a second toggle flipped while this
      // request was in flight would already have applied its own optimistic
      // update, and overwriting wholesale here could momentarily clobber it
      // with the pre-request server state for that other key.
      setSettings((prev) => withSavedSettingValue(prev, key, nextValue));
    } catch (err) {
      setSettings((prev) => withSavedSettingValue(prev, key, prevValue));
      setRowErrors((prev) => ({
        ...prev,
        [key]: err instanceof Error ? err.message : "Could not save this preference",
      }));
    } finally {
      setSavingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }

  function openProfileEdit() {
    setProfileDraft(displayName);
    setProfileError(null);
    setEditingProfile(true);
  }

  function openAboutYouEdit() {
    setAboutYouTextDraft(aboutYouText);
    setAboutYouLinksDraft(aboutYouLinks);
    setAboutYouError(null);
    setAboutYouSaved(false);
    setEditingAboutYou(true);
  }

  function updateAboutYouLink(index: number, patch: Partial<SharedLink>) {
    setAboutYouLinksDraft((prev) => prev.map((link, i) => (i === index ? { ...link, ...patch } : link)));
  }

  async function handleSaveAboutYou() {
    if (savingAboutYou) return;
    const text = aboutYouTextDraft.trim();
    const links = aboutYouLinksDraft
      .map((link) => ({ label: link.label.trim(), url: link.url.trim() }))
      .filter((link) => link.label || link.url);
    const problem = validateAboutYou({ text, links });
    if (problem) {
      setAboutYouError(problem);
      return;
    }

    setSavingAboutYou(true);
    setAboutYouError(null);
    const linksValue = JSON.stringify(links);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          updates: [
            { key: ABOUT_YOU_TEXT_KEY, value: text },
            { key: ABOUT_YOU_LINKS_KEY, value: linksValue },
          ],
        }),
      });
      if (!res.ok) {
        setAboutYouError(await readErrorMessage(res, "Could not save About you"));
        return;
      }
      setSettings((prev) =>
        withSavedSettingValue(withSavedSettingValue(prev, ABOUT_YOU_TEXT_KEY, text), ABOUT_YOU_LINKS_KEY, linksValue)
      );
      setEditingAboutYou(false);
      setAboutYouSaved(true);
    } catch (err) {
      setAboutYouError(err instanceof Error ? err.message : "Could not save About you");
    } finally {
      setSavingAboutYou(false);
    }
  }

  function openWritingVoiceEdit() {
    setWritingVoiceDraft(writingVoiceExamples);
    setWritingVoiceError(null);
    setWritingVoiceSaved(false);
    setEditingWritingVoice(true);
  }

  async function handleSaveWritingVoice() {
    if (savingWritingVoice) return;
    const value = writingVoiceDraft.trim();
    const examples = value
      ? value.split(/^\s*---\s*$/m).filter((example) => example.trim())
      : [];
    if (examples.length > 5) {
      setWritingVoiceError("Keep this to five examples or fewer");
      return;
    }

    setSavingWritingVoice(true);
    setWritingVoiceError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          updates: [{ key: DRAFT_VOICE_EXAMPLES_KEY, value }],
        }),
      });
      if (!res.ok) {
        setWritingVoiceError(
          await readErrorMessage(res, "Could not save the writing voice")
        );
        return;
      }
      setSettings((prev) => withUpdatedSettingValue(prev, DRAFT_VOICE_EXAMPLES_KEY, value));
      setEditingWritingVoice(false);
      setWritingVoiceSaved(true);
    } catch (err) {
      setWritingVoiceError(
        err instanceof Error ? err.message : "Could not save the writing voice"
      );
    } finally {
      setSavingWritingVoice(false);
    }
  }

  async function handleSaveProfile() {
    const value = profileDraft.trim();
    if (!value) {
      setProfileError("Name can't be empty");
      return;
    }
    setSavingProfile(true);
    setProfileError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates: [{ key: EMAIL_FROM_NAME_KEY, value }] }),
      });
      if (!res.ok) {
        setProfileError(await readErrorMessage(res, "Could not save your name"));
        return;
      }
      // Same reasoning as handleToggle: apply the confirmed value locally
      // instead of a wholesale replace, so this can't race a concurrent
      // preference toggle's own in-flight optimistic update.
      setSettings((prev) => withUpdatedSettingValue(prev, EMAIL_FROM_NAME_KEY, value));
      setEditingProfile(false);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Could not save your name");
    } finally {
      setSavingProfile(false);
    }
  }

  function openSignatureEdit() {
    setSignatureDraft(signature);
    setEditingSignature(true);
  }

  function handleSaveSignature() {
    saveSignature(signatureDraft);
    setSignature(signatureDraft);
    setEditingSignature(false);
  }

  async function handleSaveBookingLink() {
    if (savingBooking) return;
    const value = bookingDraft.trim();
    if (value) {
      try {
        const url = new URL(value);
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
      } catch {
        setBookingError("Enter a complete http:// or https:// calendar link.");
        return;
      }
    }
    setSavingBooking(true);
    setBookingError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates: [{ key: BOOKING_LINK_KEY, value }] }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res, "Could not save the booking link"));
      setSettings((prev) => withUpdatedSettingValue(prev, BOOKING_LINK_KEY, value));
      setEditingBooking(false);
    } catch (err) {
      setBookingError(err instanceof Error ? err.message : "Could not save the booking link");
    } finally { setSavingBooking(false); }
  }

  async function handleCopyBookingLink() {
    if (!bookingLink) return;
    try {
      if (!navigator.clipboard) {
        throw new Error("Clipboard access isn't available here — copy the link manually.");
      }
      await navigator.clipboard.writeText(bookingLink);
      setCopyError(null);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : "Could not copy the link");
    }
  }

  async function handleReconnectGoogle() {
    setReconnecting(true);
    try {
      await redirectToGoogleReconnect();
    } finally {
      // Only returns early (without navigating away) when window is
      // undefined — reset either way so the button can't get stuck.
      setReconnecting(false);
    }
  }

  /* ─── Render ──────────────────────────────────────────────────────── */

  return (
    <div className="set-scroll scroll settings-workspace">
      <header className="hub-workspace-heading"><div><h1>Settings</h1><p>Make Motion work the way you do.</p></div><a className="hub-secondary-action" href="/settings">Advanced settings</a></header>
      <nav className="hub-section-nav" aria-label="Settings sections">{SETTINGS_SECTIONS.map(([id, label]) => <button type="button" key={id} aria-pressed={section === id} onClick={() => setSection(id)}>{label}</button>)}</nav>
      <AnimatePresence mode="wait">
        <motion.div
          key={phase}
          className="set-col"
          initial={{ opacity: 0, y: reduced ? 0 : 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? DUR.fast : DUR.base, ease: EASE.ember }}
        >
          {phase === "skeleton" && (
            <div aria-busy="true" aria-label="Loading settings">
              <Skeleton className="set-skel-kicker" />
              <Skeleton className="set-skel-title" />
              <Skeleton className="set-skel-row" />
              <Skeleton className="set-skel-row" />
              <Skeleton className="set-skel-row" />
            </div>
          )}

          {phase === "error" && (
            <div className="set-error" role="alert">
              <AlertCircle />
              <span>{error}</span><button type="button" onClick={() => void fetchSettings()}>Try again</button>
            </div>
          )}

          {phase === "content" && (
            <div className="settings-sections">
              {error && <div className="set-error" role="alert"><AlertCircle /><span>{error}</span><button type="button" onClick={() => void fetchSettings()}>Try again</button></div>}

              {/* ── PROFILE ── */}
              <section className="settings-section" hidden={section !== "profile"} aria-labelledby="settings-profile-title">
                <h2 id="settings-profile-title">Your profile</h2><p className="settings-section-desc">The name used on outgoing email.</p>

                <div className="set-row set-row--first set-profile-row">
                  <span className="set-avatar">{initials}</span>
                  <div className="set-row-text">
                    <div className="set-profile-name">{displayName}</div>
                    <div className="set-profile-meta">
                      {sessionEmail || "No email on this session"}
                    </div>
                  </div>
                  {!editingProfile && (
                    <button type="button" className="set-edit-btn" onClick={openProfileEdit} aria-label="Edit display name">
                      Edit
                    </button>
                  )}
                </div>
                {editingProfile && (
                  <div className="set-editor">
                    <input
                      type="text"
                      className="set-input"
                      value={profileDraft}
                      onChange={(e) => setProfileDraft(e.target.value)}
                      aria-label="Display name"
                      placeholder="Display name used on outgoing email"
                      autoFocus
                    />
                    {profileError && <div className="set-row-error">{profileError}</div>}
                    <div className="set-editor-actions">
                      <button
                        type="button"
                        className="set-save-btn"
                        onClick={handleSaveProfile}
                        disabled={savingProfile}
                      >
                        {savingProfile ? "Saving…" : "Save"}
                      </button>
                      <button
                        type="button"
                        className="set-cancel-btn"
                        onClick={() => setEditingProfile(false)}
                        disabled={savingProfile}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

              </section>
              <section className="settings-section" hidden={section !== "email"} aria-labelledby="settings-email-title">
                <h2 id="settings-email-title">Email preferences</h2><p className="settings-section-desc">Your signature and the writing examples that guide AI drafts.</p>
                <div className="set-row set-signature-row">
                  <div className="set-row-text">
                    <div className="set-row-title">Signature</div>
                    <div className="set-row-desc">Appended to every reply you send.</div>
                    {!editingSignature && (
                      <div className="set-signature-preview">{signature || DEFAULT_SIGNATURE}</div>
                    )}
                    {editingSignature && (
                      <div className="set-editor">
                        <textarea
                          className="set-textarea"
                          aria-label="Email signature"
                          value={signatureDraft}
                          onChange={(e) => setSignatureDraft(e.target.value)}
                          rows={4}
                          autoFocus
                        />
                        <div className="set-editor-actions">
                          <button type="button" className="set-save-btn" onClick={handleSaveSignature}>
                            Save
                          </button>
                          <button
                            type="button"
                            className="set-cancel-btn"
                            onClick={() => setEditingSignature(false)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  {!editingSignature && (
                    <button type="button" className="set-edit-btn" onClick={openSignatureEdit} aria-label="Edit email signature">
                      Edit
                    </button>
                  )}
                </div>

                <div className="set-row set-writing-voice-row">
                  <div className="set-row-text">
                    <div className="set-row-title">AI writing voice</div>
                    <div className="set-row-desc">
                      Give the writer 2–5 emails that sound like you. AI writing uses these examples when drafting replies.
                    </div>
                    {!editingWritingVoice && (
                      <div className="set-writing-voice-status">
                        {writingVoiceExampleCount > 0
                          ? `${writingVoiceExampleCount} voice example${writingVoiceExampleCount === 1 ? "" : "s"} active`
                          : "Executive default active — add examples for a closer match"}
                        {writingVoiceSaved && (
                          <span><Check aria-hidden="true" /> Saved</span>
                        )}
                      </div>
                    )}
                    {editingWritingVoice && (
                      <div className="set-editor set-writing-voice-editor">
                        <textarea
                          className="set-textarea set-writing-voice-textarea"
                          aria-label="Writing voice examples"
                          value={writingVoiceDraft}
                          onChange={(event) => setWritingVoiceDraft(event.target.value)}
                          rows={9}
                          placeholder={"Paste a send-ready email here.\n\n---\n\nPaste another email here."}
                          autoFocus
                        />
                        <div className="set-row-desc">
                          Separate examples with a line containing ---. Their facts are ignored; their rhythm, warmth, and phrasing guide the AI.
                        </div>
                        {writingVoiceError && (
                          <div className="set-row-error" role="alert">
                            {writingVoiceError}
                          </div>
                        )}
                        <div className="set-editor-actions">
                          <button
                            type="button"
                            className="set-save-btn"
                            onClick={() => void handleSaveWritingVoice()}
                            disabled={savingWritingVoice}
                          >
                            {savingWritingVoice ? "Saving…" : "Save writing voice"}
                          </button>
                          <button
                            type="button"
                            className="set-cancel-btn"
                            onClick={() => {
                              setEditingWritingVoice(false);
                              setWritingVoiceError(null);
                            }}
                            disabled={savingWritingVoice}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  {!editingWritingVoice && (
                    <button
                      type="button"
                      className="set-edit-btn"
                      onClick={openWritingVoiceEdit}
                    >
                      {writingVoiceExampleCount > 0 ? "Edit" : "Teach AI"}
                    </button>
                  )}
                </div>

                <div className="set-row set-writing-voice-row">
                  <div className="set-row-text">
                    <div className="set-row-title">About you</div>
                    <div className="set-row-desc">
                      Facts the AI may use about you and Amaru, and the links you share. Drafts use only what you save here.
                    </div>
                    {!editingAboutYou && (
                      <div className="set-writing-voice-status">
                        {aboutYouEmpty
                          ? "Not set. Drafts leave a bracket where only you can answer."
                          : `${aboutYouWords.toLocaleString("en-US")} word${aboutYouWords === 1 ? "" : "s"} · ${aboutYouLinks.length} link${aboutYouLinks.length === 1 ? "" : "s"} saved`}
                        {aboutYouSaved && (
                          <span><Check aria-hidden="true" /> Saved</span>
                        )}
                      </div>
                    )}
                    {editingAboutYou && (
                      <div className="set-editor set-writing-voice-editor">
                        <textarea
                          className="set-textarea set-writing-voice-textarea"
                          aria-label="About you"
                          value={aboutYouTextDraft}
                          onChange={(event) => setAboutYouTextDraft(event.target.value)}
                          rows={12}
                          placeholder="Who you are, what Amaru does and for whom, why you started it, how you think about careers and hiring."
                          autoFocus
                        />
                        <div className="set-row-desc">
                          {countWords(aboutYouTextDraft).toLocaleString("en-US")} of {ABOUT_YOU_MAX_WORDS.toLocaleString("en-US")} words
                        </div>
                        {aboutYouLinksDraft.map((link, index) => (
                          <div className="set-editor-actions" key={index}>
                            <input
                              className="set-input"
                              aria-label={`Link label ${index + 1}`}
                              value={link.label}
                              onChange={(event) => updateAboutYouLink(index, { label: event.target.value })}
                            />
                            <input
                              className="set-input"
                              aria-label={`Link address ${index + 1}`}
                              value={link.url}
                              onChange={(event) => updateAboutYouLink(index, { url: event.target.value })}
                            />
                            <button
                              type="button"
                              className="set-cancel-btn"
                              onClick={() => setAboutYouLinksDraft((prev) => prev.filter((_, i) => i !== index))}
                              disabled={savingAboutYou}
                            >
                              {`Remove link ${index + 1}`}
                            </button>
                          </div>
                        ))}
                        <div className="set-editor-actions">
                          <button
                            type="button"
                            className="set-cancel-btn"
                            onClick={() => setAboutYouLinksDraft((prev) => [...prev, { label: "", url: "" }])}
                            disabled={savingAboutYou}
                          >
                            Add a link
                          </button>
                        </div>
                        {aboutYouError && (
                          <div className="set-row-error" role="alert">
                            {aboutYouError}
                          </div>
                        )}
                        <div className="set-editor-actions">
                          <button
                            type="button"
                            className="set-save-btn"
                            onClick={() => void handleSaveAboutYou()}
                            disabled={savingAboutYou}
                          >
                            {savingAboutYou ? "Saving…" : "Save About you"}
                          </button>
                          <button
                            type="button"
                            className="set-cancel-btn"
                            onClick={() => {
                              setEditingAboutYou(false);
                              setAboutYouError(null);
                            }}
                            disabled={savingAboutYou}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  {!editingAboutYou && (
                    <button type="button" className="set-edit-btn" onClick={openAboutYouEdit}>
                      {aboutYouEmpty ? "Add" : "Edit"}
                    </button>
                  )}
                </div>

                <div className="set-row set-pref-row">
                  <div className="set-row-text">
                    <div className="set-row-title">New AI writer for replies</div>
                    <div className="set-row-desc">
                      Writes replies from the whole conversation, your calendar and About you. Keep it off until you&apos;ve compared drafts.
                    </div>
                    <div className="set-row-desc">
                      <Link href="/draft-compare">Compare drafts</Link>
                    </div>
                    {rowErrors[DRAFT_WRITER_ENABLED_KEY] && (
                      <div className="set-row-error" role="alert">{rowErrors[DRAFT_WRITER_ENABLED_KEY]}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draftWriterEnabled}
                    aria-label="New AI writer for replies"
                    className={cn("set-toggle", draftWriterEnabled && "is-on")}
                    onClick={() => handleToggle(DRAFT_WRITER_ENABLED_KEY, draftWriterEnabled)}
                    disabled={savingKeys.has(DRAFT_WRITER_ENABLED_KEY)}
                  >
                    <span className="set-toggle-thumb" />
                  </button>
                </div>

                <div className="set-row set-pref-row">
                  <div className="set-row-text">
                    <div className="set-row-title">Writer thinking</div>
                    <div className="set-row-desc">
                      Medium may write better replies but takes longer and costs more. The comparison page shows both.
                    </div>
                    {rowErrors[DRAFT_WRITER_EFFORT_KEY] && (
                      <div className="set-row-error" role="alert">{rowErrors[DRAFT_WRITER_EFFORT_KEY]}</div>
                    )}
                  </div>
                  <select
                    className="set-input"
                    aria-label="Writer thinking"
                    value={draftWriterEffort}
                    onChange={(event) => void saveChoice(DRAFT_WRITER_EFFORT_KEY, event.target.value, draftWriterEffort)}
                    disabled={savingKeys.has(DRAFT_WRITER_EFFORT_KEY)}
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                  </select>
                </div>

              </section>
              <section className="settings-section" hidden={section !== "scheduling"} aria-labelledby="settings-scheduling-title">
                <h2 id="settings-scheduling-title">Scheduling</h2><p className="settings-section-desc">Give coaching, sales, office hours, and other meetings their own booking links.</p>
                <MeetingTypesEditor defaultBookingLink={bookingLink} />
                <div className="set-row set-booking-row">
                  <div className="set-row-text">
                    <div className="set-row-title">Default booking link</div>
                    <div className="set-row-desc">Used when a meeting type has no link of its own.</div>
                    {copyError && <div className="set-row-error">{copyError}</div>}
                  </div>
                  <div className="set-booking-value-group">
                    {!editingBooking && <button type="button" className="set-edit-btn" onClick={() => { setBookingDraft(bookingLink); setBookingError(null); setEditingBooking(true); }}>Edit booking link</button>}
                    <span className={cn("set-booking-value", !bookingLink && "is-empty")}>
                      {bookingLink || "Not set"}
                    </span>
                    <button
                      type="button"
                      title="Copy booking link"
                      aria-label="Copy booking link"
                      className={cn("set-copy-btn", copied && "is-copied")}
                      onClick={handleCopyBookingLink}
                      disabled={!bookingLink}
                    >
                      {copied ? <Check /> : <Copy />}
                    </button>
                  </div>
                </div>

                {editingBooking && <div className="set-editor">
                  <label className="email-workflow-field">Booking URL<input type="url" className="set-input" value={bookingDraft} onChange={(event) => setBookingDraft(event.target.value)} placeholder="https://calendly.com/your-name" disabled={savingBooking} autoFocus /></label>
                  {bookingError && <p className="set-row-error" role="alert">{bookingError}</p>}
                  <div className="set-editor-actions"><button type="button" className="set-save-btn" disabled={savingBooking} onClick={() => void handleSaveBookingLink()}>{savingBooking ? "Saving…" : "Save booking link"}</button><button type="button" className="set-cancel-btn" disabled={savingBooking} onClick={() => setEditingBooking(false)}>Cancel</button></div>
                </div>}
              </section>

              {/* ── PREFERENCES ── */}
              <section className="settings-section" hidden={section !== "assistant"} aria-labelledby="settings-assistant-title">
                <h2 id="settings-assistant-title">Assistant preferences</h2><p className="settings-section-desc">Choose how KITT remembers and responds.</p>

                <div className="set-row set-row--first set-pref-row">
                  <div className="set-row-text">
                    <div className="set-row-title">Assistant memory</div>
                    <div className="set-row-desc">KITT keeps conversation history across sessions.</div>
                    {rowErrors[ASSISTANT_MEMORY_KEY] && (
                      <div className="set-row-error">{rowErrors[ASSISTANT_MEMORY_KEY]}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={memoryEnabled}
                    aria-label="Assistant memory"
                    className={cn("set-toggle", memoryEnabled && "is-on")}
                    onClick={() => handleToggle(ASSISTANT_MEMORY_KEY, memoryEnabled)}
                    disabled={savingKeys.has(ASSISTANT_MEMORY_KEY)}
                  >
                    <span className="set-toggle-thumb" />
                  </button>
                </div>

                <div className="set-row set-pref-row">
                  <div className="set-row-text">
                    <div className="set-row-title">Voice control</div>
                    <div className="set-row-desc">Allow spoken responses when the voice service is available.</div>
                    {rowErrors[ASSISTANT_VOICE_KEY] && (
                      <div className="set-row-error">{rowErrors[ASSISTANT_VOICE_KEY]}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={voiceEnabled}
                    aria-label="Voice control"
                    className={cn("set-toggle", voiceEnabled && "is-on")}
                    onClick={() => handleToggle(ASSISTANT_VOICE_KEY, voiceEnabled)}
                    disabled={savingKeys.has(ASSISTANT_VOICE_KEY)}
                  >
                    <span className="set-toggle-thumb" />
                  </button>
                </div>
              </section>

              {/* ── INTEGRATIONS ── */}
              <section className="settings-section" hidden={section !== "connections"} aria-labelledby="settings-connections-title">
                <h2 id="settings-connections-title">Connections</h2><p className="settings-section-desc">Check connected services. Manage credentials in Advanced settings.</p>

                <div className="set-row set-row--first set-integration-row">
                  <span className="set-integration-icon is-orange">
                    <Building2 />
                  </span>
                  <div className="set-row-text">
                    <div className="set-integration-name">HubSpot</div>
                    <div className="set-integration-desc">
                      Contacts, deals and log-to-CRM in the reading view.
                    </div>
                    {hubspotStatus === "error" && hubspotError && (
                      <div className="set-row-error">{hubspotError}</div>
                    )}
                  </div>
                  {hubspotStatus === "checking" ? <span className="set-status is-muted">Checking…</span> : hubspotStatus === "error" ? <span className="set-status is-muted">Status unknown</span> : <IntegrationStatus connected={hubspotStatus === "connected"} />}
                </div>

                <div className="set-row set-integration-row">
                  <span className="set-integration-icon is-blue">
                    <Clock />
                  </span>
                  <div className="set-row-text">
                    <div className="set-integration-name">Fireflies</div>
                    <div className="set-integration-desc">Meeting notes become tasks automatically.</div>
                  </div>
                  <IntegrationStatus connected={firefliesConnected} />
                </div>

                <div className="set-row set-integration-row">
                  <span className="set-integration-icon">
                    <Video />
                  </span>
                  <div className="set-row-text">
                    <div className="set-integration-name">Zoom</div>
                    <div className="set-integration-desc">
                      Auto-create and sync a meeting link on calendar events.
                    </div>
                  </div>
                  <IntegrationStatus connected={zoomConnected} />
                </div>

                <div className="set-row set-integration-row">
                  <span className="set-integration-icon">
                    <MapPin />
                  </span>
                  <div className="set-row-text">
                    <div className="set-integration-name">Google Maps</div>
                    <div className="set-integration-desc">Autocomplete event locations as you type.</div>
                  </div>
                  <IntegrationStatus connected={mapsConnected} />
                </div>

                <div className="set-row set-integration-row">
                  <span className="set-integration-icon">
                    <Calendar />
                  </span>
                  <div className="set-row-text">
                    <div className="set-integration-name">Google Calendar</div>
                    <div className="set-integration-desc">Two-way sync with your schedule.</div>
                    {calendarStatus === "error" && calendarError && (
                      <div className="set-row-error">{calendarError}</div>
                    )}
                  </div>
                  {calendarStatus === "connected" && <IntegrationStatus connected />}
                  {calendarStatus === "checking" && <span className="set-status is-muted">Checking…</span>}
                  {calendarStatus === "error" && <span className="set-status is-muted">Status unknown</span>}
                  {calendarStatus === "needs-reconnect" && (
                    <button
                      type="button"
                      className="set-reconnect-btn"
                      onClick={handleReconnectGoogle}
                      disabled={reconnecting}
                    >
                      {reconnecting ? "Reconnecting…" : "Reconnect"}
                    </button>
                  )}
                </div>

                <p className="set-footnote">
                  API keys and other advanced configuration live in{" "}
                  <a href="/settings">advanced settings</a>.
                </p>
              </section>
            </div>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function IntegrationStatus({ connected }: { connected: boolean }) {
  if (!connected) {
    return <span className="set-status is-muted">Not connected</span>;
  }
  return (
    <span className="set-status">
      <span className="set-status-dot" />
      Connected
    </span>
  );
}
