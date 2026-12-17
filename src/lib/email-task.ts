import { htmlToPlainText } from "./email-format";

export interface EmailTaskMessage {
  from: string;
  to?: string;
  cc?: string;
  subject: string;
  date?: string;
  threadId: string;
  body: string;
  snippet?: string;
  attachments?: Array<{ filename: string; disposition?: "attachment" | "inline" }>;
}

/** Build the editable task description from the complete Gmail message. */
export function buildEmailTaskDescription(message: EmailTaskMessage): string {
  const readableBody =
    htmlToPlainText(message.body).trim() ||
    htmlToPlainText(message.snippet ?? "").trim() ||
    "(No message body)";
  const attachmentNames = (message.attachments ?? [])
    .filter((file) => file.disposition !== "inline" && file.filename.trim())
    .map((file) => `- ${file.filename}`);

  return [
    "Source: Email",
    `From: ${message.from}`,
    ...(message.to?.trim() ? [`To: ${message.to}`] : []),
    ...(message.cc?.trim() ? [`Cc: ${message.cc}`] : []),
    `Subject: ${message.subject}`,
    ...(message.date ? [`Date: ${message.date}`] : []),
    `Thread: ${message.threadId}`,
    `Original email: https://mail.google.com/mail/#all/${encodeURIComponent(message.threadId)}`,
    ...(attachmentNames.length ? ["Attachments:", ...attachmentNames] : []),
    "",
    "Email body:",
    readableBody,
  ].join("\n");
}
