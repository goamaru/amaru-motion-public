"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  Loader2,
  Plug,
  Bot,
  Save,
  Mail,
} from "lucide-react";
import Link from "next/link";
import { DashboardHeader } from "@/components/dashboard-header";

/* ─── Types ──────────────────────────────────────────── */

interface Setting {
  key: string;
  value: string;
  label: string | null;
  category: string;
  is_secret: boolean;
}

interface CategoryConfig {
  title: string;
  description: string;
  icon: typeof Plug;
  color: string;
}

const CATEGORY_CONFIG: Record<string, CategoryConfig> = {
  email: {
    title: "Email",
    description: "Set the display name used in the From header for Gmail sends and drafts created from Motion.",
    icon: Mail,
    color: "text-[var(--blue)]",
  },
  hubspot: {
    title: "HubSpot CRM",
    description: "Connect to HubSpot for contact intelligence and email logging. Create a Private App in HubSpot (Settings → Integrations → Private Apps).",
    icon: Plug,
    color: "text-[var(--orange)]",
  },
  fireflies: {
    title: "Fireflies",
    description: "Add your Fireflies API key so meeting notes and transcripts can be pulled into Motion.",
    icon: Plug,
    color: "text-[var(--amber)]",
  },
  booking: {
    title: "Booking",
    description: "Set the default booking link that the workbench should open from the email view.",
    icon: Plug,
    color: "text-[var(--green)]",
  },
  zoom: {
    title: "Zoom",
    description: "Add Zoom Server-to-Server OAuth credentials so calendar events can create and maintain Zoom meetings automatically.",
    icon: Plug,
    color: "text-[var(--blue)]",
  },
  google_maps: {
    title: "Google Maps",
    description: "Add a Google Places API key so event locations autocomplete as you type.",
    icon: Plug,
    color: "text-[var(--green)]",
  },
  openai: {
    title: "OpenAI · KITT",
    description: "Connect GPT-6 Luna for chat and email drafts. Select openai as the Assistant Backend. Usage is billed by OpenAI; no extra server is required.",
    icon: Bot,
    color: "text-[var(--blue)]",
  },
  ai: {
    title: "AI & Agent",
    description: "Choose KITT’s connection. Use openai for Luna on your existing Motion hosting. KITT speaks through DeepInfra when its API key and voice ID are both set; clear the DeepInfra key to go back to Cartesia.",
    icon: Bot,
    color: "text-[var(--blue)]",
  },
  wave: {
    title: "Wave",
    description: "Read-only access to your invoices for ongoing CRM deals. Create a Full Access Token in Wave's Developer Portal and paste it here. Motion never changes anything in Wave.",
    icon: Plug,
    color: "text-[var(--blue)]",
  },
};

/* ─── Component ──────────────────────────────────────── */

