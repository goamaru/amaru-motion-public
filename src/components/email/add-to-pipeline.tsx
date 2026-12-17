"use client";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { ArrowRightLeft, RefreshCw, SquareKanban } from "lucide-react";
import { crmApi } from "@/components/crm/api";
import { CompanyBox, type CompanyChoice } from "@/components/crm/CompanyBox";
import {
  ResourceError,
  useCrm,
  useCrmResource,
  useOptionalCrm,
} from "@/components/crm/CrmProvider";
import {
  DealFields,
  dealField,
  dealInput,
  dealProblems,
  dealStages,
  dealValues,
  type DealValues,
} from "@/components/crm/DealFields";
import { RecordPicker } from "@/components/crm/RecordPicker";
import { SameNameQuestion } from "@/components/crm/SameNameQuestion";
import { useRefused } from "@/components/crm/useRefused";
import { buttonClass } from "@/components/crm/ui/Field";
import { CancelButton, Modal } from "@/components/crm/ui/Overlay";
import { GROUP_SIZE, isMachineAddress } from "@/lib/crm/email-people";
import { defaultDealName, nameFromEmail } from "@/lib/crm/fields";
import type {
  EmailPipelinePreview,
  EmailPipelineResult,
  EmailPipelineSameName,
  Namesake,
  PipelineDeal,
} from "@/lib/crm/types";
import { parseAddressHeader, parseFirstAddress } from "@/lib/email-addresses";

export interface PipelinePerson {
  email: string;
  /** The name the email gives them; empty when it gives only the address. */
  name: string;
}
type Place = "row" | "toolbar";

/**
 * Everyone on a thread, once each, newest message first: its sender, then
 * whom it went to. You and the team are left out. At most 20, as the CRM
 * takes. Messages come oldest first, as Gmail lists a thread.
 */
export function pipelineParticipants(
  messages: Array<{ from: string; to: string; cc?: string }>,
  myEmail: string,
): PipelinePerson[] {
  const me = myEmail.trim().toLowerCase();
  const people = new Map<string, PipelinePerson>();
  for (const message of [...messages].reverse())
    for (const header of [message.from, message.to, message.cc ?? ""])
      for (const address of parseAddressHeader(header)) {
        const email = address.email.toLowerCase();
        if (email === me || email.endsWith("@goamaru.com") || people.has(email))
          continue;
        people.set(email, { email, name: address.displayName ?? "" });
      }
  return [...people.values()].slice(0, 20);
}

/** An email with more than GROUP_SIZE people on it: only the last person
 * who wrote starts ticked (D39). */
export interface PipelineGroup {
  /** Who wrote last, by address, but you, the team and machine addresses;
   * null when none of them did. */
  lastWriter: string | null;
}

/**
 * Whether a thread is a group email, as the sync counts one: more than
 * GROUP_SIZE people on it, all of them and not only the 20 the card lists,
 * without you, the team and machine addresses. Null when it isn't. Messages
 * come oldest first, as Gmail lists a thread. The form goes by Motion's own
 * count instead where Motion has the thread (see PipelineForm).
 */
export function pipelineGroup(
  messages: Array<{ from: string; to: string; cc?: string }>,
  myEmail: string,
): PipelineGroup | null {
  const me = myEmail.trim().toLowerCase();
  // An address: a name written Last, First without quotes splits off a
  // piece that addresses no one.
  const counts = (email: string) =>
    email.includes("@") &&
    email !== me &&
    !email.endsWith("@goamaru.com") &&
    !isMachineAddress(email);
  const people = new Set<string>();
  let lastWriter: string | null = null;
  for (const message of messages) {
    for (const header of [message.from, message.to, message.cc ?? ""])
      for (const address of parseAddressHeader(header)) {
        const email = address.email.toLowerCase();
        if (counts(email)) people.add(email);
      }
    // The sender whole: "Reyes, Dana <dana@city.gov>" is Dana.
    const from = parseFirstAddress(message.from)?.email.toLowerCase();
    if (from && counts(from)) lastWriter = from;
  }
  return people.size > GROUP_SIZE ? { lastWriter } : null;
}

/** Whether new email joins a deal on its own. A preview from before the form
 * said so counts as yes. */
const collects = (deal: PipelineDeal) => deal.collects !== false;
/** Who was deleted from Motion with this person's address, as the email's
 * check found: Save can't add them until they're brought back. */
const deletedOf = (preview: EmailPipelinePreview, p: PipelinePerson) =>
  preview.people.find(
    (k) => k.email.toLowerCase() === p.email.toLowerCase(),
  )?.deleted;
