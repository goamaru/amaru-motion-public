/* Real-shaped projects for the project view and Home tests, and a stand-in for the API they read.
   The plan is built by the real buildPlanPhases(), so a test sees what the server would send. */
import { buildPlanPhases, type PlanTaskRow } from "@/lib/project-plan";
import type { Project } from "@/lib/types";

export const CLOCK = { todayKey: "2026-10-22", timeZone: "America/New_York" };
const day = (key: string) => `${key}T00:00:00.000Z`;

export function project(id: string, name: string, start: string, deadline: string): Project {
  return { id, name, description: null, deadline: day(deadline), start_date: day(start), status: "active", color: null, template_id: "blank", created_at: "", updated_at: "" };
}

export const MARATHON = project("p1", "Spring Benefit Breakfast", "2026-10-19", "2027-04-19");
export const WORKSHOP = project("p2", "Career workshop", "2026-10-26", "2026-11-20");
export const REVIEW = project("p3", "Quarterly partner review", "2026-10-01", "2026-11-14");

function row(projectId: string, id: string, title: string, extra: Partial<PlanTaskRow> = {}): PlanTaskRow {
  return { id, project_id: projectId, parent_id: null, title, status: "pending", priority: 3, deadline: null, planned_start: null, planned_end: null, estimated_minutes: null, description: null, source: "manual", source_ref: null, sort_order: 0, ...extra };
}

/**
 * The approved mockup's project: Outreach 2 of 3 done with the invitation (an email task) due
 * tomorrow, then Planning, Logistics, Execution and Follow-up. `venueDue` gives Logistics a date.
 */
export function marathonRows({ sendDue = "2026-10-23", venueDue = null as string | null } = {}): PlanTaskRow[] {
  const p = "p1";
  return [
    row(p, "outreach", "Outreach", { planned_start: day("2026-10-19"), planned_end: day("2026-12-04"), sort_order: 0 }),
    row(p, "guests", "Build the guest list", { parent_id: "outreach", status: "done", sort_order: 0 }),
    row(p, "outline", "Write the invitation outline", { parent_id: "outreach", status: "done", sort_order: 1 }),
    row(p, "send", "Send invitation draft", { parent_id: "outreach", sort_order: 2, deadline: day(sendDue), estimated_minutes: 10, source: "email", source_ref: "msg-123", description: "Lena wants it before Friday." }),
    row(p, "planning", "Planning", { planned_start: day("2026-10-19"), planned_end: day("2027-04-19"), sort_order: 1 }),
    row(p, "budget", "Confirm the planning budget", { parent_id: "planning", estimated_minutes: 15, sort_order: 0 }),
    row(p, "review-budget", "Review the budget with the organizer", { parent_id: "planning", sort_order: 1 }),
    row(p, "logistics", "Logistics", { planned_start: day("2026-12-04"), planned_end: day("2027-01-19"), sort_order: 2 }),
    row(p, "venue", "Confirm venue and catering", { parent_id: "logistics", deadline: venueDue ? day(venueDue) : null }),
    row(p, "execution", "Execution", { planned_start: day("2027-01-19"), planned_end: day("2027-03-05"), sort_order: 3 }),
    row(p, "materials", "Prepare the event materials", { parent_id: "execution" }),
    row(p, "followup", "Follow-up", { planned_start: day("2027-03-05"), planned_end: day("2027-04-19"), sort_order: 4 }),
    row(p, "thanks", "Prepare participant follow-up", { parent_id: "followup" }),
  ];
}

/** A workshop that starts next week, and a review with an overdue task another waits on. */
export function otherRows(): PlanTaskRow[] {
  return [
    row("p2", "agenda", "Agenda", { planned_start: day("2026-10-26"), planned_end: day("2026-11-02"), sort_order: 0 }),
    row("p2", "confirm-agenda", "Confirm the training agenda", { parent_id: "agenda" }),
    row("p2", "run", "Run the workshop", { planned_start: day("2026-11-02"), planned_end: day("2026-11-20"), sort_order: 1 }),
    row("p2", "feedback", "Collect feedback", { parent_id: "run" }),
    row("p3", "gather", "Gather numbers", { planned_start: day("2026-10-01"), planned_end: day("2026-10-30"), sort_order: 0 }),
    row("p3", "q3", "Pull the Q3 placement numbers", { parent_id: "gather", deadline: day("2026-10-20"), estimated_minutes: 45 }),
    row("p3", "survey", "Ask Dana for the survey results", { parent_id: "gather", status: "done", sort_order: 1 }),
    row("p3", "present", "Present", { planned_start: day("2026-10-30"), planned_end: day("2026-11-14"), sort_order: 1 }),
    row("p3", "deck", "Build the review deck", { parent_id: "present" }),
  ];
}

export interface FakeApi {
  rows: PlanTaskRow[];
  requests: Array<{ method: string; url: string; body: unknown }>;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Answers what the project screens ask, from `rows`; a PATCH to a task changes it there. */
export function fakeProjectsApi(rows: PlanTaskRow[], extra: (url: string) => Response | null = () => null): FakeApi {
  const api: FakeApi = { rows, requests: [], fetch: async () => json({}) };
  const projects: Record<string, Project> = { p1: MARATHON, p2: WORKSHOP, p3: REVIEW };
  const dependencies = () => {
    const deck = api.rows.find((task) => task.id === "deck");
    const q3 = api.rows.find((task) => task.id === "q3");
    return deck && q3 ? [{ task_id: "deck", task_title: deck.title, task_status: deck.status, depends_on_id: "q3", depends_on_title: q3.title, depends_on_status: q3.status }] : [];
  };
  const phases = (id: string) => buildPlanPhases(api.rows, dependencies()).get(id) ?? [];
  api.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body ?? null;
    api.requests.push({ method, url, body });
    const custom = extra(url);
    if (custom) return custom;
    if (url === "/api/tasks" && method === "POST") {
      const input = body as Partial<PlanTaskRow>;
      const task = row(input.project_id!, `added-${api.rows.length}`, input.title!, input);
      api.rows.push(task);
      return json(task, 201);
    }
    let match: RegExpMatchArray | null;
    if ((match = url.match(/^\/api\/projects\/(p\d)\/timeline$/))) return json({ ...CLOCK, phases: phases(match[1]) });
    if ((match = url.match(/^\/api\/projects\/(p\d)\/tasks$/))) return json([]);
    if (/^\/api\/tasks\/[^/]+\/emails$/.test(url)) return json([]);
    if ((match = url.match(/^\/api\/projects\/(p\d)$/))) return json(projects[match[1]]);
    if (url === "/api/projects") return json(Object.values(projects));
    if (url === "/api/projects/overview") {
      return json({ ...CLOCK, projects: ["p1", "p2", "p3"].map((id) => ({ project: projects[id], phases: phases(id) })) });
    }
    if ((match = url.match(/^\/api\/tasks\/([\w-]+)$/)) && method === "PATCH") {
      const task = api.rows.find((candidate) => candidate.id === match![1]);
      if (task && body && typeof body === "object" && "status" in body) task.status = (body as { status: PlanTaskRow["status"] }).status;
      return json(task ?? {}, task ? 200 : 404);
    }
    return json({ error: `No fake for ${method} ${url}` }, 404);
  };
  return api;
}
