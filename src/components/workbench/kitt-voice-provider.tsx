"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { BriefingData } from "@/lib/briefing";
import { buildSpokenBriefing, generateCoachingMessage } from "@/lib/kitt-coaching";
import { loadVoiceEnabledPreference, persistVoiceEnabledPreference } from "@/lib/kitt-voice-preference";
import { computeDueAnnouncements } from "@/lib/voice-announcements";

type PlaybackState = "idle" | "generating" | "speaking" | "blocked" | "error";
const LAST_AUTO_PROMPT_KEY = "amaru-motion-kitt-last-auto-prompt";

export function KittVoiceProvider({ children }: { children: ReactNode }) {
  const [briefing, setBriefing] = useState<BriefingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [briefingError, setBriefingError] = useState<string | null>(null);
  const [enabled, setEnabledState] = useState(loadVoiceEnabledPreference);
  const [paused, setPausedState] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [state, setState] = useState<PlaybackState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [lastPlayedAt, setLastPlayedAt] = useState<number | null>(null);
  const enabledRef = useRef(enabled);
  const pausedRef = useRef(false);
  const availableRef = useRef<boolean | null>(null);
  const stateRef = useRef<PlaybackState>("idle");
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const finishRef = useRef<((played: boolean) => void) | null>(null);
  const generation = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const announced = useRef(new Set<string>());
  const pendingAnnouncements = useRef(new Set<string>());
  const autoPending = useRef(false);
  const autoSpoken = useRef<string | null>(null);

  const transition = useCallback((next: PlaybackState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const releaseAudio = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
      audio.pause();
      audio.removeAttribute("src");
    }
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  }, []);

  const stop = useCallback(() => {
    generation.current += 1;
    requestRef.current?.abort();
    finishRef.current?.(false);
    finishRef.current = null;
    releaseAudio();
    setError(null);
    transition("idle");
  }, [releaseAudio, transition]);

  const setEnabled = useCallback((value: boolean) => {
    enabledRef.current = value;
    setEnabledState(value);
    persistVoiceEnabledPreference(value);
    if (!value) stop();
  }, [stop]);

  const setPaused = useCallback((value: boolean) => {
    pausedRef.current = value;
    setPausedState(value);
    if (value) stop();
  }, [stop]);

  useEffect(() => {
    audioRef.current = new Audio();
    const syncPreference = (event: StorageEvent) => {
      if (event.key === "amaru-motion-kitt-voice-enabled") setEnabled(loadVoiceEnabledPreference());
    };
    window.addEventListener("storage", syncPreference);
    return () => {
      window.removeEventListener("storage", syncPreference);
      stop();
      audioRef.current = null;
    };
  }, [setEnabled, stop]);

  const checkAvailability = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/kitt/speak", { signal });
      const data = await response.json();
      if (signal?.aborted) return;
      const ready = response.ok && data.available === true;
      availableRef.current = ready;
      setAvailable(ready);
    } catch {
      if (signal?.aborted) return;
      availableRef.current = false;
      setAvailable(false);
    }
  }, []);

  const refreshBriefing = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/briefing", { signal });
      if (!response.ok) throw new Error("Briefing unavailable");
      const data: BriefingData = await response.json();
      if (signal?.aborted) return;
      if (!Array.isArray(data.calendar?.events) || !data.tasks || !data.emails || !data.holds) throw new Error("Invalid briefing");
      setBriefing(data);
      setBriefingError(null);
    } catch {
      if (!signal?.aborted) setBriefingError("Calendar reminders unavailable. Refresh to try again.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const request = new AbortController();
    const health = () => void checkAvailability(request.signal);
    const refresh = () => void refreshBriefing(request.signal);
    health();
    refresh();
    const healthTimer = setInterval(health, 30_000);
    const briefingTimer = setInterval(refresh, 5 * 60_000);
    window.addEventListener("amaru:briefing-refresh", refresh);
    return () => {
      request.abort();
      clearInterval(healthTimer);
      clearInterval(briefingTimer);
      window.removeEventListener("amaru:briefing-refresh", refresh);
    };
  }, [checkAvailability, refreshBriefing]);

  // One queue and one audio element for every workspace. Cancellation invalidates
  // queued jobs as well as synthesis already in flight; muted replies never leak.
  const speak = useCallback((text: string, manual = false): Promise<boolean> => {
    if (!text.trim() || !enabledRef.current || pausedRef.current) return Promise.resolve(false);
    const version = generation.current;
    const run = async (): Promise<boolean> => {
      if (version !== generation.current || !enabledRef.current || pausedRef.current) return false;
      if (!manual && (availableRef.current !== true || ["blocked", "error"].includes(stateRef.current))) return false;
      const audio = audioRef.current;
      if (!audio) return false;
      transition("generating");
      setError(null);
      const request = new AbortController();
      requestRef.current = request;
      const timeout = setTimeout(() => request.abort(), 70_000);
      try {
        const response = await fetch("/api/kitt/speak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
          signal: request.signal,
        });
        if (!response.ok) throw new Error(`KITT could not generate speech (${response.status}). Try Test voice again.`);
        const blob = await response.blob();
        if (version !== generation.current) return false;
        if (!blob.size || !blob.type.startsWith("audio/")) throw new Error("The voice service returned no playable audio. Try Test voice again.");
        clearTimeout(timeout);
        releaseAudio();
        urlRef.current = URL.createObjectURL(blob);
        audio.src = urlRef.current;
        return await new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (played: boolean) => {
            if (settled) return;
            settled = true;
            finishRef.current = null;
            releaseAudio();
            resolve(played);
          };
          finishRef.current = finish;
          audio.onplaying = () => {
            transition("speaking");
            setError(null);
            setLastPlayedAt(Date.now());
            availableRef.current = true;
            setAvailable(true);
          };
          audio.onended = () => { transition("idle"); finish(true); };
          audio.onerror = () => {
            transition("error");
            setError("KITT audio could not play. Try Test voice again.");
            finish(false);
          };
          void audio.play().catch((reason: unknown) => {
            if (version !== generation.current || settled) return;
            if (reason && typeof reason === "object" && "name" in reason && reason.name === "NotAllowedError") {
              transition("blocked");
              setError("Your browser blocked audio. Select Play voice to hear KITT.");
              // Keep the generated clip so the next click plays synchronously,
              // inside the user gesture, without another network request.
            } else {
              transition("error");
              setError("KITT audio could not play. Try Test voice again.");
              finish(false);
            }
          });
        });
      } catch (reason) {
        if (version === generation.current) {
          transition("error");
          setError(request.signal.aborted ? "KITT voice timed out. Try Test voice again." : reason instanceof Error ? reason.message : "KITT voice is unavailable. Try Test voice again.");
        }
        return false;
      } finally {
        clearTimeout(timeout);
        if (requestRef.current === request) requestRef.current = null;
      }
    };
    const result = queue.current.then(run, run);
    queue.current = result;
    return result;
  }, [releaseAudio, transition]);

  const testVoice = useCallback(() => {
    if (!enabledRef.current || pausedRef.current) return;
    if (stateRef.current === "blocked" && audioRef.current) {
      void audioRef.current.play().catch(() => {
        setError("Audio is still blocked. Allow sound for this site in your browser, then select Play voice.");
      });
      return;
    }
    void speak("Hello. This is KITT. My voice is working.", true);
  }, [speak]);

  useEffect(() => {
    if (!briefing || !enabled || paused || available !== true || briefingError) return;
    const tick = async () => {
      const due = computeDueAnnouncements(briefing.calendar.events, new Date(), announced.current);
      for (const item of due) {
        if (pendingAnnouncements.current.has(item.key)) continue;
        if (!computeDueAnnouncements(briefing.calendar.events, new Date(), announced.current).some(due => due.key === item.key)) continue;
        pendingAnnouncements.current.add(item.key);
        try {
          if (await speak(item.text)) announced.current.add(item.key);
        } finally {
          pendingAnnouncements.current.delete(item.key);
        }
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 30_000);
    return () => clearInterval(timer);
  }, [available, briefing, briefingError, enabled, paused, speak]);

  useEffect(() => {
    if (!briefing || briefingError || !enabled || paused || available !== true || autoPending.current) return;
    const text = new Date().getHours() < 12 ? buildSpokenBriefing(briefing) : generateCoachingMessage(briefing).text;
    if (autoSpoken.current === text) return;
    try {
      const previous = JSON.parse(localStorage.getItem(LAST_AUTO_PROMPT_KEY) || "null");
      if (previous?.text === text && Date.now() - previous.spokenAt < 12 * 60 * 60_000) return;
    } catch { /* Storage may be unavailable. */ }
    autoPending.current = true;
    void speak(text).then((played) => {
      if (played) {
        autoSpoken.current = text;
        try { localStorage.setItem(LAST_AUTO_PROMPT_KEY, JSON.stringify({ text, spokenAt: Date.now() })); } catch { /* non-fatal */ }
      }
    }).finally(() => { autoPending.current = false; });
  }, [available, briefing, briefingError, enabled, paused, speak]);

  return <KittVoiceContext.Provider value={{ briefing, loading, briefingError, refreshBriefing, enabled, setEnabled, paused, setPaused, available, state, error, lastPlayedAt, speak, testVoice }}>{children}</KittVoiceContext.Provider>;
}

