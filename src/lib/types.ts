// Amaru Motion — Shared types

export interface Project {
  id: string;
  name: string;
  description: string | null;
  deadline: string;
  start_date: string;
  status: 'active' | 'completed' | 'archived';
  color: string | null;
  template_id: string;
  created_at: string;
  updated_at: string;
  // Computed fields (not stored), all from deriveProjectPlan() in @/lib/project-plan
  health?: 'on_track' | 'at_risk' | 'behind';
  total_tasks?: number;
  done_tasks?: number;
  plan_tone?: PlanTone;
  /** "Needs attention", "No tasks yet"… */
  plan_label?: string;
}

/** A project's or phase's status: green on track, yellow needs attention, red action needed, blue upcoming. */
export type PlanTone = 'complete' | 'action' | 'attention' | 'on_track' | 'upcoming';

export interface Task {
  id: string;
  title: string;
  description: string | null;
  priority: 1 | 2 | 3 | 4;
  effective_priority?: 1 | 2 | 3 | 4;
  priority_escalated?: boolean;
  estimated_minutes: number | null;
  deadline: string | null;
  status: "pending" | "scheduled" | "in_progress" | "waiting" | "done";
  project: string | null;
  category: string | null;
  recurring_rule: string | null;
  source: "manual" | "fireflies" | "email" | null;
  source_ref: string | null;
  scheduled_start: string | null;
  scheduled_end: string | null;
  parent_id: string | null;
  sort_order: number;
  google_event_id: string | null;
  completed_at: string | null;
  project_id: string | null;
  planned_start: string | null;
  planned_end: string | null;
  created_at: string;
  updated_at: string;
  subtasks?: Task[];
  blocked_by?: TaskDependency[];
  blocks?: TaskDependency[];
}

export interface TaskDependency {
  id: string;
  task_id: string;
  depends_on_id: string;
  task_title?: string;
  depends_on_title?: string;
  depends_on_status?: string;
  created_at: string;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  priority?: 1 | 2 | 3 | 4;
  estimated_minutes?: number;
  deadline?: string;
  project?: string;
  category?: string;
  parent_id?: string;
  project_id?: string;
  planned_start?: string;
  planned_end?: string;
  sort_order?: number;
  source?: "manual" | "fireflies" | "email";
  source_ref?: string;
}

export interface UpdateTaskInput {
  title?: string;
  description?: string;
  priority?: 1 | 2 | 3 | 4;
  estimated_minutes?: number;
  deadline?: string;
  status?: "pending" | "scheduled" | "in_progress" | "waiting" | "done";
  project?: string;
  category?: string;
  parent_id?: string | null;
  sort_order?: number;
  project_id?: string | null;
  planned_start?: string | null;
  planned_end?: string | null;
}

export type MeetingProvider = "none" | "google-meet" | "zoom";

export interface CalendarEvent {
  id: string;
  summary: string;
  description?: string;
  start: string;
  end: string;
  isAllDay: boolean;
  location?: string;
  hangoutLink?: string;
  conferenceLink?: string;
  attendees?: string[];
  htmlLink?: string;
  status?: string;
  colorId?: string;
  recurrence?: string[];
  timeZone?: string;
  meetingProvider?: MeetingProvider;
  /** Motion made this event's Zoom meeting, so it keeps it in sync. A Zoom
   *  link that came with the event (an invite's) is left as it is. */
  zoomManaged?: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  metadata?: Record<string, unknown> | null;
  created_at: string;
}

export type EmailOutboxStatus =
  | "queued"
  | "sending"
  | "sent"
  | "cancelled"
  | "failed";

