"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

interface ProjectFormValues {
  name: string;
  description: string;
  deadline: string;
  start_date: string;
  color: string;
}

export function ProjectForm({
  values,
  onChange,
}: {
  values: ProjectFormValues;
  onChange: (values: ProjectFormValues) => void;
}) {
  function update(field: keyof ProjectFormValues, value: string) {
    onChange({ ...values, [field]: value });
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="proj-name">Name</Label>
        <Input
          id="proj-name"
          value={values.name}
          onChange={(e) => update("name", e.target.value)}
          placeholder="Project name"
          className="rounded-xl"
          autoFocus
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="proj-desc">Description</Label>
        <Textarea
          id="proj-desc"
          value={values.description}
          onChange={(e) => update("description", e.target.value)}
          placeholder="Optional details..."
          className="min-h-[60px] rounded-xl"
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="proj-deadline">Deadline</Label>
          <Input
            id="proj-deadline"
            type="date"
            value={values.deadline}
            onChange={(e) => update("deadline", e.target.value)}
            className="rounded-xl"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="proj-start">Start date</Label>
          <Input
            id="proj-start"
            type="date"
            value={values.start_date}
            onChange={(e) => update("start_date", e.target.value)}
            className="rounded-xl"
          />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="proj-color">Accent color</Label>
        <div className="flex items-center gap-2">
          <Input
            id="proj-color"
            type="color"
            value={values.color || "#4ade80"}
            onChange={(e) => update("color", e.target.value)}
            className="h-9 w-12 cursor-pointer rounded-xl border-0 p-1"
          />
          <span className="text-xs text-muted-foreground">{values.color || "#4ade80"}</span>
        </div>
      </div>
    </div>
  );
}
