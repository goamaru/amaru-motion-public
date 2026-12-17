/** Local MLX configuration is retained for local checkouts only. */
export function isHostedMotion(): boolean {
  return process.env.VERCEL === "1";
}

export function hostedSettings<T extends { key: string; label: string | null }>(groups: Record<string, T[]>): Record<string, T[]> {
  if (!isHostedMotion()) return groups;
  return Object.fromEntries(Object.entries(groups).map(([category, entries]) => [category,
    entries.filter((entry) => !entry.key.startsWith("mlx_")).map((entry) => entry.key === "assistant_backend"
      ? { ...entry, label: "Assistant Backend (openai | claude | openclaw | vertex)" } : entry),
  ]).filter(([, entries]) => (entries as T[]).length));
}

export function isLocalMlxUpdate(key: string, value: unknown): boolean {
  return isHostedMotion() && (key.startsWith("mlx_") ||
    (key === "assistant_backend" && typeof value === "string" && value.trim().toLowerCase() === "mlx"));
}
