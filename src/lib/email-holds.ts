import { parseFirstAddress } from "./email-addresses";
import { toNewContact } from "./hubspot-counterparty";

export interface HoldEmailRecipient {
  name: string;
  email: string;
}

function nameFromEmail(email: string): string {
  const localPart = email.split("@")[0]?.trim() ?? "";
  if (!localPart) return "";

  return localPart
    .replace(/[._+-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

/** Use the first To recipient to prefill the guided Holds workflow. */
export function holdRecipientFromHeader(value: string): HoldEmailRecipient {
  const recipient = parseFirstAddress(value);
  if (!recipient) return { name: "", email: "" };

  const email = recipient.email.trim();
  // Read the name as the person's HubSpot contact would be: "Varga, Aaron" and
  // "Aaron Varga, PhD" are both Aaron Varga, as the Holds greeting expects.
  const { firstName, lastName } = toNewContact({ email, name: recipient.displayName });
  return {
    name: [firstName, lastName].filter(Boolean).join(" ") || nameFromEmail(email),
    email,
  };
}

/**
 * The Holds API ends drafts with `Best,\n<sender name>`. In Email, replace
 * that short sender line with the user's full configured signature so the
 * composer does not render two sign-offs.
 */
export function holdDraftWithSignature(draft: string, signature: string): string {
  const cleanDraft = draft.trim();
  const cleanSignature = signature.trim();
  if (!cleanDraft || !cleanSignature) return cleanDraft;

  const lines = cleanDraft.split("\n");
  const signoffIndex = lines.length - 2;
  if (signoffIndex >= 0 && lines[signoffIndex]?.trim().toLowerCase() === "best,") {
    lines.pop();
    return `${lines.join("\n").trimEnd()}\n${cleanSignature}`;
  }

  return `${cleanDraft}\n\n-- \n${cleanSignature}`;
}
