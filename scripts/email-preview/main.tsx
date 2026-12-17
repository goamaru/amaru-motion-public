import { Activity, useState } from "react";
import { createRoot } from "react-dom/client";
import { EmailInbox } from "@/components/email-inbox";
import { PhoneNav } from "@/components/workbench/phone-nav";
import { ThemeProvider } from "@/components/theme-provider";
import { EditTaskDialog } from "@/components/edit-task-dialog";
import type { Task } from "@/lib/types";
import type { TaskEmailLink } from "@/lib/task-email-types";
import type { GmailMessageAttachment } from "@/lib/gmail-message-parts";
import { useNavigationHistory } from "@/lib/use-navigation-history";
import type { WorkbenchTab } from "@/components/workbench/top-bar";
import type { KittContext } from "@/lib/kitt-handoff";
import { PreviewPhoneFrame, usePreviewKeyboard } from "./preview-keyboard";
import "@/app/globals.css";
import "@/app/motion-hub.css";
import "@/app/email-phone.css";
import "./preview.css";

if (!localStorage.getItem("amaru-motion-theme")) localStorage.setItem("amaru-motion-theme", "dark");

const mail = (id: string, from: string, subject: string, body: string) => ({
  id: `m-${id}`, threadId: `t-${id}`, from, to: "Reader Person <reader@example.test>", subject,
  snippet: body.replace(/<[^>]+>/g, " ").trim(), date: "2026-10-22T12:00:00Z", isRead: false,
  labels: ["INBOX", "UNREAD"], body, attachments: [] as GmailMessageAttachment[], messageId: `<${id}@example.test>`,
});
const messages = [
  mail("dana", "Dana Whitfield <dana@example.test>", "Workshop dates for December", "<p>Hi Arturo,</p><p>Could you send the session outline and a presenter bio? We’re looking forward to having you with us.</p><p>Thanks,<br>Dana</p>"),
  mail("marcus", "Marcus Bell <marcus@example.test>", "Employer panel next month", "<p>Is Tuesday or Thursday better for the panel?</p>"),
  mail("invite", "Lakeside Events <events@example.test>", "Your original invitation · Career night", "<p>You’re invited to Career Night on November 12 at 6 PM, Lakeside Community Center.</p>"),
  mail("lena", "Lena Rivers <lena@example.test>", "Planning meeting notes", "<p>Here are the next steps from today’s planning meeting.</p>"),
];
messages[0].body = "<p>Hi Arturo,</p><p>Thank you for joining us for the December workshop. Could you send these before Friday?</p><ul><li>The session outline</li><li>A short presenter bio</li></ul><p>The workshop will be <strong>December 3, 10:00–11:30 AM</strong> at Lakeside Community Center.</p><p>Thanks,<br>Dana</p>";
messages[0].attachments = [{ attachmentId: "fixture-outline", filename: "Workshop outline.txt", mimeType: "text/plain", size: 62 }];
const tasks: Task[] = [{
  id: "preview-task", title: "Prepare the December workshop", description: "Send the outline by Friday. Keep the bio short.",
  priority: 3, status: "pending", source: "email", source_ref: "m-dana", estimated_minutes: 30,
  deadline: null, project: null, category: null, recurring_rule: null, scheduled_start: null, scheduled_end: null,
  parent_id: null, sort_order: 0, google_event_id: null, completed_at: null, project_id: null,
  planned_start: null, planned_end: null, created_at: "2026-10-22", updated_at: "2026-10-22", subtasks: [], blocked_by: [],
}];
const emailLink = (message: typeof messages[number]): TaskEmailLink => ({ messageId: message.id, threadId: message.threadId,
  subject: message.subject, from: message.from, to: message.to, date: message.date, snippet: message.snippet,
  attachmentCount: message.attachments.length, createdAt: new Date().toISOString() });
