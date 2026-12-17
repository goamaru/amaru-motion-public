import { query } from "./db";
import { getSetting } from "./settings";
import type { ActionItem, Task } from "./types";

const FIREFLIES_API_URL = "https://api.fireflies.ai/graphql";
const DEFAULT_RECENT_TRANSCRIPT_LIMIT = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

export class FirefliesConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FirefliesConfigurationError";
  }
}

interface FirefliesGraphQlError {
  message?: string;
}

interface FirefliesGraphQlResponse<T> {
  data?: T;
  errors?: FirefliesGraphQlError[];
}

interface FirefliesTranscriptSummary {
  overview?: string | null;
  short_summary?: string | null;
  action_items?: string | null;
  shorthand_bullet?: string | null;
}

interface FirefliesTranscriptRecord {
  id: string;
  title?: string | null;
  date?: string | number | null;
  duration?: number | null;
  transcript_url?: string | null;
  organizer_email?: string | null;
  participants?: string[] | null;
  summary?: FirefliesTranscriptSummary | null;
}

export interface FirefliesActionItemPreview {
  id: string;
  text: string;
  assignee: string | null;
  dueDate: string | null;
}

export interface FirefliesMeetingPreview {
  id: string;
  title: string;
  date: string | null;
  durationMinutes: number | null;
  transcriptUrl: string | null;
  organizerEmail: string | null;
  participants: string[];
  summary: string | null;
  actionItems: FirefliesActionItemPreview[];
}

export interface FirefliesTaskDraftInput {
  title?: string;
  description?: string;
  priority?: 1 | 2 | 3 | 4;
  estimatedMinutes?: number | null;
  deadline?: string | null;
  project?: string;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

const LIST_MARKER_RE = /^\s*(?:[-\u2022*]|\d+[\).\s]|(?:\[[ xX]\]))\s+/;

