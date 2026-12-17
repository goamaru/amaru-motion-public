"use client";
import type { KeptCompany, RecordKind } from "@/lib/crm/store/records";
import { crmApi } from "./api";
import { useCrm } from "./CrmProvider";

type Named = { id: string; name: string };
const nouns: Record<RecordKind, [string, string]> = {
  people: ["person", "people"],
  companies: ["company", "companies"],
  deals: ["deal", "deals"],
};
const count = (n: number, kind: RecordKind) =>
  `${n} ${nouns[kind][n === 1 ? 0 : 1]}`;
const and = (items: string[]) =>
  items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
    : items[0];
/** "Greg Alvarado" for one record, "2 people" for more. */
export function recordsLabel(kind: RecordKind, records: Named[]) {
  return records.length === 1 ? records[0].name : count(records.length, kind);
}
/** Why the companies Delete left alone are still there. */
export function keptSentence(kept: KeptCompany[]) {
  if (kept.length === 1) {
    const [k] = kept,
      has = [
        k.people ? count(k.people, "people") : "",
        k.deals ? count(k.deals, "deals") : "",
      ].filter(Boolean);
    return `${k.name} wasn't deleted because it still has ${and(has)}.`;
  }
  const names =
    kept.length > 3
      ? [kept[0].name, kept[1].name, `${kept.length - 2} more`]
      : kept.map((k) => k.name);
  return `${and(names)} weren't deleted because they still have people or deals.`;
}
/** Deletes records and says what went in a notice with Undo. Answers with
 * what the server did, so a caller can say why a company stayed. */
export function useDeleteRecords() {
  const crm = useCrm();
  return async (kind: RecordKind, ids: string[]) => {
    const result = await crmApi<{ deleted: Named[]; kept: KeptCompany[] }>(
      `records/${kind}/delete`,
      { ids },
    );
    crm.invalidate();
    const { deleted, kept } = result;
    if (!deleted.length && !kept.length) crm.notify("Already deleted.");
    else if (deleted.length)
      crm.notify(
        [
          `Deleted ${recordsLabel(kind, deleted)}.`,
          kept.length ? keptSentence(kept) : "",
        ]
          .filter(Boolean)
          .join(" "),
        {
          label: "Undo",
          run: async () => {
            await crmApi(`records/${kind}/restore`, {
              ids: deleted.map((r) => r.id),
            });
            crm.invalidate();
          },
        },
      );
    return result;
  };
}
