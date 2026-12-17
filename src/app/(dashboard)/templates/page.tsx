"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  FileText,
  Plus,
  Save,
  Trash2,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";

interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
  created_at: string;
  updated_at: string;
}

const SUPPORTED_VARS = [
  "{{first_name}}",
  "{{last_name}}",
  "{{company}}",
  "{{job_title}}",
  "{{email}}",
];

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<EmailTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: "", subject: "", body: "" });
  const [isNew, setIsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [feedback, setFeedback] = useState<
    { kind: "error" | "success"; msg: string } | null
  >(null);

  const selected = useMemo(
    () => templates.find((t) => t.id === selectedId) ?? null,
    [templates, selectedId]
  );

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/templates");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as EmailTemplate[];
      setTemplates(data);
    } catch (err) {
      setFeedback({
        kind: "error",
        msg: err instanceof Error ? err.message : "Failed to load",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  function selectTemplate(id: string) {
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    setSelectedId(id);
    setIsNew(false);
    setDraft({ name: t.name, subject: t.subject, body: t.body });
    setFeedback(null);
  }

  function startNew() {
    setSelectedId(null);
    setIsNew(true);
    setDraft({ name: "", subject: "", body: "" });
    setFeedback(null);
  }

  async function save() {
    if (saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const url = isNew ? "/api/templates" : `/api/templates/${selectedId}`;
      const method = isNew ? "POST" : "PUT";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setFeedback({
          kind: "error",
          msg: err.error ?? `Failed (HTTP ${res.status})`,
        });
        return;
      }
      const saved = (await res.json()) as EmailTemplate;
      await loadTemplates();
      setSelectedId(saved.id);
      setIsNew(false);
      setDraft({ name: saved.name, subject: saved.subject, body: saved.body });
      setFeedback({ kind: "success", msg: "Saved" });
      setTimeout(() => setFeedback(null), 2000);
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!selectedId || deleting) return;
    if (!window.confirm(`Delete template "${selected?.name}"?`)) return;
    setDeleting(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/templates/${selectedId}`, {
        method: "DELETE",
      });
      if (!res.ok && res.status !== 204) {
        const err = await res.json().catch(() => ({}));
        setFeedback({
          kind: "error",
          msg: err.error ?? `Failed (HTTP ${res.status})`,
        });
        return;
      }
      await loadTemplates();
      setSelectedId(null);
      setDraft({ name: "", subject: "", body: "" });
      setFeedback({ kind: "success", msg: "Deleted" });
      setTimeout(() => setFeedback(null), 2000);
    } finally {
      setDeleting(false);
    }
  }

  function insertVariable(v: string) {
    setDraft((d) => ({ ...d, body: `${d.body}${v}` }));
  }

  const canSave =
    draft.name.trim() && draft.subject.trim() && draft.body.trim();
  const showingEditor = isNew || selectedId !== null;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 p-6">
      <div className="flex items-center gap-3">
        <Link
          href="/"
          className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </Link>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <FileText className="h-5 w-5 text-primary" />
          Email templates
        </h1>
      </div>

      <div className="grid gap-4 md:grid-cols-[280px_minmax(0,1fr)]">
        <Card className="rounded-[20px]">
          <CardContent className="p-3">
            <Button
              onClick={startNew}
              variant="secondary"
              className="w-full rounded-xl"
            >
              <Plus className="h-4 w-4" />
              New template
            </Button>
            <ScrollArea className="mt-3 h-[60vh]">
              {loading && (
                <p className="px-2 py-4 text-sm text-muted-foreground">
                  Loading…
                </p>
              )}
              {!loading && templates.length === 0 && (
                <p className="px-2 py-4 text-sm text-muted-foreground">
                  No templates yet. Click <em>New template</em>.
                </p>
              )}
              {templates.map((t) => (
                <button
                  key={t.id}
                  onClick={() => selectTemplate(t.id)}
                  className={`block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-muted ${
                    selectedId === t.id ? "bg-muted" : ""
                  }`}
                >
                  <div className="truncate font-medium">{t.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {t.subject}
                  </div>
                </button>
              ))}
            </ScrollArea>
          </CardContent>
        </Card>

        <Card className="rounded-[20px]">
          <CardContent className="space-y-3 p-5">
            {!showingEditor && (
              <p className="py-12 text-center text-sm text-muted-foreground">
                Pick a template on the left, or create a new one.
              </p>
            )}

            {showingEditor && (
              <>
                <div className="space-y-1.5">
                  <label className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                    Name
                  </label>
                  <Input
                    value={draft.name}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, name: e.target.value }))
                    }
                    placeholder="e.g. Intro email"
                    className="h-10 rounded-2xl"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                    Subject
                  </label>
                  <Input
                    value={draft.subject}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, subject: e.target.value }))
                    }
                    placeholder="e.g. Nice to meet you, {{first_name}}"
                    className="h-10 rounded-2xl"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                    Body
                  </label>
                  <Textarea
                    value={draft.body}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, body: e.target.value }))
                    }
                    placeholder="Write the template..."
                    className="min-h-[260px] rounded-[22px] px-4 py-3 text-sm leading-6"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-secondary px-3 py-2">
                  <span className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                    Variables
                  </span>
                  {SUPPORTED_VARS.map((v) => (
                    <button
                      key={v}
                      onClick={() => insertVariable(v)}
                      className="rounded-full border border-border bg-background px-2 py-0.5 text-xs font-mono hover:bg-muted"
                    >
                      {v}
                    </button>
                  ))}
                </div>

                {feedback && (
                  <div
                    className={`flex items-center gap-2 rounded-2xl px-4 py-2.5 text-sm ${
                      feedback.kind === "success"
                        ? "border border-green-400/20 bg-green-400/[0.08] text-green-200"
                        : "border border-red-400/20 bg-red-400/[0.08] text-red-200"
                    }`}
                  >
                    {feedback.kind === "success" ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : (
                      <AlertCircle className="h-4 w-4" />
                    )}
                    {feedback.msg}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={save}
                    disabled={!canSave || saving}
                    className="rounded-2xl"
                  >
                    <Save className="h-4 w-4" />
                    {saving ? "Saving…" : "Save"}
                  </Button>
                  {!isNew && selectedId && (
                    <Button
                      onClick={remove}
                      disabled={deleting}
                      variant="ghost"
                      className="rounded-2xl border border-border text-red-300 hover:bg-red-500/10"
                    >
                      <Trash2 className="h-4 w-4" />
                      {deleting ? "Deleting…" : "Delete"}
                    </Button>
                  )}
                </div>

                {!isNew && selected && (
                  <Badge
                    variant="outline"
                    className="rounded-full text-[10px] uppercase tracking-[0.18em]"
                  >
                    Last edited{" "}
                    {new Date(selected.updated_at).toLocaleString()}
                  </Badge>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
