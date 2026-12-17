import { gmailRetryAfter } from "./gmail-quota";
export const MAX_BULK_EMAIL_TARGETS = 100;
export const BULK_EMAIL_BATCH_SIZE = 5;

export interface BulkEmailTarget {
  messageId: string;
  threadId: string;
}

export type BulkEmailTargetParseResult =
  | { ok: true; targets: BulkEmailTarget[] }
  | { ok: false; error: string };

export function parseBulkEmailTargets(input: unknown): BulkEmailTargetParseResult {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, error: "targets must be a non-empty array" };
  }

  if (input.length > MAX_BULK_EMAIL_TARGETS) {
    return {
      ok: false,
      error: `A maximum of ${MAX_BULK_EMAIL_TARGETS} emails can be changed at once`,
    };
  }

  const targets: BulkEmailTarget[] = [];
  const seenThreadIds = new Set<string>();

  for (const value of input) {
    if (!value || typeof value !== "object") {
      return { ok: false, error: "Each target must include a messageId and threadId" };
    }

    const messageId = "messageId" in value ? value.messageId : undefined;
    const threadId = "threadId" in value ? value.threadId : undefined;
    if (
      typeof messageId !== "string" ||
      messageId.trim().length === 0 ||
      typeof threadId !== "string" ||
      threadId.trim().length === 0
    ) {
      return { ok: false, error: "Each target must include a messageId and threadId" };
    }

    if (seenThreadIds.has(threadId)) continue;
    seenThreadIds.add(threadId);
    targets.push({ messageId, threadId });
  }

  return { ok: true, targets };
}

export async function runBulkEmailAction(
  targets: BulkEmailTarget[],
  perform: (target: BulkEmailTarget) => Promise<void>,
  batchSize = BULK_EMAIL_BATCH_SIZE
): Promise<{
  succeeded: BulkEmailTarget[];
  failed: Array<{ target: BulkEmailTarget; error: unknown }>;
}> {
  const succeeded: BulkEmailTarget[] = [];
  const failed: Array<{ target: BulkEmailTarget; error: unknown }> = [];
  const safeBatchSize = Math.max(1, Math.floor(batchSize));

  for (let index = 0; index < targets.length; index += safeBatchSize) {
    const batch = targets.slice(index, index + safeBatchSize);
    const results = await Promise.allSettled(
      batch.map(async (target) => {
        await perform(target);
        return target;
      })
    );

    results.forEach((result, resultIndex) => {
      const target = batch[resultIndex];
      if (result.status === "fulfilled") {
        succeeded.push(target);
      } else {
        failed.push({ target, error: result.reason });
      }
    });
    const quotaFailure = results.find(result => result.status === "rejected" && gmailRetryAfter(result.reason) !== null);
    if (quotaFailure?.status === "rejected") {
      failed.push(...targets.slice(index + safeBatchSize).map(target => ({ target, error: quotaFailure.reason })));
      break;
    }
  }

  return { succeeded, failed };
}