const taskLinks = new Map<string, TaskEmailLink[]>([["preview-task", [emailLink(messages[3])]]]);
const drafts = new Map<string, Record<string, unknown>>();
const json = (value: unknown, status = 200) => Response.json(value, { status });
// Every request is intercepted here, including unknown routes. No fixture action can reach Gmail.
window.fetch = async (input, init) => {
  const url = new URL(String(input), location.href);
  const path = url.pathname;
  if (path.endsWith("/attachments/fixture-outline")) return new Response("Fictional workshop outline. This is a local preview attachment.", { headers: { "Content-Type": "text/plain" } });
  const taskMatch = path.match(/^\/api\/tasks\/([^/]+)(\/emails)?$/);
  if (taskMatch) {
    const task = tasks.find(item => item.id === taskMatch[1]);
    if (!task) return json({ error: "Task not found" }, 404);
    if (taskMatch[2]) {
      const links = taskLinks.get(task.id) || [];
      if (init?.method === "POST") {
        const message = messages.find(item => item.id === JSON.parse(String(init.body)).messageId);
        if (!message) return json({ error: "Email unavailable" }, 404);
        const link = links.find(item => item.messageId === message.id) || emailLink(message);
        if (!links.includes(link)) taskLinks.set(task.id, [...links, link]);
        return json(link);
      }
      if (init?.method === "DELETE") { taskLinks.set(task.id, links.filter(item => item.messageId !== url.searchParams.get("messageId"))); return json({ ok: true }); }
      return json(links);
    }
    if (init?.method === "PATCH") Object.assign(task, JSON.parse(String(init.body)));
    return json(task);
  }
  if (path === "/api/tasks") {
    if (init?.method === "POST") { const task = { ...tasks[0], ...JSON.parse(String(init.body)), id: `task-${tasks.length}` }; tasks.push(task); return json(task, 201); }
    return json(tasks);
  }
  if (path === "/api/email") {
    const folder = url.searchParams.get("folder");
    const label = url.searchParams.get("labelId");
    return json({ historyId: "1", messages: messages.filter(m => label ? m.labels.includes(label) : folder === "trash" ? m.labels.includes("TRASH") : m.labels.includes("INBOX")).map(m => ({ ...m, body: undefined })) });
  }
  if (path.startsWith("/api/email/thread/")) return json(messages.filter(m => m.threadId === decodeURIComponent(path.split("/").at(-1)!)));
  if (path === "/api/email/labels") return json([
    { id: "Label_clients", name: "Clients", type: "user" },
    { id: "Label_events", name: "Events & invitations", type: "user" },
    { id: "Label_meetings", name: "Amaru/Meetings", type: "user" },
    { id: "Label_client_meetings", name: "Amaru/Client meetings", type: "user" },
    { id: "Label_team_meetings", name: "Amaru/Team meetings", type: "user" },
  ]);
  if (path === "/api/email/actions") {
    const action = JSON.parse(String(init?.body));
    for (const m of messages.filter(m => m.threadId === action.threadId || m.id === action.messageId)) {
      if (action.action === "trash") m.labels = [...m.labels.filter(l => l !== "INBOX"), "TRASH"];
      if (action.action === "untrash") m.labels = [...m.labels.filter(l => l !== "TRASH"), "INBOX"];
      if (action.action === "move") m.labels = [...new Set([...m.labels.filter(l => !(action.removeLabelIds || []).includes(l)), ...(action.addLabelIds || [])])];
      if (action.action === "read") { m.isRead = true; m.labels = m.labels.filter(l => l !== "UNREAD"); }
    }
    return json({ ok: true });
  }
  if (path === "/api/email/unread-counts") return json({ counts: { INBOX: messages.filter(m => m.labels.includes("INBOX") && !m.isRead).length } });
  if (path === "/api/email/changes") return json({ changed: false });
  if (path === "/api/integrations/hubspot") return json({ configured: false });
  if (path.startsWith("/api/email/drafts") && init?.method && init.method !== "GET") {
    const draft = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(String(init.body)); const id = path.split("/")[4] || "preview-draft";
    drafts.set(id, draft); return json({ ...draft, id, draftId: id, messageId: `message-${id}`, attachments: [] });
  }
  if (path === "/api/draft") return new Response("Hi Dana,\n\nI’ll send the outline and presenter bio by Friday.\n\nArturo", { headers: { "Content-Type": "text/plain" } });
  if (path.startsWith("/api/email/drafts/")) return json(drafts.get(path.split("/").at(-1)!) || {});
  const message = messages.find(item => path === `/api/email/${item.id}`);
  if (message) return json(message);
  return json([]);
};

function TaskReview() {
  const [open, setOpen] = useState(true);
  const [version, setVersion] = useState(0);
  return <ThemeProvider><div className="motion-app preview-phone"><section className="preview-message"><h1>Prepare the December workshop</h1><p>A task with its original email, an additional linked message, and your own notes.</p><button onClick={() => setOpen(true)}>Open task</button></section>
    <EditTaskDialog key={version} task={tasks[0]} allTasks={tasks} open={open} onOpenChange={setOpen} onSaved={() => setVersion(value => value + 1)} />
  </div></ThemeProvider>;
}

function Phone() {
  usePreviewKeyboard();
  const [tab, setTab] = useState<WorkbenchTab>("email");
  const [context, setContext] = useState<KittContext | null>(null);
  useNavigationHistory("workspace", tab, next => { setTab(next); });
  return <ThemeProvider><div className="motion-app is-phone phone-email preview-phone">
    <main><Activity mode={tab === "email" ? "visible" : "hidden"}><EmailInbox compact onNavigate={setTab} onAskKitt={value => { setContext(value); setTab("chat"); }} /></Activity>
      {tab !== "email" && <section className="preview-message"><h1>{tab === "chat" ? "KITT context preview" : tab}</h1><p>This local preview does not call AI or connected services.</p>{context && <pre>{context.text}</pre>}<button onClick={() => setTab("email")}>Return to email</button></section>}
    </main><PhoneNav activeTab={tab} onTabChange={setTab} />
  </div></ThemeProvider>;
}
function Review() {
  const [width, setWidth] = useState(390);
  const [view, setView] = useState(location.search.includes("task-review") ? "task" : "phone");
  return <div className="preview-review"><header><strong>Motion email · implementation review</strong><p>Tap Search folders to show the simulated phone keyboard.</p><button onClick={() => history.back()}>Back</button><button onClick={() => setWidth(width === 390 ? 320 : 390)}>{width === 390 ? "320px phone" : "390px phone"}</button><button onClick={() => setView(view === "phone" ? "task" : "phone")}>{view === "phone" ? "Task & emails" : "Inbox"}</button></header><PreviewPhoneFrame width={width} view={view} /><footer>Real components, fictional emails. Reload to reset. Native phone testing remains.</footer></div>;
}
createRoot(document.getElementById("root")!).render(location.search === "?phone" ? <Phone /> : location.search === "?task" ? <TaskReview /> : <Review />);
