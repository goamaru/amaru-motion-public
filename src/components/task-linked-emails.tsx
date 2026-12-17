"use client";

import { useEffect, useState } from "react";
import { Mail, Unlink } from "lucide-react";
import type { TaskEmailLink } from "@/lib/task-email-types";
import { TaskSourceEmail } from "./task-source-email";
import styles from "./task-linked-emails.module.css";

interface Props {
  taskId: string;
  sourceMessageId?: string | null;
  missingOriginal?: boolean;
  /** Project cards can omit the empty section; the editor explains how to attach mail. */
  hideWhenEmpty?: boolean;
}

export function TaskLinkedEmails(props: Props) {
  return <LinkedEmails key={props.taskId} {...props} />;
}

function LinkedEmails({ taskId, sourceMessageId, missingOriginal, hideWhenEmpty }: Props) {
  const [links, setLinks] = useState<TaskEmailLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const endpoint = `/api/tasks/${encodeURIComponent(taskId)}/emails`;

  useEffect(() => {
    const abort = new AbortController();
    void fetch(endpoint, { signal: abort.signal, cache: "no-store" })
      .then(async response => {
        const data: unknown = await response.json();
        if (!response.ok || !Array.isArray(data)) throw new Error("Email links unavailable");
        if (!abort.signal.aborted) setLinks(data.filter((link): link is TaskEmailLink =>
          !!link && typeof link.messageId === "string" && typeof link.subject === "string"));
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("Couldn’t load the emails attached to this task.");
      })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [endpoint, attempt]);

  async function removeLink(messageId: string) {
    if (removing || loading) return;
    setRemoving(messageId);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`${endpoint}?messageId=${encodeURIComponent(messageId)}`, { method: "DELETE" });
      if (!response.ok) throw new Error("Remove failed");
      setLinks(current => current.filter(link => link.messageId !== messageId));
      setNotice("Email removed from this task. It’s still in your mailbox.");
    } catch {
      setError("Couldn’t remove that email link. Try again.");
    } finally {
      setRemoving(null);
    }
  }

  const additional = links.filter(link => link.messageId !== sourceMessageId);
  const count = additional.length + (sourceMessageId ? 1 : 0);
  if (hideWhenEmpty && !loading && !error && !count && !notice && !missingOriginal) return null;

  return <section className={styles.section} aria-label="Task emails">
    <div className={styles.heading}>
      <h3><Mail size={16} aria-hidden /> Emails {count > 0 && <span>{count}</span>}</h3>
      <p>Keep the messages behind this work close by.</p>
    </div>
    {sourceMessageId && <TaskSourceEmail taskId={taskId} messageId={sourceMessageId} />}
    {missingOriginal && !sourceMessageId && <TaskSourceEmail taskId={taskId} messageId={null} />}
    {additional.map(link => <div key={link.messageId} className={styles.link}>
      <TaskSourceEmail taskId={taskId} messageId={link.messageId} label="Attached email" preview={link} />
      <button type="button" className={styles.remove} disabled={removing !== null || loading}
        aria-label={`Remove email link: ${link.subject || "No subject"}`}
        title="Remove from this task; keep the email in your mailbox"
        onClick={() => void removeLink(link.messageId)}>
        <Unlink size={14} aria-hidden />{removing === link.messageId ? "Removing…" : "Remove link"}
      </button>
    </div>)}
    {loading && <p className={styles.muted} role="status">Loading attached emails…</p>}
    {error && <div className={styles.error} role="alert"><p>{error}</p>
      <button type="button" onClick={() => { setError(null); setLoading(true); setAttempt(value => value + 1); }}>Try again</button>
    </div>}
    {!loading && !error && count === 0 && <p className={styles.muted}>No emails attached yet.</p>}
    {!hideWhenEmpty && <p className={styles.hint}>To add an email, open its Tasks menu and choose Attach selected email beside a task.</p>}
    {notice && <p className={styles.muted} role="status">{notice}</p>}
  </section>;
}
