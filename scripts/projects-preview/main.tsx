import { useState } from "react";
import { createRoot } from "react-dom/client";
import { HomeView } from "@/components/home/home-view";
import { ProjectView } from "@/components/project-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MARATHON, WORKSHOP, CLOCK, fakeProjectsApi, marathonRows, otherRows } from "@/components/__tests__/project-fixtures";
import { PROJECTS_CHANGED_EVENT, type ProjectOpenRequest } from "@/lib/project-plan";
import "@/app/globals.css";
import "@/app/motion-hub.css";
import "./preview.css";

const meetingStart = new Date(Date.now() + 35 * 60_000);
const embedded = new URLSearchParams(location.search).has("embedded");
if (embedded) document.documentElement.classList.add("preview-embedded");
const meetingEnd = new Date(meetingStart.getTime() + 30 * 60_000);
const api = fakeProjectsApi([...marathonRows(), ...otherRows().filter((row) => row.project_id === "p2")], (url) => {
  if (url === "/api/briefing") return Response.json({
    greeting: "Good afternoon", date: "Thursday, October 22", ...CLOCK, failed: [],
    calendar: { total: 1, events: [{ id: "preview-meeting", title: "Planning meeting", time: meetingStart.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }), startIso: meetingStart.toISOString(), endIso: meetingEnd.toISOString(), attendees: [], declined: false }] },
    emails: { unread: 0, items: [] }, holds: { pending: 0, items: [] }, followUps: { counts: {}, items: [] },
    tasks: { total: 1, unscheduledCount: 1, items: [{ id: "note", title: "Review the workshop outline", deadline: "2026-10-22", priority: 3, estimatedMinutes: 15 }] },
  });
  if (url.startsWith("/api/email/drafts")) return Response.json([]);
  // These two projects keep the preview focused on the approved pair of examples.
  if (url === "/api/projects/overview") return null;
  return null;
});
// All requests stay in this tab. Unknown routes return a fixture error, never reach a real service.
window.fetch = async (input, init) => {
  const tasks = String(input).match(/^\/api\/projects\/(p\d)\/tasks$/);
  if (tasks) {
    const timeline = await api.fetch(`/api/projects/${tasks[1]}/timeline`);
    return Response.json((await timeline.json()).phases);
  }
  const response = await api.fetch(input, init);
  if (String(input) === "/api/projects/overview") {
    const body = await response.json();
    body.projects = body.projects.filter((entry: { project: { id: string } }) => entry.project.id !== "p3");
    return Response.json(body);
  }
  return response;
};

function Preview() {
  const [open, setOpen] = useState<ProjectOpenRequest | null>(() => new URLSearchParams(location.search).has("project") ? { projectId: "p1", requestId: "initial" } : null);
  const [phone, setPhone] = useState(false);
  const [dark, setDark] = useState(true);
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState("");
  const explain = () => setNotice("This preview uses fixture data. Calendar, email and KITT services are not contacted.");
  const openProject = (request: Omit<ProjectOpenRequest, "requestId">) => setOpen({ ...request, requestId: String(Date.now()) });
  function scenario(value: string) {
    api.rows = [...marathonRows({ sendDue: value === "overdue" ? "2026-10-20" : "2026-10-23" }), ...otherRows().filter((row) => row.project_id === "p2")];
    if (value === "complete") api.rows.filter((row) => row.parent_id === "outreach").forEach((row) => { row.status = "done"; });
    if (value === "empty") api.rows = api.rows.filter((row) => row.parent_id === null);
    setVersion((n) => n + 1);
    window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));
  }
  return (
    <>
      <aside className="preview-controls" aria-label="Preview controls">
        <span>Implementation preview · fixture data</span>
        <button onClick={() => setOpen(null)}>Home</button>
        <button onClick={() => openProject({ projectId: "p1" })}>Project</button>
        <button onClick={() => setPhone(!phone)}>{phone ? "Desktop width" : "Phone width"}</button>
        <button onClick={() => { document.documentElement.classList.toggle("dark", !dark); setDark(!dark); }}>{dark ? "Light mode" : "Dark mode"}</button>
        <select aria-label="Example state" defaultValue="attention" onChange={(event) => scenario(event.target.value)}>
          <option value="attention">Due tomorrow</option><option value="overdue">Overdue</option><option value="complete">Outreach finished</option><option value="empty">Phases without steps</option>
        </select>
      </aside>
      {phone ? <iframe className="preview-phone" title="Phone preview" src={`?embedded${open ? "&project" : ""}`} /> : <TooltipProvider>
        <div className={`motion-app preview-app${phone ? " is-phone" : ""}`}>
          <header className="motion-topbar">
            <button className="motion-brand" onClick={() => setOpen(null)}><img src="/amaru-logo.svg" width="32" height="36" alt="Amaru" /><span>Motion</span></button>
            <span>{open ? "Projects" : "Home"}</span>
            <button className="pp-btn" onClick={explain}>KITT</button>
          </header>
          <main className="preview-workspace">
            {notice && <p role="status" className="preview-notice">{notice} <button onClick={() => setNotice("")}>Dismiss</button></p>}
            {open ? <div className="pp-page preview-project"><ProjectView key={`${open.projectId}-${version}`} initialProject={open.projectId === "p2" ? WORKSHOP : MARATHON} openRequest={open} backLabel="Home" onBack={() => setOpen(null)} onAskKitt={explain} /></div> :
              <HomeView key={version} onOpenTasks={explain} onOpenCalendar={explain} onOpenHolds={explain} onOpenCrm={explain} onOpenKitt={explain} onAskKitt={explain} onOpenProject={openProject} onOpenProjects={() => openProject({ projectId: "p1" })} />}
          </main>
          <footer className="preview-footer">Local review · changes stay in this tab</footer>
        </div>
      </TooltipProvider>}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Preview />);
