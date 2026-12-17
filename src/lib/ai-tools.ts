import { runTimeblock, type TimeblockResult } from "@/lib/timeblock";
import { createEvent, listEvents, getEvent } from "@/lib/google-calendar";
import {
  getOpenSlotsForDay,
  formatLocalTime,
  getSchedulingTimeZone,
} from "@/lib/calendar-busy";
import {
  rescheduleCalendarEvent,
  removeCalendarEvent,
  updateCalendarEventDetails,
} from "@/lib/calendar-edit";
import {
  resolveEventDate,
  resolveEventTime,
  TimeParseError,
  type ResolvedTime,
} from "@/lib/event-time";
import { zonedDateParts, zonedDateTimeToDate } from "@/lib/time-zones";
import { query } from "@/lib/db";
import { createCalendarHold } from "@/lib/hold-manager";
import {
  DEFAULT_BUSINESS_DAY_WINDOW,
  DEFAULT_MIN_LEAD_BUSINESS_DAYS,
  suggestCalendarHolds,
} from "@/lib/hold-suggestions";
import {
  buildHoldEmailDraft,
  HoldEmailValidationError,
  normalizeBookingLink,
} from "@/lib/hold-email";
import { getEffectivePriority, sortTasksByUrgency } from "@/lib/task-priority";
import { getMeetingTypeProfiles } from "@/lib/meeting-types";
import {
  PRIORITY_LABELS,
  type CreateHoldInput,
  type MeetingMode,
  type ProposedTime,
  type Task,
} from "@/lib/types";
import { v4 as uuidv4 } from "uuid";
import { formatDateLabel } from "@/lib/date-utils";
import { getSetting } from "@/lib/settings";
import { BOOKING_LINK_KEY, EMAIL_FROM_NAME_KEY } from "@/lib/settings-helpers";
import { EMAIL_TOOL_DEFINITIONS, executeEmailTool } from "./kitt-email-tools";
import {
  formatStartTimes,
  isMeal,
  MEAL_START_TIMES,
  MEALS,
  mealStartTimes,
  type Meal,
} from "@/lib/meal-times";

// ─── Tool definitions (OpenAI function-calling format) ──────

/** Shared by both hold tools, so KITT books a lunch at lunch time. */
const MEAL_DESCRIPTION = `For a breakfast, lunch, or dinner, offer only that meal's usual start times: ${MEALS.map(
  (meal) => `${meal} at ${formatStartTimes(MEAL_START_TIMES[meal])}`
).join("; ")}.`;

