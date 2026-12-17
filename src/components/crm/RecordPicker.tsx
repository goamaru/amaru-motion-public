"use client";
import { useState } from "react";
import type { RecordKind } from "@/lib/crm/store/records";
import type { Page } from "@/lib/crm/types";
import type { UiRecord } from "./types";
import { useCrmResource, useDebounced, ResourceError } from "./CrmProvider";
import { inputClass, buttonClass } from "./ui/Field";
export function RecordPicker({
  kind,
  value,
  onChange,
  label,
  companyId,
  includeHidden,
}: {
  kind: RecordKind;
  value: string;
  onChange: (id: string) => void;
  label: string;
  companyId?: string;
  /** Finds people Motion keeps hidden from People too, marked "· hidden",
   * as the boxes that put someone on a deal do. */
  includeHidden?: boolean;
}) {
  const [search, setSearch] = useState(""),
    [cursor, setCursor] = useState<string | null>(null),
    query = useDebounced(search);
  // Names only: a picker never shows follow-up status.
  const { data, error } = useCrmResource<Page<UiRecord>>(
    `records/${kind}?q=${encodeURIComponent(query)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}${companyId ? `&companyId=${companyId}` : ""}&fields=basic${includeHidden ? "&hidden=true" : ""}`,
  );
  // Never anyone on Never track: Motion doesn't track them.
  const items = data?.items.filter((r) => r.hidden_reason !== "never_track");
  const selected = useCrmResource<UiRecord>(
    value ? `records/${kind}/${value}` : null,
  );
  return (
    <div className="crm-picker">
      <label>
        {label}
        <input
          type="search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setCursor(null);
          }}
          placeholder={`Search ${kind}`}
          className={inputClass}
        />
      </label>
      <select
        className={inputClass}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Choose…</option>
        {value && !items?.some((r) => r.id === value) && (
          <option value={value}>
            {selected.data?.name ?? "Selected record"}
          </option>
        )}
        {items?.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
            {r.company_name ? ` · ${r.company_name}` : ""}
            {r.hidden ? " · hidden" : ""}
          </option>
        ))}
      </select>
      <ResourceError message={error} />
      {data?.nextCursor && (
        <button
          type="button"
          className={buttonClass("link")}
          onClick={() => setCursor(data.nextCursor)}
        >
          Next 50 of {data.total}
        </button>
      )}
      {cursor && (
        <button
          type="button"
          className={buttonClass("link")}
          onClick={() => setCursor(null)}
        >
          First page
        </button>
      )}
    </div>
  );
}
