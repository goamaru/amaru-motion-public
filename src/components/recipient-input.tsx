"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, PencilLine, Trash2, User2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatAddress } from "@/lib/email-addresses";
import type { EmailContactSource } from "@/lib/email-contacts";
import { cn } from "@/lib/utils";

interface RecipientSuggestion {
  email: string;
  displayName: string | null;
  source: EmailContactSource;
}

/** Where a suggestion came from, as its badge says it. */
const SOURCE_LABELS: Record<RecipientSuggestion["source"], string> = {
  recent: "Recent",
  client: "Client",
  mailbox: "History",
  crm: "CRM",
  contact: "Contact",
};

interface RecipientInputProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
}

interface TokenRange {
  start: number;
  end: number;
}

const SUGGESTION_LIMIT = 12;
const SEARCH_DEBOUNCE_MS = 120;

async function fetchRecipientSuggestions(query: string): Promise<RecipientSuggestion[]> {
  const params = new URLSearchParams({
    q: query.trim(),
    limit: String(SUGGESTION_LIMIT),
  });
  const res = await fetch(`/api/email/contacts?${params.toString()}`);
  if (!res.ok) throw new Error("Failed to load contacts");
  return (await res.json()) as RecipientSuggestion[];
}

function getTokenRanges(value: string): TokenRange[] {
  if (!value.length) return [{ start: 0, end: 0 }];

  const ranges: TokenRange[] = [];
  let tokenStart = 0;
  let inQuotes = false;
  let angleDepth = 0;

  for (let i = 0; i < value.length; i += 1) {
    const character = value[i];
    const previous = value[i - 1];

    if (character === '"' && previous !== "\\") {
      inQuotes = !inQuotes;
    } else if (character === "<" && !inQuotes) {
      angleDepth += 1;
    } else if (character === ">" && !inQuotes && angleDepth > 0) {
      angleDepth -= 1;
    }

    if (character === "," && !inQuotes && angleDepth === 0) {
      ranges.push({ start: tokenStart, end: i });
      tokenStart = i + 1;
    }
  }

  ranges.push({ start: tokenStart, end: value.length });
  return ranges;
}

function getActiveTokenRange(value: string, caretPosition: number): TokenRange {
  const ranges = getTokenRanges(value);
  return (
    ranges.find((range) => caretPosition >= range.start && caretPosition <= range.end) ??
    ranges[ranges.length - 1] ??
    { start: 0, end: value.length }
  );
}