function parseFirefliesDate(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;

  if (typeof value === "number") {
    const millis = value > 1_000_000_000_000 ? value : value * 1000;
    const parsed = new Date(millis);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  const numericValue = Number(value);
  if (Number.isFinite(numericValue) && value.trim() !== "") {
    const millis = numericValue > 1_000_000_000_000 ? numericValue : numericValue * 1000;
    const parsed = new Date(millis);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function stripListMarker(value: string): string {
  return value
    .replace(LIST_MARKER_RE, "")
    .trim();
}

function stripMarkdownFormatting(value: string): string {
  let next = value.trim();

  next = next.replace(/^#{1,6}\s+/, "").replace(/^>\s+/, "").trim();

  let previous = "";
  while (next !== previous) {
    previous = next;
    next = next
      .replace(/^(\*\*|__)(.+)\1$/, "$2")
      .replace(/^([*_`])(.+)\1$/, "$2")
      .trim();
  }

  return next;
}

function cleanActionItemText(value: string): string {
  return normalizeWhitespace(stripMarkdownFormatting(stripListMarker(value)));
}

function looksLikePersonLabel(value: string): boolean {
  const words = value.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 5) return false;

  return words.every((word) => word === "&" || /^[A-Z][A-Za-z'’.-]*$/.test(word));
}

function extractAssigneeHeading(value: string): string | null {
  if (!value || LIST_MARKER_RE.test(value)) return null;

  const stripped = stripMarkdownFormatting(value).replace(/[:\-]\s*$/, "").trim();
  if (!stripped) return null;
  if (/[.?!]/.test(stripped)) return null;

  const explicitlyFormatted =
    /^#{1,6}\s+/.test(value.trim()) ||
    /^(\*\*|__|\*|_).+(\*\*|__|\*|_)\s*$/.test(value.trim()) ||
    /:\s*$/.test(value.trim());

  if (!explicitlyFormatted && !looksLikePersonLabel(stripped)) {
    return null;
  }

  return stripped;
}

function extractInlineAssignee(value: string): { assignee: string; text: string } | null {
  const match = value.match(
    /^(?:\*\*|__)?([A-Z][A-Za-z'’.-]*(?:\s+(?:&\s+)?[A-Z][A-Za-z'’.-]*){0,4})(?:\*\*|__)?\s*[:\-]\s+(.+)$/
  );

  if (!match) return null;

  const assignee = stripMarkdownFormatting(match[1]).trim();
  const text = cleanActionItemText(match[2]);

  if (!assignee || !text || !looksLikePersonLabel(assignee)) {
    return null;
  }

  return { assignee, text };
}

function parseActionItems(raw: string | null | undefined, transcriptId: string): FirefliesActionItemPreview[] {
  if (!raw) return [];

  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const hasExplicitListMarkers = lines.some((line) => LIST_MARKER_RE.test(line));
  const actionItems: FirefliesActionItemPreview[] = [];
  let currentAssignee: string | null = null;

  lines.forEach((line) => {
    const assigneeHeading = extractAssigneeHeading(line);
    if (assigneeHeading) {
      currentAssignee = assigneeHeading;
      return;
    }

    if (hasExplicitListMarkers && !LIST_MARKER_RE.test(line)) {
      return;
    }

    const inlineAssignee = extractInlineAssignee(stripListMarker(line));
    const text = inlineAssignee?.text ?? cleanActionItemText(line);

    if (!text) return;

    actionItems.push({
      id: `${transcriptId}:${actionItems.length}`,
      text,
      assignee: inlineAssignee?.assignee ?? currentAssignee,
      dueDate: null,
    });
  });

  return actionItems;
}

async function getFirefliesApiKey(): Promise<string> {
  const apiKey = (await getSetting("fireflies_api_key")).trim();
  if (!apiKey) {
    throw new FirefliesConfigurationError(
      "Fireflies is not configured. Add your Fireflies API key in Settings."
    );
  }
  return apiKey;
}

async function firefliesRequest<T>(
  graphQlQuery: string,
  variables?: Record<string, unknown>
): Promise<T> {
  const apiKey = await getFirefliesApiKey();
  const response = await fetch(FIREFLIES_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      query: graphQlQuery,
      variables,
    }),
    cache: "no-store",
  });

  const payload = (await response.json().catch(() => null)) as FirefliesGraphQlResponse<T> | null;
  if (!response.ok || !payload) {
    throw new Error("Fireflies request failed.");
  }

  if (payload.errors?.length) {
    const message = payload.errors.map((error) => error.message).filter(Boolean).join(" ");
    throw new Error(message || "Fireflies returned an error.");
  }

  if (!payload.data) {
    throw new Error("Fireflies returned an empty response.");
  }

  return payload.data;
}

function compareMeetingDate(left: FirefliesMeetingPreview, right: FirefliesMeetingPreview): number {
  const leftTime = left.date ? new Date(left.date).getTime() : 0;
  const rightTime = right.date ? new Date(right.date).getTime() : 0;
  return rightTime - leftTime;
}

export async function listRecentFirefliesMeetings(
  limit = DEFAULT_RECENT_TRANSCRIPT_LIMIT
): Promise<FirefliesMeetingPreview[]> {
  const data = await firefliesRequest<{ transcripts: FirefliesTranscriptRecord[] }>(
    `query RecentTranscripts($limit: Int) {
      transcripts(limit: $limit) {
        id
        title
        date
        duration
        transcript_url
        organizer_email
        participants
        summary {
          overview
          short_summary
          action_items
          shorthand_bullet
        }
      }
    }`,
    { limit: Math.max(limit, DEFAULT_RECENT_TRANSCRIPT_LIMIT) }
  );

  const recentThreshold = Date.now() - 14 * DAY_MS;

  return data.transcripts
    .map((transcript) => {
      const date = parseFirefliesDate(transcript.date);
      const summary =
        transcript.summary?.short_summary?.trim() ||
        transcript.summary?.overview?.trim() ||
        transcript.summary?.shorthand_bullet?.trim() ||
        null;

      return {
        id: transcript.id,
        title: transcript.title?.trim() || "Untitled meeting",
        date,
        durationMinutes:
          typeof transcript.duration === "number" && Number.isFinite(transcript.duration)
            ? Math.round(transcript.duration)
            : null,
        transcriptUrl: transcript.transcript_url?.trim() || null,
        organizerEmail: transcript.organizer_email?.trim() || null,
        participants: transcript.participants?.filter(Boolean) ?? [],
        summary,
        actionItems: parseActionItems(transcript.summary?.action_items, transcript.id),
      } satisfies FirefliesMeetingPreview;
    })
    .filter((meeting) => {
      if (!meeting.date) return true;
      return new Date(meeting.date).getTime() >= recentThreshold;
    })
    .sort(compareMeetingDate)
    .slice(0, limit);
}

export async function upsertMeetingNote(meeting: FirefliesMeetingPreview): Promise<void> {
  const actionItems: ActionItem[] = meeting.actionItems.map((item) => ({
    text: item.text,
    assignee: item.assignee ?? undefined,
    due_date: item.dueDate ?? undefined,
  }));

  await query(
    `INSERT INTO meeting_notes (
       fireflies_id,
       title,
       date,
       duration_minutes,
       summary,
       action_items
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     ON CONFLICT (fireflies_id) DO UPDATE SET
       title = EXCLUDED.title,
       date = EXCLUDED.date,
       duration_minutes = EXCLUDED.duration_minutes,
       summary = EXCLUDED.summary,
       action_items = EXCLUDED.action_items`,
    [
      meeting.id,
      meeting.title,
      meeting.date,
      meeting.durationMinutes,
      meeting.summary,
      JSON.stringify(actionItems),
    ]
  );
}

export async function importFirefliesActionItems(input: {
  meeting: FirefliesMeetingPreview;
  selectedItemIds: string[];
  taskOptions?: Record<string, FirefliesTaskDraftInput>;
}): Promise<{ createdCount: number; skippedCount: number; createdTasks: Task[] }> {
  const selectedItems = input.meeting.actionItems.filter((item) =>
    input.selectedItemIds.includes(item.id)
  );

  if (selectedItems.length === 0) {
    return { createdCount: 0, skippedCount: 0, createdTasks: [] };
  }

  await upsertMeetingNote(input.meeting);

  const existingRows = await query<{ source_ref: string }>(
    `SELECT source_ref
     FROM tasks
     WHERE source = 'fireflies'
       AND source_ref = ANY($1)`,
    [selectedItems.map((item) => item.id)]
  );

  const existingRefs = new Set(existingRows.map((row) => row.source_ref));
  const createdTasks: Task[] = [];
  let skippedCount = 0;

  for (const item of selectedItems) {
    if (existingRefs.has(item.id)) {
      skippedCount += 1;
      continue;
    }

    const taskOptions = input.taskOptions?.[item.id];
    const description = normalizeWhitespace(
      taskOptions?.description?.trim() ||
      `Imported from Fireflies: ${input.meeting.title}${input.meeting.summary ? `\n\n${input.meeting.summary}` : ""}`
    );

    const inserted = await query<Task>(
      `INSERT INTO tasks (
         title,
         description,
         priority,
         estimated_minutes,
         deadline,
         project,
         status,
         source,
         source_ref
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'pending', 'fireflies', $7)
       RETURNING *`,
      [
        taskOptions?.title?.trim() || item.text,
        description,
        taskOptions?.priority ?? 2,
        taskOptions?.estimatedMinutes ?? null,
        taskOptions?.deadline ?? item.dueDate,
        taskOptions?.project?.trim() || null,
        item.id,
      ]
    );

    if (inserted[0]) {
      createdTasks.push(inserted[0]);
    }
  }

  return {
    createdCount: createdTasks.length,
    skippedCount,
    createdTasks,
  };
}
