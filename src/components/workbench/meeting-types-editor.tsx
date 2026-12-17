"use client";

import { useCallback, useEffect, useState, useRef } from "react";
import { Check, Loader2, Plus, Trash2 } from "lucide-react";
import type {
  MeetingDuration,
  MeetingTypeProfile,
} from "@/lib/meeting-types";

const STARTER_TYPES: Array<Pick<MeetingTypeProfile, "name" | "durationMinutes" | "meetingMode" | "keywords">> = [
  { name: "Regular meeting", durationMinutes: 30, meetingMode: "zoom", keywords: ["regular", "catch up", "check in"] },
  { name: "Coaching session", durationMinutes: 60, meetingMode: "zoom", keywords: ["coaching", "career", "resume"] },
  { name: "Sales meeting", durationMinutes: 30, meetingMode: "zoom", keywords: ["sales", "proposal", "services"] },
  { name: "Office hours", durationMinutes: 30, meetingMode: "zoom", keywords: ["office hours", "drop in"] },
  { name: "In person", durationMinutes: 60, meetingMode: "in_person", keywords: ["coffee", "lunch", "in person"] },
];

function readError(payload: unknown, fallback: string): string {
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

/** "A, B and C" */
function listed(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * A booking link books one length. Types of different lengths that share one
 * send someone the wrong length, such as a 30-minute link with a 1-hour lunch.
 */
function linksSharedAcrossLengths(profiles: MeetingTypeProfile[]): MeetingTypeProfile[][] {
  const byLink = new Map<string, MeetingTypeProfile[]>();
  for (const profile of profiles) {
    if (!profile.enabled || !profile.bookingLink) continue;
    byLink.set(profile.bookingLink, [...(byLink.get(profile.bookingLink) ?? []), profile]);
  }
  return [...byLink.values()].filter(
    (group) => new Set(group.map((profile) => profile.durationMinutes)).size > 1
  );
}

function updateProfile(
  profiles: MeetingTypeProfile[],
  id: string,
  patch: Partial<MeetingTypeProfile>
): MeetingTypeProfile[] {
  return profiles.map((profile) =>
    profile.id === id ? { ...profile, ...patch } : profile
  );
}

/**
 * `defaultBookingLink` is the default link Settings shows next to this list.
 * Types without a link of their own use it, so a change reloads the list
 * (quietly) to show the links they now use.
 */
export function MeetingTypesEditor({ defaultBookingLink = "" }: { defaultBookingLink?: string } = {}) {
  const [profiles, setProfiles] = useState<MeetingTypeProfile[]>([]);
  const [drafts, setDrafts] = useState<MeetingTypeProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async (quietly = false) => {
    if (!quietly) setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/meeting-types");
      const body = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(body)) {
        throw new Error(readError(body, "Could not load meeting types"));
      }
      setProfiles(body as MeetingTypeProfile[]);
      if (!editingRef.current) setDrafts(body as MeetingTypeProfile[]);
      setError(null);
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Could not load meeting types"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const loadedOnce = useRef(false);
  useEffect(() => {
    void load(loadedOnce.current);
    loadedOnce.current = true;
  }, [load, defaultBookingLink]);

  function beginEditing() {
    if (profiles.length === 0) return;
    setDrafts(profiles.map((profile) => ({ ...profile })));
    setError(null);
    setSaved(false);
    editingRef.current = true;
    setEditing(true);
  }

  function cancelEditing() {
    setDrafts(profiles.map((profile) => ({ ...profile })));
    setError(null);
    editingRef.current = false;
    setEditing(false);
  }

  function addProfile(starter?: (typeof STARTER_TYPES)[number]) {
    const id = `meeting-type-${crypto.randomUUID()}`;
    setDrafts((current) => [
      ...current,
      {
        id,
        name: starter?.name ?? "",
        durationMinutes: starter?.durationMinutes ?? 30,
        meetingMode: starter?.meetingMode ?? "zoom",
        bookingLink: "",
        keywords: starter?.keywords ?? [],
        isDefault: current.length === 0,
        enabled: true,
      },
    ]);
  }

  async function saveProfiles() {
    if (saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const response = await fetch("/api/meeting-types", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profiles: drafts }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(body)) {
        throw new Error(readError(body, "Could not save meeting types"));
      }
      setProfiles(body as MeetingTypeProfile[]);
      setDrafts(body as MeetingTypeProfile[]);
      editingRef.current = false;
      setEditing(false);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1800);
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Could not save meeting types"
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="set-meeting-types-loading" aria-live="polite">
        <Loader2 className="set-spin" aria-hidden="true" /> Loading meeting types…
      </div>
    );
  }

  return (
    <div className="set-meeting-types">
      <div className="set-meeting-types-head">
        <div className="set-row-text">
          <div className="set-row-title">Meeting types</div>
          <div className="set-row-desc">
            Choose a type in Email or Holds to use its saved duration, format, and booking link. Each type can have a different link.
          </div>
        </div>
        {!editing && profiles.length > 0 && (
          <button type="button" className="set-edit-btn" aria-label="Edit meeting types" onClick={beginEditing}>
            Edit
          </button>
        )}
        {!editing && profiles.length === 0 && (
          <button type="button" className="set-edit-btn" onClick={() => void load()}>
            Retry
          </button>
        )}
      </div>

      {!editing && profiles.length > 0 && (
        <div className="set-meeting-type-summary">
          {profiles
            .filter((profile) => profile.enabled)
            .map((profile) => (
              <div className="set-meeting-type-chip" key={profile.id}>
                <strong>{profile.name}</strong>
                <span>
                  {profile.durationMinutes}m · {profile.meetingMode === "in_person" ? "In person" : "Zoom"}
                </span>
                <span className="set-meeting-chip-link">{profile.bookingLink || "No booking link"}</span>
                {profile.isDefault && <em>Default</em>}
              </div>
            ))}
        </div>
      )}
      {!editing &&
        linksSharedAcrossLengths(profiles).map((group) => (
          <p className="set-meeting-link-warning" key={group[0].bookingLink}>
            {listed(group.map((profile) => profile.name))} use the same booking link, but they last{" "}
            {listed([...new Set(group.map((profile) => profile.durationMinutes))].sort((a, b) => a - b).map(String))}{" "}
            minutes. A booking link books one length, so give each length its own link.
          </p>
        ))}

      {editing && (
        <div className="set-meeting-type-editor">
          <div className="set-meeting-starters"><span>Add a meeting type</span>{STARTER_TYPES.filter((starter) => !drafts.some((profile) => profile.name.toLowerCase() === starter.name.toLowerCase())).map((starter) => <button type="button" key={starter.name} className="set-cancel-btn" disabled={saving || drafts.length >= 12} onClick={() => addProfile(starter)}><Plus size={13} />{starter.name}</button>)}</div>
          {drafts.map((profile) => (
            <fieldset className="set-meeting-type-form" key={profile.id} disabled={saving}>
              <div className="set-meeting-type-form-head">
                <label className="set-meeting-default">
                  <input
                    type="radio"
                    name="default-meeting-type"
                    checked={profile.isDefault}
                    onChange={() =>
                      setDrafts((current) =>
                        current.map((candidate) => ({
                          ...candidate,
                          isDefault: candidate.id === profile.id,
                        }))
                      )
                    }
                  />
                  Default
                </label>
                <label className="set-meeting-enabled">
                  <input
                    type="checkbox"
                    checked={profile.enabled}
                    onChange={(event) =>
                      setDrafts((current) =>
                        updateProfile(current, profile.id, {
                          enabled: event.target.checked,
                        })
                      )
                    }
                  />
                  Enabled
                </label>
                <button
                  type="button"
                  className="set-meeting-remove"
                  aria-label={`Remove ${profile.name || "meeting type"}`}
                  disabled={drafts.length === 1}
                  onClick={() =>
                    setDrafts((current) =>
                      current.filter((candidate) => candidate.id !== profile.id)
                    )
                  }
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </div>
              <div className="set-meeting-fields">
                <label>
                  <span>Name</span>
                  <input
                    className="set-input"
                    value={profile.name}
                    placeholder="Intro call"
                    onChange={(event) =>
                      setDrafts((current) =>
                        updateProfile(current, profile.id, {
                          name: event.target.value,
                        })
                      )
                    }
                  />
                </label>
                <label>
                  <span>Duration</span>
                  <select
                    className="set-input"
                    value={profile.durationMinutes}
                    onChange={(event) =>
                      setDrafts((current) =>
                        updateProfile(current, profile.id, {
                          durationMinutes: Number(event.target.value) as MeetingDuration,
                        })
                      )
                    }
                  >
                    <option value={30}>30 minutes</option>
                    <option value={45}>45 minutes</option>
                    <option value={60}>60 minutes</option>
                  </select>
                </label>
                <label>
                  <span>Format</span>
                  <select
                    className="set-input"
                    value={profile.meetingMode}
                    onChange={(event) =>
                      setDrafts((current) =>
                        updateProfile(current, profile.id, {
                          meetingMode:
                            event.target.value === "in_person"
                              ? "in_person"
                              : "zoom",
                        })
                      )
                    }
                  >
                    <option value="zoom">Zoom</option>
                    <option value="in_person">In person</option>
                  </select>
                </label>
                <label className="set-meeting-link-field">
                  <span>Booking link for this type</span>
                  <input
                    className="set-input"
                    type="url"
                    value={profile.bookingLink}
                    placeholder="https://calendly.com/you/coaching"
                    onChange={(event) =>
                      setDrafts((current) =>
                        updateProfile(current, profile.id, {
                          bookingLink: event.target.value,
                        })
                      )
                    }
                  />
                </label>
                <label className="set-meeting-keywords-field">
                  <span>Keywords for AI suggestions (optional)</span>
                  <input
                    className="set-input"
                    value={profile.keywords.join(", ")}
                    placeholder="intro, connect, learn more"
                    onChange={(event) =>
                      setDrafts((current) =>
                        updateProfile(current, profile.id, {
                          keywords: event.target.value
                            .split(",")
                            .map((keyword) => keyword.trim())
                            .filter(Boolean),
                        })
                      )
                    }
                  />
                </label>
              </div>
            </fieldset>
          ))}

          {error && <div className="set-row-error" role="alert">{error}</div>}
          <div className="set-meeting-actions">
            <button type="button" className="set-cancel-btn set-meeting-add" onClick={() => addProfile()} disabled={saving || drafts.length >= 12}>
              <Plus aria-hidden="true" /> Add custom type
            </button>
            <span className="set-meeting-action-spacer" />
            <button type="button" className="set-cancel-btn" onClick={cancelEditing} disabled={saving}>
              Cancel
            </button>
            <button type="button" className="set-save-btn" onClick={() => void saveProfiles()} disabled={saving}>
              {saving ? <Loader2 className="set-spin" aria-hidden="true" /> : <Check aria-hidden="true" />}
              {saving ? "Saving…" : "Save meeting types"}
            </button>
          </div>
        </div>
      )}

      {error && !editing && <div className="set-row-error" role="alert">{error}</div>}
      {saved && !editing && <div className="set-meeting-saved"><Check aria-hidden="true" /> Saved</div>}
    </div>
  );
}
