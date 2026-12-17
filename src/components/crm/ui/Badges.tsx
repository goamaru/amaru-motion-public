// Status colors and pill geometry adapted from Career Hub at 1fdbc1b.
export const STATE_LABELS: Record<string, string> = {
  your_move: "Your move",
  needs_review: "Needs review",
  follow_up: "Follow up",
  coming_up: "Coming up",
  none: "No action needed",
  closed: "Done",
  gone_quiet: "Gone quiet",
};
export function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`crm-badge ${["your_move", "follow_up"].includes(status) ? "crm-badge-hot" : status === "coming_up" ? "crm-badge-blue" : ""}`}
    >
      {STATE_LABELS[status] ?? status}
    </span>
  );
}
/** A company's domains, less the one it's named after, for small text under
 * its name: a company renamed from its website is still known by them. */
export const domainsLabel = (r: { name: string; domains?: string[] }) =>
  (r.domains ?? [])
    .filter((domain) => domain !== r.name.trim().toLowerCase())
    .join(" · ");
export function dateLabel(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value.length === 10 ? value + "T12:00:00Z" : value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year:
          date.getFullYear() !== new Date().getFullYear()
            ? "numeric"
            : undefined,
      })
    : "—";
}
export function money(
  cents: number | string | undefined | null,
  currency = "USD",
) {
  return cents === null || cents === undefined
    ? "—"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
        maximumFractionDigits: 0,
      }).format(Number(cents) / 100);
}
/**
 * Like money(), but keeps the cents when there are any: $112.50 stays $112.50 where money() says
 * $113. A whole-dollar amount reads the same as money() reads it. Billing uses this for every
 * amount it shows, so a total never differs from the invoice by the cents rounded away.
 */
export function moneyExact(
  cents: number | string | undefined | null,
  currency = "USD",
) {
  if (cents === null || cents === undefined) return "—";
  const digits = Number(cents) % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number(cents) / 100);
}