/** The deals this person is kept off, by Remove or left unticked here
 * before, as the email's check found: the form ticks them for those only by
 * hand. */
const keptOffOf = (preview: EmailPipelinePreview, p: PipelinePerson) =>
  preview.people.find(
    (k) => k.email.toLowerCase() === p.email.toLowerCase(),
  )?.kept_off ?? [];
/** Why the sync leaves an email out, as the notice puts it, by the reason
 * filterMessage gives. */
const NOT_KEPT: Record<string, string> = {
  amaru_toolkit: "Motion leaves Career Toolkit mail out",
  never_track: "someone on it is on your Never track list",
  internal: "it's only between you and the team",
  label_excluded: "it's in Spam or Trash",
  bulk: "it looks like a mailing you haven't answered",
  google_voice: "Motion leaves texts out",
  non_message_notification: "it's a LinkedIn notification",
};
/** Why someone ticked was left out, as the notice puts it. */
const LEFT_OUT: Record<string, string> = {
  never_track: "on your Never track list",
  internal: "an Amaru address",
  yours: "your own address",
  dismissed: "set to Ignore in Needs a look",
  invalid: "not an email address",
  other: "not tracked",
};

/**
 * The notice after a save: where this email went, then what came along or
 * was left out, and whether later email follows on its own. A receipt saved
 * before the server said more has only the first part.
 */
function savedNotice(
  result: EmailPipelineResult,
  participants: PipelinePerson[],
) {
  const why = result.not_kept ? NOT_KEPT[result.not_kept] : undefined;
  const said = [
    // Moved only when it landed: a thread the sync then archived went nowhere.
    // It names both deals, so what follows is about the one it went to.
    result.moved_from && result.attached
      ? result.deal
        ? `Moved from ${result.moved_from.name} to ${result.deal.name}.`
        : `Moved from ${result.moved_from.name}.`
      : result.attached
        ? "Added to the pipeline."
        : result.next_sync
          ? "Added to the pipeline, but Gmail couldn't be read just now, so this email isn't on the deal yet. Try again in a minute."
          : why
            ? `Added to the pipeline, but this email isn't on the deal: ${why}.`
            : "Added to the pipeline. Motion doesn't keep this kind of email, so it isn't on the deal.",
  ];
  if (result.earlier > 0) {
    const earlier =
      result.earlier === 1
        ? "1 earlier conversation"
        : `${result.earlier} earlier conversations`;
    // "Too" only when this email is on the deal as well.
    said.push(
      result.attached
        ? `${earlier} joined it too.`
        : `${earlier} joined the deal.`,
    );
  }
  const left = result.left_out ?? [];
  if (left.length)
    said.push(
      `Left out: ${left
        .map(({ email, reason }) => {
          const asked = participants.find(
            (p) => p.email.toLowerCase() === email.trim().toLowerCase(),
          );
          return `${asked?.name || email} (${LEFT_OUT[reason] ?? LEFT_OUT.other})`;
        })
        .join("; ")}.`,
    );
  if (result.deal?.collects === false)
    said.push(
      `Later emails won't join it on their own while it's at ${result.deal.stage_label}.`,
    );
  return said.join(" ");
}

/** `all` but `key`: `all` itself when it hasn't `key`, so nothing that
 * watches it runs again. */
function without<T>(all: Record<string, T>, key: string): Record<string, T> {
  return key in all
    ? Object.fromEntries(Object.entries(all).filter(([k]) => k !== key))
    : all;
}

/** Someone deleted from Motion being brought back, by address. */
interface Bringing {
  email: string;
  done: Promise<unknown>;
}
/** What saving answers: what was saved, or a question about people new to
 * Motion with the names of people in it, when nothing was. */
type Saved = EmailPipelineResult | EmailPipelineSameName;
/** What's typed on an Add to pipeline card. */
interface Typed {
  actionKey: string;
  company: CompanyChoice | null;
  /** Typing in Company that isn't a pick yet. */
  companyText: string;
  /** Ticks changed by hand, by address (see `isTicked`). */
  ticks: Record<string, boolean>;
  names: Record<string, string>;
  /** Whom Motion has by the name of someone new, by address, as the last
   * save asked, and the answers: "new", or that person's id. */
  asked: Record<string, Namesake>;
  answers: Record<string, string>;
  dealChoice: string | null;
  found: string;
  newDeal: DealValues;
}
/**
 * The card open on each thread, while it's open. Its button is drawn anew
 * where it moves to: from beside the sender to the toolbar, once a
 * conversation of several emails loads or a reply comes in. The new one opens
 * the card again as it was, on the deals it offered, with what's typed in it,
 * the box being typed in, and a save or a Bring back on its way. A card that
 * closes, or goes with its email, is forgotten.
 */
