"use client";

import { Volume2, VolumeX } from "lucide-react";
import { useKittVoice, voiceStatus } from "./kitt-voice-provider";

export function KittVoiceControls() {
  const voice = useKittVoice();
  const busy = voice.state === "generating" || voice.state === "speaking";
  return <details className="kitt-voice-controls">
    <summary><Volume2 size={14} aria-hidden="true" /><span>KITT · {voiceStatus(voice)}</span></summary>
    <div className="kitt-voice-popover">
      <strong>KITT voice</strong>
      <p role="status">{voiceStatus(voice)}</p>
      <p>Spoken replies and meeting reminders while Motion is open.</p>
      {voice.error && <p role="alert">{voice.error}</p>}
      {voice.briefingError && <p role="alert">{voice.briefingError}</p>}
      {voice.lastPlayedAt && <p>Last playback started at {new Date(voice.lastPlayedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.</p>}
      <div className="kitt-voice-actions">
        <button type="button" onClick={voice.testVoice} disabled={!voice.enabled || voice.paused || busy}>{voice.state === "blocked" ? "Play voice" : "Test voice"}</button>
        <button type="button" onClick={() => voice.setEnabled(!voice.enabled)}>{voice.enabled ? <VolumeX size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}{voice.enabled ? "Mute" : "Unmute"}</button>
        <button type="button" onClick={() => voice.setPaused(!voice.paused)}>{voice.paused ? "Resume KITT" : "Pause KITT"}</button>
        {voice.briefingError && <button type="button" onClick={() => void voice.refreshBriefing()}>Refresh reminders</button>}
      </div>
    </div>
  </details>;
}
