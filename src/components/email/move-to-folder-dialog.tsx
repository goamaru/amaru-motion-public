"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { createGmailRequestGate, GmailRequestTimeoutError } from "@/lib/gmail-request-gate";
import { cn } from "@/lib/utils";

/* Move to folder for one conversation, for the buttons on Today's cards. It is
   Email's own move dialog (email-inbox.tsx), kept apart from it, plus a way to
   make a folder that doesn't exist yet. Delete on those cards sends the
   conversation to Trash through here too, and Spam sends it to Gmail's Spam. */

/* Gmail answers a move in well under a second, so a reply that never arrives
   would otherwise keep the dialog waiting for good. This is the deadline Email
   gives a move. */
export const MOVE_TIMEOUT_MS = 15_000;

export interface FolderDestination {
  id: string;
  name: string;
  type: "system" | "label";
}

/** "unconfirmed": Gmail's answer never arrived, so the move may have happened. */
export type MoveOutcome = { ok: true } | { ok: false; message: string } | { ok: "unconfirmed" };

interface GmailLabel {
  id: string;
  name: string;
  type: string;
}

const INBOX: FolderDestination = { id: "INBOX", name: "Inbox", type: "system" };
const MOVE_FAILED = "This email could not be moved. Please try again.";
const DELETE_FAILED = "This email could not be deleted. Please try again.";
const UNTRASH_FAILED = "This email could not be taken out of Trash. Please try again.";
const UNSPAM_FAILED = "This email could not be moved back to your Inbox. Press Undo again.";
const MOVE_UNCONFIRMED =
  "Gmail didn't answer in time, so it may have moved anyway. Open it in Email to check, and try again if it's still in Inbox.";
/* When the destination is Inbox, "still in Inbox" would describe a move that
   worked, so the text asks about the move itself. */
const MOVE_TO_INBOX_UNCONFIRMED =
  "Gmail didn't answer in time, so it may have moved anyway. Open it in Email to check, and try again if it hasn't moved.";
const CREATE_FAILED = "The folder could not be made. Please try again.";
const CREATE_UNCONFIRMED =
  "Gmail didn't answer in time, so the folder may have been made, but nothing has moved. Check the list, and try again.";

/* One for every dialog and Delete on the page, as Email keeps one for its view:
   once Gmail says it is rate-limiting, none of them asks again until the wait
   is over. */
const gmailRequest = createGmailRequestGate();

function post(url: string, body: unknown) {
  return gmailRequest.fetch(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    { timeoutMs: MOVE_TIMEOUT_MS }
  );
}

/** The reason the server gave for refusing, or `fallback` when it gave none. */
function reasonIn(answer: unknown, fallback: string): string {
  const reason = (answer as { error?: unknown } | null)?.error;
  return typeof reason === "string" && reason.trim() ? reason : fallback;
}

/** One change to a whole conversation, through the route Email's own buttons
 * use, so a refusal reads as it does there; `failed` when it gives no reason. */
async function changeThread(
  threadId: string,
  change: { action: string; addLabelIds?: string[]; removeLabelIds?: string[] },
  failed: string
): Promise<MoveOutcome> {
  try {
    const response = await post("/api/email/actions", { threadId, targetType: "thread", ...change });
    if (response.ok) return { ok: true };
    const answer: unknown = await response.json().catch(() => null);
    return { ok: false, message: reasonIn(answer, failed) };
  } catch (error) {
    return error instanceof GmailRequestTimeoutError
      ? { ok: "unconfirmed" }
      : { ok: false, message: failed };
  }
}

/**
 * Put a conversation in a folder: add the label `to` and, unless it is Inbox
 * itself, take Inbox off. Moving back out of a folder names it in `from`, which
 * is taken off instead.
 */
export function moveThread(threadId: string, to: string, from?: string): Promise<MoveOutcome> {
  return changeThread(
    threadId,
    {
      action: "move",
      addLabelIds: [to],
      removeLabelIds: from ? [from] : to === "INBOX" ? [] : ["INBOX"],
    },
    MOVE_FAILED
  );
}

/** Send the whole conversation to Gmail's Trash, as Email's Delete does. */
export function moveToTrash(threadId: string): Promise<MoveOutcome> {
  return changeThread(threadId, { action: "trash" }, DELETE_FAILED);
}

/** Take it out of Trash again: Delete's Undo. */
export function moveOutOfTrash(threadId: string): Promise<MoveOutcome> {
  return changeThread(threadId, { action: "untrash" }, UNTRASH_FAILED);
}

/**
 * Send the whole conversation to Gmail's Spam and out of the Inbox, as Gmail's
 * own Report spam does: Spam on Today's cards. When Gmail refuses, `message` is
 * its reason, or empty when it gave none: the card says what didn't happen.
 */
export function moveToSpam(threadId: string): Promise<MoveOutcome> {
  return changeThread(
    threadId,
    { action: "move", addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] },
    ""
  );
}

