import type { BriefingData } from "./briefing";
import { isBriefingMeeting, nextBriefingMeeting } from "./briefing-meetings";

type Urgency = "calm" | "normal" | "urgent";

export function generateCoachingMessage(data: BriefingData | null): { text: string; urgency: Urgency } {
  if (!data) return { text: "Connecting to your calendar...", urgency: "calm" };

  const now = new Date();
  const hour = now.getHours();
  const { calendar, tasks, emails } = data;

  const nextMeeting = nextBriefingMeeting(calendar.events, now);
  const urgentTasks = tasks.items.filter((t) => t.priority <= 2);
  const overdueTasks = tasks.items.filter(
    (t) => t.deadline && new Date(t.deadline + "T23:59:59") < now
  );

  // Morning coaching
  if (hour < 10) {
    if (urgentTasks.length > 0) {
      return { text: `You have ${urgentTasks.length} urgent task${urgentTasks.length > 1 ? "s" : ""}. I'd start with "${urgentTasks[0].title}" before your first call.`, urgency: "urgent" };
    }
    if (nextMeeting) {
      return { text: `Your first call is "${nextMeeting.title}" at ${nextMeeting.time}. Good window for deep work until then.`, urgency: "normal" };
    }
    return { text: "Clear morning — perfect for deep work. What's your top priority today?", urgency: "calm" };
  }

  // Midday coaching
  if (hour < 14) {
    if (overdueTasks.length > 0) {
      return { text: `${overdueTasks.length} overdue task${overdueTasks.length > 1 ? "s" : ""} need attention. Want me to reschedule?`, urgency: "urgent" };
    }
    if (emails.unread > 3) {
      return { text: `${emails.unread} unread emails. Want me to draft quick replies to the important ones?`, urgency: "normal" };
    }
    if (nextMeeting) {
      return { text: `Next up: "${nextMeeting.title}" at ${nextMeeting.time}. Need anything prepped?`, urgency: "normal" };
    }
    return { text: "You're in the flow. No urgent blockers right now.", urgency: "calm" };
  }

  // Afternoon coaching
  if (hour < 17) {
    const remainingTasks = tasks.total;
    if (remainingTasks > 0) {
      return { text: `${remainingTasks} task${remainingTasks > 1 ? "s" : ""} still active today. Let's prioritize the rest of the afternoon.`, urgency: "normal" };
    }
    if (nextMeeting) {
      return { text: `"${nextMeeting.title}" at ${nextMeeting.time} — then you can start winding down.`, urgency: "calm" };
    }
    return { text: "Afternoon is open. Good time for follow-ups and email catch-up.", urgency: "calm" };
  }

  // Evening
  return { text: "End of day. Review tomorrow's calendar and prep anything urgent.", urgency: "calm" };
}

export function buildSpokenBriefing(data: BriefingData, now = new Date()): string {
  const topTask = data.tasks.items[0];
  const nextMeeting = nextBriefingMeeting(data.calendar.events, now);
  const meetingCount = data.calendar.events.filter(isBriefingMeeting).length;
  const parts: string[] = [
    `${data.greeting}.`,
    `You have ${meetingCount} meeting${meetingCount === 1 ? "" : "s"} today.`,
  ];

  if (topTask) {
    parts.push(`Your first focus should be ${topTask.title}.`);
  } else {
    parts.push("There are no active task blockers right now.");
  }

  if (nextMeeting) {
    parts.push(`Your next meeting is ${nextMeeting.title} at ${nextMeeting.time}.`);
  }

  if (data.emails.unread > 0) {
    parts.push(`You also have ${data.emails.unread} unread email${data.emails.unread === 1 ? "" : "s"}.`);
  }

  if (data.holds.pending > 0) {
    parts.push(`${data.holds.pending} scheduling hold${data.holds.pending === 1 ? "" : "s"} still need attention.`);
  }

  return parts.join(" ");
}

