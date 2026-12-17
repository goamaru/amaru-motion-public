import type { WaveErrorKind } from "@/lib/wave/client";
import { timeInNewYork } from "../dates";

/**
 * The plain words for a Wave failure (spec 6.4). The CRM route and the screens say the same
 * sentences, so this imports nothing a browser can't load: the Wave client reads the database.
 * When Wave didn't answer it gives the time of the failure in New York, `at` (now when not
 * given). "Showing invoices as of ..." is for the deal page, which has a list to show.
 */
export function waveErrorMessage(
  kind: WaveErrorKind,
  at?: Date | string,
): string {
  switch (kind) {
    case "no_token":
      return "Connect Wave in Settings to bring in invoices.";
    case "rejected":
      return "Wave turned down the saved key. Paste a new one in Settings.";
    case "unavailable":
      return `Wave didn't answer at ${timeInNewYork(at)}.`;
    case "not_found":
      return "One Wave customer no longer exists. Review the connected customers.";
    case "choose_business":
      return "Choose your Wave business in CRM Settings.";
  }
}

/**
 * What CRM Settings says when Wave can't be read at all. Here "not found" is the
 * account that has no business to read, not a customer that is gone; every
 * other failure reads as it does anywhere else.
 */
export function waveAccountMessage(
  kind: WaveErrorKind,
  at?: Date | string,
): string {
  return kind === "not_found"
    ? "Wave shows no business for this key. Check the key in Settings."
    : waveErrorMessage(kind, at);
}

/**
 * What a deal page says when Wave couldn't be read for a connected customer. The page still has
 * a list to show, so a failure to answer also says how old it is: `goodAt` is the last time the
 * customer was read, and is left out when it never was. `failedAt` is when the failure happened
 * (now when not given).
 */
export function waveLinkMessage(
  kind: "rejected" | "unavailable" | "not_found",
  failedAt?: Date | string | null,
  goodAt?: Date | string | null,
): string {
  const message = waveErrorMessage(kind, failedAt ?? undefined);
  return kind === "unavailable" && goodAt
    ? `${message} Showing invoices as of ${timeInNewYork(goodAt)}.`
    : message;
}
