"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Flame,
  Loader2,
  X,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { FirefliesMeetingPreview } from "@/lib/fireflies";
import { PRIORITY_LABELS } from "@/lib/types";

interface FirefliesResponse {
  meetings?: FirefliesMeetingPreview[];
  error?: string;
}

interface TaskDraft {
  title: string;
  description: string;
  priority: "1" | "2" | "3" | "4";
  estimatedMinutes: string;
  deadline: string;
  project: string;
}

function formatMeetingDate(value: string | null): string {
  if (!value) return "No meeting time";

  return new Date(value).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export interface FirefliesActionDialogProps {
  /** "default" is the original pill trigger; "icon" is a compact Ledger
   * `.rt-ico` ghost icon button for placement alongside other toolbar icons
   * (e.g. the email list header's refresh/collapse buttons). */
  trigger?: "default" | "icon";
}

export function FirefliesActionDialog({ trigger = "default" }: FirefliesActionDialogProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [meetings, setMeetings] = useState<FirefliesMeetingPreview[]>([]);
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(null);
  const [selectedByMeeting, setSelectedByMeeting] = useState<Record<string, string[]>>({});
  const [expandedByMeeting, setExpandedByMeeting] = useState<Record<string, string[]>>({});
  const [taskDrafts, setTaskDrafts] = useState<Record<string, TaskDraft>>({});
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  // A status message lands above the action items, but on a phone the list is
  // usually scrolled past it by the time Create is tapped in the footer.
  const revealStatus = useCallback((node: HTMLDivElement | null) => {
    node?.scrollIntoView?.({ block: "nearest" });
  }, []);

  const activeMeeting = useMemo(
    () => meetings.find((meeting) => meeting.id === activeMeetingId) ?? meetings[0] ?? null,
    [activeMeetingId, meetings]
  );

  const selectedIds = activeMeeting
    ? selectedByMeeting[activeMeeting.id] ?? []
    : [];
  const expandedIds = activeMeeting
    ? expandedByMeeting[activeMeeting.id] ?? []
    : [];

  function buildDrafts(meetingList: FirefliesMeetingPreview[]): Record<string, TaskDraft> {
    return Object.fromEntries(
      meetingList.flatMap((meeting) =>
        meeting.actionItems.map((item) => [
          item.id,
          {
            title: item.text,
            description: "",
            priority: "2",
            estimatedMinutes: "",
            deadline: item.dueDate ?? "",
            project: "",
          } satisfies TaskDraft,
        ])
      )
    );
  }

  const fetchMeetings = useCallback(async () => {
    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const response = await fetch("/api/fireflies/action-items", { cache: "no-store" });
      const payload = (await response.json().catch(() => null)) as FirefliesResponse | null;

      if (!response.ok) {
        throw new Error(payload?.error ?? "Failed to load recent Fireflies meetings.");
      }

      const nextMeetings = payload?.meetings ?? [];
      setMeetings(nextMeetings);
      setActiveMeetingId(nextMeetings[0]?.id ?? null);
      setTaskDrafts(buildDrafts(nextMeetings));
      setSelectedByMeeting(
        Object.fromEntries(
          nextMeetings.map((meeting) => [meeting.id, []])
        )
      );
      setExpandedByMeeting(
        Object.fromEntries(
          nextMeetings.map((meeting) => [meeting.id, []])
        )
      );
    } catch (fetchError) {
      setMeetings([]);
      setActiveMeetingId(null);
      setError(
        fetchError instanceof Error
          ? fetchError.message
          : "Failed to load recent Fireflies meetings."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void fetchMeetings();
  }, [fetchMeetings, open]);

  function toggleItem(itemId: string, checked: boolean) {
    if (!activeMeeting) return;

    setSelectedByMeeting((current) => {
      const existing = new Set(current[activeMeeting.id] ?? []);
      if (checked) existing.add(itemId);
      else existing.delete(itemId);

      return {
        ...current,
        [activeMeeting.id]: Array.from(existing),
      };
    });

    if (!checked) {
      setExpandedByMeeting((current) => {
        const existing = new Set(current[activeMeeting.id] ?? []);
        existing.delete(itemId);
        return {
          ...current,
          [activeMeeting.id]: Array.from(existing),
        };
      });
    }
  }

  function toggleItemDetails(itemId: string) {
    if (!activeMeeting) return;

    setExpandedByMeeting((current) => {
      const existing = new Set(current[activeMeeting.id] ?? []);
      if (existing.has(itemId)) existing.delete(itemId);
      else existing.add(itemId);

      return {
        ...current,
        [activeMeeting.id]: Array.from(existing),
      };
    });
  }

  function selectAllActiveMeeting() {
    if (!activeMeeting) return;

    setSelectedByMeeting((current) => ({
      ...current,
      [activeMeeting.id]: activeMeeting.actionItems.map((item) => item.id),
    }));
  }

  function clearActiveMeetingSelection() {
    if (!activeMeeting) return;

    setSelectedByMeeting((current) => ({
      ...current,
      [activeMeeting.id]: [],
    }));
    setExpandedByMeeting((current) => ({
      ...current,
      [activeMeeting.id]: [],
    }));
  }

  function updateDraft(itemId: string, updates: Partial<TaskDraft>) {
    setTaskDrafts((current) => ({
      ...current,
      [itemId]: {
        ...current[itemId],
        ...updates,
      },
    }));
  }

  async function handleCreateTasks() {
    if (!activeMeeting || selectedIds.length === 0) return;

    setSubmitting(true);
    setError(null);
    setResult(null);

    try {
      const response = await fetch("/api/fireflies/action-items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          meetingId: activeMeeting.id,
          selectedItemIds: selectedIds,
          taskOptions: Object.fromEntries(
            selectedIds.map((itemId) => {
              const draft = taskDrafts[itemId];
              return [
                itemId,
                {
                  title: draft?.title?.trim() || undefined,
                  description: draft?.description?.trim() || undefined,
                  priority: draft?.priority ? Number(draft.priority) : undefined,
                  estimatedMinutes: draft?.estimatedMinutes
                    ? Number(draft.estimatedMinutes)
                    : undefined,
                  deadline: draft?.deadline?.trim() || undefined,
                  project: draft?.project?.trim() || undefined,
                },
              ];
            })
          ),
        }),
      });

      const payload = (await response.json().catch(() => null)) as
        | {
            createdCount?: number;
            skippedCount?: number;
            error?: string;
          }
        | null;

      if (!response.ok) {
        throw new Error(payload?.error ?? "Failed to create tasks from Fireflies.");
      }

      const createdCount = payload?.createdCount ?? 0;
      const skippedCount = payload?.skippedCount ?? 0;

      setSelectedByMeeting((current) => ({
        ...current,
        [activeMeeting.id]: [],
      }));
      setExpandedByMeeting((current) => ({
        ...current,
        [activeMeeting.id]: [],
      }));

      setResult(
        createdCount > 0
          ? `Created ${createdCount} task${createdCount === 1 ? "" : "s"}${
              skippedCount > 0 ? `, skipped ${skippedCount} duplicate${skippedCount === 1 ? "" : "s"}` : ""
            }.`
          : skippedCount > 0
            ? `Skipped ${skippedCount} duplicate task${skippedCount === 1 ? "" : "s"}.`
            : "No tasks were created."
      );

      window.dispatchEvent(new Event("amaru:tasks-updated"));
      window.dispatchEvent(new Event("amaru:briefing-refresh"));
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Failed to create tasks from Fireflies."
      );
    } finally {
      setSubmitting(false);
    }
  }

  function getDraft(itemId: string, fallbackText: string): TaskDraft {
    return (
      taskDrafts[itemId] ?? {
        title: fallbackText,
        description: "",
        priority: "2",
        estimatedMinutes: "",
        deadline: "",
        project: "",
      }
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          trigger === "icon" ? (
            <button
              type="button"
              className="rt-ico"
              title="Fireflies"
              aria-label="Fireflies"
              aria-haspopup="dialog"
            >
              <Flame size={16} />
            </button>
          ) : (
            <button
              type="button"
              className="flex items-center gap-1.5 rounded-lg border border-[rgba(var(--wb-neutral-rgb),0.06)] bg-[rgba(var(--wb-neutral-rgb),0.02)] px-2.5 py-1.5 transition-all hover:border-[rgba(var(--wb-neutral-rgb),0.12)] hover:bg-[rgba(var(--wb-neutral-rgb),0.04)]"
            >
              <Flame className="h-3 w-3 text-[#F97316]" />
              <span className="text-[10px] font-light text-[var(--t3)]">Fireflies</span>
            </button>
          )
        }
      />
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(820px,calc(100dvh-2rem))] w-[calc(100vw-2rem)] max-w-none flex-col gap-0 overflow-hidden rounded-[24px] p-0 backdrop-blur-xl sm:h-[min(820px,calc(100dvh-4rem))] sm:w-[min(1100px,calc(100vw-4rem))] sm:max-w-none"
        style={{
          border: "0.5px solid var(--line-strong)",
          background: "color-mix(in srgb, var(--ink) 96%, transparent)",
          color: "var(--t2)",
        }}
      >
        <DialogHeader
          className="flex flex-row items-start justify-between gap-4 px-5 py-4"
          style={{ borderBottom: "0.5px solid var(--line)" }}
        >
          <div className="min-w-0">
            <DialogTitle
              className="flex items-center gap-2 text-[13px] font-medium uppercase tracking-[0.14em]"
              style={{ fontFamily: "var(--font-sans)", color: "var(--t1)" }}
            >
              <Flame className="h-4 w-4 shrink-0" style={{ color: "var(--wb-accent)" }} />
              Fireflies Action Items
            </DialogTitle>
            <DialogDescription
              className="mt-1 text-[12px]"
              style={{ fontFamily: "var(--font-body)", color: "var(--t3)" }}
            >
              Pull in action items from a recent meeting, then approve exactly which ones become tasks.
            </DialogDescription>
          </div>
          <button
            type="button"
            className="rt-ico shrink-0"
            title="Close"
            aria-label="Close"
            onClick={() => setOpen(false)}
          >
            <X size={16} />
          </button>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[260px_minmax(0,1fr)] md:grid-rows-1">
          <div
            className="flex max-h-[30dvh] min-h-0 flex-col border-b-[0.5px] md:max-h-none md:border-r-[0.5px] md:border-b-0"
            style={{ borderColor: "var(--line)", background: "var(--fill-1)" }}
          >
            <div className="email-pop-head px-4 pt-3">
              <span>Recent meetings</span>
            </div>
            <div className="min-h-0 overflow-y-auto px-3 pb-4 workbench-scroll">
              <div className="flex flex-col gap-1">
                {loading ? (
                  <div
                    className="flex items-center gap-2 px-3 py-3 text-[12px]"
                    style={{ color: "var(--t3)", fontFamily: "var(--font-body)" }}
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Loading recent meetings...
                  </div>
                ) : meetings.length === 0 ? (
                  <div
                    className="px-3 py-3 text-[12px]"
                    style={{ color: "var(--t3)", fontFamily: "var(--font-body)" }}
                  >
                    No recent Fireflies meetings found.
                  </div>
                ) : (
                  meetings.map((meeting) => {
                    const isActive = activeMeeting?.id === meeting.id;
                    return (
                      <button
                        key={meeting.id}
                        type="button"
                        onClick={() => {
                          setActiveMeetingId(meeting.id);
                          setResult(null);
                        }}
                        className={`ff-meeting${isActive ? " active" : ""}`}
                      >
                        <p className="ttl">{meeting.title}</p>
                        <p className="meta">{formatMeetingDate(meeting.date)}</p>
                        <p className="count">
                          {meeting.actionItems.length} action item{meeting.actionItems.length === 1 ? "" : "s"}
                        </p>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          <div className="flex min-h-0 min-w-0 flex-col">
            {/* The meeting's header and summary scroll with its action items.
                Pinned above them, a long summary filled a phone screen and
                clipped the items and buttons below it out of reach. Keyed by
                meeting so each one opens at its top. */}
            <div
              key={activeMeeting?.id ?? "none"}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain workbench-scroll"
            >
              <div className="px-5 py-4" style={{ borderBottom: "0.5px solid var(--line)" }}>
                {activeMeeting ? (
                  <>
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <p
                          className="truncate text-[16px] font-medium tracking-[-0.01em]"
                          style={{ fontFamily: "var(--font-sans)", color: "var(--t1)" }}
                        >
                          {activeMeeting.title}
                        </p>
                        <div
                          className="mt-1 flex flex-wrap items-center gap-2 text-[11px]"
                          style={{ fontFamily: "var(--font-mono)", color: "var(--t4)" }}
                        >
                          <span>{formatMeetingDate(activeMeeting.date)}</span>
                          {activeMeeting.durationMinutes && (
                            <span>{activeMeeting.durationMinutes}m</span>
                          )}
                          {activeMeeting.organizerEmail && (
                            <span>{activeMeeting.organizerEmail}</span>
                          )}
                        </div>
                      </div>
                      {activeMeeting.transcriptUrl && (
                        <a
                          href={activeMeeting.transcriptUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="tool-chip shrink-0"
                        >
                          Open transcript
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    {activeMeeting.summary && (
                      <p
                        className="mt-3 max-w-[720px] text-[13px] leading-relaxed"
                        style={{ fontFamily: "var(--font-serif)", color: "var(--t3)" }}
                      >
                        {activeMeeting.summary}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-[12px]" style={{ color: "var(--t3)", fontFamily: "var(--font-body)" }}>
                    Select a meeting to review its action items.
                  </p>
                )}
              </div>

              <div className="px-5 py-4">
                <div className="space-y-3">
                  {error && (
                    <div ref={revealStatus} className="hs-error" role="alert">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <div className="space-y-2">
                        <p>{error}</p>
                        {error.toLowerCase().includes("configured") && (
                          <button
                            type="button"
                            onClick={() => {
                              setOpen(false);
                              router.push("/settings");
                            }}
                            className="act-btn"
                          >
                            Open settings
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {result && (
                    <div
                      ref={revealStatus}
                      className="flex items-start gap-2 px-4 py-3 text-[12px]"
                      style={{
                        borderRadius: "var(--rad-sm)",
                        border: "0.5px solid var(--green)",
                        background: "color-mix(in srgb, var(--green) 12%, transparent)",
                        color: "var(--green)",
                      }}
                    >
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                      <p>{result}</p>
                    </div>
                  )}

                  {activeMeeting && activeMeeting.actionItems.length > 0 ? (
                    <div>
                      <div className="email-pop-head">
                        <span>Action items</span>
                      </div>
                      <div>
                        {activeMeeting.actionItems.map((item) => {
                          const checked = selectedIds.includes(item.id);
                          const expanded = expandedIds.includes(item.id);
                          const draft = getDraft(item.id, item.text);
                          return (
                            <div key={item.id} className={`ff-item${checked ? " checked" : ""}`}>
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(value) => toggleItem(item.id, value === true)}
                                className="mt-0.5"
                                style={{
                                  borderColor: checked ? "var(--wb-accent)" : "var(--line-strong)",
                                  backgroundColor: checked ? "var(--wb-accent)" : "transparent",
                                }}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <p className="ff-item-text min-w-0 flex-1 break-words">
                                    {item.text}
                                  </p>
                                  {checked && (
                                    <button
                                      type="button"
                                      onClick={() => toggleItemDetails(item.id)}
                                      className="tool-chip shrink-0"
                                    >
                                      {expanded ? "Hide details" : "Edit details"}
                                    </button>
                                  )}
                                </div>
                                {(item.assignee || item.dueDate) && (
                                  <div
                                    className="mt-2 flex flex-wrap items-center gap-2 text-[10px]"
                                    style={{ fontFamily: "var(--font-mono)", color: "var(--t4)" }}
                                  >
                                    {item.assignee && <span>{item.assignee}</span>}
                                    {item.dueDate && <span>Due {item.dueDate}</span>}
                                  </div>
                                )}
                                {checked && expanded && (
                                  <div className="ff-item-detail">
                                    <div className="space-y-1.5">
                                      <Label>Task title</Label>
                                      <Input
                                        value={draft.title}
                                        onChange={(event) => updateDraft(item.id, { title: event.target.value })}
                                        className="ff-field h-9 text-[12px] focus-visible:ring-0"
                                      />
                                    </div>
                                    <div className="grid gap-3 sm:grid-cols-2">
                                      <div className="space-y-1.5">
                                        <Label>Priority</Label>
                                        <Select
                                          value={draft.priority}
                                          onValueChange={(value) =>
                                            updateDraft(item.id, { priority: value as TaskDraft["priority"] })
                                          }
                                        >
                                          <SelectTrigger className="ff-field h-9 text-[12px] focus-visible:ring-0">
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent
                                            style={{
                                              borderRadius: "var(--rad-sm)",
                                              border: "0.5px solid var(--line-strong)",
                                              background: "color-mix(in srgb, var(--ink) 96%, transparent)",
                                              color: "var(--t1)",
                                            }}
                                          >
                                            {[1, 2, 3, 4].map((level) => (
                                              <SelectItem key={level} value={String(level)} className="ff-select-item">
                                                {PRIORITY_LABELS[level]}
                                              </SelectItem>
                                            ))}
                                          </SelectContent>
                                        </Select>
                                      </div>
                                      <div className="space-y-1.5">
                                        <Label>Duration (min)</Label>
                                        <Input
                                          type="number"
                                          min="5"
                                          step="5"
                                          value={draft.estimatedMinutes}
                                          onChange={(event) =>
                                            updateDraft(item.id, { estimatedMinutes: event.target.value })
                                          }
                                          className="ff-field h-9 text-[12px] focus-visible:ring-0"
                                        />
                                      </div>
                                    </div>
                                    <div className="grid gap-3 sm:grid-cols-2">
                                      <div className="space-y-1.5">
                                        <Label>Deadline</Label>
                                        <Input
                                          type="date"
                                          value={draft.deadline}
                                          onChange={(event) => updateDraft(item.id, { deadline: event.target.value })}
                                          className="ff-field h-9 text-[12px] [color-scheme:inherit] focus-visible:ring-0"
                                        />
                                      </div>
                                      <div className="space-y-1.5">
                                        <Label>Project</Label>
                                        <Input
                                          value={draft.project}
                                          onChange={(event) => updateDraft(item.id, { project: event.target.value })}
                                          placeholder="Optional"
                                          className="ff-field h-9 text-[12px] focus-visible:ring-0"
                                        />
                                      </div>
                                    </div>
                                    <div className="space-y-1.5">
                                      <Label>Notes</Label>
                                      <Textarea
                                        value={draft.description}
                                        onChange={(event) => updateDraft(item.id, { description: event.target.value })}
                                        placeholder="Optional context or notes..."
                                        className="ff-field min-h-[78px] text-[12px] focus-visible:ring-0"
                                      />
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : activeMeeting ? (
                    <div
                      className="px-1 py-4 text-[12px]"
                      style={{ color: "var(--t3)", fontFamily: "var(--font-body)" }}
                    >
                      Fireflies has not produced action items for this meeting yet.
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            <div
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-5 py-4"
              style={{ borderTop: "0.5px solid var(--line)" }}
            >
              <div className="flex items-center gap-2">
                <div className="text-[11px]" style={{ color: "var(--t3)", fontFamily: "var(--font-body)" }}>
                  {activeMeeting
                    ? `${selectedIds.length} selected`
                    : "Select a meeting"}
                </div>
                {activeMeeting && activeMeeting.actionItems.length > 0 && (
                  <>
                    <button type="button" onClick={selectAllActiveMeeting} className="tool-chip">
                      Select all
                    </button>
                    <button
                      type="button"
                      onClick={clearActiveMeetingSelection}
                      disabled={selectedIds.length === 0}
                      className="tool-chip disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Clear
                    </button>
                  </>
                )}
              </div>
              <div className="ml-auto flex items-center gap-2">
                <button type="button" onClick={() => setOpen(false)} className="act-btn">
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => void handleCreateTasks()}
                  disabled={!activeMeeting || selectedIds.length === 0 || submitting}
                  className="act-btn ai"
                >
                  {submitting ? "Creating..." : "Create selected tasks"}
                </button>
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
