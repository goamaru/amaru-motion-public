"use client";
import type { Namesake } from "@/lib/crm/types";
import { ResourceError } from "./CrmProvider";
import { buttonClass } from "./ui/Field";

/**
 * "Is this someone else?", about someone in Motion with the name of a person
 * being added: in Add person, Add to CRM and Add to pipeline. Its answers are
 * "new", someone else, or the person's id, for Same person.
 */
export function SameNameQuestion({
  person,
  busy,
  onAnswer,
  centered,
}: {
  person: Namesake;
  busy: boolean;
  onAnswer: (answer: string) => void;
  /** The answers in the middle, under words set in the middle: on a contact
   *  card, where Add to CRM was. */
  centered?: boolean;
}) {
  const about = [person.company_name, person.email].filter(Boolean);
  return (
    <>
      <ResourceError
        message={`${person.hidden ? `Motion already has a ${person.name}, hidden from People` : `You already have a ${person.name}`}${about.length ? ` (${about.join(", ")})` : ""}. Is this someone else?`}
      />
      <div
        className={`flex flex-wrap gap-2${centered ? " justify-center" : ""}`}
      >
        <button
          type="button"
          className={buttonClass()}
          disabled={busy}
          onClick={() => onAnswer("new")}
        >
          Add as someone new
        </button>
        <button
          type="button"
          className={buttonClass()}
          disabled={busy}
          onClick={() => onAnswer(person.id)}
        >
          Same person
        </button>
      </div>
    </>
  );
}
