import { NextResponse } from "next/server";
import { withAuthenticatedUser } from "@/lib/auth-guard";
import { requireActingUserId } from "@/lib/acting-user";
import { queryOne } from "@/lib/db";
import { getMessage, isGoogleApiNotFound } from "@/lib/google-gmail";
import { gmailQuotaResponse } from "@/lib/gmail-quota";
import { needsGoogleReconnect } from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";
import { errorForLog } from "@/lib/log-error";
import { addTaskEmailLink, listTaskEmailLinks, removeTaskEmailLink } from "@/lib/task-email-links";

type RouteContext = { params: Promise<{ id: string }> };
const taskIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const messageIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

function withTask(context: RouteContext, work: (taskId: string) => Promise<Response>): Promise<Response> {
  return withAuthenticatedUser(async () => {
    try {
      // An authenticated session without an ID must not access another
      // account's metadata, even if the workspace has only one account.
      await requireActingUserId();
    } catch {
      return json({ error: "Sign in to view emails attached to this task." }, 401);
    }
    const { id } = await context.params;
    if (!taskIdPattern.test(id)) return json({ error: "Invalid task ID" }, 400);
    try {
      // Tasks are workspace-wide in the existing data model. Email links
      // remain private to their attaching account within that shared task.
      const task = await queryOne<{ id: string }>("SELECT id FROM tasks WHERE id = $1", [id]);
      if (!task) return json({ error: "Task not found" }, 404);
      return await work(id);
    } catch (error) {
      const quotaResponse = gmailQuotaResponse(error);
      if (quotaResponse) return quotaResponse;
      if (needsGoogleReconnect(error)) return googleReauthResponse();
      if (isGoogleApiNotFound(error)) return json({ error: "This email is no longer available in your connected Gmail." }, 404);
      // A task can be deleted between validation and the linked-row insert.
      if (error && typeof error === "object" && "code" in error && error.code === "23503") {
        return json({ error: "The task or signed-in account is no longer available." }, 404);
      }
      console.error("Task email request failed:", errorForLog(error));
      return json({ error: "Could not update task emails. Please try again." }, 500);
    }
  });
}

export function GET(_req: Request, context: RouteContext): Promise<Response> {
  return withTask(context, async (taskId) => json(await listTaskEmailLinks(taskId)));
}

export function POST(req: Request, context: RouteContext): Promise<Response> {
  return withTask(context, async (taskId) => {
    let body: unknown;
    try { body = await req.json(); } catch { return json({ error: "Invalid request body" }, 400); }
    const messageId = body && typeof body === "object" && "messageId" in body ? body.messageId : undefined;
    if (typeof messageId !== "string" || !messageIdPattern.test(messageId)) {
      return json({ error: "A valid email message ID is required" }, 400);
    }
    // The browser supplies only an identifier. Never trust sender/subject,
    // ownership, bodies, or an arbitrary task source supplied in the request.
    const message = await getMessage(messageId);
    return json(await addTaskEmailLink(taskId, message));
  });
}

export function DELETE(req: Request, context: RouteContext): Promise<Response> {
  return withTask(context, async (taskId) => {
    const messageId = new URL(req.url).searchParams.get("messageId");
    if (!messageId || !messageIdPattern.test(messageId)) return json({ error: "A valid email message ID is required" }, 400);
    await removeTaskEmailLink(taskId, messageId);
    return json({ ok: true });
  });
}
