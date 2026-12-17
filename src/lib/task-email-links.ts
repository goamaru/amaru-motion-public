import { requireActingUserId } from "./acting-user";
import { query, queryOne } from "./db";
import { ensureTaskEmailLinks } from "./task-email-schema";
import type { FullMessage } from "./google-gmail";
import type { TaskEmailLink } from "./task-email-types";

interface TaskEmailLinkRow {
  message_id: string;
  thread_id: string;
  subject: string;
  from_address: string;
  to_address: string;
  message_date: string;
  snippet: string;
  attachment_count: number;
  created_at: Date | string;
}

function toLink(row: TaskEmailLinkRow): TaskEmailLink {
  return {
    messageId: row.message_id,
    threadId: row.thread_id,
    subject: row.subject,
    from: row.from_address,
    to: row.to_address,
    date: row.message_date,
    snippet: row.snippet,
    attachmentCount: row.attachment_count,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

export async function listTaskEmailLinks(taskId: string): Promise<TaskEmailLink[]> {
  const userId = await requireActingUserId();
  await ensureTaskEmailLinks();
  const rows = await query<TaskEmailLinkRow>(
    `SELECT * FROM task_email_links
     WHERE task_id = $1 AND user_id = $2
     ORDER BY created_at ASC, message_id ASC`,
    [taskId, userId],
  );
  return rows.map(toLink);
}

/** Call only with the message returned by getMessage in this user's scope.
 * Duplicate requests keep the original link and its timestamp. This never
 * modifies a task's editable notes, title, or original source reference. */
export async function addTaskEmailLink(taskId: string, message: FullMessage): Promise<TaskEmailLink> {
  const userId = await requireActingUserId();
  await ensureTaskEmailLinks();
  const row = await queryOne<TaskEmailLinkRow>(
    `INSERT INTO task_email_links
       (task_id, user_id, message_id, thread_id, subject, from_address, to_address,
        message_date, snippet, attachment_count)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (task_id, user_id, message_id)
       DO UPDATE SET message_id = EXCLUDED.message_id
     RETURNING *`,
    [
      taskId, userId, message.id, message.threadId,
      message.subject.slice(0, 2000), message.from.slice(0, 2000), message.to.slice(0, 4000),
      message.date.slice(0, 200), message.snippet.slice(0, 1000),
      message.attachments.filter((file) => file.disposition !== "inline").length,
    ],
  );
  if (!row) throw new Error("Email link was not saved");
  return toLink(row);
}

/** Unlinking never changes the message in Gmail or the task's original email. */
export async function removeTaskEmailLink(taskId: string, messageId: string): Promise<void> {
  const userId = await requireActingUserId();
  await ensureTaskEmailLinks();
  await query(
    "DELETE FROM task_email_links WHERE task_id = $1 AND user_id = $2 AND message_id = $3",
    [taskId, userId, messageId],
  );
}