export default function SettingsPage() {
  const [settings, setSettings] = useState<Record<string, Setting[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [visibleSecrets, setVisibleSecrets] = useState<Set<string>>(new Set());

  const fetchSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/settings");
      if (!res.ok) throw new Error("Failed to load");
      setSettings(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load settings");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  function handleChange(key: string, value: string) {
    setDirty((prev) => ({ ...prev, [key]: value }));
    setSaveResult(null);
  }

  function toggleSecret(key: string) {
    setVisibleSecrets((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function getDisplayValue(setting: Setting): string {
    // If user has edited it, show the edited value
    if (dirty[setting.key] !== undefined) return dirty[setting.key];
    return setting.value;
  }

  async function handleSave() {
    if (saving || Object.keys(dirty).length === 0) return;
    setSaving(true);
    setSaveResult(null);

    try {
      const updates = Object.entries(dirty).map(([key, value]) => ({ key, value }));

      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates }),
      });

      if (!res.ok) {
        const data = await res.json();
        setSaveResult({ ok: false, message: data.error ?? "Failed to save" });
        return;
      }

      const newSettings = await res.json();
      setSettings(newSettings);
      setDirty({});
      setSaveResult({ ok: true, message: "Settings saved" });

      setTimeout(() => setSaveResult(null), 3000);
    } catch (err) {
      setSaveResult({
        ok: false,
        message: err instanceof Error ? err.message : "Failed to save",
      });
    } finally {
      setSaving(false);
    }
  }

  const hasDirty = Object.keys(dirty).length > 0;
  const categories = Object.keys(settings);

  return (
    <div className="motion-detail-page"><DashboardHeader /><div className="mx-auto max-w-[800px] px-4 py-8 md:px-6">
      {/* Header */}
      <div className="mb-8">
        <Link
          href="/"
          className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-3 w-3" />
          Back to workspace
        </Link>
        <h1 className="mt-4 text-2xl font-semibold tracking-[-0.04em] text-foreground">
          Settings
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage API keys and integration settings
        </p>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : error ? (
        <div className="flex items-center gap-2 rounded-2xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      ) : (
        <div className="space-y-6">
          {categories.map((category) => {
            const config = CATEGORY_CONFIG[category] ?? {
              title: category.charAt(0).toUpperCase() + category.slice(1),
              description: "",
              icon: Plug,
              color: "text-muted-foreground",
            };
            const Icon = config.icon;
            const items = settings[category] ?? [];

            return (
              <Card key={category} className="overflow-hidden rounded-2xl border-border bg-card">
                <CardContent className="p-6">
                  {/* Section header */}
                  <div className="mb-5 flex items-start gap-3">
                    <div className={`mt-0.5 rounded-xl bg-muted p-2.5 ${config.color}`}>
                      <Icon className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-foreground">{config.title}</h2>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                        {config.description}
                      </p>
                    </div>
                  </div>

                  {/* Fields */}
                  <div className="space-y-4">
                    {items.map((setting) => {
                      const displayValue = getDisplayValue(setting);
                      const isDirty = dirty[setting.key] !== undefined;
                      const isSecret = setting.is_secret;
                      const isVisible = visibleSecrets.has(setting.key);
                      const hasValue = displayValue.length > 0 && !displayValue.startsWith("•");

                      return (
                        <div key={setting.key}>
                          <div className="mb-1.5 flex items-center gap-2">
                            <label
                              htmlFor={setting.key}
                              className="text-sm font-medium text-foreground"
                            >
                              {setting.label ?? setting.key}
                            </label>
                            {hasValue && (
                              <Badge
                                variant="outline"
                                className="rounded-full border-green-500/30 bg-green-500/10 px-2 py-0 text-[9px] font-bold text-[var(--green)]"
                              >
                                Configured
                              </Badge>
                            )}
                            {isDirty && (
                              <Badge
                                variant="outline"
                                className="rounded-full border-amber-500/30 bg-amber-500/10 px-2 py-0 text-[9px] font-bold text-[var(--amber)]"
                              >
                                Unsaved
                              </Badge>
                            )}
                          </div>
                          <div className="flex gap-2">
                            <Input
                              id={setting.key}
                              type={isSecret && !isVisible ? "password" : "text"}
                              value={displayValue}
                              onChange={(e) => handleChange(setting.key, e.target.value)}
                              placeholder={isSecret ? "paste-your-token-here" : "Enter value..."}
                              className="rounded-xl font-mono text-sm"
                              autoComplete="off"
                            />
                            {isSecret && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="shrink-0 rounded-xl border border-border"
                                onClick={() => toggleSecret(setting.key)}
                              >
                                {isVisible ? (
                                  <EyeOff className="h-4 w-4" />
                                ) : (
                                  <Eye className="h-4 w-4" />
                                )}
                              </Button>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] text-muted-foreground">
                            Key: <code className="rounded bg-muted px-1 py-0.5 text-[10px]">{setting.key}</code>
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            );
          })}

          {/* Save bar */}
          <div className="sticky bottom-4 flex items-center justify-between rounded-2xl border border-border bg-card/95 px-5 py-3 shadow-xl backdrop-blur-xl">
            <div>
              {saveResult && (
                <div className={`flex items-center gap-2 text-sm ${
                  saveResult.ok ? "text-[var(--green)]" : "text-red-400"
                }`}>
                  {saveResult.ok ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <AlertCircle className="h-4 w-4" />
                  )}
                  {saveResult.message}
                </div>
              )}
              {!saveResult && hasDirty && (
                <p className="text-xs text-muted-foreground">
                  {Object.keys(dirty).length} unsaved change{Object.keys(dirty).length > 1 ? "s" : ""}
                </p>
              )}
            </div>
            <Button
              onClick={handleSave}
              disabled={!hasDirty || saving}
              className="rounded-xl"
            >
              <Save className="h-4 w-4" />
              {saving ? "Saving..." : "Save Changes"}
            </Button>
          </div>
        </div>
      )}
    </div></div>
  );
}
