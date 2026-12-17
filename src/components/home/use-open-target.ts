"use client";

import { openCrmEmail } from "@/components/crm/api";
import { useCrm } from "@/components/crm/CrmProvider";
import { openTarget, type AttentionTarget } from "@/lib/home/attention";

/**
 * What a card's button, or a row of Waiting and later, does: opens the exact email or person, the
 * hold or task through the handlers Home passes, else the CRM's list. Both lists use this, so a target
 * means the same thing wherever it is drawn.
 */
export function useOpenTarget({ onOpenHold, onOpenTask, onOpenCrm }: {
  onOpenHold(id: string): void; onOpenTask(id: string): void; onOpenCrm(): void;
}): (target: AttentionTarget) => void {
  const crm = useCrm();
  return (target) =>
    openTarget(target, {
      thread: (threadId) => openCrmEmail({ threadId }),
      person: (id) => crm.open({ kind: "people", id }),
      hold: onOpenHold,
      task: onOpenTask,
      crm: onOpenCrm,
    });
}
