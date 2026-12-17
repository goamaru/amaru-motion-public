"use client";

import { useState, type ComponentProps } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import { Plus } from "lucide-react";
import { ProjectForm } from "@/components/project-form";
import { PROJECT_TEMPLATES } from "@/lib/project-templates";
import type { ProjectTemplateId } from "@/lib/project-templates";
import type { Project } from "@/lib/types";
import { cn } from "@/lib/utils";

/* ─── Component ──────────────────────────────────────── */

const emptyForm = {
  name: "",
  description: "",
  deadline: "",
  start_date: "",
  color: "#4ade80",
};

interface CreateProjectDialogProps {
  triggerLabel?: string;
  triggerTitle?: string;
  triggerVariant?: ComponentProps<typeof Button>["variant"];
  triggerSize?: ComponentProps<typeof Button>["size"];
  triggerClassName?: string;
  onCreated?: (project: Project) => void;
}

export function CreateProjectDialog({
  triggerLabel,
  triggerTitle,
  triggerVariant,
  triggerSize,
  triggerClassName,
  onCreated,
}: CreateProjectDialogProps = {}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState(emptyForm);
  const [templateId, setTemplateId] = useState<ProjectTemplateId>("blank");
  const hasLabel = Boolean(triggerLabel);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!values.name.trim() || !values.deadline || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: values.name.trim(),
          description: values.description.trim() || null,
          deadline: values.deadline,
          start_date: values.start_date || undefined,
          color: values.color || null,
          template_id: templateId,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error ?? "Failed to create project");
        return;
      }
      const project = (await res.json()) as Project;

      setValues(emptyForm);
      setTemplateId("blank");
      setOpen(false);
      if (onCreated) {
        onCreated(project);
      } else {
        router.push(`/projects/${project.id}`);
      }
    } catch {
      setError("Failed to create project");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!saving) { setOpen(nextOpen); setError(null); } }}>
      <DialogTrigger
        render={
          <Button
            variant={triggerVariant ?? (hasLabel ? "outline" : "ghost")}
            size={triggerSize ?? (hasLabel ? "sm" : "icon")}
            className={cn(
              hasLabel ? "rounded-lg" : "h-7 w-7 rounded-lg",
              triggerClassName
            )}
            title={triggerTitle ?? (!hasLabel ? "Create project" : undefined)}
          >
            <Plus className={hasLabel ? "h-3.5 w-3.5" : "h-4 w-4"} />
            {hasLabel ? (
              <span>{triggerLabel}</span>
            ) : (
              <span className="sr-only">Create project</span>
            )}
          </Button>
        }
      />
      <DialogContent showCloseButton={!saving} className="max-h-[calc(100dvh-2rem)] gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-md">
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>Name the project and set a deadline. You can add tasks next.</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-col overflow-hidden">
          <div className="workbench-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4" inert={saving}>
            <ProjectForm values={values} onChange={setValues} />

            {/* Template selector */}
            <div className="space-y-2">
              <p className="text-[10px] font-[700] uppercase tracking-[0.12em] text-muted-foreground">
                Starting structure
              </p>
              <div className="grid grid-cols-1 gap-2">
                {PROJECT_TEMPLATES.map((tpl) => {
                  const selected = templateId === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setTemplateId(tpl.id)}
                      className={cn(
                        "flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors",
                        selected
                          ? "border-primary/40 bg-primary/[0.07]"
                          : "border-border bg-secondary/50 hover:bg-secondary"
                      )}
                    >
                      {/* Radio indicator */}
                      <span
                        className={cn(
                          "mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-colors",
                          selected
                            ? "border-primary bg-primary"
                            : "border-muted-foreground/40 bg-transparent"
                        )}
                      >
                        {selected && (
                          <span className="h-1.5 w-1.5 rounded-full bg-primary-foreground" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <p
                          className={cn(
                            "text-[12px] font-semibold leading-tight",
                            selected ? "text-foreground" : "text-muted-foreground"
                          )}
                        >
                          {tpl.label}
                        </p>
                        <p className="mt-0.5 text-[11px] leading-tight text-muted-foreground">
                          {tpl.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>

          <div className="flex shrink-0 justify-end gap-2 border-t border-border px-5 py-4">
            <DialogClose
              render={
                <Button type="button" variant="ghost" className="rounded-xl" disabled={saving}>
                  Cancel
                </Button>
              }
            />
            <Button
              type="submit"
              disabled={!values.name.trim() || !values.deadline || saving}
              className="rounded-xl"
            >
              {saving ? "Creating..." : "Create Project"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
