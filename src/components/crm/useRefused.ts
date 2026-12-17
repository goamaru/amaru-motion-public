"use client";
import { useState } from "react";
import { CrmApiError } from "./api";

/** Where a box keeps what was typed in it: under its own key, except a deal's
 * Value, which is typed as text in `value`. */
const typedAs = (key: string) => (key === "value_cents" ? "value" : key);

/**
 * The boxes a save was refused for, by their keys, each outlined until it is
 * changed. `typed` is what the form's boxes hold. `refuse` takes what the
 * failed save threw: the CRM says where each refusal was in what was sent,
 * a box's key on a record's form, or under `under` ("deal.currency") on the
 * email's card. A refusal that names no box outlines none.
 */
export function useRefused(typed: object, under?: string) {
  const [refusal, setRefusal] = useState<{
    keys: string[];
    typed: Record<string, unknown>;
  } | null>(null);
  const now = typed as Record<string, unknown>;
  const refused = (refusal?.keys ?? []).filter(
    (key) => now[typedAs(key)] === refusal!.typed[typedAs(key)],
  );
  function refuse(error: unknown) {
    const keys =
      error instanceof CrmApiError
        ? error.fields.flatMap((place) => {
            const parts = place.split(".");
            if (under && parts.shift() !== under) return [];
            return parts[0] ? [parts[0]] : [];
          })
        : [];
    setRefusal({ keys, typed: now });
  }
  return { refused, refuse };
}
