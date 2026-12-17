import { z } from "zod";
import { EMAIL_TOOL_INPUT_SCHEMAS } from "./kitt-email-tools";
import { MEALS } from "./meal-times";

// Tool input shapes mirror TOOL_DEFINITIONS' JSON schemas. Descriptions are
// pulled from TOOL_DEFINITIONS, but the tool LIST here is a second registry:
// this map is what the MCP server actually registers, so a tool added to
// ai-tools.ts and not to this map is invisible over the bridge with no error.
// Exported so tool-registry-parity.test.ts can hold the two in agreement.
export const TOOL_INPUT_SCHEMAS: Record<string, Record<string, z.ZodType>> = {
  ...EMAIL_TOOL_INPUT_SCHEMAS,
  schedule_tasks: {
    commit: z.boolean().describe("true = create events + update tasks; false = preview only"),
  },
  create_task: {
    title: z.string().describe("Task title"),
    priority: z.number().optional().describe("1=urgent, 2=high, 3=medium, 4=low"),
    estimated_minutes: z.number().optional().describe("Estimated duration in minutes"),
    deadline: z.string().optional().describe("Deadline date YYYY-MM-DD"),
  },
  create_calendar_event: {
    title: z.string().describe("Event title/summary"),
    start_time: z.string().describe("Start time, ISO 8601"),
    end_time: z.string().describe("End time, ISO 8601"),
    description: z.string().optional().describe("Optional description"),
  },
  suggest_hold_times: {
    duration_minutes: z.number().optional().describe("Hold duration in minutes (default 30)"),
    count: z.number().optional().describe("Number of suggestions (default 3)"),
    business_days: z
      .number()
      .optional()
      .describe(
        "Search window in business days, starting 3 business days out (default 5, i.e. days 3–7)"
      ),
    meeting_mode: z.enum(["zoom", "in_person"]).optional(),
    meal: z.enum(MEALS).optional().describe("Offer only that meal's usual start times"),
  },
  create_hold: {
    prospect_name: z.string().describe("Prospect or hold label"),
    prospect_email: z.string().optional(),
    meeting_mode: z.enum(["zoom", "in_person"]).optional(),
    duration_minutes: z
      .number()
      .optional()
      .describe("Meeting length (30, 45, or 60) when the server picks the times. Default 30."),
    meal: z
      .enum(MEALS)
      .optional()
      .describe("Breakfast, lunch, or dinner: the server offers only that meal's usual start times"),
    proposed_times: z
      .array(z.object({ start: z.string(), end: z.string() }))
      .optional()
      .describe(
        "Exact ISO-8601 hold slots. Omit to book three options 3–7 business days out and get the outreach email back."
      ),
    outreach_channel: z.enum(["email", "linkedin"]).optional(),
    message_draft: z.string().optional(),
    expires_at: z.string().optional(),
  },
  update_task_status: {
    task_title: z.string().describe("Title (or partial) of the task; fuzzy-matched"),
    status: z.enum(["pending", "in_progress", "done"]).describe("New status"),
  },
  draft_email_reply: {
    original_from: z.string().describe("Who sent the original email"),
    original_subject: z.string().optional(),
    original_snippet: z.string().optional(),
    intent: z.string().describe("What Arturo wants to communicate"),
    tone: z.enum(["casual", "professional", "formal"]).optional(),
  },
  list_tasks: {
    include_done: z.boolean().optional().describe("Include completed tasks (default false)"),
  },
  find_free_slots: {
    date: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
    min_duration_minutes: z.number().optional().describe("Minimum slot minutes (default 30)"),
  },
  list_calendar_events: {
    date: z.string().optional().describe("Day to list, e.g. 'today' or '2026-07-24'"),
    days: z.number().optional().describe("How many days to include (default 1)"),
  },
  move_calendar_event: {
    event_id: z.string().describe("Event ID from list_calendar_events"),
    start_time: z.string().describe("New start, ISO 8601 with an explicit date"),
    end_time: z.string().describe("New end, ISO 8601 with an explicit date"),
  },
  update_calendar_event: {
    event_id: z.string().describe("Event ID from list_calendar_events"),
    title: z.string().optional().describe("New title"),
    description: z.string().optional().describe("New description"),
    location: z.string().optional().describe("New location"),
  },
  delete_calendar_event: {
    event_id: z.string().describe("Event ID from list_calendar_events"),
  },
};