export const TOOL_DEFINITIONS = [
  ...EMAIL_TOOL_DEFINITIONS,
  {
    type: "function" as const,
    function: {
      name: "schedule_tasks",
      description:
        "Schedule all pending tasks into open Google Calendar slots for today. " +
        "Finds open time between existing meetings (8 AM - 6 PM, 15 min buffer), " +
        "assigns tasks by priority, and creates calendar events. " +
        "Call with commit=false to preview, commit=true to actually create events.",
      parameters: {
        type: "object",
        properties: {
          commit: {
            type: "boolean",
            description:
              "If true, create the calendar events and update task statuses. If false, just return a preview of what would be scheduled.",
          },
        },
        required: ["commit"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "create_task",
      description:
        "Create a new task in the task list. Use when the user asks to add, create, or track a new task.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Task title" },
          priority: {
            type: "number",
            description: "Priority level: 1=Urgent, 2=High, 3=Medium, 4=Low",
          },
          estimated_minutes: {
            type: "number",
            description: "Estimated duration in minutes",
          },
          deadline: {
            type: "string",
            description: "Deadline date in YYYY-MM-DD format",
          },
        },
        required: ["title"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "create_calendar_event",
      description:
        "Create a new event on Google Calendar. Use when the user asks to block time, create a meeting, or add an event.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Event title/summary" },
          start_time: {
            type: "string",
            description: "Start time in ISO 8601 format (e.g. 2026-03-24T09:00:00)",
          },
          end_time: {
            type: "string",
            description: "End time in ISO 8601 format",
          },
          description: { type: "string", description: "Optional event description" },
        },
        required: ["title", "start_time", "end_time"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "suggest_hold_times",
      description:
        "Preview available Google Calendar slots for a prospective hold WITHOUT reserving anything. " +
        "Slots start 3 business days out (prospects need time to reply) and span a 5-business-day window by default. " +
        "Use a 30, 45, or 60 minute duration and specify Zoom or in person. In-person options require a fully open " +
        "three-hour window but return only the recipient-visible meeting time. " +
        "Only needed when the user wants to review times first — create_hold finds its own times.",
      parameters: {
        type: "object",
        properties: {
          duration_minutes: {
            type: "number",
            enum: [30, 45, 60],
            description: "Length of each hold: 30, 45, or 60 minutes. Default: 30.",
          },
          count: {
            type: "number",
            description: "Number of suggestions. Default: 3.",
          },
          business_days: {
            type: "number",
            description:
              "Size of the search window in business days, starting 3 business days out. Default: 5 (days 3–7).",
          },
          meeting_mode: {
            type: "string",
            enum: ["zoom", "in_person"],
            description: "Meeting mode. Default: zoom.",
          },
          meal: {
            type: "string",
            enum: [...MEALS],
            description: MEAL_DESCRIPTION,
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "create_hold",
      description:
        "Create one tracked calendar hold for a prospect — the same operation as the Holds screen. " +
        "Writes tentative, busy Google Calendar events and adds the matching row to the Holds ledger, then " +
        "returns the ready-to-send outreach email (three options plus the booking link). " +
        "Omit proposed_times and the server books three open slots on three different days, 3–7 business days out. " +
        "Only pass proposed_times when the user dictated exact times. Use this instead of create_calendar_event " +
        "whenever the user asks for holds.",
      parameters: {
        type: "object",
        properties: {
          prospect_name: { type: "string", description: "Prospect or hold label" },
          prospect_email: { type: "string", description: "Optional prospect email" },
          meeting_mode: {
            type: "string",
            enum: ["zoom", "in_person"],
            description:
              "For in_person, creates travel before, a protected meeting hour, and travel after for every option.",
          },
          duration_minutes: {
            type: "number",
            enum: [30, 45, 60],
            description:
              "Meeting length when the server picks the times. Default: 30.",
          },
          meal: {
            type: "string",
            enum: [...MEALS],
            description: `${MEAL_DESCRIPTION} Only used when the server picks the times.`,
          },
          proposed_times: {
            type: "array",
            description:
              "Exact hold slots. Leave out to let the server book three options 3–7 business days out.",
            items: {
              type: "object",
              properties: {
                start: { type: "string", description: "ISO-8601 start time" },
                end: { type: "string", description: "ISO-8601 end time" },
              },
              required: ["start", "end"],
            },
          },
          outreach_channel: {
            type: "string",
            enum: ["email", "linkedin"],
          },
          message_draft: { type: "string", description: "Optional outreach context" },
          expires_at: { type: "string", description: "Optional ISO-8601 expiry" },
        },
        required: ["prospect_name"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "update_task_status",
      description:
        "Update the status of an existing task. Use when the user says they finished a task, want to start a task, or want to re-open a task.",
      parameters: {
        type: "object",
        properties: {
          task_title: {
            type: "string",
            description: "The title (or partial title) of the task to update. Will fuzzy-match against existing tasks.",
          },
          status: {
            type: "string",
            enum: ["pending", "in_progress", "done"],
            description: "New status for the task",
          },
        },
        required: ["task_title", "status"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "draft_email_reply",
      description:
        "Draft an email reply in Arturo's voice. Returns the draft text for review. " +
        "Use when the user asks to draft, write, or compose a reply to an email.",
      parameters: {
        type: "object",
        properties: {
          original_from: {
            type: "string",
            description: "Who sent the original email (name or email)",
          },
          original_subject: {
            type: "string",
            description: "Subject of the email being replied to",
          },
          original_snippet: {
            type: "string",
            description: "Brief summary or snippet of the original email content",
          },
          intent: {
            type: "string",
            description: "What Arturo wants to communicate (e.g., 'accept the meeting', 'decline politely', 'follow up on proposal')",
          },
          tone: {
            type: "string",
            enum: ["casual", "professional", "formal"],
            description: "Tone of the reply. Default: professional",
          },
        },
        required: ["original_from", "intent"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_tasks",
      description:
        "List active tasks grouped by priority. Shows title, priority, deadline, status, and estimated time. " +
        "Use when the user asks 'what should I focus on', 'show my tasks', 'what's on my plate'.",
      parameters: {
        type: "object",
        properties: {
          include_done: {
            type: "boolean",
            description: "Include completed tasks. Default: false",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "find_free_slots",
      description:
        "Find open time slots on the calendar for a given date. Returns available windows between meetings. " +
        "Use when the user asks 'when am I free', 'find time for', 'what's my availability'.",
      parameters: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "Date to check in YYYY-MM-DD format. Defaults to today.",
          },
          min_duration_minutes: {
            type: "number",
            description: "Minimum slot duration in minutes. Default: 30",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_calendar_events",
      description:
        "List existing calendar events with their IDs. This is the ONLY way to obtain an " +
        "event_id, and every edit tool requires one. Call this first whenever the user refers " +
        "to an existing event ('move my 2pm', 'cancel the call with Dana'). Never guess an ID.",
      parameters: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "Day to list, e.g. 'today', 'tomorrow', '2026-07-24'. Defaults to today.",
          },
          days: {
            type: "number",
            description: "How many days from that date to include. Default 1.",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "move_calendar_event",
      description:
        "Reschedule an existing event to a new time. Use for 'move', 'reschedule', 'push back', " +
        "'shift'. Requires an event_id from list_calendar_events. Keeps any attached Zoom meeting " +
        "in sync. Cannot reschedule all-day events. Events that have other attendees are " +
        "REFUSED — moving them would email those people, so tell the user to make that change " +
        "in Google Calendar directly. Supply an explicit calendar date (YYYY-MM-DD); a bare " +
        "weekday like 'next Tuesday' is refused as ambiguous.",
      parameters: {
        type: "object",
        properties: {
          event_id: {
            type: "string",
            description: "Event ID from list_calendar_events. Required — never invent one.",
          },
          start_time: {
            type: "string",
            description: "New start. Use ISO 8601 with an explicit date, e.g. 2026-07-24T14:00:00",
          },
          end_time: {
            type: "string",
            description: "New end. Use ISO 8601 with an explicit date, e.g. 2026-07-24T15:00:00",
          },
        },
        required: ["event_id", "start_time", "end_time"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "update_calendar_event",
      description:
        "Change an existing event's title, description, or location — not its time. " +
        "Use move_calendar_event to change timing. Requires an event_id from list_calendar_events. " +
        "Events that have other attendees are REFUSED — editing them would email those people, " +
        "so tell the user to make that change in Google Calendar directly.",
      parameters: {
        type: "object",
        properties: {
          event_id: {
            type: "string",
            description: "Event ID from list_calendar_events. Required — never invent one.",
          },
          title: { type: "string", description: "New title" },
          description: { type: "string", description: "New description" },
          location: { type: "string", description: "New location" },
        },
        required: ["event_id"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "delete_calendar_event",
      description:
        "Cancel and delete an existing event. Use for 'cancel', 'delete', 'remove'. Requires an " +
        "event_id from list_calendar_events. Deletion cannot be undone, and any attached Zoom " +
        "meeting is deleted too. Events that have other attendees are REFUSED — cancelling them " +
        "would email those people, so tell the user to do it in Google Calendar directly.",
      parameters: {
        type: "object",
        properties: {
          event_id: {
            type: "string",
            description: "Event ID from list_calendar_events. Required — never invent one.",
          },
        },
        required: ["event_id"],
      },
    },
  },
];

// ─── Tool executors ─────────────────────────────────────────

export type ToolResult = {
  success: boolean;
  data?: unknown;
  error?: string;
};

async function executeScheduleTasks(args: {
  commit: boolean;
}): Promise<ToolResult> {
  try {
    const result: TimeblockResult = await runTimeblock({
      commit: args.commit,
    });
    return { success: true, data: result };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Scheduling failed",
    };
  }
}

async function executeCreateTask(args: {
  title: string;
  priority?: number;
  estimated_minutes?: number;
  deadline?: string;
}): Promise<ToolResult> {
  try {
    const id = uuidv4();
    const priority = args.priority ?? 3;
    const deadline = args.deadline
      ? new Date(args.deadline).toISOString()
      : null;

    await query(
      `INSERT INTO tasks (id, title, priority, estimated_minutes, deadline, status, source)
       VALUES ($1, $2, $3, $4, $5, 'pending', 'manual')`,
      [id, args.title, priority, args.estimated_minutes ?? null, deadline]
    );

    return {
      success: true,
      data: {
        id,
        title: args.title,
        priority,
        priority_label: PRIORITY_LABELS[priority] ?? PRIORITY_LABELS[4],
        estimated_minutes: args.estimated_minutes ?? null,
        deadline: args.deadline ?? null,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to create task",
    };
  }
}

async function executeCreateCalendarEvent(args: {
  title: string;
  start_time: string;
  end_time: string;
  description?: string;
}): Promise<ToolResult> {
  // Wall times in Arturo's zone, placed by Google. `new Date()` would read a
  // time with no zone in the server's, UTC on Vercel: 7:30 AM became 2:30 AM.
  const timeZone = await getSchedulingTimeZone();
  const now = new Date();
  let start, end;
  try {
    start = resolveEventTime("start_time", wallTimeIn(args.start_time, timeZone), { now, timeZone });
    end = resolveEventTime("end_time", wallTimeIn(args.end_time, timeZone), { now, timeZone });
  } catch (err) {
    return toolErrorFrom(err, "Could not parse the event times");
  }

  const ambiguous = ambiguityRefusal(start, end);
  if (ambiguous) return ambiguous;
  // A month and day with no year is read as this year's, so "Jan 5" asked
  // for in late December would land eleven months ago.
  if (wallTimeToDate(start).getTime() < now.getTime() - 24 * 60 * 60 * 1000) {
    return {
      success: false,
      error:
        `"${start.sourceText}" resolves to ${start.dateTime}, which has already passed. ` +
        `Ask the user which date they mean and pass it as an explicit ISO date (YYYY-MM-DDTHH:MM:SS).`,
    };
  }

  try {
    const event = await createEvent({
      summary: args.title,
      description: args.description,
      start: { dateTime: start.dateTime, timeZone: start.timeZone },
      end: { dateTime: end.dateTime, timeZone: end.timeZone },
    });

    return {
      success: true,
      data: {
        id: event.id,
        title: args.title,
        // What was booked, so the answer to Arturo names the real date.
        start: start.dateTime,
        end: end.dateTime,
        time_zone: timeZone,
        htmlLink: event.htmlLink,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to create event",
    };
  }
}

/**
 * The booking link of the meeting type a hold matches, as Email and the Holds
 * screen use: same format and length, the default type first. The default
 * link is only the fallback, so a 1-hour lunch doesn't offer a link set up
 * for 30-minute calls when a 1-hour type has its own.
 */
async function bookingLinkFor(meetingMode: MeetingMode, durationMinutes: number): Promise<string> {
  const matching = (await getMeetingTypeProfiles()).filter((profile) =>
    profile.enabled && profile.meetingMode === meetingMode && profile.durationMinutes === durationMinutes);
  return (matching.find((profile) => profile.isDefault) ?? matching[0])?.bookingLink ||
    (await getSetting(BOOKING_LINK_KEY));
}

async function executeSuggestHoldTimes(args: {
  duration_minutes?: number;
  count?: number;
  business_days?: number;
  meeting_mode?: "zoom" | "in_person";
  meal?: Meal;
}): Promise<ToolResult> {
  try {
    const durationMinutes = args.duration_minutes ?? 30;
    if (![30, 45, 60].includes(durationMinutes)) {
      return {
        success: false,
        error: "Hold duration must be 30, 45, or 60 minutes",
      };
    }
    if (args.meal !== undefined && !isMeal(args.meal)) {
      return { success: false, error: "Meal must be breakfast, lunch, or dinner" };
    }
    const timeZone = await getSchedulingTimeZone();
    const slots = await suggestCalendarHolds({
      durationMinutes,
      count: args.count ?? 3,
      businessDays: args.business_days ?? DEFAULT_BUSINESS_DAY_WINDOW,
      distinctDaysOnly: true,
      meetingMode: args.meeting_mode ?? "zoom",
      timeZone,
      startTimes: args.meal ? mealStartTimes(args.meal, durationMinutes) : undefined,
    });
    const bookingLink = await bookingLinkFor(args.meeting_mode ?? "zoom", durationMinutes);
    return {
      success: true,
      data: {
        slots,
        time_zone: timeZone,
        duration_minutes: durationMinutes,
        meeting_mode: args.meeting_mode ?? "zoom",
        protected_minutes: args.meeting_mode === "in_person" ? 180 : durationMinutes,
        booking_link: bookingLink || null,
        min_lead_business_days: DEFAULT_MIN_LEAD_BUSINESS_DAYS,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to suggest hold times",
    };
  }
}

/** Visible slot length in minutes, or null when starts/ends are malformed. */
function slotMinutes(slot: ProposedTime): number | null {
  const ms = Date.parse(slot.end) - Date.parse(slot.start);
  return Number.isFinite(ms) ? Math.round(ms / (60 * 1000)) : null;
}

/**
 * One tool call, same outcome as the Holds screen: when the model does not
 * supply exact times, find three open slots on three distinct days 3–7
 * business days out, reserve them, and hand back the standard outreach email
 * with the booking link. Chaining suggest → create → compose by hand is where
 * mid-size models fall over, so the server owns the whole sequence.
 */
async function executeCreateHold(
  { meal, ...args }: Omit<CreateHoldInput, "proposed_times"> & {
    proposed_times?: ProposedTime[];
    duration_minutes?: number;
    meal?: Meal;
  }
): Promise<ToolResult> {
  try {
    if (meal !== undefined && !isMeal(meal)) {
      return { success: false, error: "Meal must be breakfast, lunch, or dinner" };
    }
    const meetingMode = args.meeting_mode ?? "zoom";
    const timeZone = await getSchedulingTimeZone();
    let proposedTimes = args.proposed_times ?? [];

    if (proposedTimes.length === 0) {
      const durationMinutes = args.duration_minutes ?? 30;
      if (![30, 45, 60].includes(durationMinutes)) {
        return {
          success: false,
          error: "Hold duration must be 30, 45, or 60 minutes",
        };
      }

      // The Holds screen refuses to reserve anything until the booking link
      // exists, because the email is the point. Match that here.
      try {
        normalizeBookingLink(await bookingLinkFor(meetingMode, durationMinutes));
      } catch (err) {
        if (err instanceof HoldEmailValidationError) {
          return {
            success: false,
            error:
              "No booking link is configured. Add your calendar link in Settings, then try the hold again.",
          };
        }
        throw err;
      }

      const slots = await suggestCalendarHolds({
        durationMinutes,
        count: 3,
        distinctDaysOnly: true,
        meetingMode,
        timeZone,
        startTimes: meal ? mealStartTimes(meal, durationMinutes) : undefined,
      });
      if (slots.length !== 3) {
        return {
          success: false,
          error: `Only ${slots.length} open day${slots.length === 1 ? "" : "s"} between ${DEFAULT_MIN_LEAD_BUSINESS_DAYS} and ${DEFAULT_MIN_LEAD_BUSINESS_DAYS + DEFAULT_BUSINESS_DAY_WINDOW - 1} business days out. No holds were created.`,
        };
      }
      proposedTimes = slots.map((slot) => ({ start: slot.start, end: slot.end }));
    }

    const hold = await createCalendarHold({
      ...args,
      meeting_mode: meetingMode,
      proposed_times: proposedTimes,
    });
    const heldMinutes = hold.proposed_times[0] ? slotMinutes(hold.proposed_times[0]) : null;
    const bookingLink = await bookingLinkFor(meetingMode, heldMinutes ?? args.duration_minutes ?? 30);

    let emailDraft: string | null = null;
    let emailDraftNote: string | undefined;
    try {
      const durations = hold.proposed_times.map(slotMinutes);
      const durationMinutes = durations[0];
      if (hold.proposed_times.length !== 3) {
        throw new HoldEmailValidationError(
          "The outreach email needs exactly three proposed times"
        );
      }
      if (
        durationMinutes == null ||
        !durations.every((minutes) => minutes === durationMinutes)
      ) {
        throw new HoldEmailValidationError(
          "The outreach email needs three options of the same length"
        );
      }
      emailDraft = buildHoldEmailDraft({
        prospectName: hold.prospect_name,
        slots: hold.proposed_times,
        durationMinutes,
        bookingLink,
        senderName: await getSetting(EMAIL_FROM_NAME_KEY, "Arturo"),
        timeZone,
        meetingMode,
      });
    } catch (err) {
      // The hold is already reserved; a missing draft is a footnote, not a
      // failure. Tell the model why so it can say so (or draft by hand).
      emailDraftNote =
        err instanceof Error ? err.message : "Email draft unavailable";
    }

    return {
      success: true,
      data: {
        id: hold.id,
        prospect_name: hold.prospect_name,
        proposed_times: hold.proposed_times,
        status: hold.status,
        google_event_ids: hold.google_event_ids,
        expires_at: hold.expires_at,
        email_draft: emailDraft,
        ...(emailDraftNote ? { email_draft_note: emailDraftNote } : {}),
        booking_link: bookingLink || null,
        time_zone: timeZone,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to create hold",
    };
  }
}

async function executeUpdateTaskStatus(args: {
  task_title: string;
  status: string;
}): Promise<ToolResult> {
  try {
    // Fuzzy match: find task whose title contains the search string (case-insensitive)
    const matches = await query<Task>(
      `SELECT id, title, status FROM tasks
       WHERE LOWER(title) LIKE $1
         AND status != $2
       ORDER BY priority ASC, created_at DESC
       LIMIT 1`,
      [`%${args.task_title.toLowerCase()}%`, args.status]
    );

    if (matches.length === 0) {
      return {
        success: false,
        error: `No task found matching "${args.task_title}" (or it already has status "${args.status}")`,
      };
    }

    const task = matches[0];
    const updates: string[] = [`status = $1`];
    const params: unknown[] = [args.status];

    if (args.status === "done") {
      updates.push(`completed_at = NOW()`);
    } else {
      updates.push(`completed_at = NULL`);
    }

    params.push(task.id);

    await query(
      `UPDATE tasks SET ${updates.join(", ")} WHERE id = $${params.length}`,
      params
    );

    return {
      success: true,
      data: {
        id: task.id,
        title: task.title,
        previousStatus: task.status,
        newStatus: args.status,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to update task",
    };
  }
}

async function executeDraftEmailReply(args: {
  original_from: string;
  original_subject?: string;
  original_snippet?: string;
  intent: string;
  tone?: string;
}): Promise<ToolResult> {
  // Return the context for the LLM to draft in Arturo's voice
  // The actual drafting happens in the LLM's response after this tool returns
  return {
    success: true,
    data: {
      instruction: "Draft an email reply in Arturo's voice based on the following context",
      from: args.original_from,
      subject: args.original_subject ?? "(no subject)",
      snippet: args.original_snippet ?? "(no content provided)",
      intent: args.intent,
      tone: args.tone ?? "professional",
      guidelines: [
        "Open with their first name (Hey [Name], or [Name],)",
        "Get to the point in the first sentence",
        "Short paragraphs (2-3 sentences max)",
        "End with clear next step or call to action",
        "Sign off with 'Best,' or 'Talk soon,'",
      ],
    },
  };
}

async function executeListTasks(args: {
  include_done?: boolean;
}): Promise<ToolResult> {
  try {
    const statusFilter = args.include_done
      ? ""
      : "WHERE status IN ('pending', 'scheduled', 'in_progress')";

    const tasks = await query<Task>(
      `SELECT title, priority, deadline, estimated_minutes, status, created_at
       FROM tasks
       ${statusFilter}
       ORDER BY priority ASC, deadline ASC NULLS LAST, created_at DESC
       LIMIT 50`
    );
    const prioritizedTasks = sortTasksByUrgency(tasks);

    const now = new Date();
    const grouped: Record<string, Array<{ title: string; deadline: string | null; estimated_minutes: number | null; status: string; overdue: boolean }>> = {
      [PRIORITY_LABELS[1]]: [],
      [PRIORITY_LABELS[2]]: [],
      [PRIORITY_LABELS[3]]: [],
      [PRIORITY_LABELS[4]]: [],
    };

    for (const t of prioritizedTasks) {
      const effectivePriority = getEffectivePriority(t);
      const key = PRIORITY_LABELS[effectivePriority] ?? PRIORITY_LABELS[4];
      const isOverdue = t.deadline
        ? new Date(t.deadline + "T23:59:59") < now && t.status !== "done"
        : false;

      grouped[key].push({
        title: t.title,
        deadline: t.deadline
          ? formatDateLabel(t.deadline, { month: "short", day: "numeric" })
          : null,
        estimated_minutes: t.estimated_minutes,
        status: t.status,
        overdue: isOverdue,
      });
    }

    // Remove empty groups
    for (const key of Object.keys(grouped)) {
      if (grouped[key].length === 0) delete grouped[key];
    }

    const overdueCount = prioritizedTasks.filter(
      (t) => t.deadline && new Date(t.deadline + "T23:59:59") < now && t.status !== "done"
    ).length;

    return {
      success: true,
      data: {
        total: prioritizedTasks.length,
        overdue: overdueCount,
        groups: grouped,
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to list tasks",
    };
  }
}

async function executeFindFreeSlots(args: {
  date?: string;
  min_duration_minutes?: number;
}): Promise<ToolResult> {
  // Was `new Date(args.date)`: an unparseable string became Invalid Date, the
  // day window was built from NaN, and the tool returned confident, meaningless
  // availability instead of failing.
  let target: Date;
  if (args.date) {
    target = new Date(`${args.date}T12:00:00Z`);
    if (Number.isNaN(target.getTime())) {
      return {
        success: false,
        error: `Could not parse the date "${args.date}". Use YYYY-MM-DD.`,
      };
    }
  } else {
    target = new Date();
  }

  try {
    const day = await getOpenSlotsForDay({
      on: target,
      minDurationMinutes: args.min_duration_minutes ?? 30,
    });

    return {
      success: true,
      data: {
        date: day.dateLabel,
        time_zone: day.timeZone,
        meetings_today: day.meetingCount,
        free_slots: day.slots.map((slot) => ({
          start: slot.start,
          end: slot.end,
          start_iso: slot.startIso,
          end_iso: slot.endIso,
          duration_minutes: slot.durationMinutes,
        })),
        total_free_minutes: day.slots.reduce(
          (sum, slot) => sum + slot.durationMinutes,
          0
        ),
      },
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to find free slots",
    };
  }
}

// ─── Calendar editing ───────────────────────────────────────

/**
 * Turn an error into a tool result the model can act on.
 *
 * A TimeParseError already carries the field, the offending value, today's
 * date and a correct example — the model self-corrects on the next round.
 * A bare `new Date()` failure produces "Invalid time value", which tells it
 * nothing, so it retries identically until the loop gives up.
 */
function toolErrorFrom(err: unknown, fallback: string): ToolResult {
  if (err instanceof TimeParseError) return { success: false, error: err.message };
  return { success: false, error: err instanceof Error ? err.message : fallback };
}

/**
 * "next Tuesday" resolves to a defensible date, but people disagree about
 * which one. Locally the user confirms the resolved date before anything
 * changes; with no confirmation surface here, a wrong guess silently books or
 * relocates a real meeting, so we make the model commit to a date instead.
 */
function ambiguityRefusal(start: ResolvedTime, end: ResolvedTime): ToolResult | null {
  if (start.certainty !== "ambiguous" && end.certainty !== "ambiguous") return null;
  return {
    success: false,
    error:
      `"${start.certainty === "ambiguous" ? start.sourceText : end.sourceText}" is ambiguous — ` +
      `it could mean more than one date. Ask the user which calendar date they mean and pass ` +
      `it as an explicit ISO date (YYYY-MM-DDTHH:MM:SS).`,
  };
}

const TIME_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i;

/** A time carrying its own offset ("…-08:00", "…Z") names a moment. It is
 *  given back as Arturo's wall time, since resolveEventTime reads only the
 *  wall clock and would drop the offset. */
function wallTimeIn(input: string, timeZone: string): string {
  const text = (input ?? "").trim();
  if (!TIME_WITH_OFFSET.test(text)) return input;
  const at = new Date(text.replace(" ", "T"));
  if (Number.isNaN(at.getTime())) return input;
  const p = zonedDateParts(at, timeZone);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}:${two(p.second)}`;
}

/** The moment a resolved wall time names in its zone. */
function wallTimeToDate(time: ResolvedTime): Date {
  const [date, clock] = time.dateTime.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = clock.split(":").map(Number);
  return zonedDateTimeToDate({ year, month, day, hour, minute }, time.timeZone);
}

/** Attendees other than the user. Editing these emails real people. */
function otherAttendees(event: {
  attendees?: Array<{ email?: string | null; self?: boolean | null }> | null;
}): string[] {
  return (event.attendees ?? [])
    .filter((a) => !a.self && a.email)
    .map((a) => a.email as string);
}

/**
 * The guest gate.
 *
 * Google emails every attendee when an event with guests is moved, retitled or
 * cancelled. That is outward-facing and cannot be recalled, so it must not
 * happen without the user seeing it first.
 *
 * The local Motion build gates this behind a pending-action record that the
 * user confirms in the chat UI (src/lib/pending-actions.ts there). This
 * deployment has no such table, route or card yet, so there is nowhere to park
 * a half-finished action and nothing to confirm it with. Rather than ship the
 * capability with the safety check quietly dropped, we refuse and say exactly
 * why — the user keeps a working path (Google Calendar) and nothing goes out
 * silently. Solo events, which are the bulk of holds and focus blocks, edit
 * normally.
 *
 * When the pending-action flow is ported here, this function is the only thing
 * that needs to change.
 */
function guestRefusal(action: string, title: string, guests: string[]): ToolResult {
  return {
    success: false,
    error:
      `"${title}" has ${guests.length} other attendee${guests.length === 1 ? "" : "s"} ` +
      `(${guests.join(", ")}), and ${action} it would email ${guests.length === 1 ? "them" : "all of them"}. ` +
      `KITT cannot send that on your behalf yet — ${action} the event in Google Calendar directly.`,
  };
}

async function executeListCalendarEvents(args: {
  date?: string;
  days?: number;
}): Promise<ToolResult> {
  const timeZone = await getSchedulingTimeZone();
  const now = new Date();
  let from: Date;
  try {
    const resolved = args.date
      ? resolveEventDate("date", args.date, { now, timeZone }).date
      : null;
    from = resolved ? new Date(`${resolved}T00:00:00`) : now;
  } catch (err) {
    return toolErrorFrom(err, "Could not parse the date");
  }

  try {
    const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    const days = Math.max(1, Math.min(14, args.days ?? 1));
    const end = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
    const events = await listEvents(start, end);

    return {
      success: true,
      data: {
        timeZone,
        events: events
          .filter((e) => e.status !== "cancelled")
          .map((e) => ({
            event_id: e.id,
            title: e.summary ?? "(no title)",
            start: e.start?.dateTime ?? e.start?.date ?? null,
            end: e.end?.dateTime ?? e.end?.date ?? null,
            startLocal: e.start?.dateTime
              ? formatLocalTime(new Date(e.start.dateTime), timeZone)
              : "all day",
            allDay: !e.start?.dateTime,
            location: e.location ?? null,
            attendees: otherAttendees(e).length,
          })),
      },
    };
  } catch (err) {
    return toolErrorFrom(err, "Failed to list calendar events");
  }
}

async function executeMoveCalendarEvent(args: {
  event_id: string;
  start_time: string;
  end_time: string;
}): Promise<ToolResult> {
  if (!args.event_id) {
    return {
      success: false,
      error: "event_id is required. Call list_calendar_events first to get one.",
    };
  }

  const timeZone = await getSchedulingTimeZone();
  const now = new Date();
  let start, end;
  try {
    start = resolveEventTime("start_time", args.start_time, { now, timeZone });
    end = resolveEventTime("end_time", args.end_time, { now, timeZone });
  } catch (err) {
    return toolErrorFrom(err, "Could not parse the new times");
  }

  const ambiguous = ambiguityRefusal(start, end);
  if (ambiguous) return ambiguous;

  try {
    const existing = await getEvent(args.event_id);
    const guests = otherAttendees(existing);
    if (guests.length > 0) {
      return guestRefusal("moving", existing.summary ?? "(no title)", guests);
    }

    const result = await rescheduleCalendarEvent(args.event_id, {
      start: start.dateTime,
      end: end.dateTime,
      timeZone: start.timeZone,
    });
    return { success: true, data: result };
  } catch (err) {
    return toolErrorFrom(err, "Failed to move the event");
  }
}

async function executeUpdateCalendarEvent(args: {
  event_id: string;
  title?: string;
  description?: string;
  location?: string;
}): Promise<ToolResult> {
  if (!args.event_id) {
    return {
      success: false,
      error: "event_id is required. Call list_calendar_events first to get one.",
    };
  }
  if (
    args.title === undefined &&
    args.description === undefined &&
    args.location === undefined
  ) {
    return { success: false, error: "Nothing to change — pass title, description, or location." };
  }

  try {
    const existing = await getEvent(args.event_id);
    const guests = otherAttendees(existing);
    if (guests.length > 0) {
      return guestRefusal("updating", existing.summary ?? "(no title)", guests);
    }

    const result = await updateCalendarEventDetails(args.event_id, {
      summary: args.title,
      description: args.description,
      location: args.location,
    });
    return { success: true, data: result };
  } catch (err) {
    return toolErrorFrom(err, "Failed to update the event");
  }
}

async function executeDeleteCalendarEvent(args: {
  event_id: string;
}): Promise<ToolResult> {
  if (!args.event_id) {
    return {
      success: false,
      error: "event_id is required. Call list_calendar_events first to get one.",
    };
  }

  try {
    const existing = await getEvent(args.event_id);
    const guests = otherAttendees(existing);
    if (guests.length > 0) {
      return guestRefusal("cancelling", existing.summary ?? "(no title)", guests);
    }

    const result = await removeCalendarEvent(args.event_id);
    return { success: true, data: result };
  } catch (err) {
    return toolErrorFrom(err, "Failed to delete the event");
  }
}

// ─── Tool router ────────────────────────────────────────────

export async function executeTool(
  name: string,
  args: Record<string, unknown>
): Promise<ToolResult> {
  // Do not put mailbox searches, IDs, or returned email content into logs.
  if (EMAIL_TOOL_DEFINITIONS.some((tool) => tool.function.name === name)) {
    return executeEmailTool(name, args);
  }
  console.log(`[ai-tools] Executing tool: ${name}`, args);

  switch (name) {
    case "schedule_tasks":
      return executeScheduleTasks(args as { commit: boolean });
    case "create_task":
      return executeCreateTask(
        args as {
          title: string;
          priority?: number;
          estimated_minutes?: number;
          deadline?: string;
        }
      );
    case "create_calendar_event":
      return executeCreateCalendarEvent(
        args as {
          title: string;
          start_time: string;
          end_time: string;
          description?: string;
        }
      );
    case "suggest_hold_times":
      return executeSuggestHoldTimes(
        args as {
          duration_minutes?: number;
          count?: number;
          business_days?: number;
          meeting_mode?: "zoom" | "in_person";
          meal?: Meal;
        }
      );
    case "create_hold":
      return executeCreateHold(
        args as {
          prospect_name: string;
          prospect_email?: string;
          proposed_times?: ProposedTime[];
          duration_minutes?: number;
          meeting_mode?: "zoom" | "in_person";
          meal?: Meal;
          outreach_channel?: "email" | "linkedin";
          message_draft?: string;
          expires_at?: string;
        }
      );
    case "update_task_status":
      return executeUpdateTaskStatus(
        args as { task_title: string; status: string }
      );
    case "draft_email_reply":
      return executeDraftEmailReply(
        args as {
          original_from: string;
          original_subject?: string;
          original_snippet?: string;
          intent: string;
          tone?: string;
        }
      );
    case "list_tasks":
      return executeListTasks(args as { include_done?: boolean });
    case "find_free_slots":
      return executeFindFreeSlots(
        args as { date?: string; min_duration_minutes?: number }
      );
    case "list_calendar_events":
      return executeListCalendarEvents(args as { date?: string; days?: number });
    case "move_calendar_event":
      return executeMoveCalendarEvent(
        args as { event_id: string; start_time: string; end_time: string }
      );
    case "update_calendar_event":
      return executeUpdateCalendarEvent(
        args as {
          event_id: string;
          title?: string;
          description?: string;
          location?: string;
        }
      );
    case "delete_calendar_event":
      return executeDeleteCalendarEvent(args as { event_id: string });
    default:
      return { success: false, error: `Unknown tool: ${name}` };
  }
}