export interface EmailOutboxItem {
  id: string;
  to: string;
  cc: string | null;
  subject: string;
  /** What the email says, so its conversation can show it while it waits. */
  htmlBody: string | null;
  attachments: Array<{ filename: string; mimeType: string; size: number }>;
  status: EmailOutboxStatus;
  /** The conversation a reply belongs to, so Today can show it sending. */
  threadId: string | null;
  sendAt: string;
  attempts: number;
  lastError: string | null;
  nextRetryAt: string | null;
  sentAt: string | null;
  /** Gmail's id for the email once sent, so its conversation can find it. */
  gmailMessageId: string | null;
  createdAt: string;
  updatedAt: string;
}

export const PRIORITY_LABELS: Record<number, string> = {
  1: "Urgent",
  2: "High",
  3: "Medium",
  4: "Low",
};

export const PRIORITY_COLORS: Record<number, string> = {
  1: "text-red-500",
  2: "text-orange-500",
  3: "text-yellow-500",
  4: "text-muted-foreground",
};

// ─── Phase 3: Holds & Prospecting ───────────────────

export type MeetingMode = "zoom" | "in_person";

export interface Hold {
  id: string;
  user_id?: string | null;
  prospect_name: string;
  prospect_email: string | null;
  proposed_times: ProposedTime[];
  status: "pending" | "confirmed" | "expired" | "declined";
  confirmed_time: string | null;
  google_event_ids: string[];
  outreach_channel: "email" | "linkedin" | null;
  message_draft: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  source_message_id?: string | null;
  source_thread_id?: string | null;
  source_subject?: string | null;
}

export interface ProposedTime {
  start: string;
  end: string;
  google_event_id?: string;
  calendar_event_ids?: string[];
  meeting_mode?: MeetingMode;
  protected_start?: string;
  protected_end?: string;
}

export interface CreateHoldInput {
  /** Revalidate an offer reviewed in Email before committing its calendar holds. */
  recheck_availability?: boolean;
  prospect_name: string;
  prospect_email?: string;
  proposed_times: ProposedTime[];
  meeting_mode?: MeetingMode;
  outreach_channel?: "email" | "linkedin";
  message_draft?: string;
  expires_at?: string;
  /** The email thread and subject this hold was offered in. */
  source_thread_id?: string;
  source_subject?: string;
}

// ─── Phase 4: Client Onboarding ─────────────────────

export interface Client {
  id: string;
  name: string;
  email: string;
  address: string | null;
  package: string | null;
  agreement_generated_at: string | null;
  agreement_sent_at: string | null;
  onboarding_email_sent_at: string | null;
  invoice_link: string | null;
  scheduling_link: string | null;
  status: "prospect" | "onboarding" | "active" | "inactive";
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateClientInput {
  name: string;
  email: string;
  address?: string;
  package?: string;
  invoice_link?: string;
  scheduling_link?: string;
  notes?: string;
}

// ─── Phase 5: Booking Links ─────────────────────────

export interface BookingLink {
  id: string;
  slug: string;
  title: string;
  duration_minutes: number;
  description: string | null;
  intake_fields: IntakeField[];
  buffer_before_minutes: number;
  buffer_after_minutes: number;
  availability_hours: Record<string, { start: string; end: string }>;
  active: boolean;
  created_at: string;
}

export interface IntakeField {
  name: string;
  label: string;
  type: "text" | "email" | "textarea" | "select";
  required: boolean;
  options?: string[];
}

export interface Booking {
  id: string;
  booking_link_id: string;
  guest_name: string;
  guest_email: string;
  start_time: string;
  end_time: string;
  google_event_id: string | null;
  intake_data: Record<string, string> | null;
  status: "confirmed" | "cancelled" | "rescheduled";
  created_at: string;
}

// ─── Phase 6: Meeting Intelligence ──────────────────

export interface MeetingNote {
  id: string;
  fireflies_id: string | null;
  title: string | null;
  date: string | null;
  duration_minutes: number | null;
  transcript: string | null;
  summary: string | null;
  action_items: ActionItem[];
  google_event_id: string | null;
  created_at: string;
}

export interface ActionItem {
  text: string;
  assignee?: string;
  due_date?: string;
  task_id?: string;
}