export function RecipientInput({
  id,
  value,
  onChange,
  placeholder,
  className,
  autoFocus = false,
}: RecipientInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const blurTimeoutRef = useRef<number | null>(null);
  const cacheRef = useRef(new Map<string, RecipientSuggestion[]>());
  const [isFocused, setIsFocused] = useState(false);
  const [caretPosition, setCaretPosition] = useState(value.length);
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<RecipientSuggestion[]>([]);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [managedSuggestion, setManagedSuggestion] = useState<RecipientSuggestion | null>(null);
  const [managedEmail, setManagedEmail] = useState("");
  const [managedDisplayName, setManagedDisplayName] = useState("");
  const [managedError, setManagedError] = useState("");
  const [savingManagedSuggestion, setSavingManagedSuggestion] = useState(false);
  const [deletingManagedSuggestion, setDeletingManagedSuggestion] = useState(false);

  useEffect(() => {
    if (autoFocus) {
      inputRef.current?.focus();
    }
  }, [autoFocus]);

  useEffect(() => {
    return () => {
      if (blurTimeoutRef.current !== null) {
        window.clearTimeout(blurTimeoutRef.current);
      }
    };
  }, []);

  const activeTokenRange = useMemo(
    () => getActiveTokenRange(value, Math.min(caretPosition, value.length)),
    [caretPosition, value]
  );
  const activeTokenQuery = value.slice(activeTokenRange.start, activeTokenRange.end).trim();

  async function loadSuggestions(query: string, options?: { bypassCache?: boolean }) {
    const trimmedQuery = query.trim();
    const cacheKey = trimmedQuery.toLowerCase();

    if (!trimmedQuery) {
      setSuggestions([]);
      setLoading(false);
      return [];
    }

    if (!options?.bypassCache) {
      const cached = cacheRef.current.get(cacheKey);
      if (cached) {
        setSuggestions(cached);
        setHighlightedIndex(0);
        setLoading(false);
        return cached;
      }
    }

    setLoading(true);
    try {
      const data = await fetchRecipientSuggestions(trimmedQuery);
      cacheRef.current.set(cacheKey, data);
      setSuggestions(data);
      setHighlightedIndex(0);
      return data;
    } catch {
      setSuggestions([]);
      return [];
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!isFocused || !activeTokenQuery) {
      setSuggestions([]);
      setLoading(false);
      return;
    }

    const cacheKey = activeTokenQuery.toLowerCase();
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setSuggestions(cached);
      setHighlightedIndex(0);
      setLoading(false);
      return;
    }

    // An answer for something typed earlier ("br") can land after the one
    // for what's typed now ("brian"); it's kept for later but not shown.
    let current = true;
    const timeoutId = window.setTimeout(async () => {
      setLoading(true);
      try {
        const data = await fetchRecipientSuggestions(activeTokenQuery);
        cacheRef.current.set(cacheKey, data);
        if (!current) return;
        setSuggestions(data);
        setHighlightedIndex(0);
      } catch {
        if (current) setSuggestions([]);
      } finally {
        if (current) setLoading(false);
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      current = false;
      window.clearTimeout(timeoutId);
    };
  }, [activeTokenQuery, isFocused]);

  const showSuggestions = isFocused && (loading || suggestions.length > 0) && Boolean(activeTokenQuery);

  // The list scrolls past a few people, so the one the arrow keys reach stays in view.
  useEffect(() => {
    const highlighted = listRef.current?.children[highlightedIndex] as HTMLElement | undefined;
    highlighted?.scrollIntoView?.({ block: "nearest" });
  }, [highlightedIndex]);

  function updateCaretPosition() {
    setCaretPosition(inputRef.current?.selectionStart ?? value.length);
  }

  function applySuggestion(suggestion: RecipientSuggestion) {
    const formatted = formatAddress(suggestion.email, suggestion.displayName);
    const prefixRaw = value.slice(0, activeTokenRange.start).replace(/\s*$/, "");
    const suffixRaw = value.slice(activeTokenRange.end).replace(/^\s*/, "");
    const prefix = prefixRaw ? `${prefixRaw}${prefixRaw.endsWith(",") ? " " : ""}` : "";
    const suffix = suffixRaw || ", ";
    const nextValue = `${prefix}${formatted}${suffix}`;
    const nextCaret = prefix.length + formatted.length + (suffixRaw ? 0 : suffix.length);

    onChange(nextValue);
    setSuggestions([]);
    setHighlightedIndex(0);

    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(nextCaret, nextCaret);
      setCaretPosition(nextCaret);
    });
  }

  function closeManagedSuggestion(force = false) {
    if (!force && (savingManagedSuggestion || deletingManagedSuggestion)) return;

    setManagedSuggestion(null);
    setManagedEmail("");
    setManagedDisplayName("");
    setManagedError("");
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      updateCaretPosition();
    });
  }

  function openManagedSuggestion(suggestion: RecipientSuggestion) {
    setManagedSuggestion(suggestion);
    setManagedEmail(suggestion.email);
    setManagedDisplayName(suggestion.displayName ?? "");
    setManagedError("");
  }

  async function refreshManagedSuggestions() {
    cacheRef.current.clear();
    if (isFocused && activeTokenQuery) {
      await loadSuggestions(activeTokenQuery, { bypassCache: true });
    } else {
      setSuggestions([]);
      setHighlightedIndex(0);
    }
  }

  async function handleManagedSuggestionSave() {
    if (!managedSuggestion) return;

    setSavingManagedSuggestion(true);
    setManagedError("");

    try {
      const response = await fetch("/api/email/contacts", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: managedSuggestion.email,
          nextEmail: managedEmail,
          displayName: managedDisplayName,
        }),
      });

      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        throw new Error(payload?.error || "Failed to update saved recipient");
      }

      await refreshManagedSuggestions();
      closeManagedSuggestion(true);
    } catch (error) {
      setManagedError(
        error instanceof Error ? error.message : "Failed to update saved recipient"
      );
    } finally {
      setSavingManagedSuggestion(false);
    }
  }

  async function handleManagedSuggestionDelete() {
    if (!managedSuggestion) return;

    setDeletingManagedSuggestion(true);
    setManagedError("");

    try {
      const response = await fetch("/api/email/contacts", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: managedSuggestion.email,
        }),
      });

      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        throw new Error(payload?.error || "Failed to remove saved recipient");
      }

      await refreshManagedSuggestions();
      closeManagedSuggestion(true);
    } catch (error) {
      setManagedError(
        error instanceof Error ? error.message : "Failed to remove saved recipient"
      );
    } finally {
      setDeletingManagedSuggestion(false);
    }
  }

  return (
    <>
      <div className="relative">
        <input
          id={id}
          ref={inputRef}
          type="text"
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
            setCaretPosition(event.target.selectionStart ?? event.target.value.length);
          }}
          onFocus={() => {
            if (blurTimeoutRef.current !== null) {
              window.clearTimeout(blurTimeoutRef.current);
              blurTimeoutRef.current = null;
            }
            setIsFocused(true);
            updateCaretPosition();
          }}
          onBlur={() => {
            blurTimeoutRef.current = window.setTimeout(() => {
              setIsFocused(false);
              setSuggestions([]);
            }, 120);
          }}
          onClick={updateCaretPosition}
          onKeyUp={updateCaretPosition}
          onKeyDown={(event) => {
            if (!showSuggestions) return;

            if (event.key === "ArrowDown") {
              event.preventDefault();
              setHighlightedIndex((previous) =>
                suggestions.length === 0 ? 0 : (previous + 1) % suggestions.length
              );
              return;
            }

            if (event.key === "ArrowUp") {
              event.preventDefault();
              setHighlightedIndex((previous) =>
                suggestions.length === 0
                  ? 0
                  : (previous - 1 + suggestions.length) % suggestions.length
              );
              return;
            }

            if ((event.key === "Enter" || event.key === "Tab") && suggestions[highlightedIndex]) {
              event.preventDefault();
              applySuggestion(suggestions[highlightedIndex]);
              return;
            }

            if (event.key === "Escape") {
              setSuggestions([]);
              setIsFocused(false);
            }
          }}
          placeholder={placeholder}
          autoFocus={autoFocus}
          className={cn(
            "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80",
            className
          )}
        />

        {showSuggestions && (
          <div
            ref={listRef}
            className="absolute z-20 mt-1 max-h-[min(26rem,60vh)] w-full overflow-y-auto rounded-xl border border-[rgba(255,255,255,0.08)] bg-[rgba(12,12,18,0.96)] shadow-2xl backdrop-blur-xl"
          >
            {loading ? (
              <div className="flex items-center gap-2 px-3 py-2 text-[12px] text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading contacts...
              </div>
            ) : (
              suggestions.map((suggestion, index) => {
                const label = suggestion.displayName
                  ? formatAddress(suggestion.email, suggestion.displayName)
                  : suggestion.email;

                return (
                  <div
                    key={`${suggestion.email}:${suggestion.source}`}
                    className={cn(
                      "flex items-center justify-between gap-3 px-3 py-2 transition-colors",
                      // The list is dark in both themes, so its text is set
                      // light rather than taken from the theme.
                      index === highlightedIndex
                        ? "bg-primary/20 text-white"
                        : "text-[rgba(255,255,255,0.84)] hover:bg-primary/5"
                    )}
                  >
                    <button
                      type="button"
                      onMouseDown={(event) => {
                        event.preventDefault();
                        applySuggestion(suggestion);
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-[12px]">{label}</div>
                      {suggestion.displayName && (
                        <div className="truncate text-[11px] text-[rgba(255,255,255,0.55)]">
                          {suggestion.email}
                        </div>
                      )}
                    </button>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <div className="flex items-center gap-1 rounded-full border border-border/60 bg-secondary/70 px-2 py-0.5 text-[10px] text-muted-foreground">
                        <User2 className="h-3 w-3" />
                        {SOURCE_LABELS[suggestion.source] ?? "Recent"}
                      </div>
                      {suggestion.source === "recent" && (
                        <button
                          type="button"
                          onMouseDown={(event) => {
                            event.preventDefault();
                          }}
                          onClick={() => openManagedSuggestion(suggestion)}
                          className="flex h-7 w-7 items-center justify-center rounded-full border border-border/60 bg-background/60 text-muted-foreground transition-colors hover:border-border hover:bg-background hover:text-foreground"
                          aria-label={`Edit saved email ${suggestion.email}`}
                        >
                          <PencilLine className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      <Dialog
        open={Boolean(managedSuggestion)}
        onOpenChange={(open) => {
          if (!open) closeManagedSuggestion();
        }}
      >
        {/* Follows the theme: a fixed dark dialog put theme-colored (dark)
            text on a dark background in light mode. */}
        <DialogContent className="rounded-2xl border border-border p-0 sm:max-w-md">
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle className="text-[15px] font-medium text-foreground">
              Edit Saved Recipient
            </DialogTitle>
            <DialogDescription className="text-[12px] text-muted-foreground">
              Update or remove a saved recent address. Client and mailbox history entries stay read-only.
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handleManagedSuggestionSave();
            }}
            className="space-y-4 px-5 py-4"
          >
            <div className="space-y-2">
              <Label htmlFor="managed-recipient-name">Name</Label>
              <Input
                id="managed-recipient-name"
                value={managedDisplayName}
                onChange={(event) => setManagedDisplayName(event.target.value)}
                placeholder="Optional"
                className="rounded-xl"
                autoFocus
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="managed-recipient-email">Email</Label>
              <Input
                id="managed-recipient-email"
                type="email"
                value={managedEmail}
                onChange={(event) => setManagedEmail(event.target.value)}
                placeholder="name@example.com"
                className="rounded-xl"
              />
            </div>
            {managedError && (
              <p className="text-xs text-destructive">{managedError}</p>
            )}
            <DialogFooter className="rounded-b-2xl border-border">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="mr-auto rounded-xl"
                disabled={savingManagedSuggestion || deletingManagedSuggestion}
                onClick={() => void handleManagedSuggestionDelete()}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deletingManagedSuggestion ? "Removing..." : "Remove"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="rounded-xl"
                disabled={savingManagedSuggestion || deletingManagedSuggestion}
                onClick={() => closeManagedSuggestion()}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                className="rounded-xl"
                disabled={
                  !managedEmail.trim() || savingManagedSuggestion || deletingManagedSuggestion
                }
              >
                {savingManagedSuggestion ? "Saving..." : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