const openCards = new Map<
  string,
  {
    open: "add" | "move";
    preview: EmailPipelinePreview;
    typed: Typed;
    /** What it opened with, so closing it still asks once anything's
     *  changed. */
    opened: string;
    /** The save on its way, which the card drawn anew waits for. */
    saving?: Promise<Saved>;
    /** Someone being brought back, whom the card drawn anew ticks. */
    bringing?: Bringing;
    /** The box with focus, by boxName. */
    focused?: string;
  }
>();
/** A box on the card by what it's called, the same each time it's drawn. */
const boxName = (box: Element) =>
  `${box.tagName} ${(box as HTMLInputElement).labels?.[0]?.textContent ?? box.getAttribute("aria-label")}`;

/** Add to pipeline for an open email. Outside the CRM it draws nothing. */
export function AddToPipeline(props: {
  threadId: string;
  /** The sender first. */
  participants: PipelinePerson[];
  /** Set on a group email (see pipelineGroup). */
  group?: PipelineGroup | null;
  place: Place;
}) {
  const crm = useOptionalCrm();
  if (!crm || !props.threadId || !props.participants.length) return null;
  return <PipelineButton {...props} />;
}

function PipelineButton({
  threadId,
  participants,
  group,
  place,
}: {
  threadId: string;
  participants: PipelinePerson[];
  group?: PipelineGroup | null;
  place: Place;
}) {
  const crm = useCrm();
  // Drawn anew while its card is open, it opens it again (see openCards).
  const [kept] = useState(() => openCards.get(threadId));
  // Add: the form for an email on no deal. Move: for one on a deal already.
  const [open, setOpen] = useState<"add" | "move" | null>(kept?.open ?? null);
  const path = `pipeline/email?thread=${encodeURIComponent(threadId)}&emails=${participants.map((p) => encodeURIComponent(p.email)).join(",")}`;
  const { data, error, loading } = useCrmResource<EmailPipelinePreview>(path);
  // The whole thread can bring more people than the email it opened with, so
  // it is checked again with them. Until that answer comes, the last one for
  // this thread stays, and a form open on it keeps everything typed in it.
  const [last, setLast] = useState<
    { threadId: string; preview: EmailPipelinePreview } | undefined
  >(kept && { threadId, preview: kept.preview });
  if (data && data !== last?.preview) setLast({ threadId, preview: data });
  const preview =
    data ?? (last?.threadId === threadId ? last.preview : undefined);
  const deal = preview?.deal;
  // Motion couldn't check: the button says so and checks again, rather than
  // read as Add to pipeline for an email that may be on a deal already. Its
  // class and icon say it where the button shows only its icon.
  const failed = !preview && !!error;
  // Checking again, it can't be pressed twice. It is aria-disabled, not
  // disabled: a disabled button can't keep keyboard focus, and the one just
  // pressed should still have it.
  const checkingAgain = failed && loading;
  const label = deal
    ? `In pipeline · ${deal.stage_label}`
    : failed
      ? "Couldn't check · Try again"
      : "Add to pipeline";
  const look = place === "toolbar" ? "rt-ico rt-labeled" : "act-btn";
  const size = place === "toolbar" ? 16 : 13;
  const Icon = failed ? RefreshCw : SquareKanban;
  // A check asked for again that fails too says why, which the button alone
  // can't where it shows only its icon.
  const retried = useRef(false);
  useEffect(() => {
    if (!retried.current || loading) return;
    retried.current = false;
    if (error) crm.notify(`Motion couldn't check this email's deal. ${error}`);
  }, [crm, error, loading]);
  // A card drawn anew here can't give focus back to the button it opened
  // from, which has gone, so this one takes it as the card closes.
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (kept && !open && document.activeElement === document.body)
      button.current?.focus();
  }, [kept, open]);
  return (
    <>
      <button
        ref={button}
        type="button"
        className={`${look} email-pipeline${deal ? " is-on" : failed ? " is-failed" : ""}`}
        title={
          deal
            ? `Open ${deal.name}`
            : failed
              ? "Motion couldn't check this email's deal. Try again."
              : label
        }
        aria-label={label}
        disabled={!preview && !error}
        aria-disabled={checkingAgain || undefined}
        onClick={() => {
          if (deal) crm.open({ kind: "deals", id: deal.id });
          else if (failed) {
            if (checkingAgain) return;
            retried.current = true;
            crm.invalidate();
          } else setOpen("add");
        }}
      >
        <Icon size={size} aria-hidden />
        <span>{label}</span>
      </button>
      {deal && (
        <button
          type="button"
          className={`${look} email-pipeline email-pipeline-move`}
          title="Move this email to another deal"
          aria-label="Move to another deal"
          onClick={() => setOpen("move")}
        >
          <ArrowRightLeft size={size} aria-hidden />
          <span>Move</span>
        </button>
      )}
      {open && preview && (
        <PipelineForm
          path={path}
          threadId={threadId}
          participants={participants}
          group={group}
          preview={preview}
          current={open === "move" ? (deal ?? undefined) : undefined}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

function PipelineForm({
  path,
  threadId,
  participants,
  group: counted,
  preview,
  current,
  onClose,
}: {
  path: string;
  threadId: string;
  participants: PipelinePerson[];
  /** Set on a group email, as the card counts one (see pipelineGroup). */
  group?: PipelineGroup | null;
  preview: EmailPipelinePreview;
  /** The deal the email is on, when it is moving to another one. */
  current?: PipelineDeal;
  onClose: () => void;
}) {
  const crm = useCrm();
  const id = useId();
  // Drawn anew because its button moved, the card opens as it was left (see
  // openCards).
  const [kept] = useState(() => openCards.get(threadId));
  // One key per opening: a double click or a retry saves once.
  const [actionKey] = useState(
    () => kept?.typed.actionKey ?? crypto.randomUUID(),
  );
  // null: the deal is with the people ticked, not a company.
  const [company, setCompany] = useState<CompanyChoice | null>(
    kept ? kept.typed.company : preview.company,
  );
  // Typing in Company that isn't a pick yet: Save waits rather than drop it.
  const [companyText, setCompanyText] = useState(
    kept?.typed.companyText ?? "",
  );
  const companyTyped = companyText.trim() !== "";
  // Ticks changed by hand, by address (see `isTicked`).
  const [ticks, setTicks] = useState<Record<string, boolean>>(
    () => kept?.typed.ticks ?? {},
  );
  // Names fixed for people new to Motion, by address.
  const [names, setNames] = useState<Record<string, string>>(
    kept?.typed.names ?? {},
  );
  // Someone new with the name of someone in Motion: the save asks "Is this
  // someone else?" beside them, and their answer goes with them.
  const [asked, setAsked] = useState<Record<string, Namesake>>(
    kept?.typed.asked ?? {},
  );
  const [answers, setAnswers] = useState<Record<string, string>>(
    kept?.typed.answers ?? {},
  );
  // null: the deal chosen for you (see `preset`), else a new one. "other":
  // one found under Another deal.
  const [dealChoice, setDealChoice] = useState<string | null>(
    kept?.typed.dealChoice ?? null,
  );
  // The deal found under Another deal; empty until one is picked.
  const [found, setFound] = useState(kept?.typed.found ?? "");
  // A new deal's boxes, as Add deal has them. Its name, until one is typed,
  // is the company's, or with none, the first person ticked.
  const [newDeal, setNewDeal] = useState(
    () => kept?.typed.newDeal ?? dealValues(),
  );
  // A save on its way, so Save can't be pressed twice.
  const [saving, setSaving] = useState(kept?.saving);
  const busy = !!saving;
  const [error, setError] = useState("");
  // Someone deleted from Motion being brought back. Save waits for it.
  const [bringing, setBringing] = useState(kept?.bringing);
  // Brought back, by address: their checkbox takes the focus once their line
  // shows them in Motion, as Bring back, which had it, goes with the old one.
  const brought = useRef<string | null>(null);
  // The new deal's boxes Save was refused for, sent under `deal`.
  const { refused, refuse } = useRefused(newDeal, "deal");
  // The box with focus, which a card drawn anew goes on in.
  const [focused, setFocused] = useState(kept?.focused);
  const boxes = useRef<HTMLDivElement>(null);
  // Changed since the card first opened, as useUnsaved has it, though its
  // button may have moved since.
  const now = JSON.stringify([
    company,
    ticks,
    names,
    answers,
    dealChoice,
    found,
    newDeal,
  ]);
  const [opened] = useState(() => kept?.opened ?? now);
  const unsaved = now !== opened;
  // Kept while it's open, for a button drawn anew in this one's place.
  const open = current ? "move" : "add";
  useEffect(() => {
    openCards.set(threadId, {
      open,
      preview,
      typed: {
        actionKey,
        company,
        companyText,
        ticks,
        names,
        asked,
        answers,
        dealChoice,
        found,
        newDeal,
      },
      opened,
      saving,
      bringing,
      focused,
    });
    return () => void openCards.delete(threadId);
  }, [
    threadId,
    open,
    preview,
    actionKey,
    company,
    companyText,
    ticks,
    names,
    asked,
    answers,
    dealChoice,
    found,
    newDeal,
    opened,
    saving,
    bringing,
    focused,
  ]);
  // Saved, the card closes; refused, it says why, and Save can be pressed
  // again. Asked about someone new, it asks beside them. The card is this
  // one, or the one drawn anew where its button moved while the save was on
  // its way.
  useEffect(() => {
    if (!saving) return;
    let here = true;
    saving.then(
      (result) => {
        if (!here) return;
        if (!("status" in result)) return onClose();
        setAsked(
          Object.fromEntries(result.people.map((q) => [q.email, q.person])),
        );
        setSaving(undefined);
      },
      (e: Error) => {
        if (!here) return;
        setError(e.message);
        refuse(e);
        setSaving(undefined);
      },
    );
    return () => void (here = false);
  }, [saving, onClose, refuse]);
  // Brought back, they're ticked, as that's what bringing them back here is
  // for; not, the card says why and leaves their tick as it was. The card is
  // this one, or the one drawn anew where its button moved meanwhile.
  useEffect(() => {
    if (!bringing) return;
    let here = true;
    bringing.done.then(
      () => {
        if (!here) return;
        setTicks((all) => ({ ...all, [bringing.email]: true }));
        brought.current = bringing.email;
        setBringing(undefined);
      },
      (e: Error) => {
        if (!here) return;
        setError(e.message);
        setBringing(undefined);
      },
    );
    return () => void (here = false);
  }, [bringing]);
  useEffect(() => {
    const email = brought.current;
    if (
      !email ||
      !preview.people.some(
        (k) => k.person_id && k.email.toLowerCase() === email.toLowerCase(),
      )
    )
      return;
    brought.current = null;
    // Only focus that went with Bring back: a box typed in since keeps it.
    if (document.activeElement === document.body)
      [
        ...(boxes.current?.querySelectorAll<HTMLInputElement>(
          "input[type=checkbox]",
        ) ?? []),
      ]
        .find((box) => box.value === email)
        ?.focus();
  }, [preview]);
  // Drawn anew, it goes on in the box that had focus, after its title takes
  // focus as any card's does on opening.
  useEffect(() => {
    if (!kept?.focused) return;
    [
      ...(boxes.current?.querySelectorAll<HTMLElement>(
        "input, select, textarea",
      ) ?? []),
    ]
      .find((box) => boxName(box) === kept.focused)
      ?.focus();
  }, [kept]);

  const companyId = company && "id" in company ? company.id : null;
  // Another company picked: its own deals.
  const otherCompany = !!companyId && companyId !== preview.company?.id;
  const picked = useCrmResource<EmailPipelinePreview>(
    otherCompany ? `${path}&company=${companyId}` : null,
  );
  // Save waits for them, as they can change which deal is chosen.
  const loadingDeals = otherCompany && !picked.data && !picked.error;
  // The deals these people are on, whatever their company (none from an
  // older server), and the company's own. No company, or one typed as new,
  // has none.
  const theirs = preview.person_deals ?? [];
  const companyDeals = !companyId
    ? []
    : otherCompany
      ? (picked.data?.open_deals ?? [])
      : preview.open_deals;
  // The sender's first, then the company's, then those only someone copied
  // in is on, each deal once. Moving, the deal the email is on isn't offered.
  const ofSender = theirs.filter((d) => d.sender_on !== false);
  const ofCompany = companyDeals.filter(
    (d) => !ofSender.some((s) => s.id === d.id),
  );
  const ofOthers = theirs.filter(
    (d) => d.sender_on === false && !ofCompany.some((c) => c.id === d.id),
  );
  const groups = [ofSender, ofCompany, ofOthers].map((group) =>
    group.filter((d) => d.id !== current?.id),
  );
  // Those that take new email on their own come first.
  const offered = [
    ...groups.flatMap((group) => group.filter(collects)),
    ...groups.flatMap((group) => group.filter((d) => !collects(d))),
  ];
  // Chosen for you: the first the sender is on, or else the company has,
  // that new email joins on its own. Any other deal is there to pick by
  // hand; with none of these, a new one.
  const preset = [...groups[0], ...groups[1]].find(collects)?.id ?? "new";
  const choice =
    dealChoice === "new" || dealChoice === "other"
      ? dealChoice
      : (offered.find((d) => d.id === dealChoice)?.id ?? preset);
  // The deal chosen, once there is one. Nobody is kept off a new one.
  const chosenDeal =
    choice === "new" ? "" : choice === "other" ? found : choice;
  const keptOff = (p: PipelinePerson) =>
    !!chosenDeal && keptOffOf(preview, p).includes(chosenDeal);
  // Motion's own count wins where it has the thread: the people it keeps
  // join the deal with the email unless they're a group, so one it keeps
  // GROUP_SIZE or fewer people for isn't a group here either (D39).
  const group =
    preview.people_count != null && preview.people_count <= GROUP_SIZE
      ? null
      : counted;
  // Everyone else on the email starts ticked, the people the whole thread
  // brings too, but someone deleted from Motion, until they're brought back,
  // and anyone kept off the deal chosen. On a group email, only the last
  // person who wrote does (D39).
  const startsTicked = (p: PipelinePerson) =>
    !(deletedOf(preview, p) || keptOff(p)) &&
    (!group || p.email.toLowerCase() === group.lastWriter);
  const isTicked = (p: PipelinePerson) => ticks[p.email] ?? startsTicked(p);
  const verb = current ? "Move" : "Add";
  // Someone Motion knows goes by the name it has for them, which the form
  // doesn't change; null for someone new, who goes by the name in their box:
  // the email's, else their address's, until it's fixed.
  const knownAs = (p: PipelinePerson) => {
    const known = preview.people.find(
      (k) => k.person_id && k.email.toLowerCase() === p.email.toLowerCase(),
    );
    return known ? (known.name ?? p.email) : null;
  };
  const newName = (p: PipelinePerson) =>
    names[p.email] ?? nameFromEmail(p.name, p.email);
  // Someone deleted, ticked: Save waits until they're brought back or
  // unticked, as the server can't add them and would only ask who they are.
  const deletedTicked = participants.some(
    (p) => isTicked(p) && !!deletedOf(preview, p),
  );
  const first = participants.find(isTicked);
  // Who a group email starts ticked, for the line that says so (D39).
  const starter = group ? participants.find(startsTicked) : undefined;
  // The first question the save asked scrolls into view, as Add person's
  // does: it shows beside that person, above Save.
  const firstAsked = participants.find(
    (p) => asked[p.email] && isTicked(p),
  )?.email;
  const question = useRef<HTMLDivElement>(null);
  useEffect(() => {
    question.current?.scrollIntoView?.({ block: "nearest" });
  }, [asked]);
  const dealName =
    newDeal.name ??
    defaultDealName(
      company,
      first ? [{ name: knownAs(first) ?? newName(first) }] : [],
    );
  const { chosen: stage } = dealStages(newDeal, preview.stages, "start");
  // Save waits, and so do the answers to "Is this someone else?", which save
  // the card as Save does.
  const held =
    busy ||
    companyTyped ||
    loadingDeals ||
    !participants.some(isTicked) ||
    deletedTicked ||
    !!bringing ||
    (choice === "new" &&
      (!dealName.trim() || dealProblems(newDeal).length > 0)) ||
    (choice === "other" && (!found || found === current?.id));

  /** Save, with `given`, the answers about people new to Motion with the
   * names of people in it. */
  async function save(given = answers) {
    setError("");
    // Kept off the deal, as the email names them: anyone unticked by hand,
    // deleted, or kept off the deal chosen already. Those a group email
    // leaves unticked are only not added, not kept off it (D39).
    const unticked = participants.filter(
      (p) =>
        !isTicked(p) &&
        (ticks[p.email] === false || !!deletedOf(preview, p) || keptOff(p)),
    );
    const request = crmApi<Saved>("pipeline/email", {
      action_key: actionKey,
      thread_id: threadId,
      // Anyone new with the name of someone in Motion is asked about here,
      // not in Needs a look.
      same_name: "ask",
      // Someone new is saved as named in their box, with any answer about
      // them. Someone Motion has is found by address; the email's name goes
      // along, as it always has.
      people: participants.filter(isTicked).map((p) =>
        knownAs(p) === null
          ? {
              email: p.email,
              name: newName(p).trim(),
              ...(given[p.email] ? { same_name: given[p.email] } : {}),
            }
          : p,
      ),
      ...(unticked.length ? { unticked } : {}),
      company: !company
        ? null
        : "id" in company
          ? { id: company.id }
          : { name: company.name },
      deal:
        choice === "new"
          ? dealInput(newDeal, { name: dealName, stage })
          : { id: choice === "other" ? found : choice },
    });
    // Whichever card is on screen when it answers closes, or says why not
    // (the effect above).
    setSaving(request);
    try {
      const result = await request;
      // Nothing saved: the card on screen asks (the effect above).
      if ("status" in result) return;
      // Said once, wherever the card is by now, even gone with its email.
      crm.invalidate();
      crm.notify(savedNotice(result, participants), {
        label: "Open deal",
        run: async () => crm.open({ kind: "deals", id: result.deal_id }),
      });
    } catch {
      // The card on screen says why.
    }
  }
  /** An answer to "Is this someone else?" about someone new: saved with
   * them, as Add person saves its answer. */
  function answer(email: string, given: string) {
    const all = { ...answers, [email]: given };
    setAnswers(all);
    void save(all);
  }
  /** Bring back, beside someone deleted from Motion: their record is
   * restored, as their contact card does it, and they're ticked (the effect
   * above). The email is checked again, and the card keeps everything typed
   * in it while that loads. */
  async function bringBack(p: PipelinePerson, id: string) {
    // Pressed again while it's on its way, or while saving, it does nothing.
    if (busy || bringing) return;
    setError("");
    const done = crmApi("records/people/restore", { ids: [id] });
    setBringing({ email: p.email, done });
    try {
      await done;
      // Checked again once, wherever the card is by now.
      crm.invalidate();
    } catch {
      // The card on screen says why.
    }
  }

  return (
    <Modal
      title={current ? "Move to another deal" : "Add to pipeline"}
      onClose={onClose}
      unsaved={unsaved}
      footer={
        <>
          <CancelButton disabled={busy} />
          <button
            className={buttonClass("primary")}
            disabled={held}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      {current && (
        <p className="crm-muted">{`Now on ${current.name} · ${current.stage_label}`}</p>
      )}
      <div
        ref={boxes}
        className="crm-form-grid"
        onFocus={(e) => setFocused(boxName(e.target))}
      >
        <CompanyBox
          label={dealField("company_id").label}
          value={company}
          onChange={setCompany}
          onTyped={(_, text) => setCompanyText(text)}
          defaultText={kept?.typed.companyText}
          hint={dealField("company_id").hint}
        />
        <fieldset
          className="col-span-full min-w-0"
          aria-describedby={group ? `${id}-group ${id}-ticks` : `${id}-ticks`}
        >
          <legend className="text-xs font-medium text-text-muted">
            {dealField("person_ids").label}
          </legend>
          <div className="mt-1.5 grid gap-2">
            {participants.map((p) => {
              const motionName = knownAs(p);
              const gone = motionName === null ? deletedOf(preview, p) : null;
              // Why they start unticked, while they are.
              const off =
                keptOff(p) && !isTicked(p) ? " · kept off this deal" : "";
              // The box keeps its size when its line runs to two, as a
              // deleted person's often does on a phone.
              const tick = (label?: string) => (
                <input
                  type="checkbox"
                  className="shrink-0"
                  aria-label={label}
                  value={p.email}
                  checked={isTicked(p)}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setTicks((all) => ({ ...all, [p.email]: on }));
                  }}
                />
              );
              return motionName !== null ? (
                <label key={p.email} className="crm-check">
                  {tick()}
                  <span className="text-sm text-text">
                    {motionName}
                    <small> · {p.email}</small>
                    <small> · in Motion{off}</small>
                  </span>
                </label>
              ) : gone ? (
                // Deleted from Motion: under the name it had for them, with
                // Bring back, as their contact card offers.
                <div key={p.email} className="crm-check">
                  {tick(`${gone.name} · ${p.email} · was deleted`)}
                  <span className="text-sm text-text">
                    {`${gone.name} was deleted · `}
                    {/* While it or a save is on its way it can't be pressed.
                        It is aria-disabled, not disabled, so the one just
                        pressed keeps the keyboard's focus. */}
                    <button
                      type="button"
                      className={`${buttonClass("link")} aria-disabled:opacity-60`}
                      aria-label={`Bring back ${gone.name}`}
                      aria-disabled={busy || !!bringing || undefined}
                      onClick={() => void bringBack(p, gone.id)}
                    >
                      Bring back
                    </button>
                    <small> · {p.email}</small>
                  </span>
                </div>
              ) : (
                <Fragment key={p.email}>
                  <div className="crm-check">
                    {tick(`${newName(p).trim() || p.email} · ${p.email}${off}`)}
                    <span className="crm-new-person">
                      <input
                        className="crm-person-name"
                        aria-label={`Name for ${p.email}`}
                        value={newName(p)}
                        onChange={(e) => {
                          setNames((all) => ({
                            ...all,
                            [p.email]: e.target.value,
                          }));
                          // Another name may be someone else: Save asks
                          // again.
                          setAsked((all) => without(all, p.email));
                          setAnswers((all) => without(all, p.email));
                        }}
                      />
                      <small>
                        {p.email}
                        {off}
                      </small>
                    </span>
                  </div>
                  {/* Asked only while they're ticked, to be added. Each
                      question's answers read the same, so each pair is
                      named after whom it's about. */}
                  {asked[p.email] && isTicked(p) && (
                    <div
                      ref={p.email === firstAsked ? question : undefined}
                      role="group"
                      aria-label={`${newName(p).trim() || p.email} · ${p.email}`}
                    >
                      <SameNameQuestion
                        person={asked[p.email]}
                        busy={held}
                        onAnswer={(given) => answer(p.email, given)}
                      />
                    </div>
                  )}
                </Fragment>
              );
            })}
          </div>
          {group && (
            <p
              id={`${id}-group`}
              className="mt-1 text-xs leading-5 text-text-muted"
            >
              {`This email went to more than ${GROUP_SIZE} people, so ${starter ? `only ${knownAs(starter) ?? (newName(starter).trim() || starter.email)}` : "nobody"} starts ticked.`}
            </p>
          )}
          <p
            id={`${id}-ticks`}
            className="mt-1 text-xs leading-5 text-text-muted"
          >
            Everyone ticked joins the deal. Anyone unticked won&apos;t join it
            on their own.
          </p>
        </fieldset>
        <fieldset className="col-span-full min-w-0">
          <legend className="text-xs font-medium text-text-muted">Deal</legend>
          <div className="crm-deal-choices mt-1.5 grid gap-2">
            {offered.map((d) => {
              // Its company when the box names another, and a deal that
              // takes no new email on its own says so.
              const notes = [
                d.company_name && d.company_name !== company?.name
                  ? d.company_name
                  : null,
                collects(d) ? null : "later emails won't join it on their own",
              ].filter(Boolean);
              return (
                <label key={d.id} className="crm-check">
                  <input
                    type="radio"
                    name={`${id}-deal`}
                    checked={choice === d.id}
                    onChange={() => setDealChoice(d.id)}
                  />
                  <span className="text-sm text-text">
                    {`${verb} this email to ${d.name} · ${d.stage_label}`}
                    {notes.length > 0 && (
                      // The space stays outside: names read from inside
                      // <small> lose their leading space.
                      <>
                        {" "}
                        <small>{`· ${notes.join(" · ")}`}</small>
                      </>
                    )}
                  </span>
                </label>
              );
            })}
            {loadingDeals && (
              <p className="crm-muted text-sm">
                {`Loading ${company?.name ?? "the company"}'s deals…`}
              </p>
            )}
            <ResourceError message={picked.error} />
            <label className="crm-check">
              <input
                type="radio"
                name={`${id}-deal`}
                checked={choice === "other"}
                onChange={() => setDealChoice("other")}
              />
              <span className="text-sm text-text">Another deal…</span>
            </label>
            <label className="crm-check">
              <input
                type="radio"
                name={`${id}-deal`}
                checked={choice === "new"}
                onChange={() => setDealChoice("new")}
              />
              <span className="text-sm text-text">New deal</span>
            </label>
          </div>
        </fieldset>
        {choice === "other" && (
          <div className="min-w-0">
            <RecordPicker
              kind="deals"
              label="Find a deal"
              value={found}
              onChange={setFound}
            />
            {current && found === current.id && (
              <p className="mt-1 text-xs leading-5 text-text-muted">
                {`This email is on ${current.name} already.`}
              </p>
            )}
          </div>
        )}
        {choice === "new" && (
          <DealFields
            values={newDeal}
            onChange={setNewDeal}
            defaultName={dealName}
            stages={preview.stages}
            mode="start"
            refused={refused}
          />
        )}
      </div>
      <ResourceError message={error} />
    </Modal>
  );
}
