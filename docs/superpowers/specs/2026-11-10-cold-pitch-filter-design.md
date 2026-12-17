# Cold pitches stay out of the CRM — design

November 10, 2026. Status: approach and the Settings list's mockup both approved
by the user that day. Amended during the build by ten rulings of the build
session, each marked where it applies; the user was told the ones that change
behaviour as they were made.

## Why

The user gets many one-to-one sales pitches from strangers. His example, from
a PR firm ("Media feature about Amaru?"): "I get a lot of emails like this…
They get logged in the CRM and in contacts. I don't want that because it's
just spam." On October 23 he gave another (a "Re: Arthur?" cold pitch): "I get
these all the time."

"Contacts" is taken to mean the CRM's People list. Motion only reads Google
contacts (`src/lib/google-contacts.ts`); it never writes them.

## How it works today (main edabf78)

1. `filterMessage` (`src/lib/crm/filters.ts`) drops mass mail from people the
   user never wrote to: an unsubscribe header, bulk precedence, a no-reply
   sender, Gmail's Promotions, Social, Updates or Forums. A hand-written pitch
   has none of these, so it passes.
2. Ingest creates the sender as a hidden person (`hidden_reason='unclassified'`).
   A sender with one work domain is also given a company: the one that owns
   the domain, or a new one named after the domain
   (`src/lib/crm/store/people.ts:386-417`). The Companies list shows a
   sync-made company only while it has someone shown or a deal
   (`src/lib/crm/store/records.ts:350`), so hiding the sender hides it too.
3. The sorter (`src/lib/crm/ai/sorter.ts`) is told to "Classify business
   outreach" and returns `is_business`. Nothing defines it, and nothing
   mentions unsolicited selling. A pitch is business.
4. `applyClassification` (`src/lib/crm/store/classification.ts`) then un-hides
   the conversation and its people and gives them a relationship. "Can we
   talk?" can set `needs_reply`, which makes a Today card.

The spec has no decision about cold pitches. Spam on a Today card adds the
sender to Never track, after the fact; the email stays in Gmail.

## What the user approved

His, on November 10 ("Yes, build it" to these five):

1. A cold pitch is from someone he has never written to, selling him their own
   service. Its sender stays out of People, and nothing shows on Today.
2. If he replies, the thread is tracked as normal from then on.
3. A first email from someone who wants to hire or partner with Amaru is
   tracked as it is now.
4. One pass removes pitch senders already in the CRM that he never answered.
5. A short list in Settings shows what was skipped, so he can bring one back
   when the AI gets it wrong.

## Goals, non-goals, anti-goals

- **Goal:** pitches like the two examples never reach People or Today, with no
  button press.
- **Anti-goal:** hiding a real prospect, customer, partner or funder. Every
  doubt resolves to "track it". A missed pitch costs one Spam click; a hidden
  prospect costs a deal.
- **Non-goals:** the Spam button also moving mail to Gmail's Spam and blocking
  the sender (asked for on October 23, its block mechanism still undecided);
  touching Gmail at all (the pitch stays in his inbox); the bulk filter; Never
  track; LinkedIn messages.

## Design

Everything below is the builder's brief. Items marked **(my call)** were
decided by the design session, not the user.

### 1. The sorter flags a pitch

- `classificationSchema` gains `cold_pitch: z.boolean()`.
- The instruction gains, in substance: *Set cold_pitch true only when all of
  these hold: no message in the thread is from the user; the sender is
  offering to sell the user the sender's own product or service, or asks for a
  call to do so (PR or media placement, lead lists, SEO, outsourced
  development, paid awards, paid podcast or speaking spots, funding brokers);
  and nothing shows an existing relationship, a named mutual contact, or a
  reply to something the user asked for. Someone asking about the user's own
  services, hiring, partnering, funding the user, press asking for comment
  without a fee, or a job seeker asking for help is never a cold pitch. If a
  message is cut off before it says what the sender wants, false. When
  unsure, false.*
- **(my call)** `PROMPT_VERSION` and `SCHEMA_VERSION` stay as they are. A bump
  makes `pendingClassifications` re-queue every conversation and re-read all
  of it under the daily AI budget. Old answers stay valid: they simply have no
  pitch flag. The one-time pass (section 4) re-asks only where a pitch is
  possible. The alternative, a bump plus stamping the new version onto rows
  that can't be pitches, was judged riskier for no gain. This breaks the main
  spec's rule that a prompt change bumps the version, and the labels
  `src/lib/crm/test-drive.ts` prints; D35 must say so.

### 2. When a pitch verdict takes effect

In `applyClassification`. The verdict takes effect only when **all** hold;
otherwise the answer is applied exactly as today:

1. `cold_pitch` is true, `latest_message_kind` is `human`, and the same
   answer's `relationship` is `vendor` or `other` (final review). An answer
   that says pitch and calls the sender a prospect, customer, partner, funder
   or personal contradicts itself, and is applied as one with `cold_pitch`
   false.
