"use client";

import { useEffect, useState } from "react";
import { outboxStatusText } from "@/lib/email-pending-replies";
import type { EmailOutboxItem } from "@/lib/types";

/** An Outbox email's status, ticking down on its own: the conversation it sits
 * in does not redraw every second while the reply waits. */
export function OutboxCountdown({ item }: { item: EmailOutboxItem }) {
  const [now, setNow] = useState(Date.now);
  const counting = item.status === "queued";
  useEffect(() => {
    if (!counting) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [counting]);
  return <>{outboxStatusText(item, now)}</>;
}