/** Out of Spam and back to the Inbox: Spam's Undo. */
export function moveOutOfSpam(threadId: string): Promise<MoveOutcome> {
  return changeThread(
    threadId,
    { action: "move", addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] },
    UNSPAM_FAILED
  );
}

async function readFolders(): Promise<GmailLabel[]> {
  const response = await gmailRequest.fetch("/api/email/labels", undefined, {
    timeoutMs: MOVE_TIMEOUT_MS,
  });
  const answer: unknown = await response.json();
  if (!response.ok || !Array.isArray(answer)) throw new Error("Could not load the folders.");
  return answer.filter(
    (label): label is GmailLabel =>
      typeof label?.id === "string" && typeof label.name === "string" && typeof label.type === "string"
  );
}

type Created =
  | { ok: true; label: GmailLabel }
  /* `listMayBeStale`: the folder may exist although the list on screen has no
     sign of it (it was made a moment ago, or the answer was lost). */
  | { ok: false; message: string; listMayBeStale: boolean };

async function createFolder(name: string): Promise<Created> {
  try {
    const response = await post("/api/email/labels", { name });
    const answer: unknown = await response.json().catch(() => null);
    const made = answer as Partial<GmailLabel> | null;
    if (response.ok && typeof made?.id === "string" && typeof made.name === "string") {
      return { ok: true, label: { id: made.id, name: made.name, type: "user" } };
    }
    return {
      ok: false,
      message: reasonIn(answer, CREATE_FAILED),
      listMayBeStale: response.status === 409,
    };
  } catch (error) {
    return error instanceof GmailRequestTimeoutError
      ? { ok: false, message: CREATE_UNCONFIRMED, listMayBeStale: true }
      : { ok: false, message: CREATE_FAILED, listMayBeStale: false };
  }
}