2. The conversation's channel is email.
3. The user has not written in it: `last_outbound_at` is null on the locked
   row (it already counts only human, available, not-excluded mail) and
   `reply_confirmed_at` is null.
4. It isn't his by hand: `deal_id` is null, `deal_link_source` isn't `user`,
   and he hasn't pressed Track on it (below). A follow-up date he picked
   himself (a reach-out keyed `review:`, whatever became of it) or a draft of
   his to anyone on it also makes it his. So does a snooze or reminder he set
   on it (final review): Snooze and Change reminder both write `snoozed_at`
   and `snoozed_until`, and either being set counts, so one he took back with
   Reopen (which clears only the date) still counts. So does **No action
   needed** (D36, its call S19: "keep tracking that person"), added when D36
   merged first on November 15: `closed_reason='no_action'`, or the receipt
   `no_action_kept:<conversation id>` that Remind me again leaves when it
   clears that close, so one he took back still counts, as a snooze does. Undo
   puts the row back and leaves no receipt: a press he undid counts for
   nothing. Done and Delete don't count; D36 named No action needed alone.
5. Everyone on it is someone he has never written to and never touched. Each
   person has no `last_outbound_at` of their own, `source='sync'`, no locked
   fields, empty notes, no category or priority, no external reference (an
   import match keeps `source='sync'`), no deal, no meeting and no activity.
   A name he kept in Tidy up makes someone known too, and so does being on a
   conversation he tracked (`pitch='kept'`, final review), so Track sticks: a
   new pitch from the same sender is tracked. Being on one he said needs no
   action (check 4's No action needed) makes someone known the same way.
   Their company is none, or one the sync made, with nothing locked, no deal
   and nobody else at it who is known in their own right. A colleague who is
   also a stranger by this same test doesn't count, shown or not: a PR firm's
   second rep must not vouch for its first, or the one-time pass would skip
   every firm that wrote from two addresses. A colleague he removed doesn't
   count either: one on Never track, one hidden by him (his own hide still in
   force, `hidden_reason='user'`; a lock on Hidden alone is not one), or one
   deleted or merged into someone else whom he never wrote to is his "not
   wanted", so the next rep of a firm he deleted or marked Spam is still
   filtered. But a colleague he had written to (their own `last_outbound_at`
   is set) still vouches after being deleted or merged away (ruling 13, final
   review, reversing that part of the earlier rule). The sender in any of
   those states is never a stranger. Other emails from them that he never
   answered do not count as knowing them: "never written to" is his own
   test, and without this a stranger's second pitch would vouch for the
   first.
   `archiveToolkitThread` in `src/lib/crm/store/ingest.ts` has this shape of
   check. One known person on the email makes it not a pitch.

`linkConversationDeal` runs at every ingest and after every answer and does
not look at `hidden`, so a filtered pitch must be kept out of it, or it will
be put on a deal, sender included.

When it takes effect:

- The conversation is stored as not business and hidden, as a personal email
  is today, and marked filtered. The mark is a new nullable column on
  `crm_conversations`, `pitch` with values `filtered` and `kept` **(my
  call)**. `ai_status` already uses the word `skipped`, so the mark avoids it.
  `hidden_reason` has a CHECK constraint, so people get no new value.
- Its people are hidden again with `hidden_reason='unclassified'`, as on
  arrival.
- It makes no follow-up, no review item, no deal link and no stage change,
  cancels any open reach-out it had, and closes any open date or deal
  question about it.
- A filtered pitch never shows on Today, in People, in Companies or in a
  person's activity, whatever `needs_reply` or `wait_until` the AI returned.
  The builder check found `hidden` respected by Today
  (`src/lib/crm/followups.ts`), activity and the People list, and ignored by
  `linkConversationDeal`, the company and deal summaries
  (`src/lib/crm/summaries.ts`) and Needs a look. Tests must prove each.
- **(my call)** The by-hand people boxes (Link person, Add deal's People) and
  email search still find a filtered sender, as they find anyone hidden. They
  ask for hidden people on purpose (`includeHidden`), and it is his way to
  pull someone in by name.

When a later answer says it isn't a pitch (he replied, or the AI changed its
mind), the mark is cleared and the normal business path shows everyone.

Anything he does by hand that shows a person or a conversation, or puts either
on a deal, turns a filtered pitch into a kept one, so the AI can't re-hide what
he brought in: Add to pipeline, putting someone on a deal, answering a "Who
is…?" question, Add person, Show in CRM on a person, and a reply sent later
from Motion. Add person and the "Who is…?" answer show a hidden person as Show
in CRM does, locking `hidden` when they change it (final review), so that
person is touched and no longer a stranger. Two paths first listed here turned
out not to show anyone and are left alone: removing a Never track entry only
resets people to how they arrived, and Spam's Undo restores only what was
showing when Spam was pressed, which a filtered pitch never was.

Once a sync run, any filtered conversation whose checks 3, 4 and 5 no longer
hold is released and sorted again (ruling 9, November 10), except one with
someone on Never track on it: that stays filtered and hidden and costs no AI
call (final review), since releasing it would show someone he never tracks.
Without it a thread was looked at again only when new mail arrived in it, so
writing to the sender elsewhere, or their company gaining a deal, left it
hidden until they wrote again.

Two edges to hold:

- A new inbound email in a skipped thread stays hidden while it waits to be
  sorted; the user's own reply un-hides the thread at once. Today, any new
  message un-hides a not-business conversation until the AI answers
  (`ingest.ts`, the `ai_status='pending'` update), which would flash every
  "just bumping this" on Today.
- A failed re-sort leaves a skipped pitch skipped. `classificationFailed` and
  `rulesOnlyFallback` reveal `unclassified` people today.

Both edges hold only while checks 3, 4 and 5 still pass, counting the new
email and its people; they need no AI. If the user has written in it, it is
his by hand, or someone known is on it (a known person copied into a bump,
say), the thread is treated like any other email on that path, and the mark
is cleared. An old flag alone never keeps anyone hidden: when in doubt, track
(ruling 8, November 10).

### 3. The list in Settings, and Track

- Settings gains a section below Never track listing skipped pitches, newest
  first, the latest 20 with a way to see more: sender name and address,
  subject, date. Subjects are already stored (`crm_messages.subject`); email
  text is not.
- **Track** on a row: the conversation is marked `kept`, becomes business and
  visible, and its people are shown with the relationship the AI gave, as the
  business path does. The AI can't skip a kept conversation again. The row
  leaves the list. **(my call)** No Undo: Spam on the card that appears is the
  way back.
- Wording and layout follow the mockup the user approved on November 10
  ("Looks right, build"): the heading "Skipped as sales pitches", one row per
  pitch with the sender, the subject and the date, a Track button, and "Show n
  more". The mockup's "New" badge was a marker for the mockup only.

### 4. One pass over what's already there

A one-time step guarded by a `crm_action_receipts` row, run where
`archiveSavedToolkitThreads` runs (`src/lib/crm/sync/engine.ts`). It ships as
code, as the user chose for bulk fixes on October 22.

- It picks email conversations that are business, sorted, never answered by
  the user, on no deal, and whose people pass check 5 above.
- It sets them to be sorted again, clears their saved input hash and zeroes
  `ai_attempts`, so the AI is asked afresh (a null hash defeats
  `reuseClassification`; the pending query wants fewer than 5 attempts).
  Nothing is hidden by the step itself: only a pitch verdict hides.
- The receipt is keyed to the instruction text, as the toolkit clean-up keys
  its own to the subjects, and records how many were queued.
- The sorter works through them inside the daily AI budget, about 5 already
  sorted conversations per sync run, so a few hundred take some hours. Cards
  keep their last answer until the new one is in.

### 5. Where the pieces go (from the builder check; confirm as you build)

- The column: a migration, an entry in `scripts/generate-crm-schema.mjs`, a
  catalog-guarded step in `src/lib/crm/schema.ts`, and the field in
  `src/lib/crm/types.ts`. Unguarded, the startup-schema test "runs no DDL… on
  a later cold start" fails. Nothing catches an undeclared column.
- The list: `GET /api/crm/settings` returns `crmStatus()`
  (`src/lib/crm/status.ts`), which carries Never track as `excluded`. Add a
  key beside it, paged by offset as the review list is, and list only
  conversations that have messages.
- A kept conversation is forced to business the way an email he put on a deal
  is (`classification.ts`, the `overruled` rule).

## Tests the builder owes

Written first, and watched failing:

- The user's pasted PR-firm email as sorter input: schema accepts
  `cold_pitch`; the instruction carries the definition.
- Store (disposable Postgres): a pitch verdict on a new sender hides the
  conversation and leaves the person hidden; no Today card with `needs_reply`
  true and a wait date; nothing in People or the pickers.
- Each guard alone blocks it: he wrote in the thread; a deal; a known person
  copied in; a sender whose company is known (added by hand, has a deal, or
  has a colleague known in their own right); a locked field; a meeting.
- Two strangers at one sync-made company, both shown: a pitch from either is
  filtered.
- He replies to a skipped pitch: shown at once, people shown after the next
  answer.
- A second inbound email in a skipped thread stays hidden while pending.
- A failed re-sort keeps it skipped.
- Track: shown, kept, and a later pitch verdict doesn't hide it.
- The one-time step: queues only the right conversations, once.
- The Settings section: lists, shows more, Track removes the row.

## Records

- A new decision in `docs/superpowers/specs/2026-10-07-motion-ai-crm-design.md`.
  D34 is taken by commit d42a0e6 on branch `claude/interesting-kapitsa-3ee661`
  (not merged yet), so this is D35.
- A section in `docs/crm-implementation-status.md`.
- Live check owed after deploy: the pasted pitch's sender is gone from People
  once the pass has run; a new pitch never appears; a first email from a real
  prospect still does.
