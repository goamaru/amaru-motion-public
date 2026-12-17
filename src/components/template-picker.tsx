"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { AlertCircle, FileText, Search, ExternalLink } from "lucide-react";

interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
}

export interface AppliedTemplate {
  subject: string;
  body: string;
  resolvedVars: Record<string, string>;
  missingVars: string[];
  // Set only when the preview fetch itself failed and we fell back to the raw
  // template. Consumers must render this so the user sees the failure instead
  // of silently getting unresolved placeholders in their email.
  previewError?: string;
}

const PLACEHOLDER_REGEX = /\{\{(\w+)\}\}/g;

function extractPlaceholders(...sources: string[]): string[] {
  const found = new Set<string>();
  for (const s of sources) {
    for (const match of s.matchAll(PLACEHOLDER_REGEX)) {
      found.add(match[1]);
    }
  }
  return [...found];
}

interface TemplatePickerProps {
  recipientEmail: string;
  onApply: (applied: AppliedTemplate) => void;
  disabled?: boolean;
}

export function TemplatePicker({
  recipientEmail,
  onApply,
  disabled,
}: TemplatePickerProps) {
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<EmailTemplate[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [applyingId, setApplyingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setLoadError(null);
    fetch("/api/templates")
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data: EmailTemplate[]) => setTemplates(data))
      .catch((err) => {
        console.error("[TemplatePicker] Failed to load templates:", err);
        setTemplates([]);
        setLoadError(
          err instanceof Error ? err.message : "Failed to load templates"
        );
      })
      .finally(() => setLoading(false));
  }, [open]);

  const filtered = useMemo(() => {
    if (!search.trim()) return templates;
    const q = search.trim().toLowerCase();
    return templates.filter((t) => t.name.toLowerCase().includes(q));
  }, [templates, search]);

  async function apply(t: EmailTemplate) {
    setApplyingId(t.id);
    try {
      const res = await fetch(`/api/templates/${t.id}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipientEmail }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as AppliedTemplate;
      onApply(data);
      setOpen(false);
      setSearch("");
    } catch (err) {
      console.error("[TemplatePicker] Preview fetch failed:", err);
      // Fallback: apply the raw template but tell the consumer loudly. Extract
      // every {{var}} so the existing missing-vars banner still renders, and
      // pass previewError so the UI can show the network/server failure
      // separately from ordinary unresolved placeholders.
      onApply({
        subject: t.subject,
        body: t.body,
        resolvedVars: {},
        missingVars: extractPlaceholders(t.subject, t.body),
        previewError:
          err instanceof Error
            ? `Couldn't resolve placeholders: ${err.message}`
            : "Couldn't resolve placeholders — preview request failed.",
      });
      setOpen(false);
    } finally {
      setApplyingId(null);
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        className="inline-flex items-center gap-1.5 rounded-2xl bg-muted px-3 py-1.5 text-sm font-medium hover:bg-muted/80 disabled:pointer-events-none disabled:opacity-50"
      >
        <FileText className="h-4 w-4" />
        Templates
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="border-b border-border p-2">
          <div className="flex items-center gap-2 rounded-xl border border-border bg-secondary px-3 py-1.5">
            <Search className="h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search templates"
              className="h-7 border-none bg-transparent p-0 text-sm focus-visible:ring-0"
            />
          </div>
        </div>
        <ScrollArea className="h-72">
          {loading && (
            <p className="p-4 text-sm text-muted-foreground">Loading…</p>
          )}
          {!loading && loadError && (
            <div className="m-2 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="flex-1">
                <div className="font-medium">Couldn&apos;t load templates</div>
                <div className="mt-0.5 opacity-80">{loadError}</div>
              </div>
            </div>
          )}
          {!loading && !loadError && filtered.length === 0 && (
            <div className="p-4 text-sm text-muted-foreground">
              {templates.length === 0
                ? "No templates yet."
                : "No matches."}
              <div className="mt-2">
                <Link
                  href="/templates"
                  className="text-primary hover:underline"
                >
                  Create one →
                </Link>
              </div>
            </div>
          )}
          {filtered.map((t) => (
            <button
              key={t.id}
              disabled={applyingId !== null}
              onClick={() => apply(t)}
              className="block w-full border-b border-border px-3 py-2 text-left hover:bg-muted disabled:opacity-60"
            >
              <div className="truncate text-sm font-medium">{t.name}</div>
              <div className="truncate text-xs text-muted-foreground">
                {t.subject.slice(0, 60)}
                {t.subject.length > 60 ? "…" : ""}
              </div>
            </button>
          ))}
        </ScrollArea>
        <div className="border-t border-border p-2">
          <Link
            href="/templates"
            className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Manage templates
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