/* Case, accents and punctuation don't count in a search. */
function wordsOf(value: string): string[] {
  return value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/* How well a folder's name answers what was typed, the lowest being the best:
   the whole name, then a name with the text inside it, then a name whose words
   start with the typed words in order. The way Email's dialog ranks them. */
function matchScore(name: string, typed: string): number | null {
  const own = wordsOf(name);
  const wanted = wordsOf(typed);
  if (!own.length || !wanted.length) return null;
  const whole = own.join(" ");
  const asked = wanted.join(" ");
  if (whole === asked) return 0;
  const inside = whole.indexOf(asked);
  if (inside !== -1) return 10 + inside;
  let next = 0;
  let skipped = 0;
  for (const word of wanted) {
    const at = own.findIndex((candidate, index) => index >= next && candidate.startsWith(word));
    if (at === -1) return null;
    skipped += at - next;
    next = at + 1;
  }
  return 100 + skipped;
}

function bestMatches(destinations: FolderDestination[], typed: string): FolderDestination[] {
  return destinations
    .map((destination) => ({ destination, score: matchScore(destination.name, typed) }))
    .filter((entry): entry is { destination: FolderDestination; score: number } => entry.score !== null)
    .sort((a, b) => a.score - b.score || a.destination.name.localeCompare(b.destination.name))
    .map((entry) => entry.destination);
}

const NEW_FOLDER = "new folder";
type Row =
  | { key: string; kind: "folder"; destination: FolderDestination }
  | { key: typeof NEW_FOLDER; kind: "new"; name: string };

interface Props {
  open: boolean;
  threadId: string;
  subject: string;
  onOpenChange: (open: boolean) => void;
  /** The conversation is in the folder. The dialog closes right after. */
  onMoved: (destination: FolderDestination) => void;
}

export function MoveToFolderDialog(props: Props) {
  // Mounted only while open, so each opening starts clean and a late answer to
  // the last one has nowhere to land.
  return props.open ? <MoveForm key={props.threadId} {...props} /> : null;
}

function MoveForm({ threadId, subject, onOpenChange, onMoved }: Props) {
  const [labels, setLabels] = useState<GmailLabel[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  /* The row he chose with the arrow keys, a click, or by making it. After every
     keystroke it is cleared, and the best match is the one in use. */
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const mountedRef = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const activeRowRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    readFolders().then(
      (list) => {
        if (current) setLabels(list);
      },
      () => {
        if (current) setLoadFailed(true);
      }
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  /* Gmail's system labels are filters, not folders: Inbox and the account's own
     labels are what the phone's Move to folder offers too. */
  const destinations: FolderDestination[] = labels
    ? [
        INBOX,
        ...labels
          .filter((label) => label.type === "user")
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((label): FolderDestination => ({ id: label.id, name: label.name, type: "label" })),
      ]
    : [];
  const typed = query.trim();
  const matches = typed ? bestMatches(destinations, typed) : destinations;
  const canMakeIt =
    labels !== null &&
    typed !== "" &&
    !destinations.some((destination) => destination.name.toLowerCase() === typed.toLowerCase());
  const rows: Row[] = [
    ...matches.map((destination): Row => ({ key: destination.id, kind: "folder", destination })),
    ...(canMakeIt ? [{ key: NEW_FOLDER, kind: "new", name: typed } satisfies Row] : []),
  ];
  /* What Enter and Move act on. Nothing is chosen for him before he types,
     since the first row is Inbox, where the conversation usually is already. */
  const pickedIndex = rows.findIndex((row) => row.key === pickedKey);
  const activeIndex = pickedIndex !== -1 ? pickedIndex : typed && rows.length ? 0 : -1;
  const active = rows[activeIndex] ?? null;

  useEffect(() => {
    if (pickedKey !== null) activeRowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [pickedKey]);

  function close() {
    if (pendingRef.current) return;
    onOpenChange(false);
  }

  function pick(key: string | null) {
    setPickedKey(key);
    setError(null);
  }

  function retryLoading() {
    setLoadFailed(false);
    setAttempt((count) => count + 1);
  }

  /** Read the list again behind the one on screen, which stays until then. */
  async function refreshFolders() {
    try {
      const list = await readFolders();
      if (mountedRef.current) setLabels(list);
    } catch {
      // The list on screen stays as it was.
    }
  }

  async function submit() {
    if (!active || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      let destination: FolderDestination;
      if (active.kind === "new") {
        const made = await createFolder(active.name);
        if (!made.ok) {
          setError(made.message);
          if (made.listMayBeStale) void refreshFolders();
          return;
        }
        // From here on it is a folder like any other, even if the move fails.
        setLabels((previous) =>
          (previous ?? []).some((label) => label.id === made.label.id)
            ? previous
            : [...(previous ?? []), made.label]
        );
        setPickedKey(made.label.id);
        destination = { id: made.label.id, name: made.label.name, type: "label" };
      } else {
        destination = active.destination;
      }
      const outcome = await moveThread(threadId, destination.id);
      if (outcome.ok === true) {
        onMoved(destination);
        onOpenChange(false);
      } else {
        setError(
          outcome.ok === "unconfirmed"
            ? destination.id === INBOX.id
              ? MOVE_TO_INBOX_UNCONFIRMED
              : MOVE_UNCONFIRMED
            : outcome.message
        );
      }
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!rows.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      // With nothing chosen yet, Down starts at the first row and Up at the last.
      const from = activeIndex === -1 ? (step === 1 ? -1 : 0) : activeIndex;
      pick(rows[(from + step + rows.length) % rows.length].key);
    } else if (event.key === "Enter") {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={!pending} initialFocus={searchRef}>
        <DialogHeader>
          <DialogTitle>Move to folder</DialogTitle>
          <DialogDescription>
            Choose a destination. A custom folder keeps the conversation out of Inbox.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              aria-label="Search folders"
              placeholder="Search folders and labels..."
              autoComplete="off"
              className="pl-9"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                pick(null);
              }}
              onKeyDown={onSearchKeyDown}
            />
          </div>

          <div className="max-h-72 overflow-y-auto rounded-xl border border-border/60 bg-card/60">
            {loadFailed ? (
              <div className="flex items-center justify-between gap-3 px-3 py-4 text-sm">
                <p role="alert" className="text-red-500">
                  {"Couldn't load your folders."}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="rounded-full border border-border px-3 text-xs"
                  onClick={retryLoading}
                >
                  Try again
                </Button>
              </div>
            ) : labels === null ? (
              <p role="status" className="px-3 py-4 text-sm text-muted-foreground">
                Loading folders…
              </p>
            ) : (
              <>
                {matches.length === 0 && (
                  <p className="border-b border-border/40 px-3 py-4 text-sm text-muted-foreground">
                    {`No folders matched "${typed}".`}
                  </p>
                )}
                <div role="list" aria-label="Folders">
                  {rows.map((row, index) => {
                    const isActive = index === activeIndex;
                    return (
                      <div role="listitem" key={row.key} className="border-b border-border/40 last:border-b-0">
                        <button
                          type="button"
                          ref={isActive ? activeRowRef : undefined}
                          aria-current={isActive ? "true" : undefined}
                          className={cn(
                            "flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm transition-colors",
                            isActive ? "bg-primary/10 text-foreground" : "hover:bg-muted/60"
                          )}
                          onClick={() => pick(row.key)}
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-foreground">
                              {row.kind === "new" ? `New folder "${row.name}"` : row.destination.name}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              {row.kind === "new"
                                ? "Creates it in Gmail"
                                : row.destination.type === "system"
                                  ? "System folder"
                                  : "Gmail label"}
                            </p>
                          </div>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-500">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-3">
            <p className="min-w-0 text-xs break-words text-muted-foreground">
              Moving: <span className="font-medium text-foreground">{subject.trim() || "(No subject)"}</span>
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="rounded-full border border-border px-3 text-xs"
                disabled={pending}
                onClick={close}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                className="rounded-full px-3 text-xs"
                disabled={!active || pending}
                onClick={() => void submit()}
              >
                {pending ? "Moving..." : "Move"}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
