"use client";
import { useId, useState, type KeyboardEvent } from "react";
import { Plus } from "lucide-react";
import type { Page } from "@/lib/crm/types";
import type { UiRecord } from "../types";
import { useCrmResource, useDebounced, ResourceError } from "../CrmProvider";
import { inputClass } from "../ui/Field";

/** A person Motion has, or a name to add as a new person. */
export type PersonChoice = { id: string; name?: string } | { name: string };

const SHOWN = 8;

/** A name's letters and digits in small letters, so "Jerry  Rourke." is
 *  "jerryrubin". One with none left is matched as typed, apart from case and
 *  spaces. */
function squashed(name: string) {
  return (
    name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") ||
    name.trim().replace(/\s+/g, " ").toLowerCase()
  );
}

/** One box for the Add introduction line: type to search the people Motion
 *  has, pick a match, or add the name as a new person. People the sync found
 *  are included, so typing a name Motion knows never makes a second copy;
 *  people on Never track are left out. */
export function PersonBox({
  label,
  value,
  onChange,
  placeholder = "Search or add a person",
}: {
  label: string;
  value: PersonChoice | null;
  onChange: (choice: PersonChoice | null) => void;
  placeholder?: string;
}) {
  const id = useId();
  // null: show the chosen person's name. A string: what is being typed.
  const [text, setText] = useState<string | null>(null),
    [open, setOpen] = useState(false),
    [active, setActive] = useState(0);
  const query = useDebounced((text ?? "").trim());
  const { data, error } = useCrmResource<Page<UiRecord>>(
    open && query
      ? `records/people?q=${encodeURIComponent(query)}&fields=basic&hidden=true`
      : null,
  );
  const typed = (text ?? "").trim().slice(0, 300);
  // Results for an older search stay hidden, so the add row can't flash up
  // for a name that's about to appear as a match.
  const found =
    query === typed
      ? (data?.items ?? []).filter((r) => r.hidden_reason !== "never_track")
      : [];
  // A person with the name typed, however it's spaced or punctuated, is
  // listed first and picked rather than added.
  const same = found.filter((r) => squashed(r.name) === squashed(typed));
  const items = [...same, ...found.filter((r) => !same.includes(r))].slice(
    0,
    SHOWN,
  );
  const exists = same.length > 0;
  const options: PersonChoice[] = [
    ...items.map((r) => ({ id: r.id, name: r.name })),
    ...(typed && data && query === typed && !exists ? [{ name: typed }] : []),
  ];
  const shown = text ?? value?.name ?? "";
  const expanded = open && options.length > 0;
  function pick(choice: PersonChoice) {
    onChange(choice);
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
        placeholder={placeholder}
        value={shown}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
          setOpen(true);
          if (value) onChange(null);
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
                  {items[i]?.company_name && (
                    <small> · {items[i]?.company_name}</small>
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
      {value && !("id" in value) && (
        <p className="crm-company-new">New person. Added when you press Add.</p>
      )}
      <ResourceError message={error} />
    </div>
  );
}
