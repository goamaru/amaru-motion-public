"use client";

const categories = [
  { id: "primary", label: "Primary", gmailLabel: "CATEGORY_PERSONAL" },
  { id: "social", label: "Social", gmailLabel: "CATEGORY_SOCIAL" },
  { id: "promotions", label: "Promotions", gmailLabel: "CATEGORY_PROMOTIONS" },
  { id: "updates", label: "Updates", gmailLabel: "CATEGORY_UPDATES" },
  { id: "all", label: "All inbox", gmailLabel: "INBOX" },
] as const;

type Category = typeof categories[number]["id"];

export function EmailCategoryTabs({ activeCategory, counts, onSelect }: {
  activeCategory: Category;
  counts: Record<string, number> | null;
  onSelect: (category: Category) => void;
}) {
  return <nav className="email-category-tabs" aria-label="Inbox categories">
    {categories.map(({ id, label, gmailLabel }) => {
      const count = counts?.[gmailLabel];
      const unreadLabel = count === undefined ? "" : count >= 100 ? ", 99+ unread conversations" : `, ${count} unread conversations`;
      return <button key={id} type="button" aria-pressed={activeCategory === id}
        aria-label={`${label}${unreadLabel}`} title={`${label}${unreadLabel}`}
        onClick={() => onSelect(id)}>
        <span>{label}</span>
        <span className="email-category-count" data-unread={Boolean(count)} aria-hidden="true">
          {count === undefined ? "–" : count >= 100 ? "99+" : count}
        </span>
      </button>;
    })}
  </nav>;
}
