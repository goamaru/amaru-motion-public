/** Metadata only. The full message stays in the signed-in user's Gmail. */
export interface TaskEmailLink {
  messageId: string;
  threadId: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  snippet: string;
  attachmentCount: number;
  createdAt: string;
}