interface KittVoice {
  briefing: BriefingData | null;
  loading: boolean;
  briefingError: string | null;
  refreshBriefing: () => Promise<void>;
  enabled: boolean;
  setEnabled: (value: boolean) => void;
  paused: boolean;
  setPaused: (value: boolean) => void;
  available: boolean | null;
  state: PlaybackState;
  error: string | null;
  lastPlayedAt: number | null;
  speak: (text: string, manual?: boolean) => Promise<boolean>;
  testVoice: () => void;
}
const KittVoiceContext = createContext<KittVoice | null>(null);
export function useKittVoice(): KittVoice {
  const context = useContext(KittVoiceContext);
  if (!context) throw new Error("KITT voice must be inside KittVoiceProvider");
  return context;
}

export function voiceStatus(voice: Pick<KittVoice, "enabled" | "paused" | "state" | "available" | "lastPlayedAt">): string {
  if (voice.paused) return "Paused";
  if (!voice.enabled) return "Muted";
  if (voice.state === "blocked") return "Audio blocked";
  if (voice.state === "error") return "Voice failed";
  if (voice.state === "generating") return "Preparing speech…";
  if (voice.state === "speaking") return "Speaking";
  if (voice.available === null) return "Checking voice…";
  if (!voice.available) return "Voice unavailable";
  return voice.lastPlayedAt ? "Voice ready" : "Voice not tested";
}
