"use client";

import { useRef, useState, type FormEvent } from "react";
import { Plus } from "lucide-react";

/** Add real work beneath a phase without leaving its timeline card. */
export function ProjectAddStep({ projectId, phaseId, phaseTitle, empty, onCreated }: {
  projectId: string;
  phaseId: string;
  phaseTitle: string;
  empty: boolean;
  onCreated?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [deadline, setDeadline] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  function close() {
    setOpen(false);
    setError(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !title.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: title.trim(), parent_id: phaseId, project_id: projectId, priority: 3, deadline: deadline || null }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || "Couldn't add this step. Try again.");
      setTitle("");
      setDeadline("");
      close();
      onCreated?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't add this step. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="pp-add-step">
      {empty && <p>Break this phase into a clear next step.</p>}
      <button ref={trigger} type="button" className="pp-btn is-quiet" aria-expanded={open} onClick={() => setOpen(!open)} disabled={saving}>
        <Plus aria-hidden="true" /> Add step
      </button>
      {open && (
        <form aria-label={`Add step to ${phaseTitle}`} onSubmit={save} onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); if (!saving) close(); }
        }}>
          <label>
            What needs to happen?
            <input className="pp-input" autoFocus required value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Confirm the venue" disabled={saving} />
          </label>
          <label>
            Due date <span>(optional)</span>
            <input className="pp-input" type="date" value={deadline} onChange={(event) => setDeadline(event.target.value)} disabled={saving} />
          </label>
          <div className="pp-actions">
            <button type="submit" className="pp-btn is-primary" disabled={saving || !title.trim()}>{saving ? "Adding…" : "Add step"}</button>
            <button type="button" className="pp-btn is-quiet" onClick={close} disabled={saving}>Cancel</button>
          </div>
          {error && <p className="pp-error" role="alert">{error}</p>}
        </form>
      )}
    </div>
  );
}
