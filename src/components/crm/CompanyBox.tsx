"use client";
import { useId, useState, type KeyboardEvent } from "react";
import { Plus } from "lucide-react";
import type { Page } from "@/lib/crm/types";
import type { UiRecord } from "./types";
import { useCrmResource, useDebounced, ResourceError } from "./CrmProvider";
import { inputClass } from "./ui/Field";

/** A company Motion has, or a name to add when the form is saved. */
export type CompanyChoice = { id: string; name?: string } | { name: string };

const SHOWN = 8;

function host(website?: string | null) {
  try {
    return website ? new URL(website).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

/** A company's name as the save matches it: its letters and digits in small
 *  letters, so "Acme, Inc." is "Acme  Inc". One with none left is matched as
 *  typed, apart from case and spaces. */
function squashed(name: string) {
  return (
    name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") ||
    name.trim().replace(/\s+/g, " ").toLowerCase()
  );
}

/** One box for the deal and person forms: type to search, pick a match, or
 *  add the name as a new company. Companies the sync found are included, so
 *  typing a name Motion already knows never makes a second copy. */
export function CompanyBox({
  label,
  value,
  onChange,
  hint,
  onTyped,
  defaultText,
}: {
  label: string;
  value: CompanyChoice | null;
  onChange: (choice: CompanyChoice | null) => void;
  /** Shown under the box when it has nothing else to say. */
  hint?: string;
  /** True while the box holds typing that isn't a pick, so a form where the
   *  company is optional can wait rather than save without it. Then the
   *  typing itself, for a form drawn anew to start the box with. */
  onTyped?: (typed: boolean, text: string) => void;
  /** Typing that wasn't a pick yet, to start with. */
  defaultText?: string;
}) {
  const id = useId();
  // null: show the chosen company's name. A string: what the person is typing.
  const [text, setText] = useState<string | null>(defaultText || null),
    [open, setOpen] = useState(false),
    [active, setActive] = useState(0);
  const query = useDebounced((text ?? "").trim());
  const chosenId = value && "id" in value ? value.id : null;
  const chosen = useCrmResource<UiRecord>(
    chosenId && !value?.name ? `records/companies/${chosenId}` : null,
  );
  const { data, error } = useCrmResource<Page<UiRecord>>(
    open && query
      ? `records/companies?q=${encodeURIComponent(query)}&fields=basic&hidden=true`
      : null,
  );
  const typed = (text ?? "").trim().slice(0, 300);
  // Results for an older search stay hidden, so the add row can't flash up
  // for a name that's about to appear as a match.
  const found = query === typed ? (data?.items ?? []) : [];
  // A company the save would use for the name typed, however it's spaced or
  // punctuated, is listed first, even past others the search found before
  // it, and is picked rather than added. Two such are both listed.
  const same = found.filter((r) => squashed(r.name) === squashed(typed));
  const items = [...same, ...found.filter((r) => !same.includes(r))].slice(
    0,
    SHOWN,
  );
  const exists = same.length > 0;
  const options: CompanyChoice[] = [
    ...items.map((r) => ({ id: r.id, name: r.name })),
    ...(typed && data && query === typed && !exists ? [{ name: typed }] : []),
  ];
  const shown = text ?? value?.name ?? chosen.data?.name ?? "";
  const expanded = open && options.length > 0;
  function pick(choice: CompanyChoice) {
    onChange(choice);
    onTyped?.(false, "");
    setText(null);
    setOpen(false);
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + options.length) % Math.max(options.length, 1));
    } else if (event.key === "Enter" && expanded) {
      event.preventDefault();
      pick(options[Math.min(active, options.length - 1)]);
    } else if (event.key === "Escape" && expanded) {
      // Closes the list only; the form around it stays open.
      event.preventDefault();
      setOpen(false);
    }
  }
  return (
    <div className="crm-picker crm-company-box">
      <label htmlFor={`${id}-input`}>{label}</label>
      <input
        id={`${id}-input`}
        role="combobox"
        aria-expanded={expanded}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={expanded ? `${id}-${active}` : undefined}
        autoComplete="off"
        className={inputClass}
        placeholder="Search or add a company"
        value={shown}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
          setOpen(true);
          if (value) onChange(null);
          onTyped?.(e.target.value.trim() !== "", e.target.value);
        }}
        onFocus={() => text && setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {expanded && (
        <ul id={`${id}-list`} role="listbox" className="crm-company-list">
          {options.map((option, i) => (
            <li
              key={"id" in option ? option.id : "add"}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              className={"id" in option ? "" : "crm-company-add"}
              // Keeps focus in the box, so the list doesn't close before the click lands.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(option)}
            >
              {"id" in option ? (
                <>
                  {option.name}
                  {host(items[i]?.website) && (
                    <small> · {host(items[i]?.website)}</small>
                  )}
                </>
              ) : (
                <>
                  <Plus size={14} />
                  Add “{option.name}”
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {value && !("id" in value) ? (
        <p className="crm-company-new">New company. It’s added when you save.</p>
      ) : !value && typed && !open ? (
        // Typed but never picked: say so, rather than save without a company.
        <p className="crm-company-new">
          Pick a company from the list, or add it as new.
        </p>
      ) : (
        hint && <p className="crm-company-new">{hint}</p>
      )}
      <ResourceError message={error} />
    </div>
  );
}
