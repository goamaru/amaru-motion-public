"use client";

import { useState } from "react";
import { KittOrb } from "./kitt-orb";
import { ChatPanel } from "@/components/chat-panel";
import { Loader2, Pause, Play, RefreshCw, Volume2, VolumeX } from "lucide-react";
import { splitEmberTimes } from "@/lib/command-view-helpers";
import { generateCoachingMessage } from "@/lib/kitt-coaching";
import { useKittVoice, voiceStatus } from "./kitt-voice-provider";

const QUICK_ACTIONS = [
  { label: "What should I focus on?", prompt: "What should I focus on today?" },
  { label: "Find free time", prompt: "When am I free today? Find open slots." },
  { label: "Schedule my tasks", prompt: "Schedule all my pending tasks into open calendar slots. Show me a preview first." },
  { label: "Draft a follow-up", prompt: "Help me draft a follow-up email." },
];

export function LeftSidebar() {
  const voice = useKittVoice();
  const { briefing, loading, enabled: voiceEnabled, setEnabled: setVoiceEnabled, paused: kittPaused, setPaused: setKittPaused, available: voiceAvailable } = voice;
  const kittSpeaking = voice.state === "speaking";
  const kittGenerating = voice.state === "generating";
  const kittMessage = voice.briefingError || generateCoachingMessage(briefing).text;
  const [pendingChatMessage, setPendingChatMessage] = useState<string | null>(null);
  const handleAction = (prompt: string) => setPendingChatMessage(prompt);
  const handleRefresh = () => void voice.refreshBriefing();
  const voiceLive = voiceAvailable && voiceEnabled && !kittPaused && !voice.error;
  const voiceStatusLabel = voiceStatus(voice);
  return (
    <aside className="wb-side">
      {/* KITT section */}
      <div className="side-kitt">
        <KittOrb speaking={kittSpeaking} generating={kittGenerating} size="md" />

        {/* KITT's one line — italic Newsreader, times in ember (per the source) */}
        <div className="coach">
          {loading ? (
            <span className="flex items-center gap-2 text-[11px] text-[var(--t3)]">
              <Loader2 className="h-3 w-3 animate-spin" /> Loading briefing…
            </span>
          ) : (
            <>
              <p className="cmd-kitt-line">
                {splitEmberTimes(kittMessage).map((segment, i) =>
                  segment.isTime ? (
                    <span key={i} className="cmd-kitt-time">
                      {segment.text}
                    </span>
                  ) : (
                    <span key={i}>{segment.text}</span>
                  )
                )}
              </p>
              {!loading && kittMessage.includes("?") && (
                <div className="mt-2 flex items-center justify-center gap-2">
                  <button onClick={() => handleAction("Yes, do it.")} disabled={kittPaused} className="qa-btn">Yes, do it</button>
                  <button onClick={() => handleAction("Tell me more about that.")} disabled={kittPaused} className="qa-btn">Tell me more</button>
                  <button onClick={() => handleAction("Not right now. What else is on my plate?")} disabled={kittPaused} className="qa-btn">Not now</button>
                </div>
              )}
            </>
          )}
        </div>
        {!loading && kittGenerating && (
          <div className="flex items-center justify-center gap-2">
            <Loader2 className="h-3 w-3 animate-spin" style={{ color: "var(--wb-accent)" }} />
            <span className="text-[10px]" style={{ color: "var(--wb-accent-82)" }}>
              KITT is preparing to speak…
            </span>
          </div>
        )}

        {/* Quick stats */}
        {briefing && (
          <div className="stats">
            <span>
              <b>{briefing.calendar.events.length}</b> meetings
            </span>
            <span>
              <b>{briefing.tasks.total}</b> tasks
            </span>
            <span>
              <b>{briefing.emails.unread}</b> emails
            </span>
          </div>
        )}
      </div>

      <div className="side-divider" />

      {/* Quick action buttons — wired to chat */}
      <div className="qa">
        {QUICK_ACTIONS.map((action) => (
          <button
            key={action.label}
            className="qa-btn"
            onClick={() => handleAction(action.prompt)}
            disabled={kittPaused}
          >
            {action.label}
          </button>
        ))}
      </div>

      <div className="side-divider" />

      <ChatPanel
        pendingMessage={pendingChatMessage}
        onMessageConsumed={() => setPendingChatMessage(null)}
        paused={kittPaused}
      />

      {/* Live voice state, per the source's green "VOICE ON · LISTENING" dot.
          Offline/muted/paused are shown too — the voice server going away must
          never be something the user has to guess at. */}
      <div className={`cmd-kitt-status${voiceLive ? "" : " is-off"}`}>
        <span className="dot" />
        {voiceStatusLabel}
      </div>

      <div className="side-foot">
        <button
          className="foot-btn"
          onClick={handleRefresh}
          title="Refresh briefing"
          aria-label="Refresh briefing"
        >
          <RefreshCw className={loading ? "animate-spin" : ""} />
        </button>
        <button
          className={`foot-btn${kittPaused ? " on" : ""}`}
          onClick={() => setKittPaused(!kittPaused)}
          title={kittPaused ? "Resume KITT" : "Pause KITT"}
        >
          {kittPaused ? <Play /> : <Pause />}
          <span>{kittPaused ? "Resume" : "Pause"}</span>
        </button>
        <button
          className={`foot-btn${voiceEnabled && voiceAvailable ? " on" : ""}`}
          onClick={() => setVoiceEnabled(!voiceEnabled)}
          title={voiceAvailable ? (voiceEnabled ? "Mute KITT" : "Unmute KITT") : "Voice server offline"}
        >
          {voiceEnabled ? <Volume2 /> : <VolumeX />}
          <span>{!voiceAvailable ? "Offline" : voiceEnabled ? "Voice on" : "Muted"}</span>
        </button>
      </div>
    </aside>
  );
}
