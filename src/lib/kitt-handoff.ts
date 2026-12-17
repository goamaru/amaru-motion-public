/* What another screen hands KITT when Arturo asks it about something there —
   an email he is reading, or a reply he is writing. KITT's screen shows it as a
   chip he can remove; it reaches KITT only inside the message he sends. */

export interface KittContext {
  /** New for every hand-off, so asking about the same email twice still lands. */
  id: string;
  /** The chip's words: what KITT will be told about. */
  label: string;
  /** Put ahead of his message when he sends it (see `useKittChat`). */
  text: string;
}

const MAX_BODY_CHARS = 3000;

function quote(lines: string[]): string {
  return lines.flatMap((line) => line.split(/\r?\n/)).map((line) => (line ? `> ${line}` : ">")).join("\n");
}

function excerpt(text: string): string[] {
  const clean = text.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  const cut = clean.length > MAX_BODY_CHARS ? `${clean.slice(0, MAX_BODY_CHARS).trimEnd()}…` : clean;
  return cut.split("\n");
}

function handoffId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** An email he is reading: who wrote it, when, and what it says. */
export function emailKittContext(email: {
  /** Gmail's message ID (not the MIME Message-ID header). */
  messageId?: string;
  threadId?: string;
  subject: string;
  from: string;
  to?: string;
  cc?: string;
  date?: string;
  text: string;
}): KittContext {
  const subject = email.subject.trim() || "(No subject)";
  const sender = email.from.replace(/\s*<[^>]+>\s*$/, "").trim() || email.from;
  return {
    id: handoffId(),
    label: `${subject} · ${sender}`,
    text: quote([
      "**About this email** (shared from Motion Email)",
      ...(email.messageId && /^[A-Za-z0-9_-]{1,128}$/.test(email.messageId) ? [`Gmail message ID: ${email.messageId}`] : []),
      ...(email.threadId && /^[A-Za-z0-9_-]{1,128}$/.test(email.threadId) ? [`Gmail thread ID: ${email.threadId}`] : []),
      `Subject: ${subject}`,
      `From: ${email.from}`,
      ...(email.to ? [`To: ${email.to}`] : []),
      ...(email.cc ? [`Cc: ${email.cc}`] : []),
      ...(email.date ? [`Date: ${email.date}`] : []),
      "",
      ...excerpt(email.text),
    ]),
  };
}

/** A reply or new email he is writing. Nothing has been sent. */
export function draftKittContext(draft: {
  to: string;
  subject: string;
  text: string;
  replyingTo?: { from: string; text: string };
}): KittContext {
  const subject = draft.subject.trim() || "(No subject)";
  return {
    id: handoffId(),
    label: `Your draft · ${subject}`,
    text: quote([
      "**About the email I'm writing** (a draft, not sent)",
      ...(draft.to.trim() ? [`To: ${draft.to.trim()}`] : []),
      `Subject: ${subject}`,
      "",
      ...(draft.text.trim() ? excerpt(draft.text) : ["(Nothing written yet.)"]),
      ...(draft.replyingTo
        ? ["", `**Replying to** ${draft.replyingTo.from}:`, ...excerpt(draft.replyingTo.text)]
        : []),
    ]),
  };
}

/**
 * A project he is looking at: its status and why, its progress, each phase, and
 * the step in front of him. Asking KITT changes nothing in the project.
 */
export function projectKittContext(project: {
  name: string;
  due: string;
  status: string;
  reason: string | null;
  done: number;
  total: number;
  phases: Array<{ title: string; label: string; done: number; total: number }>;
  step: { title: string; phase: string; due: string | null; waitingOn: string[] } | null;
}): KittContext {
  return {
    id: handoffId(),
    label: `${project.name} · ${project.status}`,
    text: quote([
      "**About this project** (shared from Motion Projects)",
      `Project: ${project.name}`,
      `Due: ${project.due}`,
      `Status: ${project.status}${project.reason ? ` — ${project.reason}` : ""}`,
      `Progress: ${project.done} of ${project.total} tasks complete`,
      "",
      "Phases:",
      ...project.phases.map((phase) => `- ${phase.title}: ${phase.label}, ${phase.done} of ${phase.total} done`),
      ...(project.step
        ? [
            "",
            `**The step in front of me:** ${project.step.title} (${project.step.phase})`,
            ...(project.step.due ? [`When: ${project.step.due}`] : []),
            ...(project.step.waitingOn.length ? [`Waiting on: ${project.step.waitingOn.join(", ")}`] : []),
          ]
        : []),
    ]),
  };
}
