"use client";

import { useEffect, useState } from "react";
import { BriefcaseBusiness, CalendarClock, Check, ChevronRight, GraduationCap, Loader2, MapPin, Users } from "lucide-react";
import type { MeetingTypeProfile } from "@/lib/meeting-types";

interface Props {
  value: MeetingTypeProfile | null;
  onChange: (profile: MeetingTypeProfile) => void;
  disabled?: boolean;
}

/** Career Hub-style choice buttons: choosing advances the flow without creating holds. */
export function MeetingTypeFields({ value, onChange, disabled = false }: Props) {
  const [profiles, setProfiles] = useState<MeetingTypeProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch("/api/meeting-types", { signal: controller.signal });
        const body = await response.json();
        if (!response.ok || !Array.isArray(body)) throw new Error(body?.error || "Could not load meeting types.");
        if (controller.signal.aborted) return;
        const enabled = (body as MeetingTypeProfile[]).filter((item) => item.enabled);
        setProfiles(enabled);
        if (!enabled.length) setError("Add an enabled meeting type in Settings → Scheduling.");
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load meeting types.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [attempt]);

  return <div className="meeting-type-fields">
    {loading && <span className="meeting-type-loading" role="status"><Loader2 size={14} className="animate-spin" /> Loading meeting types…</span>}
    {error && <div className="email-workflow-error" role="alert">{error} <button type="button" disabled={disabled || loading} onClick={() => setAttempt((current) => current + 1)}>Retry</button></div>}
    <div className="meeting-type-choices" role="group" aria-label="Meeting type">
      {profiles.map((profile) => {
        const Icon = profile.meetingMode === "in_person" ? MapPin
          : /coach/i.test(profile.name) ? GraduationCap
          : /sales/i.test(profile.name) ? BriefcaseBusiness
          : /office/i.test(profile.name) ? Users : CalendarClock;
        return <button type="button" key={profile.id} className="meeting-type-choice" disabled={disabled || loading}
          aria-pressed={value?.id === profile.id} onClick={() => onChange({ ...profile })}>
          <span className="meeting-choice-icon"><Icon size={20} aria-hidden="true" /></span>
          <span className="meeting-choice-label"><strong>{profile.name}</strong><small>{profile.durationMinutes} min · {profile.meetingMode === "in_person" ? "In person" : "Zoom"}</small></span>
          <ChevronRight size={16} className="meeting-choice-arrow" aria-hidden="true" />
        </button>;
      })}
    </div>
  </div>;
}

export function SelectedMeetingType({ profile, onChange, disabled }: {
  profile: MeetingTypeProfile; onChange: () => void; disabled?: boolean;
}) {
  return <div className="meeting-selected-type">
    <Check size={17} aria-hidden="true" />
    <div><span>Meeting</span><strong>{profile.name}</strong><small>{profile.durationMinutes} min · {profile.meetingMode === "in_person" ? "In person" : "Zoom"}</small></div>
    <button type="button" onClick={onChange} disabled={disabled} aria-label="Change meeting type">Change</button>
  </div>;
}
