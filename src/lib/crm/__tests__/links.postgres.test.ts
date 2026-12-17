import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
// Tests never call a real AI: the reader's answer is set per test. Usage is
// still reserved for real, so the budget tests are honest.
const model = vi.hoisted(() => ({ complete: vi.fn(), configured: vi.fn() }));
vi.mock("@/lib/openai-responses", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/openai-responses")>()),
  completeOpenAIStructured: model.complete,
  assertOpenAIConfigured: model.configured,
}));
// A sync run's order, for the reader-pass tests: summaries are the real
// ones, watched.
const watch = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("../summaries", async (importOriginal) => {
  const real = await importOriginal<typeof import("../summaries")>();
  return {
    ...real,
    automaticSummaries: (
      ...args: Parameters<typeof real.automaticSummaries>
    ) => {
      watch.calls.push("summaries");
      return real.automaticSummaries(...args);
    },
  };
});
import {
  OpenAIConfigurationError,
  OpenAIRequestError,
  OpenAIStructuredOutputError,
} from "@/lib/openai-responses";
import { GmailQuotaError } from "@/lib/gmail-quota";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pool } from "@/lib/db";
import { runAsUser } from "@/lib/acting-user";
import { ensureCrmTables } from "../schema";
import { CRM_PERSON_LINKS_SQL } from "../person-links-schema-sql";
import { createRecord, deleteRecords, restoreRecords } from "../store/records";
import { mergeRecords } from "../store/merge";
import { logActivity } from "../store/activity";
import {
  addLink,
  editLink,
  mapData,
  removeLinks,
  undoRemoveLinks,
} from "../store/links";
import { addDays, dayInNewYork } from "../dates";
import { applyClassification } from "../store/classification";
import { claimSyncLease, releaseSyncLease } from "../store/sync";
import { withCrmTransaction } from "../store/transaction";
import { todayCounts, todayOverview, todayPage } from "../store/today";
import {
  applyIntroductions,
  introReadFailed,
  introSample,
  judgeIntroduction,
  pendingIntroReads,
  queueIntroLookback,
  SAMPLE_SIZE,
  startIntroReading,
  stopIntroReading,
  type IntroThread,
} from "../store/intro-reads";
import { readerView, runIntroReads } from "../sync/intro-pass";
import { runCrmSync } from "../sync/engine";
import type { CrmSourceClient, SourceMessage } from "../sync/contracts";
import type { Classification } from "../ai/sorter";
import type { FoundIntro } from "../ai/intro-reader";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const asA = <T>(fn: () => Promise<T>) => runAsUser(A, fn);

const person = (name: string, address?: string) =>
  asA(() =>
    createRecord("people", {
      name,
      ...(address ? { identities: [{ kind: "email", value: address }] } : {}),
    }),
  );
const link = (input: unknown) => asA(() => addLink(input));
const map = () => asA(mapData);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
let made = 0;

async function meeting(
  personIds: string[],
  endsAt: Date,
  {
    status = "confirmed",
    eligible = true,
  }: { status?: string; eligible?: boolean } = {},
) {
  const id = (
    await pool.query<{ id: string }>(
      "INSERT INTO crm_meetings(user_id,google_event_id,starts_at,ends_at,status,eligible,source_version) VALUES ($1,$2,$3::timestamptz - interval '30 minutes',$3,$4,$5,'test') RETURNING id",
      [A, `event-${++made}`, endsAt, status, eligible],
    )
  ).rows[0].id;
  await pool.query(
    "INSERT INTO crm_meeting_people(user_id,meeting_id,person_id) SELECT $1,$2,unnest($3::uuid[])",
    [A, id, personIds],
  );
}

/** One email in a conversation of its own with this person (and `also`),
 * sent to the addresses in `to` (To and Cc, as the sync saves them). */
async function message(
  personId: string,
  {
    direction,
    sentAt,
    kind = "human",
    to = [],
    also = [],
  }: {
    direction: "in" | "out";
    sentAt: Date;
    kind?: string;
    to?: string[];
    also?: string[];
  },
) {
  const conversation = (
    await pool.query<{ id: string }>(
      "INSERT INTO crm_conversations(user_id,channel,external_id) VALUES ($1,'email',$2) RETURNING id",
      [A, `thread-${++made}`],
    )
  ).rows[0].id;
  await pool.query(
    "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) SELECT $1,$2,unnest($3::uuid[])",
    [A, conversation, [personId, ...also]],
  );
  await pool.query(
    "INSERT INTO crm_messages(user_id,conversation_id,channel,external_id,direction,sent_at,from_value,to_values,message_kind,source_version) VALUES ($1,$2,'email',$3,$4,$5,'someone@example.org',$6,$7,'test')",
    [A, conversation, `message-${made}`, direction, sentAt, to, kind],
  );
}
/** His own email to Toni, the introducer in these tests. */
const toToni = (sentAt: Date, kind = "human") => ({
  direction: "out" as const,
  sentAt,
  kind,
  to: ["toni@example.org"],
});

/** addLink always writes today: tests move the offer back by hand. */
const offeredOn = (id: string, day: string) =>
  pool.query("UPDATE crm_person_links SET offered_on=$2 WHERE id=$1", [
    id,
    day,
  ]);

/** Toni offered 3 days ago to introduce him to Jerry. */
async function offered() {
  const toni = await person("Toni Merriman", "toni@example.org");
  const jerry = await person("Jerry Rourke", "jerry@example.org");
  const { link_id } = await link({
    kind: "intro",
    from: { id: toni.id },
    to: { id: jerry.id },
  });
  await offeredOn(link_id, addDays(dayInNewYork(), -3));
  return { toni, jerry, link_id };
}

function insertLink(o: {
  kind: "intro" | "knows";
  from: string;
  to: string;
  stage?: string | null;
}) {
  return pool.query(
    "INSERT INTO crm_person_links(user_id,kind,from_person_id,to_person_id,stage,source) VALUES ($1,$2,$3,$4,$5,'user') RETURNING id",
    [A, o.kind, o.from, o.to, o.stage ?? null],
  );
}

// This suite runs only via the disposable-cluster script, in a database of its
// own: store.postgres.test.ts creates public.users too. Never use a shared DB.
describe.skipIf(!process.env.CRM_TEST_DATABASE_URL)(
  "CRM person links against disposable Postgres",
  () => {
    beforeAll(async () => {
      const target = new URL(process.env.CRM_TEST_DATABASE_URL!);
      const socket = target.searchParams.get("host");
      if (
        process.env.DATABASE_URL !== target.toString() ||
        target.username !== "crm_test" ||
        !socket?.includes("motion-crm-pg-")
      )
        throw new Error("Refusing non-disposable CRM database.");
      await pool.query(
        "CREATE TABLE public.users (id UUID PRIMARY KEY,name TEXT,email TEXT)",
      );
      await pool.query(`DO $$ DECLARE r TEXT; BEGIN
        FOREACH r IN ARRAY ARRAY['anon','authenticated','crm_test_reader'] LOOP
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I', r); END IF;
        END LOOP;
      END $$`);
      await pool.query("INSERT INTO public.users(id) VALUES ($1), ($2)", [
        A,
        B,
      ]);
      await ensureCrmTables();
    });
    beforeEach(async () => {
      const tables = (
        await pool.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'crm_%'",
        )
      ).rows;
      await pool.query(
        `TRUNCATE ${tables.map((t) => `public.${t.tablename}`).join(",")} CASCADE`,
      );
    });
    afterAll(async () => {
      await pool.end();
    });

    it("runs the exact checked-in migration", () => {
      expect(CRM_PERSON_LINKS_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261119120000_crm_person_links.sql",
          "utf8",
        ),
      );
    });

    it("stores a knows line smaller id first, and refuses a line from a person to themselves", async () => {
      const [lo, hi] = [await person("Ann Lee"), await person("Bo Diaz")]
        .map((p) => p.id)
        .sort();
      await expect(
        insertLink({ kind: "knows", from: hi, to: lo }),
      ).rejects.toThrow();
      await expect(
        insertLink({ kind: "knows", from: lo, to: lo }),
      ).rejects.toThrow();
      await expect(
        insertLink({ kind: "knows", from: lo, to: hi }),
      ).resolves.toBeDefined();
    });

    it("needs a stage on an introduction and none on a knows line", async () => {
      const [lo, hi] = [await person("Ann Lee"), await person("Bo Diaz")]
        .map((p) => p.id)
        .sort();
      await expect(
        insertLink({ kind: "intro", from: lo, to: hi }),
      ).rejects.toThrow();
      await expect(
        insertLink({ kind: "knows", from: lo, to: hi, stage: "offered" }),
      ).rejects.toThrow();
      await expect(
        insertLink({ kind: "intro", from: lo, to: hi, stage: "offered" }),
      ).resolves.toBeDefined();
    });

    it("keeps one link per kind and pair", async () => {
      const a = await person("Ann Lee");
      const b = await person("Bo Diaz");
      const intro = {
        kind: "intro" as const,
        from: a.id,
        to: b.id,
        stage: "offered",
      };
      await insertLink(intro);
      await expect(insertLink(intro)).rejects.toMatchObject({ code: "23505" });
    });

    describe("adding a link and reading the map", () => {
      it("adds an introduction, offered today, and reads it back with both people", async () => {
        const toni = await person("Toni Merriman", "toni@example.org");
        const { link_id } = await link({
          kind: "intro",
          from: { id: toni.id },
          to: { name: "Jerry Rourke" },
        });
        const data = await map();
        expect(data.links).toHaveLength(1);
        expect(data.links[0]).toMatchObject({
          id: link_id,
          kind: "intro",
          from: toni.id,
          stage: "offered",
          offered_on: dayInNewYork(),
          introduced_on: null,
          met_on: null,
          source: "user",
          thread_id: null,
          status: { key: "offered" },
        });
        expect(data.people.map((p) => [p.name, p.name_only]).sort()).toEqual([
          ["Jerry Rourke", true],
          ["Toni Merriman", false],
        ]);
        expect(data.reading).toEqual({ state: "off", left: 0 });
      });

      it("returns the same link when the pair is added again, moved forward when it is added further along (Review Focus 1)", async () => {
        const [ann, bo] = [await person("Ann Lee"), await person("Bo Diaz")];
        const pair = { kind: "intro", from: { id: ann.id }, to: { id: bo.id } };
        const a = await link(pair);
        await offeredOn(a.link_id, addDays(dayInNewYork(), -3));
        const only = async () => {
          const { links } = await map();
          expect(links).toHaveLength(1);
          return links[0];
        };
        const pinned = async () =>
          (
            await pool.query(
              "SELECT stage_set_at FROM crm_person_links WHERE id=$1",
              [a.link_id],
            )
          ).rows[0].stage_set_at;
        // The same again, or a stage it is already past: nothing changes.
        for (const stage of [undefined, "asked"]) {
          expect(await link({ ...pair, stage })).toEqual(a);
          expect(await only()).toMatchObject({
            stage: "offered",
            offered_on: addDays(dayInNewYork(), -3),
            introduced_on: null,
          });
        }
        // Further along: it moves, dated today, and nothing is pinned.
        expect(await link({ ...pair, stage: "introduced" })).toEqual(a);
        expect(await only()).toMatchObject({
          stage: "introduced",
          offered_on: addDays(dayInNewYork(), -3),
          introduced_on: dayInNewYork(),
          met_on: null,
        });
        expect(await pinned()).toBeNull();
        // Never back.
        expect(await link({ ...pair, stage: "asking" })).toEqual(a);
        expect((await only()).stage).toBe("introduced");
        // "Further along" is judged against what the line reads as: Motion
        // found their meeting, so it is Met already and nothing changes.
        await meeting([bo.id], daysAgo(1));
        expect(await link({ ...pair, stage: "met" })).toEqual(a);
        expect(await only()).toMatchObject({
          stage: "introduced",
          met_on: null,
          effective_stage: "met",
          status: { key: "thank_owed", date: dayInNewYork(daysAgo(1)) },
        });
        expect(await pinned()).toBeNull();
      });

      it("marks Met a line on the map when the pair is added as met, keeping a day it already has", async () => {
        const [ann, bo] = [await person("Ann Lee"), await person("Bo Diaz")];
        const pair = { kind: "intro", from: { id: ann.id }, to: { id: bo.id } };
        const a = await link({ ...pair, stage: "introduced" });
        await pool.query(
          "UPDATE crm_person_links SET introduced_on='2026-11-02' WHERE id=$1",
          [a.link_id],
        );
        expect(await link({ ...pair, stage: "met" })).toEqual(a);
        expect((await map()).links[0]).toMatchObject({
          stage: "met",
          introduced_on: "2026-11-02",
          met_on: dayInNewYork(),
          status: { key: "thank_owed" },
        });
      });

      it("brings a removed link back with the new values", async () => {
        const [ann, bo] = [await person("Ann Lee"), await person("Bo Diaz")];
        const { link_id } = await link({
          kind: "intro",
          from: { id: ann.id },
          to: { id: bo.id },
        });
        await pool.query(
          "UPDATE crm_person_links SET removed_at=now(),source='ai',note='old' WHERE id=$1",
          [link_id],
        );
        expect((await map()).links).toHaveLength(0);
        const again = await link({
          kind: "intro",
          from: { id: ann.id },
          to: { id: bo.id },
          stage: "introduced",
        });
        expect(again.link_id).toBe(link_id);
        expect((await map()).links[0]).toMatchObject({
          stage: "introduced",
          offered_on: null,
          introduced_on: dayInNewYork(),
          note: null,
          source: "user",
        });
      });

      it("refuses a line from a person to themselves", async () => {
        const p = await person("Ann Lee");
        await expect(
          link({ kind: "knows", from: { id: p.id }, to: { id: p.id } }),
        ).rejects.toMatchObject({ status: 400 });
      });

      it("stores a knows line once whichever way round it is added, with its note", async () => {
        const [ann, bo] = [await person("Ann Lee"), await person("Bo Diaz")];
        const first = await link({
          kind: "knows",
          from: { id: bo.id },
          to: { id: ann.id },
          note: "MassSkills co-chairs",
        });
        const second = await link({
          kind: "knows",
          from: { id: ann.id },
          to: { id: bo.id },
        });
        expect(second.link_id).toBe(first.link_id);
        const { links } = await map();
        expect(links).toHaveLength(1);
        expect(links[0]).toMatchObject({
          kind: "knows",
          from: [ann.id, bo.id].sort()[0],
          to: [ann.id, bo.id].sort()[1],
          stage: null,
          offered_on: null,
          note: "MassSkills co-chairs",
          status: null,
        });
      });

      it("shows a hidden person in People when put on the map by hand, but refuses Never track", async () => {
        const [ann, bo, cy] = [
          await person("Ann Lee"),
          await person("Bo Diaz"),
          await person("Cy Young"),
        ];
        await pool.query(
          "UPDATE crm_people SET hidden=true,hidden_reason='personal' WHERE id=$1",
          [bo.id],
        );
        await pool.query(
          "UPDATE crm_people SET hidden=true,hidden_reason='never_track' WHERE id=$1",
          [cy.id],
        );
        await link({ kind: "knows", from: { id: ann.id }, to: { id: bo.id } });
        const shown = (
          await pool.query(
            "SELECT hidden,hidden_reason FROM crm_people WHERE id=$1",
            [bo.id],
          )
        ).rows[0];
        expect(shown).toEqual({ hidden: false, hidden_reason: null });
        await expect(
          link({ kind: "knows", from: { id: ann.id }, to: { id: cy.id } }),
        ).rejects.toMatchObject({ status: 409 });
        expect((await map()).links).toHaveLength(1);
      });

      it("leaves out removed links and deleted people", async () => {
        const [ann, bo, cy] = [
          await person("Ann Lee"),
          await person("Bo Diaz"),
          await person("Cy Young"),
        ];
        const removed = await link({
          kind: "intro",
          from: { id: ann.id },
          to: { id: bo.id },
        });
        await link({ kind: "intro", from: { id: ann.id }, to: { id: cy.id } });
        const kept = await link({
          kind: "knows",
          from: { id: ann.id },
          to: { id: bo.id },
        });
        await pool.query(
          "UPDATE crm_person_links SET removed_at=now() WHERE id=$1",
          [removed.link_id],
        );
        await pool.query(
          "UPDATE crm_people SET archived_at=now() WHERE id=$1",
          [cy.id],
        );
        const data = await map();
        expect(data.links.map((l) => l.id)).toEqual([kept.link_id]);
        expect(data.people.map((p) => p.id).sort()).toEqual(
          [ann.id, bo.id].sort(),
        );
      });

      describe("people he keeps off Motion", () => {
        const hide = (id: string, reason: string, locked = false) =>
          pool.query(
            `UPDATE crm_people SET hidden=true,hidden_reason=$2${locked ? ",locked_fields=array_append(locked_fields,'hidden')" : ""} WHERE id=$1`,
            [id, reason],
          );
        const show = (id: string) =>
          pool.query(
            "UPDATE crm_people SET hidden=false,hidden_reason=NULL WHERE id=$1",
            [id],
          );
        const shownTo = async () =>
          (await map()).links.map((l) => l.to).sort();
        const saved = async () =>
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM crm_person_links WHERE user_id=$1 AND removed_at IS NULL",
              [A],
            )
          ).rows[0].n;
        let toni: { id: string };
        let who: { id: string };
        beforeEach(async () => {
          toni = await person("Toni Merriman");
          who = await person("Wes Other");
          await link({
            kind: "intro",
            from: { id: toni.id },
            to: { id: who.id },
          });
        });

        it("leaves out a line with someone on Never track, at either end, until he tracks them again", async () => {
          await hide(who.id, "never_track");
          expect(await map()).toMatchObject({ links: [], people: [] });
          // The line is kept, not removed.
          expect(await saved()).toBe(1);
          await show(who.id);
          expect(await shownTo()).toEqual([who.id]);
          await hide(toni.id, "never_track");
          expect((await map()).links).toEqual([]);
          await show(toni.id);
          expect(await shownTo()).toEqual([who.id]);
        });

        it("leaves out a line with someone he hid himself, until he shows them again", async () => {
          await hide(who.id, "user");
          expect((await map()).links).toEqual([]);
          await show(who.id);
          // Hidden by a lock he set, whatever the reason reads.
          await hide(who.id, "unclassified", true);
          expect((await map()).links).toEqual([]);
          expect(await saved()).toBe(1);
          await show(who.id);
          expect(await shownTo()).toEqual([who.id]);
        });

        it("shows someone he hid again when he adds their line by hand once more", async () => {
          await hide(who.id, "user");
          expect((await map()).links).toEqual([]);
          const again = await link({
            kind: "intro",
            from: { id: toni.id },
            to: { id: who.id },
          });
          expect(await saved()).toBe(1);
          expect((await map()).links.map((l) => l.id)).toEqual([again.link_id]);
          expect(
            (
              await pool.query(
                "SELECT hidden,hidden_reason FROM crm_people WHERE id=$1",
                [who.id],
              )
            ).rows[0],
          ).toEqual({ hidden: false, hidden_reason: null });
          // Never track is still refused, and stays off.
          await hide(who.id, "never_track");
          await expect(
            link({ kind: "intro", from: { id: toni.id }, to: { id: who.id } }),
          ).rejects.toMatchObject({ status: 409 });
          expect((await map()).links).toEqual([]);
        });

        it("keeps a line with someone hidden as personal or not sorted yet", async () => {
          const pat = await person("Pat Personal");
          await link({
            kind: "intro",
            from: { id: toni.id },
            to: { id: pat.id },
          });
          await hide(who.id, "unclassified");
          await hide(pat.id, "personal");
          expect(await shownTo()).toEqual([who.id, pat.id].sort());
        });
      });

      it("is Met and owed after a meeting that ended, then Thanked after his email to the introducer", async () => {
        const { toni, jerry } = await offered();
        await meeting([jerry.id], daysAgo(1));
        expect((await map()).links[0].status).toMatchObject({
          key: "thank_owed",
          date: dayInNewYork(daysAgo(1)),
        });
        await message(toni.id, toToni(new Date()));
        expect((await map()).links[0].status).toMatchObject({
          key: "thanked",
          date: dayInNewYork(),
        });
      });

      it("counts only an email sent to the introducer as the thank-you", async () => {
        const { toni, jerry } = await offered();
        await meeting([jerry.id], daysAgo(2));
        const status = async () => (await map()).links[0].status;
        // His follow-up to Jerry on the thread Toni is in, and Toni's own
        // email to him: neither is a thank-you.
        await message(toni.id, {
          direction: "out",
          sentAt: daysAgo(1),
          to: ["jerry@example.org"],
          also: [jerry.id],
        });
        await message(toni.id, {
          direction: "in",
          sentAt: daysAgo(1),
          to: ["toni@example.org"],
        });
        expect(await status()).toMatchObject({ key: "thank_owed" });
        // Toni among the recipients, at any address of hers: it is.
        await pool.query(
          "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES ($1,$2,'email','toni@home.example','manual')",
          [A, toni.id],
        );
        await message(toni.id, {
          direction: "out",
          sentAt: new Date(),
          to: ["jerry@example.org", "toni@home.example"],
          also: [jerry.id],
        });
        expect(await status()).toEqual({
          key: "thanked",
          date: dayInNewYork(),
        });
      });

      it("doesn't count a cancelled meeting, a meeting he never accepted, or an automatic reply", async () => {
        const { toni, jerry } = await offered();
        await meeting([jerry.id], daysAgo(1), { status: "cancelled" });
        expect((await map()).links[0].status).toMatchObject({ key: "offered" });
        await meeting([jerry.id], daysAgo(1), { eligible: false });
        expect((await map()).links[0].status).toMatchObject({ key: "offered" });
        await meeting([jerry.id], daysAgo(2));
        await message(toni.id, toToni(new Date(), "out_of_office"));
        expect((await map()).links[0].status).toMatchObject({
          key: "thank_owed",
        });
      });

      it("doesn't count a meeting that hasn't ended yet", async () => {
        const { jerry } = await offered();
        await meeting([jerry.id], new Date(Date.now() + 3_600_000));
        expect((await map()).links[0].status).toMatchObject({ key: "offered" });
      });

      it("counts a logged call as having met", async () => {
        const { jerry } = await offered();
        await asA(() =>
          logActivity({
            kind: "call",
            occurred_at: daysAgo(1).toISOString(),
            body_text: "Talked about the program.",
            person_ids: [jerry.id],
          }),
        );
        expect((await map()).links[0].status).toMatchObject({
          key: "thank_owed",
        });
      });

      it("counts the introducer being in the meeting as thanked", async () => {
        const { toni, jerry } = await offered();
        await meeting([toni.id, jerry.id], daysAgo(1));
        expect((await map()).links[0].status).toMatchObject({
          key: "thanked",
          date: dayInNewYork(daysAgo(1)),
        });
      });

      it("ignores contact from before the offer", async () => {
        const { jerry } = await offered();
        await message(jerry.id, { direction: "in", sentAt: daysAgo(10) });
        await meeting([jerry.id], daysAgo(9));
        expect((await map()).links[0].status).toMatchObject({ key: "offered" });
        await message(jerry.id, { direction: "in", sentAt: daysAgo(1) });
        expect((await map()).links[0].status).toMatchObject({
          key: "introduced",
          date: dayInNewYork(daysAgo(1)),
        });
      });

      it("keeps another user's links out", async () => {
        await offered();
        expect((await map()).links).toHaveLength(1);
        const theirs = await runAsUser(B, mapData);
        expect(theirs).toEqual({
          people: [],
          links: [],
          reading: { state: "off", left: 0 },
        });
      });
    });

    describe("changing, removing and undoing lines", () => {
      const edit = (id: string, input: unknown) =>
        asA(() => editLink(id, input));

      it("holds his stage against what Motion already knew, until something later happens", async () => {
        const { jerry, link_id } = await offered();
        await offeredOn(link_id, addDays(dayInNewYork(), -5));
        await message(jerry.id, { direction: "in", sentAt: daysAgo(2) });
        expect((await map()).links[0].status).toMatchObject({
          key: "introduced",
        });
        await edit(link_id, { stage: "offered" });
        expect((await map()).links[0].status).toMatchObject({ key: "offered" });
        await message(jerry.id, {
          direction: "in",
          sentAt: new Date(Date.now() + 1000),
        });
        expect((await map()).links[0].status).toMatchObject({
          key: "introduced",
        });
      });

      const saved = async (id: string) =>
        (
          await pool.query(
            "SELECT stage,offered_on::text,introduced_on::text,met_on::text,stage_set_at,thanked,thanked_on::text FROM crm_person_links WHERE id=$1",
            [id],
          )
        ).rows[0];

      it("reports the stage a line's status implies", async () => {
        const { toni, jerry, link_id } = await offered();
        const stages = async () =>
          Object.fromEntries(
            (await map()).links.map((l) => [l.id, l.effective_stage]),
          );
        const ann = await person("Ann Lee");
        const { link_id: asking } = await link({
          kind: "intro",
          from: { id: toni.id },
          to: { id: ann.id },
          stage: "asking",
        });
        const { link_id: knows } = await link({
          kind: "knows",
          from: { id: toni.id },
          to: { id: ann.id },
        });
        expect(await stages()).toEqual({
          [link_id]: "offered",
          [asking]: "asking",
          [knows]: null,
        });
        // An email with him makes it Introduced; a meeting, Met; his email
        // to Toni after it, Thanked, which is still Met.
        await message(jerry.id, { direction: "in", sentAt: daysAgo(2) });
        expect((await stages())[link_id]).toBe("introduced");
        await meeting([jerry.id], daysAgo(1));
        expect((await stages())[link_id]).toBe("met");
        await message(toni.id, toToni(new Date()));
        expect((await stages())[link_id]).toBe("met");
        // The stage saved never moved.
        expect((await saved(link_id)).stage).toBe("offered");
      });

      it("stays Thanked when he marks Met a line that already reads Thanked", async () => {
        const { toni, jerry, link_id } = await offered();
        await meeting([jerry.id], daysAgo(2));
        await message(toni.id, toToni(daysAgo(1)));
        const thanked = { key: "thanked", date: dayInNewYork(daysAgo(1)) };
        expect((await map()).links[0].status).toEqual(thanked);
        await edit(link_id, { stage: "met" });
        expect((await map()).links[0].status).toEqual(thanked);
        // Nothing about its dates changed, and nothing Motion knew is set aside.
        expect(await saved(link_id)).toMatchObject({
          stage: "met",
          met_on: null,
          stage_set_at: null,
        });
      });

      it("dates a hand Met with no day by the meeting Motion knows of, not the day the line was added", async () => {
        const { toni, jerry, link_id } = await offered();
        // His reply to the offer, before they met: not a thank-you.
        await message(toni.id, toToni(new Date(Date.now() - 2 * 3_600_000)));
        const metAt = new Date(Date.now() - 3_600_000);
        await meeting([jerry.id], metAt);
        const owed = { key: "thank_owed", date: dayInNewYork(metAt) };
        expect((await map()).links[0].status).toEqual(owed);
        await edit(link_id, { stage: "met" });
        expect((await map()).links[0].status).toEqual(owed);
      });

      it("keeps a derived Met, and what is owed, when he edits a date", async () => {
        const { jerry, link_id } = await offered();
        await meeting([jerry.id], daysAgo(1));
        const owed = { key: "thank_owed", date: dayInNewYork(daysAgo(1)) };
        expect((await map()).links[0].status).toEqual(owed);
        await edit(link_id, { introduced_on: addDays(dayInNewYork(), -2) });
        await edit(link_id, { offered_on: addDays(dayInNewYork(), -4) });
        expect((await map()).links[0]).toMatchObject({
          status: owed,
          effective_stage: "met",
          introduced_on: addDays(dayInNewYork(), -2),
          offered_on: addDays(dayInNewYork(), -4),
        });
        await edit(link_id, { thanked: "yes" });
        await edit(link_id, { thanked: null });
        expect((await map()).links[0].status).toEqual(owed);
        expect((await saved(link_id)).stage_set_at).toBeNull();
      });

      it("makes his Met date count on a line Motion already reads as Met", async () => {
        const { toni, jerry, link_id } = await offered();
        await offeredOn(link_id, addDays(dayInNewYork(), -9));
        // They met five days ago, he thanked Toni three days ago, and the
        // calendar meeting Motion knows of was only yesterday.
        await message(toni.id, toToni(daysAgo(3)));
        await meeting([jerry.id], daysAgo(1));
        expect((await map()).links[0].status).toMatchObject({
          key: "thank_owed",
        });
        await edit(link_id, { met_on: addDays(dayInNewYork(), -5) });
        expect(await saved(link_id)).toMatchObject({
          stage: "met",
          stage_set_at: null,
        });
        expect((await map()).links[0].status).toEqual({
          key: "thanked",
          date: dayInNewYork(daysAgo(3)),
        });
      });

      it("holds a backward change until a later email or meeting", async () => {
        const { jerry, link_id } = await offered();
        await offeredOn(link_id, addDays(dayInNewYork(), -5));
        await meeting([jerry.id], daysAgo(1));
        expect((await map()).links[0]).toMatchObject({
          status: { key: "thank_owed" },
          effective_stage: "met",
        });
        // Met → Offered: what Motion knew is set aside.
        await edit(link_id, { stage: "offered" });
        expect((await map()).links[0]).toMatchObject({
          stage: "offered",
          status: { key: "offered" },
          effective_stage: "offered",
        });
        expect((await saved(link_id)).stage_set_at).toBeInstanceOf(Date);
        // A date edit or a thanked mark afterwards doesn't lift it.
        await edit(link_id, { offered_on: addDays(dayInNewYork(), -6) });
        expect((await map()).links[0].status).toMatchObject({ key: "offered" });
        // Something later does: an email, then a meeting.
        await message(jerry.id, {
          direction: "in",
          sentAt: new Date(Date.now() + 1000),
        });
        expect((await map()).links[0].status).toMatchObject({
          key: "introduced",
        });
        await new Promise((r) => setTimeout(r, 25));
        await meeting([jerry.id], new Date());
        expect((await map()).links[0].status).toMatchObject({
          key: "thank_owed",
        });
      });

      it("takes back a thank-you he marked by hand when he moves the stage below Met", async () => {
        const { link_id } = await offered();
        await edit(link_id, { stage: "met" });
        await edit(link_id, { thanked: "yes" });
        expect((await map()).links[0]).toMatchObject({
          status: { key: "thanked", date: dayInNewYork() },
          effective_stage: "met",
        });
        // Met → Introduced: the thank-you belonged to the Met he took back.
        await edit(link_id, { stage: "introduced" });
        expect(await saved(link_id)).toMatchObject({
          stage: "introduced",
          met_on: null,
          thanked: null,
          thanked_on: null,
        });
        expect((await map()).links[0]).toMatchObject({
          status: { key: "introduced" },
          effective_stage: "introduced",
        });
      });

      it("takes back a 'not thanked yet' the same way", async () => {
        const { link_id } = await offered();
        await edit(link_id, { stage: "met" });
        await edit(link_id, { thanked: "no" });
        await edit(link_id, { stage: "offered" });
        expect(await saved(link_id)).toMatchObject({
          stage: "offered",
          thanked: null,
          thanked_on: null,
        });
      });

      it("clears the days a backward change leaves behind, and pins nothing on a forward one", async () => {
        const { link_id } = await offered();
        // Forward, twice: no pin, and each stage gets today when it has no day.
        await edit(link_id, { stage: "introduced" });
        expect(await saved(link_id)).toMatchObject({
          stage: "introduced",
          introduced_on: dayInNewYork(),
          stage_set_at: null,
        });
        await pool.query(
          "UPDATE crm_person_links SET introduced_on=$2 WHERE id=$1",
          [link_id, addDays(dayInNewYork(), -2)],
        );
        await edit(link_id, { stage: "met" });
        expect(await saved(link_id)).toMatchObject({
          stage: "met",
          introduced_on: addDays(dayInNewYork(), -2),
          met_on: dayInNewYork(),
          stage_set_at: null,
        });
        // Met → Introduced: the Met day goes, the Introduced day stays.
        await edit(link_id, { stage: "introduced" });
        expect(await saved(link_id)).toMatchObject({
          stage: "introduced",
          introduced_on: addDays(dayInNewYork(), -2),
          met_on: null,
        });
        expect((await saved(link_id)).stage_set_at).toBeInstanceOf(Date);
        // Introduced → You asked: the Introduced day goes too.
        await edit(link_id, { stage: "asked" });
        expect(await saved(link_id)).toMatchObject({
          stage: "asked",
          offered_on: addDays(dayInNewYork(), -3),
          introduced_on: null,
          met_on: null,
        });
        expect((await map()).links[0].status).toMatchObject({ key: "asked" });
      });

      it("doesn't count a Met day in the future until that day", async () => {
        const { link_id } = await offered();
        await edit(link_id, {
          stage: "met",
          met_on: addDays(dayInNewYork(), 2),
        });
        expect((await map()).links[0]).toMatchObject({
          stage: "met",
          met_on: addDays(dayInNewYork(), 2),
          status: { key: "introduced" },
          effective_stage: "introduced",
        });
        // Marked Met again before that day: they have met now.
        await edit(link_id, { stage: "met" });
        expect((await map()).links[0]).toMatchObject({
          met_on: dayInNewYork(),
          status: { key: "thank_owed", date: dayInNewYork() },
          effective_stage: "met",
        });
      });

      it("marks Met by hand with today's day", async () => {
        const { link_id } = await offered();
        await edit(link_id, { stage: "met" });
        const l = (await map()).links[0];
        expect(l.met_on).toBe(dayInNewYork());
        expect(l.status).toMatchObject({ key: "thank_owed" });
      });

      it("marks Met while clearing its day, leaving the day empty", async () => {
        const { link_id } = await offered();
        await expect(
          edit(link_id, { stage: "met", met_on: null }),
        ).resolves.toEqual({ ok: true });
        const saved = (
          await pool.query(
            "SELECT stage,met_on FROM crm_person_links WHERE id=$1",
            [link_id],
          )
        ).rows[0];
        expect(saved).toMatchObject({ stage: "met", met_on: null });
        expect((await map()).links[0].status).toMatchObject({
          key: "thank_owed",
        });
      });

      it("keeps 'not yet' until he changes it", async () => {
        const { toni, link_id } = await offered();
        await edit(link_id, {
          stage: "met",
          met_on: daysAgo(2).toISOString().slice(0, 10),
        });
        await message(toni.id, toToni(daysAgo(1)));
        expect((await map()).links[0].status).toMatchObject({ key: "thanked" });
        await edit(link_id, { thanked: "no" });
        expect((await map()).links[0].status).toMatchObject({
          key: "thank_owed",
        });
        await edit(link_id, { thanked: null });
        expect((await map()).links[0].status).toMatchObject({ key: "thanked" });
        await edit(link_id, { thanked: "yes" });
        expect((await map()).links[0].status).toMatchObject({
          key: "thanked",
          date: dayInNewYork(),
        });
      });

      it("refuses a stage on a knows line and a note on an introduction", async () => {
        const { link_id } = await offered();
        const a = await person("Ann Lee");
        const b = await person("Bo Diaz");
        const { link_id: knows } = await link({
          kind: "knows",
          from: { id: a.id },
          to: { id: b.id },
        });
        await expect(edit(knows, { stage: "met" })).rejects.toMatchObject({
          status: 400,
        });
        await expect(edit(link_id, { note: "hi" })).rejects.toMatchObject({
          status: 400,
        });
        await expect(edit(link_id, {})).rejects.toMatchObject({ status: 400 });
        await edit(knows, { note: "Worked together" });
        expect((await map()).links.find((l) => l.id === knows)?.note).toBe(
          "Worked together",
        );
      });

      it("removes one line and brings it back with Undo", async () => {
        const { link_id: id } = await offered();
        const { undo_id, removed } = await asA(() =>
          removeLinks({ ids: [id] }),
        );
        expect(removed).toBe(1);
        expect((await map()).links).toHaveLength(0);
        await asA(() => undoRemoveLinks(undo_id));
        expect((await map()).links).toHaveLength(1);
        expect(await asA(() => undoRemoveLinks(undo_id))).toEqual({
          ok: true,
          replayed: true,
        });
      });

      it("removes every line that touches a person, and leaves the people in the CRM", async () => {
        const toni = await person("Toni Merriman");
        const [x, y, z] = [
          await person("Xan One"),
          await person("Yu Two"),
          await person("Zed Three"),
        ];
        await link({ kind: "intro", from: { id: toni.id }, to: { id: x.id } });
        await link({ kind: "intro", from: { id: y.id }, to: { id: toni.id } });
        await link({ kind: "knows", from: { id: toni.id }, to: { id: z.id } });
        const other = await link({
          kind: "knows",
          from: { id: x.id },
          to: { id: y.id },
        });
        const { removed } = await asA(() =>
          removeLinks({ person_id: toni.id }),
        );
        expect(removed).toBe(3);
        expect((await map()).links.map((l) => l.id)).toEqual([other.link_id]);
        const left = await pool.query(
          "SELECT count(*)::int AS n FROM crm_people WHERE user_id=$1 AND archived_at IS NULL",
          [A],
        );
        expect(left.rows[0].n).toBe(4);
      });

      it("refuses to change a removed line, and a stranger's undo", async () => {
        const { link_id: id } = await offered();
        const { undo_id } = await asA(() => removeLinks({ ids: [id] }));
        await expect(edit(id, { stage: "met" })).rejects.toMatchObject({
          status: 404,
        });
        await expect(
          runAsUser(B, () => undoRemoveLinks(undo_id)),
        ).rejects.toMatchObject({ status: 404 });
      });
    });

    describe("merging and deleting people", () => {
      const merge = (keep_id: string, remove_id: string) =>
        asA(() => mergeRecords({ kind: "people", keep_id, remove_id }));
      const rows = async () =>
        (
          await pool.query(
            "SELECT kind,from_person_id,to_person_id,stage,offered_on::text,introduced_on::text,met_on::text,source,removed_at FROM crm_person_links WHERE user_id=$1 ORDER BY kind",
            [A],
          )
        ).rows;

      /** Toni and two records for Cole: one typed as a name, one with his address. */
      async function twoColes() {
        const toni = await person("Toni Merriman", "toni@example.org");
        const nameOnly = await person("Cole Ashby");
        const real = await asA(() =>
          createRecord("people", {
            name: "Cole Ashby",
            identities: [{ kind: "email", value: "cole@example.org" }],
            same_name: "new",
          }),
        );
        return { toni, nameOnly, real };
      }

      it("moves a merged person's lines to the record that's kept", async () => {
        const { toni, nameOnly, real } = await twoColes();
        await link({
          kind: "intro",
          from: { id: toni.id },
          to: { id: nameOnly.id },
        });
        await merge(real.id, nameOnly.id);
        const { links } = await map();
        expect(links).toHaveLength(1);
        expect(links[0]).toMatchObject({ from: toni.id, to: real.id });
        const left = await pool.query(
          "SELECT count(*)::int AS n FROM crm_person_links WHERE from_person_id=$1 OR to_person_id=$1",
          [nameOnly.id],
        );
        expect(left.rows[0].n).toBe(0);
      });

      it("collapses two lines that become the same pair: further stage, earlier dates", async () => {
        const { toni, nameOnly, real } = await twoColes();
        const offer = await link({
          kind: "intro",
          from: { id: toni.id },
          to: { id: nameOnly.id },
        });
        await offeredOn(offer.link_id, "2026-10-20");
        const intro = await link({
          kind: "intro",
          from: { id: toni.id },
          to: { id: real.id },
          stage: "introduced",
        });
        await pool.query(
          "UPDATE crm_person_links SET introduced_on='2026-11-02' WHERE id=$1",
          [intro.link_id],
        );
        // A knows line on each side too, the removed record's taken off the map.
        await link({
          kind: "knows",
          from: { id: toni.id },
          to: { id: nameOnly.id },
          note: "Board of the same nonprofit",
        });
        await link({
          kind: "knows",
          from: { id: toni.id },
          to: { id: real.id },
        });
        await pool.query(
          "UPDATE crm_person_links SET removed_at=now() WHERE kind='knows' AND (from_person_id=$1 OR to_person_id=$1)",
          [nameOnly.id],
        );
        await merge(real.id, nameOnly.id);
        const all = await rows();
        expect(all).toHaveLength(2);
        expect(all[0]).toMatchObject({
          kind: "intro",
          from_person_id: toni.id,
          to_person_id: real.id,
          stage: "introduced",
          offered_on: "2026-10-20",
          introduced_on: "2026-11-02",
          removed_at: null,
        });
        expect(all[1]).toMatchObject({
          kind: "knows",
          from_person_id: [toni.id, real.id].sort()[0],
          to_person_id: [toni.id, real.id].sort()[1],
          removed_at: null,
        });
        const { links } = await map();
        expect(links).toHaveLength(2);
        // The knows line he took off gives the live one nothing, its note included.
        expect(links.find((l) => l.kind === "knows")?.note).toBeNull();
      });

      it("lets a stage he set by hand win a collapse", async () => {
        const { toni, nameOnly, real } = await twoColes();
        const mine = await link({
          kind: "intro",
          from: { id: toni.id },
          to: { id: nameOnly.id },
          stage: "introduced",
        });
        // Introduced → Offered by hand: that pins it.
        await asA(() => editLink(mine.link_id, { stage: "offered" }));
        const found = await link({
          kind: "intro",
          from: { id: toni.id },
          to: { id: real.id },
          stage: "introduced",
        });
        await pool.query(
          "UPDATE crm_person_links SET source='ai' WHERE id=$1",
          [found.link_id],
        );
        await merge(real.id, nameOnly.id);
        const all = await rows();
        expect(all).toHaveLength(1);
        // The Introduced day he took back stays gone.
        expect(all[0]).toMatchObject({
          from_person_id: toni.id,
          to_person_id: real.id,
          stage: "offered",
          introduced_on: null,
          source: "user",
        });
      });

      describe("a collapse with a line he took off the map", () => {
        const dated = (id: string, sql: string) =>
          pool.query(`UPDATE crm_person_links SET ${sql} WHERE id=$1`, [id]);
        const names = async () =>
          (
            await pool.query<{ found_names: string[] }>(
              "SELECT found_names FROM crm_person_links WHERE user_id=$1",
              [A],
            )
          ).rows.map((r) => r.found_names);
        /** One line further along, taken off the map; one live offer. */
        async function removedAndLive(removedTo: string, liveTo: string, toni: string) {
          const removed = await link({
            kind: "intro",
            from: { id: toni },
            to: { id: removedTo },
            stage: "met",
          });
          await dated(
            removed.link_id,
            "offered_on='2026-10-01',introduced_on='2026-10-05',met_on='2026-10-09',thanked='yes',thanked_on='2026-10-10',source='ai',found_names='{cole}',removed_at=now()",
          );
          const live = await link({
            kind: "intro",
            from: { id: toni },
            to: { id: liveTo },
          });
          await dated(live.link_id, "offered_on='2026-11-10',found_names='{cole ashby}'");
          return { removed, live };
        }
        const liveOffer = {
          stage: "offered",
          offered_on: "2026-11-10",
          introduced_on: null,
          met_on: null,
          source: "user",
          removed_at: null,
        };

        it("keeps the live line's stage and dates when the removed one moves onto it", async () => {
          const { toni, nameOnly, real } = await twoColes();
          await removedAndLive(nameOnly.id, real.id, toni.id);
          await merge(real.id, nameOnly.id);
          const all = await rows();
          expect(all).toHaveLength(1);
          expect(all[0]).toMatchObject({ ...liveOffer, to_person_id: real.id });
          // Only the names it was found under come across.
          expect(await names()).toEqual([["cole", "cole ashby"]]);
          expect((await map()).links[0]).toMatchObject({
            thanked: null,
            status: { key: "offered" },
          });
        });

        it("keeps them when the live one moves onto the removed one", async () => {
          const { toni, nameOnly, real } = await twoColes();
          await removedAndLive(real.id, nameOnly.id, toni.id);
          await merge(real.id, nameOnly.id);
          const all = await rows();
          expect(all).toHaveLength(1);
          expect(all[0]).toMatchObject({ ...liveOffer, to_person_id: real.id });
          expect(await names()).toEqual([["cole", "cole ashby"]]);
        });

        it("stays off the map when both were removed", async () => {
          const { toni, nameOnly, real } = await twoColes();
          const { live } = await removedAndLive(nameOnly.id, real.id, toni.id);
          await dated(live.link_id, "removed_at=now()");
          await merge(real.id, nameOnly.id);
          const all = await rows();
          expect(all).toHaveLength(1);
          expect(all[0]).toMatchObject({ stage: "met", to_person_id: real.id });
          expect(all[0].removed_at).toBeInstanceOf(Date);
          expect((await map()).links).toEqual([]);
        });
      });

      it("never lets the other line's dates override a stage he set back", async () => {
        const { toni, nameOnly, real } = await twoColes();
        const mine = await link({
          kind: "intro",
          from: { id: toni.id },
          to: { id: nameOnly.id },
          stage: "met",
        });
        // Met → Introduced by hand: pinned, the Met day cleared.
        await asA(() => editLink(mine.link_id, { stage: "introduced" }));
        await pool.query(
          "UPDATE crm_person_links SET introduced_on='2026-11-02' WHERE id=$1",
          [mine.link_id],
        );
        const found = await link({
          kind: "intro",
          from: { id: toni.id },
          to: { id: real.id },
          stage: "met",
        });
        await pool.query(
          "UPDATE crm_person_links SET offered_on='2026-10-01',introduced_on='2026-10-30',met_on='2026-11-09',source='ai' WHERE id=$1",
          [found.link_id],
        );
        await merge(real.id, nameOnly.id);
        const all = await rows();
        expect(all).toHaveLength(1);
        // His Introduced day stands though the other's is earlier; the Met
        // day he took back doesn't return; the offer he had no day for is
        // filled in.
        expect(all[0]).toMatchObject({
          to_person_id: real.id,
          stage: "introduced",
          offered_on: "2026-10-01",
          introduced_on: "2026-11-02",
          met_on: null,
        });
      });

      it("drops a line that would join a person to themselves", async () => {
        const [ann, bo] = [await person("Ann Lee"), await person("Bo Diaz")];
        await link({ kind: "knows", from: { id: ann.id }, to: { id: bo.id } });
        await link({ kind: "intro", from: { id: bo.id }, to: { id: ann.id } });
        await merge(ann.id, bo.id);
        expect(await rows()).toHaveLength(0);
        expect((await map()).links).toHaveLength(0);
      });

      it("keeps a knows line smaller id first after a merge", async () => {
        // The removed record sorts first, the kept one last, so the line flips.
        const [removed, other, kept] = [
          await person("Ann Lee"),
          await person("Bo Diaz"),
          await person("Cy Young"),
        ]
          .map((p) => p.id)
          .sort();
        await link({ kind: "knows", from: { id: removed }, to: { id: other } });
        await merge(kept, removed);
        const all = await rows();
        expect(all).toHaveLength(1);
        expect(all[0]).toMatchObject({
          kind: "knows",
          from_person_id: other,
          to_person_id: kept,
        });
      });

      it("takes a deleted person's lines off the map and returns them with Undo", async () => {
        const { jerry } = await offered();
        await asA(() => deleteRecords("people", { ids: [jerry.id] }));
        expect((await map()).links).toHaveLength(0);
        await asA(() => restoreRecords("people", { ids: [jerry.id] }));
        expect((await map()).links).toHaveLength(1);
      });
    });
    describe("the sorter flags an introduction", () => {
      const sorted: Classification = {
        is_business: true,
        latest_message_kind: "human",
        relationship: "prospect",
        summary: "Asked about a meeting",
        label: "Meeting request",
        needs_reply: true,
        followup_needed: true,
        cold_pitch: false,
        has_introduction: false,
        wait_until: null,
        wait_reason: null,
        date_needs_review: false,
        not_interested: false,
        people: [],
        deal: { deal_id: null, confidence: "low" },
        stage_change: { to_stage: null, reason: null, confidence: "low" },
      };
      const reads = async () =>
        (
          await pool.query(
            "SELECT conversation_id, origin, status, attempts FROM crm_intro_reads WHERE user_id=$1 ORDER BY created_at",
            [A],
          )
        ).rows;
      /** A conversation with one inbound email, ready for an answer. */
      async function seeded() {
        const who = await person(
          `Sam Stranger ${++made}`,
          `sam${made}@stranger.example`,
        );
        // A stranger is someone only the sync made, with no company of the user's.
        await pool.query(
          "UPDATE crm_people SET source='sync',locked_fields='{}',company_id=NULL WHERE user_id=$1 AND id=$2",
          [A, who.id],
        );
        const id = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_conversations(user_id,channel,external_id) VALUES ($1,'email',$2) RETURNING id",
            [A, `thread-${++made}`],
          )
        ).rows[0].id;
        await pool.query(
          "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES ($1,$2,$3)",
          [A, id, who.id],
        );
        await pool.query(
          "INSERT INTO crm_messages(user_id,conversation_id,channel,external_id,direction,sent_at,from_value,message_kind,source_version) VALUES ($1,$2,'email',$3,'in',now(),'sam@stranger.example','human','test')",
          [A, id, `message-${made}`],
        );
        return id;
      }
      let owner = "";
      beforeEach(() => {
        owner = "";
      });
      async function apply(id: string, result: Classification) {
        if (!owner) {
          await pool.query(
            "INSERT INTO crm_settings(user_id) VALUES ($1) ON CONFLICT DO NOTHING",
            [A],
          );
          await pool.query(
            "UPDATE crm_settings SET sync_enabled=true,test_drive_done_at=now() WHERE user_id=$1",
            [A],
          );
          owner = (await asA(claimSyncLease))!.owner;
        }
        const revision = (
          await pool.query<{ revision: number }>(
            "SELECT revision FROM crm_conversations WHERE user_id=$1 AND id=$2",
            [A, id],
          )
        ).rows[0].revision;
        return asA(() =>
          applyClassification(owner, id, revision, result, "hash", 1),
        );
      }

      it("queues a flagged conversation for the reader, once", async () => {
        const id = await seeded();
        expect(await apply(id, { ...sorted, has_introduction: true })).toBe(
          true,
        );
        expect(await reads()).toEqual([
          {
            conversation_id: id,
            origin: "flag",
            status: "pending",
            attempts: 0,
          },
        ]);
        await apply(id, { ...sorted, has_introduction: true });
        expect(await reads()).toHaveLength(1);
      });

      it("doesn't queue an unflagged conversation or a filtered pitch", async () => {
        const id = await seeded();
        await apply(id, sorted);
        expect(await reads()).toEqual([]);
        const pitched = await seeded();
        await apply(pitched, {
          ...sorted,
          relationship: "vendor",
          cold_pitch: true,
          has_introduction: true,
        });
        expect(
          (
            await pool.query(
              "SELECT pitch FROM crm_conversations WHERE user_id=$1 AND id=$2",
              [A, pitched],
            )
          ).rows[0].pitch,
        ).toBe("filtered");
        expect(await reads()).toEqual([]);
      });

      it("sends a read conversation back to pending when it is flagged again", async () => {
        const id = await seeded();
        await apply(id, { ...sorted, has_introduction: true });
        await pool.query(
          "UPDATE crm_intro_reads SET status='done',attempts=2,origin='lookback',last_error='x' WHERE user_id=$1",
          [A],
        );
        await apply(id, { ...sorted, has_introduction: true });
        expect(await reads()).toEqual([
          {
            conversation_id: id,
            origin: "lookback",
            status: "pending",
            attempts: 0,
          },
        ]);
      });
    });

    describe("judging and applying what the reader found", () => {
      const thread: IntroThread = {
        addresses: ["toni@example.org", "a@goamaru.com", "cole@kla.org"],
        entries: [
          { name: "Toni Merriman", email: "toni@example.org" },
          { name: "Ari", email: "a@goamaru.com" },
          { name: "", email: "cole@kla.org" },
        ],
        userEmails: ["a@goamaru.com"],
        userName: "Ari Navarro",
        // What the reader was given, as the gate reads it: small letters,
        // single spaces. It names everyone these tests have the reader find.
        text: [
          "intros toni merriman <toni@example.org> ari <a@goamaru.com>",
          "ari, meet jerry rourke and nina park of colby, sam lee at acme, cole ashby,",
          "beth, liz, ann lee, hal hidden, nev never, una locked, del deleted,",
          "pat personal, nev else, bo blocked, su sub. notifications. me.",
        ].join(" "),
      };
      const f = (over: Partial<FoundIntro> = {}): FoundIntro => ({
        introducer_email: "toni@example.org",
        introduced_name: "Jerry Rourke",
        introduced_email: null,
        introduced_company: null,
        stage: "offered",
        ...over,
      });
      const first = daysAgo(5);
      const last = daysAgo(1);
      let lease: { owner: string };
      let toni: { id: string };
      let cole: { id: string };
      let conv: { id: string; external_id: string };

      const conversationRow = async (id: string) =>
        (await pool.query("SELECT * FROM crm_conversations WHERE id=$1", [id]))
          .rows[0];
      /** An email conversation with one human message, these people in it. */
      async function introConversation(personIds: string[]) {
        const row = (
          await pool.query<{ id: string; external_id: string }>(
            "INSERT INTO crm_conversations(user_id,channel,external_id,first_message_at,last_message_at,message_count) VALUES ($1,'email',$2,$3,$4,1) RETURNING id,external_id",
            [A, `thread-${++made}`, first, last],
          )
        ).rows[0];
        await pool.query(
          "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) SELECT $1,$2,unnest($3::uuid[])",
          [A, row.id, personIds],
        );
        await pool.query(
          "INSERT INTO crm_messages(user_id,conversation_id,channel,external_id,direction,sent_at,from_value,message_kind,source_version) VALUES ($1,$2,'email',$3,'in',$4,'toni@example.org','human','test')",
          [A, row.id, `message-${made}`, last],
        );
        return row;
      }
      /** Rows an address could make: questions, identities, company domains. */
      const sideRows = async () =>
        (
          await pool.query(
            `SELECT (SELECT count(*)::int FROM crm_review_items WHERE user_id=$1) AS review_items,
                    (SELECT count(*)::int FROM crm_person_identities WHERE user_id=$1) AS identities,
                    (SELECT count(*)::int FROM crm_company_domains WHERE user_id=$1) AS company_domains`,
            [A],
          )
        ).rows[0];
      /** Every apply in these tests also checks it wrote none of sideRows. */
      const apply = async (
        found: FoundIntro[],
        id = conv.id,
        over: Partial<IntroThread> = {},
      ) => {
        const before = await sideRows();
        const r = await asA(() =>
          applyIntroductions(lease.owner, id, found, { ...thread, ...over }),
        );
        expect(await sideRows()).toEqual(before);
        return r;
      };
      const judge = (found: FoundIntro, over: Partial<IntroThread> = {}) =>
        asA(() =>
          withCrmTransaction((c, u) =>
            judgeIntroduction(c, u, found, {
              ...thread,
              conversationId: conv.id,
              ...over,
            }),
          ),
        );
      const peopleCount = async () =>
        (
          await pool.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM crm_people WHERE user_id=$1",
            [A],
          )
        ).rows[0].n;
      const hide = (id: string, reason: string, locked = false) =>
        pool.query(
          `UPDATE crm_people SET hidden=true,hidden_reason=$2${locked ? ",locked_fields=array_append(locked_fields,'hidden')" : ""} WHERE id=$1`,
          [id, reason],
        );

      beforeEach(async () => {
        await pool.query(
          "INSERT INTO crm_settings(user_id,sync_enabled,test_drive_done_at) VALUES ($1,true,now()) ON CONFLICT (user_id) DO UPDATE SET sync_enabled=true,test_drive_done_at=now()",
          [A],
        );
        lease = (await asA(claimSyncLease))!;
        toni = await person("Toni Merriman", "toni@example.org");
        cole = await person("Cole Ashby", "cole@kla.org");
        conv = await introConversation([toni.id, cole.id]);
      });

      it("adds an introduction between two people the CRM has, found in email", async () => {
        const r = await apply([
          f({
            introduced_name: "Cole Ashby",
            introduced_email: "cole@kla.org",
            stage: "introduced",
          }),
        ]);
        expect(r).toEqual({ added: 1, moved: 0, skipped: 0 });
        expect((await map()).links[0]).toMatchObject({
          from: toni.id,
          to: cole.id,
          stage: "introduced",
          introduced_on: dayInNewYork(first),
          offered_on: null,
          source: "ai",
          thread_id: conv.external_id,
        });
      });

      it("skips an introducer who isn't in the conversation or is the user (Review Focus 3)", async () => {
        for (const introducer_email of ["stranger@else.com", "a@goamaru.com"])
          expect(await apply([f({ introducer_email })])).toEqual({
            added: 0,
            moved: 0,
            skipped: 1,
          });
        expect((await map()).links).toHaveLength(0);
      });

      it("judges without writing anything", async () => {
        const before = await peopleCount();
        const verdict = await asA(() =>
          withCrmTransaction((c, u) =>
            judgeIntroduction(
              c,
              u,
              f({
                introduced_name: " Jerry Rourke ",
                introduced_company: "Colby",
              }),
              thread,
            ),
          ),
        );
        expect(verdict).toEqual({
          ok: true,
          introducer: toni.id,
          introduced: { name: "Jerry Rourke", company: "Colby" },
          stage: "offered",
        });
        expect(await peopleCount()).toBe(before);
      });

      it("puts a full name on the one person who has it", async () => {
        const jerry = await person("Jerry Rourke");
        const before = await peopleCount();
        expect(await apply([f({ introduced_name: "jerry  rourke" })])).toEqual({
          added: 1,
          moved: 0,
          skipped: 0,
        });
        expect((await map()).links[0]).toMatchObject({
          from: toni.id,
          to: jerry.id,
          stage: "offered",
          offered_on: dayInNewYork(first),
        });
        expect(await peopleCount()).toBe(before);
      });

      it("makes a name-only person for a one-word name, a name nobody has, or a name two people have", async () => {
        const beth = await person("Beth");
        const sams = [
          await person("Sam Lee"),
          await asA(() =>
            createRecord("people", { name: "Sam Lee", same_name: "new" }),
          ),
        ];
        const r = await apply([
          f({ introduced_name: "Beth" }),
          f({ introduced_name: "Sam Lee" }),
          f({ introduced_name: "Nina Park", introduced_company: "Colby" }),
        ]);
        expect(r).toEqual({ added: 3, moved: 0, skipped: 0 });
        const data = await map();
        const known = [beth.id, ...sams.map((s) => s.id)];
        expect(data.links.every((l) => !known.includes(l.to))).toBe(true);
        const added = data.people
          .filter((p) => p.id !== toni.id)
          .map((p) => [p.name, p.company_name, p.name_only]);
        expect(added).toEqual([
          ["Beth", null, true],
          ["Nina Park", "Colby", true],
          ["Sam Lee", null, true],
        ]);
      });

      it("refuses the user as the person introduced, by name", async () => {
        const before = await peopleCount();
        for (const introduced_name of ["Ari Navarro", " ari  NAVARRO "])
          expect(
            await judge(f({ introduced_name }), {
              text: `${thread.text} ari navarro`,
            }),
          ).toEqual({ ok: false, reason: "is_user" });
        expect(
          await apply([f({ introduced_name: "Ari Navarro" })], conv.id, {
            text: `${thread.text} ari navarro`,
          }),
        ).toEqual({ added: 0, moved: 0, skipped: 1 });
        expect(await peopleCount()).toBe(before);
        // His first name alone is too likely to be him to draw.
        for (const introduced_name of ["Ari", "ARI"])
          expect(await judge(f({ introduced_name }))).toEqual({
            ok: false,
            reason: "is_user",
          });
        // A longer name that only starts with his is someone else.
        expect(
          await judge(f({ introduced_name: "Ari Lindqvist" }), {
            text: `${thread.text} ari lindqvist`,
          }),
        ).toMatchObject({ ok: true, introduced: { name: "Ari Lindqvist" } });
        // Someone else's name, and a user whose name Motion doesn't have.
        expect(await judge(f({}))).toMatchObject({ ok: true });
        expect(
          await judge(f({ introduced_name: "Ari Navarro" }), {
            userName: null,
            text: `${thread.text} ari navarro`,
          }),
        ).toMatchObject({ ok: true });
      });

      it("refuses a name that isn't in what the reader was given, and drops a company that isn't", async () => {
        const text =
          "intro toni merriman <toni@example.org> ari, meet jerry rourke of colby college.";
        expect(
          await judge(
            f({
              introduced_name: " Jerry  ROURKE ",
              introduced_company: "Colby  college",
            }),
            { text },
          ),
        ).toMatchObject({
          ok: true,
          introduced: { name: "Jerry  ROURKE", company: "Colby  college" },
        });
        // A name only the reader's answer holds.
        expect(
          await judge(f({ introduced_name: "Dana Wu" }), { text }),
        ).toEqual({ ok: false, reason: "not_in_text" });
        // A company that isn't there is left off; the person still goes on.
        expect(
          await judge(f({ introduced_company: "Genvia" }), { text }),
        ).toMatchObject({
          ok: true,
          introduced: { name: "Jerry Rourke", company: null },
        });
        // Longer than a name is, even when the text holds it.
        const long = "x".repeat(121);
        expect(
          await judge(f({ introduced_name: long }), { text: `${text} ${long}` }),
        ).toEqual({ ok: false, reason: "not_in_text" });
        expect(
          await judge(f({ introduced_name: long.slice(1) }), {
            text: `${text} ${long}`,
          }),
        ).toMatchObject({ ok: true });
        const before = await peopleCount();
        expect(
          await apply([f({ introduced_name: "Dana Wu" })], conv.id, { text }),
        ).toEqual({ added: 0, moved: 0, skipped: 1 });
        expect(await peopleCount()).toBe(before);
      });

      it("moves an offer forward and never back", async () => {
        expect(await apply([f({})])).toEqual({
          added: 1,
          moved: 0,
          skipped: 0,
        });
        expect(await apply([f({ stage: "introduced" })])).toEqual({
          added: 0,
          moved: 1,
          skipped: 0,
        });
        const moved = (await map()).links[0];
        expect(moved).toMatchObject({
          stage: "introduced",
          offered_on: dayInNewYork(first),
          introduced_on: dayInNewYork(last),
        });
        expect(await apply([f({ stage: "offered" })])).toEqual({
          added: 0,
          moved: 0,
          skipped: 1,
        });
        expect((await map()).links[0]).toEqual(moved);
      });

      it("leaves a stage he set back alone until a later email", async () => {
        await apply([f({ stage: "introduced" })]);
        const id = (await map()).links[0].id;
        // Introduced → Offered by hand: that holds.
        await asA(() => editLink(id, { stage: "offered" }));
        expect(await apply([f({ stage: "introduced" })])).toEqual({
          added: 0,
          moved: 0,
          skipped: 1,
        });
        expect((await map()).links[0].stage).toBe("offered");
        await pool.query(
          "UPDATE crm_conversations SET last_message_at=now()+interval '1 minute' WHERE id=$1",
          [conv.id],
        );
        expect(await apply([f({ stage: "introduced" })])).toEqual({
          added: 0,
          moved: 1,
          skipped: 0,
        });
        expect((await map()).links[0].stage).toBe("introduced");
      });

      it("doesn't add back a line he removed", async () => {
        await apply([f({})]);
        const id = (await map()).links[0].id;
        await asA(() => removeLinks({ ids: [id] }));
        expect(
          await asA(() =>
            withCrmTransaction((c, u) =>
              judgeIntroduction(c, u, f({ stage: "introduced" }), thread),
            ),
          ),
        ).toEqual({ ok: false, reason: "removed" });
        expect(await apply([f({ stage: "introduced" })])).toEqual({
          added: 0,
          moved: 0,
          skipped: 1,
        });
        expect((await map()).links).toHaveLength(0);
      });

      it("never adds someone he hid or put on Never track, and shows a person judged personal", async () => {
        const hal = await person("Hal Hidden", "hal@example.org");
        const nev = await person("Nev Never", "nev@example.org");
        const una = await person("Una Locked", "una@example.org");
        const del = await person("Del Deleted", "del@example.org");
        const pat = await person("Pat Personal", "pat@example.org");
        await hide(hal.id, "user");
        await hide(nev.id, "never_track");
        await hide(una.id, "unclassified", true);
        await pool.query(
          "UPDATE crm_people SET archived_at=now() WHERE id=$1",
          [del.id],
        );
        await hide(pat.id, "personal");
        const r = await apply(
          [hal, nev, una, del, pat].map((_, i) =>
            f({
              introduced_name: [
                "Hal Hidden",
                "Nev Never",
                "Una Locked",
                "Del Deleted",
                "Pat Personal",
              ][i],
              introduced_email:
                ["hal", "nev", "una", "del", "pat"][i] + "@example.org",
            }),
          ),
        );
        expect(r).toEqual({ added: 1, moved: 0, skipped: 4 });
        expect((await map()).links.map((l) => l.to)).toEqual([pat.id]);
        const shown = (
          await pool.query(
            "SELECT id,hidden,hidden_reason,archived_at IS NOT NULL AS archived FROM crm_people WHERE id=ANY($1::uuid[]) ORDER BY name",
            [[hal.id, nev.id, una.id, del.id, pat.id]],
          )
        ).rows;
        expect(shown).toEqual([
          { id: del.id, hidden: false, hidden_reason: null, archived: true },
          { id: hal.id, hidden: true, hidden_reason: "user", archived: false },
          {
            id: nev.id,
            hidden: true,
            hidden_reason: "never_track",
            archived: false,
          },
          { id: pat.id, hidden: false, hidden_reason: null, archived: false },
          {
            id: una.id,
            hidden: true,
            hidden_reason: "unclassified",
            archived: false,
          },
        ]);
        // A namesake he hid is not matched by name either.
        expect(await apply([f({ introduced_name: "Hal Hidden" })])).toEqual({
          added: 0,
          moved: 0,
          skipped: 1,
        });
      });

      it("skips a machine address and an introduction to the introducer themselves", async () => {
        const before = await peopleCount();
        const r = await apply([
          f({
            introduced_name: "Notifications",
            introduced_email: "no-reply@example.org",
          }),
          f({
            introduced_name: "Toni",
            introduced_email: "TONI@example.org",
          }),
          f({ introduced_name: "Toni Merriman" }),
          f({ introduced_name: "Me", introduced_email: "a@goamaru.com" }),
          f({ introduced_name: "  " }),
        ]);
        expect(r).toEqual({ added: 0, moved: 0, skipped: 5 });
        expect((await map()).links).toHaveLength(0);
        expect(await peopleCount()).toBe(before);
      });

      it("adds nothing from a conversation with someone on Never track in it", async () => {
        await hide(cole.id, "never_track");
        const found = [f({}), f({ introduced_name: "Ann Lee" })];
        expect(await apply(found)).toEqual({
          added: 0,
          moved: 0,
          skipped: found.length,
        });
        // Nor from a filtered pitch, or one with no human message.
        await hide(cole.id, "personal");
        await pool.query(
          "UPDATE crm_conversations SET pitch='filtered' WHERE id=$1",
          [conv.id],
        );
        expect((await apply(found)).skipped).toBe(2);
        await pool.query(
          "UPDATE crm_conversations SET pitch=NULL WHERE id=$1",
          [conv.id],
        );
        await pool.query(
          "UPDATE crm_messages SET message_kind='automated' WHERE conversation_id=$1",
          [conv.id],
        );
        expect((await apply(found)).skipped).toBe(2);
        expect((await map()).links).toHaveLength(0);
      });

      it("reads a one-word name twice as one person and one line", async () => {
        expect(await apply([f({ introduced_name: "Beth" })])).toEqual({
          added: 1,
          moved: 0,
          skipped: 0,
        });
        const people = await peopleCount();
        expect(
          await apply([f({ introduced_name: "Beth", stage: "introduced" })]),
        ).toEqual({ added: 0, moved: 1, skipped: 0 });
        expect(await apply([f({ introduced_name: "beth" })])).toEqual({
          added: 0,
          moved: 0,
          skipped: 1,
        });
        expect(await peopleCount()).toBe(people);
        expect((await map()).links).toHaveLength(1);
      });

      it("doesn't draw a fresh person and line after he removes one found by name", async () => {
        await apply([f({ introduced_name: "Beth" })]);
        const people = await peopleCount();
        const id = (await map()).links[0].id;
        await asA(() => removeLinks({ ids: [id] }));
        expect(await judge(f({ introduced_name: "Beth" }))).toEqual({
          ok: false,
          reason: "removed",
        });
        expect(await apply([f({ introduced_name: "Beth" })])).toEqual({
          added: 0,
          moved: 0,
          skipped: 1,
        });
        expect((await map()).links).toHaveLength(0);
        expect(await peopleCount()).toBe(people);
      });

      it("doesn't make again someone he deleted, found by a one-word or a full name", async () => {
        const jerry = await person("Jerry Rourke");
        await apply([
          f({ introduced_name: "Beth" }),
          f({ introduced_name: "Jerry Rourke" }),
        ]);
        const beth = (await map()).people.find((p) => p.name === "Beth")!;
        await asA(() => deleteRecords("people", { ids: [beth.id, jerry.id] }));
        const people = await peopleCount();
        for (const introduced_name of ["Beth", "Jerry Rourke"])
          expect(await judge(f({ introduced_name }))).toEqual({
            ok: false,
            reason: "hidden_by_user",
          });
        expect(
          await apply([
            f({ introduced_name: "Beth", stage: "introduced" }),
            f({ introduced_name: "Jerry Rourke", stage: "introduced" }),
          ]),
        ).toEqual({ added: 0, moved: 0, skipped: 2 });
        expect(await peopleCount()).toBe(people);
        expect((await map()).links).toHaveLength(0);
      });

      describe("a name with no address, when that person is in the conversation", () => {
        const to = async () => (await map()).links.map((l) => l.to);

        it("is the one person in the conversation with that full name or that first name", async () => {
          // Another Cole Ashby in the CRM: the name alone wouldn't decide.
          await asA(() =>
            createRecord("people", { name: "Cole Ashby", same_name: "new" }),
          );
          const people = await peopleCount();
          for (const introduced_name of ["Cole", " cole ", "cole  ASHBY"])
            expect(await judge(f({ introduced_name }))).toMatchObject({
              ok: true,
              introduced: { id: cole.id },
            });
          expect(
            await apply([f({ introduced_name: "Cole", stage: "introduced" })]),
          ).toEqual({ added: 1, moved: 0, skipped: 0 });
          expect(await peopleCount()).toBe(people);
          expect(await to()).toEqual([cole.id]);
        });

        it("isn't anyone in particular when two there share it, or it is only part of a longer name", async () => {
          const porter = await person("Cole Porter", "porter@example.org");
          await pool.query(
            "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES ($1,$2,$3)",
            [A, conv.id, porter.id],
          );
          // Two Coles in the conversation: a new name-only "Cole", as before.
          expect(await judge(f({ introduced_name: "Cole" }))).toMatchObject({
            ok: true,
            introduced: { name: "Cole" },
          });
          // A full name is matched whole: "Cole Ashby" is still him.
          expect(
            await judge(f({ introduced_name: "Cole Ashby" })),
          ).toMatchObject({ ok: true, introduced: { id: cole.id } });
          // A surname alone isn't a first name.
          expect(await judge(f({ introduced_name: "Ashby" }), {
            text: `${thread.text} ashby`,
          })).toMatchObject({ ok: true, introduced: { name: "Ashby" } });
        });

        it("never takes the introducer for the person introduced, nor someone from another conversation", async () => {
          expect(await judge(f({ introduced_name: "Toni" }), {
            text: `${thread.text} toni`,
          })).toMatchObject({ ok: true, introduced: { name: "Toni" } });
          // Cole isn't in this one.
          const other = await introConversation([toni.id]);
          expect(
            await judge(f({ introduced_name: "Cole" }), {
              conversationId: other.id,
            }),
          ).toMatchObject({ ok: true, introduced: { name: "Cole" } });
          // No conversation given: the name rules alone.
          expect(
            await judge(f({ introduced_name: "Cole" }), {
              conversationId: undefined,
            }),
          ).toMatchObject({ ok: true, introduced: { name: "Cole" } });
        });

        it("applies the usual checks to them", async () => {
          await hide(cole.id, "user");
          expect(await judge(f({ introduced_name: "Cole" }))).toEqual({
            ok: false,
            reason: "hidden_by_user",
          });
          await pool.query(
            "UPDATE crm_people SET hidden=false,hidden_reason=NULL WHERE id=$1",
            [cole.id],
          );
          // A line to him that he took off the map stays off.
          const { link_id } = await link({
            kind: "intro",
            from: { id: toni.id },
            to: { id: cole.id },
          });
          await asA(() => removeLinks({ ids: [link_id] }));
          expect(await judge(f({ introduced_name: "Cole" }))).toEqual({
            ok: false,
            reason: "removed",
          });
          expect(await apply([f({ introduced_name: "Cole" })])).toEqual({
            added: 0,
            moved: 0,
            skipped: 1,
          });
          // Deleted: never brought back, and no second Cole is made.
          await asA(() => deleteRecords("people", { ids: [cole.id] }));
          const people = await peopleCount();
          expect(await judge(f({ introduced_name: "Cole" }))).toEqual({
            ok: false,
            reason: "hidden_by_user",
          });
          expect(await peopleCount()).toBe(people);
        });

        it("is them over a name-only record an earlier email made, which joins them", async () => {
          // "Cole" was found before, as someone new, in another conversation.
          const other = await introConversation([toni.id]);
          await apply([f({ introduced_name: "Cole" })], other.id);
          const earlier = (await map()).links[0].to;
          expect(earlier).not.toBe(cole.id);
          expect(await judge(f({ introduced_name: "Cole" }))).toMatchObject({
            ok: true,
            introduced: { id: cole.id },
          });
          expect(
            await apply([f({ introduced_name: "Cole", stage: "introduced" })]),
          ).toEqual({ added: 1, moved: 0, skipped: 0 });
          expect(await to()).toEqual([cole.id]);
          expect(
            (
              await pool.query(
                "SELECT merged_into FROM crm_people WHERE id=$1",
                [earlier],
              )
            ).rows[0].merged_into,
          ).toBe(cole.id);
        });

        it("still refuses a name whose earlier line he took off the map", async () => {
          const other = await introConversation([toni.id]);
          await apply([f({ introduced_name: "Cole" })], other.id);
          const earlier = (await map()).links[0].id;
          await asA(() => removeLinks({ ids: [earlier] }));
          expect(await judge(f({ introduced_name: "Cole" }))).toEqual({
            ok: false,
            reason: "removed",
          });
        });
      });

      describe("one person written another way: accents, a first name alone, a name-only record made before", () => {
        // What the reader was given holds every name these tests have it find.
        const text = `${thread.text} alexis garcía, alexis garcia, alexis, josé peña, jose pena, jose, arí navarro, arí, ana lópez, ana lopez`;
        const alexisAt = "alexis@example.org";
        /** Every line on the map, as [from, to]. */
        const lines = async () =>
          (await map()).links.map((l) => [l.from, l.to]);
        const mergedInto = async (id: string) =>
          (
            await pool.query<{ merged_into: string | null }>(
              "SELECT merged_into FROM crm_people WHERE id=$1",
              [id],
            )
          ).rows[0].merged_into;
        /** Toni's introduction, with Alexis and Alexis's address on its lines
         * (the Oct 28 email in Arturo's map). */
        const introduction = async (alexis: { id: string }) => {
          const c = await introConversation([toni.id, alexis.id]);
          return apply(
            [
              f({
                introduced_name: "Alexis García",
                introduced_email: alexisAt,
                stage: "introduced",
              }),
            ],
            c.id,
            { text, addresses: [...thread.addresses, alexisAt] },
          );
        };
        /** An email from Toni to him alone that names Alexis (the Oct 23 and
         * Nov 5 emails). */
        const aside = async (
          introduced_name: string,
          stage: FoundIntro["stage"] = "offered",
        ) => {
          const c = await introConversation([toni.id]);
          return apply([f({ introduced_name, stage })], c.id, { text });
        };

        it("makes one person and one line of the three emails about Alexis, read newest first", async () => {
          const alexis = await person("Alexis García", alexisAt);
          // Nov 5, "Time set w/Alexis?": the first name alone, Alexis not on it.
          expect(await aside("Alexis", "introduced")).toEqual({
            added: 1,
            moved: 0,
            skipped: 0,
          });
          const nameOnly = (await map()).links[0].to;
          expect(nameOnly).not.toBe(alexis.id);
          // Oct 28, the introduction itself.
          expect(await introduction(alexis)).toEqual({
            added: 1,
            moved: 0,
            skipped: 0,
          });
          // Oct 23, the offer: the name without its accent, Alexis not on it.
          expect(await aside("Alexis Garcia")).toEqual({
            added: 0,
            moved: 0,
            skipped: 1,
          });
          expect(await lines()).toEqual([[toni.id, alexis.id]]);
          expect((await map()).people.map((p) => p.name)).toEqual([
            "Alexis García",
            "Toni Merriman",
          ]);
          expect(await mergedInto(nameOnly)).toBe(alexis.id);
          // The line keeps every name it was found under, so later emails find it.
          expect(
            (
              await pool.query<{ found_names: string[] }>(
                "SELECT found_names FROM crm_person_links WHERE user_id=$1",
                [A],
              )
            ).rows[0].found_names.sort(),
          ).toEqual(["alexis", "alexis garcia", "alexis garcía"]);
        });

        describe("accents never split a name", () => {
          it("finds the person this introducer has under the name written with its accent", async () => {
            const alexis = await person("Alexis García", alexisAt);
            // Someone else, saved without the accent: the whole CRM can't decide.
            await person("Alexis Garcia");
            await introduction(alexis);
            expect(
              await judge(f({ introduced_name: "Alexis Garcia" }), { text }),
            ).toMatchObject({ ok: true, introduced: { id: alexis.id } });
          });

          it("is the one person in the conversation with the name or the first name", async () => {
            const jose = await person("José Peña", "jose@example.org");
            // Another José Peña elsewhere: the whole CRM can't decide.
            await asA(() =>
              createRecord("people", { name: "José Peña", same_name: "new" }),
            );
            await pool.query(
              "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES ($1,$2,$3)",
              [A, conv.id, jose.id],
            );
            for (const introduced_name of ["Jose", "Jose Pena", "José"])
              expect(
                await judge(f({ introduced_name }), { text }),
              ).toMatchObject({ ok: true, introduced: { id: jose.id } });
          });

          it("is the one person in the CRM with the name, the one written the same way first", async () => {
            const jose = await person("José Peña", "jose@example.org");
            expect(
              await judge(f({ introduced_name: "Jose Pena" }), { text }),
            ).toMatchObject({ ok: true, introduced: { id: jose.id } });
            const ana = await person("Ana Lopez");
            expect(
              await judge(f({ introduced_name: "Ana López" }), { text }),
            ).toMatchObject({ ok: true, introduced: { id: ana.id } });
            // Both ways in the CRM: the one written as the email writes it.
            const lopez = await person("Ana López");
            expect(
              await judge(f({ introduced_name: "Ana López" }), { text }),
            ).toMatchObject({ ok: true, introduced: { id: lopez.id } });
            expect(
              await judge(f({ introduced_name: "Ana Lopez" }), { text }),
            ).toMatchObject({ ok: true, introduced: { id: ana.id } });
          });

          it("refuses a name he deleted, and follows one merged away", async () => {
            const alexis = await person("Alexis García");
            await asA(() => deleteRecords("people", { ids: [alexis.id] }));
            expect(
              await judge(f({ introduced_name: "Alexis Garcia" }), { text }),
            ).toEqual({ ok: false, reason: "hidden_by_user" });
            const jose = await person("José Peña");
            const joe = await person("Joe Pena", "joe@example.org");
            await asA(() =>
              mergeRecords({ kind: "people", keep_id: joe.id, remove_id: jose.id }),
            );
            expect(
              await judge(f({ introduced_name: "Jose Pena" }), { text }),
            ).toMatchObject({ ok: true, introduced: { id: joe.id } });
          });

          it("takes his own name, written with an accent, for him", async () => {
            for (const introduced_name of ["Arí Navarro", "Arí"])
              expect(await judge(f({ introduced_name }), { text })).toEqual({
                ok: false,
                reason: "is_user",
              });
          });
        });

        describe("a first name alone", () => {
          it("is the one person this introducer has by that first name", async () => {
            const alexis = await person("Alexis García", alexisAt);
            await introduction(alexis);
            const people = await peopleCount();
            expect(
              await judge(f({ introduced_name: "Alexis" }), { text }),
            ).toMatchObject({ ok: true, introduced: { id: alexis.id } });
            expect(await aside("Alexis", "introduced")).toEqual({
              added: 0,
              moved: 0,
              skipped: 1,
            });
            expect(await peopleCount()).toBe(people);
            expect(await lines()).toEqual([[toni.id, alexis.id]]);
          });

          it("is nobody in particular when this introducer has two by it, or only someone else has one", async () => {
            const alexis = await person("Alexis García", alexisAt);
            const smith = await person("Alexis Smith", "smith@example.org");
            const wendy = await person("Wendy Ortiz", "wendy@example.org");
            await link({
              kind: "intro",
              from: { id: wendy.id },
              to: { id: alexis.id },
            });
            expect(
              await judge(f({ introduced_name: "Alexis" }), { text }),
            ).toMatchObject({ ok: true, introduced: { name: "Alexis" } });
            for (const to of [alexis, smith])
              await link({
                kind: "intro",
                from: { id: toni.id },
                to: { id: to.id },
              });
            expect(
              await judge(f({ introduced_name: "Alexis" }), { text }),
            ).toMatchObject({ ok: true, introduced: { name: "Alexis" } });
          });

          it("reads a name saved last name first, and counts it as another Alexis", async () => {
            const garcia = await person("García, Alexis", alexisAt);
            await link({
              kind: "intro",
              from: { id: toni.id },
              to: { id: garcia.id },
            });
            for (const introduced_name of ["Alexis", "Alexis García"])
              expect(
                await judge(f({ introduced_name }), { text }),
              ).toMatchObject({ ok: true, introduced: { id: garcia.id } });
            const smith = await person("Alexis Smith", "smith@example.org");
            await link({
              kind: "intro",
              from: { id: toni.id },
              to: { id: smith.id },
            });
            expect(
              await judge(f({ introduced_name: "Alexis" }), { text }),
            ).toMatchObject({ ok: true, introduced: { name: "Alexis" } });
          });

          it("reads someone in the conversation saved last name first", async () => {
            await pool.query(
              "UPDATE crm_people SET name='Ashby, Cole',normalized_name='ashby, cole' WHERE id=$1",
              [cole.id],
            );
            for (const introduced_name of ["Cole", "Cole Ashby"])
              expect(await judge(f({ introduced_name }))).toMatchObject({
                ok: true,
                introduced: { id: cole.id },
              });
            // Another Cole there: a first name alone is nobody in particular.
            const porter = await person("Cole Porter", "porter@example.org");
            await pool.query(
              "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES ($1,$2,$3)",
              [A, conv.id, porter.id],
            );
            expect(await judge(f({ introduced_name: "Cole" }))).toMatchObject({
              ok: true,
              introduced: { name: "Cole" },
            });
          });

          it("applies the usual checks to that person", async () => {
            const alexis = await person("Alexis García", alexisAt);
            const { link_id } = await link({
              kind: "intro",
              from: { id: toni.id },
              to: { id: alexis.id },
            });
            await asA(() => removeLinks({ ids: [link_id] }));
            expect(
              await judge(f({ introduced_name: "Alexis" }), { text }),
            ).toEqual({ ok: false, reason: "removed" });
            await asA(() => deleteRecords("people", { ids: [alexis.id] }));
            expect(
              await judge(f({ introduced_name: "Alexis" }), { text }),
            ).toEqual({ ok: false, reason: "hidden_by_user" });
          });
        });

        describe("a name-only record an earlier email made", () => {
          it("joins the person when the introduction is read, made under the full name", async () => {
            // Read before Alexis was in the CRM: someone new, by name only.
            expect(await aside("Alexis Garcia")).toEqual({
              added: 1,
              moved: 0,
              skipped: 0,
            });
            const nameOnly = (await map()).links[0].to;
            const alexis = await person("Alexis García", alexisAt);
            expect(await introduction(alexis)).toEqual({
              added: 1,
              moved: 0,
              skipped: 0,
            });
            expect(await lines()).toEqual([[toni.id, alexis.id]]);
            expect(await mergedInto(nameOnly)).toBe(alexis.id);
          });

          it("doesn't join a first name alone when the introducer has someone else by it", async () => {
            const alexis = await person("Alexis García", alexisAt);
            await aside("Alexis", "introduced");
            const nameOnly = (await map()).links[0].to;
            const smith = await person("Alexis Smith", "smith@example.org");
            await link({
              kind: "intro",
              from: { id: toni.id },
              to: { id: smith.id },
            });
            await introduction(alexis);
            expect(await mergedInto(nameOnly)).toBeNull();
            expect(await lines()).toHaveLength(3);
          });

          it("doesn't join a first name alone when the introducer has someone saved by just that name", async () => {
            await aside("Alexis", "introduced");
            const nameOnly = (await map()).links[0].to;
            const other = await asA(() =>
              createRecord("people", {
                name: "Alexis",
                identities: [{ kind: "email", value: "other@example.org" }],
                same_name: "new",
              }),
            );
            await link({
              kind: "intro",
              from: { id: toni.id },
              to: { id: other.id },
            });
            const alexis = await person("Alexis García", alexisAt);
            await introduction(alexis);
            expect(await mergedInto(nameOnly)).toBeNull();
            // Nor when the line drawn is to the one saved as just "Alexis".
            const c = await introConversation([toni.id, other.id]);
            await apply(
              [
                f({
                  introduced_name: "Alexis",
                  introduced_email: "other@example.org",
                  stage: "introduced",
                }),
              ],
              c.id,
              { text, addresses: [...thread.addresses, "other@example.org"] },
            );
            expect(await mergedInto(nameOnly)).toBeNull();
          });

          it("joins a first name alone to someone saved last name first", async () => {
            await aside("Alexis", "introduced");
            const nameOnly = (await map()).links[0].to;
            const garcia = await person("García, Alexis", alexisAt);
            await introduction(garcia);
            expect(await mergedInto(nameOnly)).toBe(garcia.id);
          });

          it("counts someone saved last name first as another by that first name", async () => {
            await aside("Alexis", "introduced");
            const nameOnly = (await map()).links[0].to;
            const garcia = await person("García, Alexis", alexisAt);
            await link({
              kind: "intro",
              from: { id: toni.id },
              to: { id: garcia.id },
            });
            const smith = await person("Alexis Smith", "smith@example.org");
            const c = await introConversation([toni.id, smith.id]);
            await apply(
              [
                f({
                  introduced_name: "Alexis Smith",
                  introduced_email: "smith@example.org",
                }),
              ],
              c.id,
              {
                text: `${text} alexis smith`,
                addresses: [...thread.addresses, "smith@example.org"],
              },
            );
            expect(await mergedInto(nameOnly)).toBeNull();
          });

          it("doesn't join one he was asked about and said is someone else", async () => {
            // Read before Alexis was in the CRM.
            await aside("Alexis García");
            const nameOnly = (await map()).links[0].to;
            // Alexis wrote in, and to "Who is Alexis García?" he answered with
            // a different person.
            const alexis = await asA(() =>
              createRecord("people", {
                name: "Alexis García",
                identities: [{ kind: "email", value: alexisAt }],
                same_name: "new",
              }),
            );
            await pool.query(
              "INSERT INTO crm_review_items(user_id,kind,source_key,payload,status,resolved_at) VALUES ($1,'identity_match','who-is-alexis',$2::jsonb,'resolved',now())",
              [
                A,
                JSON.stringify({
                  reason: "name_only",
                  name: "Alexis García",
                  identities: [{ kind: "email", value: alexisAt }],
                  candidate_ids: [nameOnly],
                  resolved_person_id: alexis.id,
                }),
              ],
            );
            await introduction(alexis);
            expect(await mergedInto(nameOnly)).toBeNull();
          });

          it("doesn't join one whose other lines would bring back a line he took off", async () => {
            await aside("Alexis", "introduced");
            const nameOnly = (await map()).links[0].to;
            const alexis = await person("Alexis García", alexisAt);
            const wendy = await person("Wendy Ortiz", "wendy@example.org");
            await link({
              kind: "intro",
              from: { id: wendy.id },
              to: { id: nameOnly },
            });
            const { link_id } = await link({
              kind: "intro",
              from: { id: wendy.id },
              to: { id: alexis.id },
            });
            await asA(() => removeLinks({ ids: [link_id] }));
            await introduction(alexis);
            expect(await mergedInto(nameOnly)).toBeNull();
            expect(
              (
                await pool.query(
                  "SELECT removed_at IS NOT NULL AS removed FROM crm_person_links WHERE id=$1",
                  [link_id],
                )
              ).rows,
            ).toEqual([{ removed: true }]);
          });

          it("doesn't join one filed under another company", async () => {
            const genvia = await asA(() =>
              createRecord("companies", { name: "Genvia" }),
            );
            const c = await introConversation([toni.id]);
            await apply(
              [
                f({
                  introduced_name: "Alexis",
                  introduced_company: "Acme",
                  stage: "introduced",
                }),
              ],
              c.id,
              { text },
            );
            const nameOnly = (await map()).links[0].to;
            const alexis = await asA(() =>
              createRecord("people", {
                name: "Alexis García",
                identities: [{ kind: "email", value: alexisAt }],
                company_id: genvia.id,
              }),
            );
            await introduction(alexis);
            expect(await mergedInto(nameOnly)).toBeNull();
          });

          it("doesn't join one another introducer's email made", async () => {
            const alexis = await person("Alexis García", alexisAt);
            const wendy = await person("Wendy Ortiz", "wendy@example.org");
            const c = await introConversation([wendy.id]);
            await apply(
              [
                f({
                  introducer_email: "wendy@example.org",
                  introduced_name: "Alexis",
                }),
              ],
              c.id,
              { text, addresses: [...thread.addresses, "wendy@example.org"] },
            );
            const wendys = (await map()).links[0].to;
            await introduction(alexis);
            expect(await mergedInto(wendys)).toBeNull();
          });

          const changes: Array<
            [string, (id: string, line: string) => Promise<unknown>]
          > = [
            [
              "notes on it",
              (id) =>
                pool.query(
                  "UPDATE crm_people SET notes='Met at the career fair' WHERE id=$1",
                  [id],
                ),
            ],
            [
              "a box he filled in",
              (id) =>
                pool.query(
                  "UPDATE crm_people SET title='Student',locked_fields='{title}' WHERE id=$1",
                  [id],
                ),
            ],
            [
              "a deal it is on",
              (id) =>
                asA(() =>
                  createRecord("deals", { name: "Coaching", person_ids: [id] }),
                ),
            ],
            ["him hiding it", (id) => hide(id, "user")],
            [
              "its line taken off the map",
              (_, line) => asA(() => removeLinks({ ids: [line] })),
            ],
          ];
          it.each(changes)(
            "doesn't join one with %s",
            async (_, change) => {
              const alexis = await person("Alexis García", alexisAt);
              await aside("Alexis", "introduced");
              const { id: line, to: nameOnly } = (await map()).links[0];
              await change(nameOnly, line);
              await introduction(alexis);
              expect(await mergedInto(nameOnly)).toBeNull();
            },
          );
        });
      });

      describe("a name written another way on the From, To or Cc line", () => {
        const to = async () => (await map()).links.map((l) => l.to);
        const foundNames = async () =>
          (
            await pool.query<{ found_names: string[] }>(
              "SELECT found_names FROM crm_person_links WHERE user_id=$1",
              [A],
            )
          ).rows.map((r) => r.found_names);
        /** The thread as the pass hands it over: Toni writing to him, these
         * people on Cc, these words. */
        const heard = (
          cc: string,
          text: string,
          userEmails = ["a@goamaru.com"],
          toLine = "Ari Navarro <a@goamaru.com>",
        ): IntroThread =>
          readerView(
            [
              {
                id: "m1",
                threadId: "t1",
                version: "v1",
                labels: ["INBOX"],
                sentAt: last.toISOString(),
                text,
                headers: {
                  from: "Toni Merriman <toni@example.org>",
                  to: toLine,
                  cc,
                  subject: "Intro",
                },
              },
            ],
            { name: "Ari Navarro", emails: userEmails },
            100_000,
          )!.thread;
        /** Puts these on the map and checks it added exactly `n` lines and nobody new. */
        const applied = async (
          found: FoundIntro[],
          over: IntroThread,
          n: number,
        ) => {
          const people = await peopleCount();
          expect(await apply(found, conv.id, over)).toEqual({
            added: n,
            moved: 0,
            skipped: found.length - n,
          });
          expect(await peopleCount()).toBe(people);
        };
        const ashby = () =>
          heard('"Ashby, Cole" <cole@kla.org>', "Ari, meet Cole. Cole, meet Ari.");

        it("goes on the person holding the address the reader gave, when it is on those lines (rule A)", async () => {
          const found = f({
            introduced_name: "Cole Ashby",
            introduced_email: "cole@kla.org",
            stage: "introduced",
          });
          expect(await judge(found, ashby())).toMatchObject({
            ok: true,
            introduced: { id: cole.id },
          });
          await applied([found], ashby(), 1);
          expect(await to()).toEqual([cole.id]);
          expect(await foundNames()).toEqual([["cole ashby"]]);
        });

        it("goes on the one person whose entry holds every word of the name, with no address given (rule C)", async () => {
          const found = f({ introduced_name: "Cole Ashby", stage: "introduced" });
          expect(await judge(found, ashby())).toMatchObject({
            ok: true,
            introduced: { id: cole.id },
          });
          await applied([found], ashby(), 1);
          expect(await to()).toEqual([cole.id]);
          expect(await foundNames()).toEqual([["cole ashby"]]);
        });

        it("matches a name that is only in the address", async () => {
          const rosa = await person("Rosa Lind", "rosa.lind@kla.org");
          const lines = heard("rosa.lind@kla.org", "Ari, meet Rosa.");
          const found = f({ introduced_name: "Rosa Lind" });
          expect(await judge(found, lines)).toMatchObject({
            ok: true,
            introduced: { id: rosa.id },
          });
          await applied([found], lines, 1);
          expect(await to()).toEqual([rosa.id]);
        });

        it("matches past a middle initial", async () => {
          const lines = heard(
            "Cole J. Ashby <cole@kla.org>",
            "Ari, meet our new director.",
          );
          const found = f({ introduced_name: "Cole Ashby" });
          expect(await judge(found, lines)).toMatchObject({
            ok: true,
            introduced: { id: cole.id },
          });
          await applied([found], lines, 1);
          expect(await to()).toEqual([cole.id]);
        });

        it("matches without the accents", async () => {
          const jose = await person("José Peña", "jose@example.org");
          const lines = heard("José Peña <jose@example.org>", "Ari, meet José.");
          const found = f({ introduced_name: "Jose Pena" });
          expect(await judge(found, lines)).toMatchObject({
            ok: true,
            introduced: { id: jose.id },
          });
          await applied([found], lines, 1);
          expect(await to()).toEqual([jose.id]);
        });

        it("is nobody when two people on those lines fit the name", async () => {
          await person("Cole R. Ashby", "cra@genvia.com");
          const lines = heard(
            '"Ashby, Cole" <cole@kla.org>, "Cole R. Ashby" <cra@genvia.com>',
            "Ari, meet Cole.",
          );
          const found = f({ introduced_name: "Cole Ashby" });
          expect(await judge(found, lines)).toEqual({
            ok: false,
            reason: "not_in_text",
          });
          await applied([found], lines, 0);
          expect(await to()).toEqual([]);
        });

        it("is nobody when no one in the CRM holds the fitting address, and makes no one", async () => {
          // Someone with that name elsewhere in the CRM doesn't count.
          await person("Rae Okafor", "rae@other.org");
          const lines = heard('"Okafor, Rae" <rae@else.org>', "Ari, meet Rae.");
          const found = [
            f({ introduced_name: "Rae Okafor" }),
            f({ introduced_name: "Rae Okafor", introduced_email: "rae@else.org" }),
          ];
          for (const one of found)
            expect(await judge(one, lines)).toEqual({
              ok: false,
              reason: "not_in_text",
            });
          await applied(found, lines, 0);
          expect(await to()).toEqual([]);
        });

        it("leaves out the introducer and his own addresses", async () => {
          // Toni's second address, written another way.
          await pool.query(
            "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES ($1,$2,'email','t.merriman@genvia.com','manual')",
            [A, toni.id],
          );
          const hers = heard(
            '"T. Merriman (Genvia)" <t.merriman@genvia.com>',
            "Ari, meet my colleague.",
          );
          // A shared inbox of his that the CRM holds as a person.
          await person("Amaru Office", "office@goamaru.com");
          const his = heard(
            '"Office, Amaru" <office@goamaru.com>',
            "Ari, meet the office.",
            ["a@goamaru.com", "office@goamaru.com"],
          );
          const tried: Array<[FoundIntro, IntroThread]> = [
            [f({ introduced_name: "T Merriman" }), hers],
            [f({ introduced_name: "Amaru Office" }), his],
          ];
          for (const [one, lines] of tried) {
            expect(await judge(one, lines)).toEqual({
              ok: false,
              reason: "not_in_text",
            });
            await applied([one], lines, 0);
          }
          expect(await to()).toEqual([]);
        });

        it("applies the usual checks to the person found, by address or by those lines", async () => {
          const nev = await person("Nev Brook", "nev@brook.org");
          const hal = await person("Hal Brook", "hal@brook.org");
          const del = await person("Del Brook", "del@brook.org");
          await hide(nev.id, "never_track");
          await hide(hal.id, "user");
          await pool.query(
            "UPDATE crm_people SET archived_at=now() WHERE id=$1",
            [del.id],
          );
          const lines = heard(
            '"Brook, Nev" <nev@brook.org>, "Brook, Hal" <hal@brook.org>, "Brook, Del" <del@brook.org>',
            "Ari, meet the Brooks.",
          );
          const cases = [
            ["Nev Brook", "nev@brook.org", "never_track"],
            ["Hal Brook", "hal@brook.org", "hidden_by_user"],
            ["Del Brook", "del@brook.org", "hidden_by_user"],
          ] as const;
          const found: FoundIntro[] = [];
          for (const [introduced_name, address, reason] of cases)
            for (const introduced_email of [address, null]) {
              const one = f({ introduced_name, introduced_email });
              expect(await judge(one, lines)).toEqual({ ok: false, reason });
              found.push(one);
            }
          await applied(found, lines, 0);
          expect(await to()).toEqual([]);
          // A line he removed stays off, by either way.
          await pool.query(
            "UPDATE crm_people SET hidden=false,hidden_reason=NULL,archived_at=NULL WHERE id=ANY($1::uuid[])",
            [[nev.id, hal.id, del.id]],
          );
          const { link_id } = await link({
            kind: "intro",
            from: { id: toni.id },
            to: { id: cole.id },
          });
          await asA(() => removeLinks({ ids: [link_id] }));
          for (const introduced_email of ["cole@kla.org", null])
            expect(
              await judge(
                f({ introduced_name: "Cole Ashby", introduced_email }),
                ashby(),
              ),
            ).toEqual({ ok: false, reason: "removed" });
        });

        it("still needs a one-word name in the text as written", async () => {
          // His name is on the lines but, cut to fit, not in the text the
          // reader was given.
          const lines: IntroThread = {
            ...thread,
            entries: [
              { name: "Toni Merriman", email: "toni@example.org" },
              { name: "Ari", email: "a@goamaru.com" },
              { name: "Ashby, Cole", email: "cole@kla.org" },
            ],
            text: "intro toni merriman <toni@example.org> ari, meet our new director.",
          };
          for (const introduced_name of ["Cole", "Ashby"])
            expect(await judge(f({ introduced_name }), lines)).toEqual({
              ok: false,
              reason: "not_in_text",
            });
          await applied([f({ introduced_name: "Cole" })], lines, 0);
          expect(await to()).toEqual([]);
        });

        it("doesn't let an address only in the body decide", async () => {
          await person("Rosa Lind", "rosa@lind.org");
          const lines = heard(
            '"Ashby, Cole" <cole@kla.org>',
            "Ari, you should meet Ms. Lind: rosa@lind.org.",
          );
          const found = f({
            introduced_name: "Rosa Lind",
            introduced_email: "rosa@lind.org",
          });
          expect(await judge(found, lines)).toEqual({
            ok: false,
            reason: "not_in_text",
          });
          await applied([found], lines, 0);
          expect(await to()).toEqual([]);
        });

        it("doesn't piece a name together from two people's entries", async () => {
          await person("Nina Park", "nina@colby.edu");
          const lines = heard(
            '"Ashby, Cole" <cole@kla.org>, "Park, Nina" <nina@colby.edu>',
            "Ari, meet them both.",
          );
          const found = f({ introduced_name: "Cole Park" });
          expect(await judge(found, lines)).toEqual({
            ok: false,
            reason: "not_in_text",
          });
          await applied([found], lines, 0);
          expect(await to()).toEqual([]);
        });

        it("doesn't count a word the name repeats twice", async () => {
          const found = f({ introduced_name: "Cole Cole" });
          expect(await judge(found, ashby())).toEqual({
            ok: false,
            reason: "not_in_text",
          });
          await applied([found], ashby(), 0);
          expect(await to()).toEqual([]);
        });

        it("refuses when the address in the email's words is one person's and the lines name another", async () => {
          await person("Rosa Lind", "rosa@lind.org");
          const lines = heard(
            '"Ashby, Cole" <cole@kla.org>',
            "Ari, meet Cole. Or write to rosa@lind.org.",
          );
          const found = f({
            introduced_name: "Cole Ashby",
            introduced_email: "rosa@lind.org",
          });
          expect(await judge(found, lines)).toEqual({
            ok: false,
            reason: "not_in_text",
          });
          await applied([found], lines, 0);
          expect(await to()).toEqual([]);
        });

        it("still refuses a name over 120 characters and his own name first", async () => {
          // Every word of it is in Cole's entry, but it is no name.
          const long = Array(12).fill("Cole Ashby").join(" ");
          expect(long.length).toBeGreaterThan(120);
          for (const introduced_email of ["cole@kla.org", null])
            expect(
              await judge(
                f({ introduced_name: long, introduced_email }),
                ashby(),
              ),
            ).toEqual({ ok: false, reason: "not_in_text" });
          // His name, written another way on his own line, with Cole's
          // address (rule A) or fitting a namesake's entry (rule C).
          await person("Ari Navarro", "ari.navarro@other.org");
          const lines = heard(
            '"Ashby, Cole" <cole@kla.org>, "Navarro, Ari" <ari.navarro@other.org>',
            "Hi both, meet each other.",
            ["a@goamaru.com"],
            '"Navarro, Ari" <a@goamaru.com>',
          );
          for (const introduced_email of ["cole@kla.org", null])
            expect(
              await judge(
                f({ introduced_name: "Ari Navarro", introduced_email }),
                lines,
              ),
            ).toEqual({ ok: false, reason: "is_user" });
          await applied(
            [f({ introduced_name: "Ari Navarro", introduced_email: "cole@kla.org" })],
            lines,
            0,
          );
          expect(await to()).toEqual([]);
        });

        it("doesn't remember a name that is neither in the email nor on the person's lines", async () => {
          // Cole's address with a name that fits nothing: the address decides.
          const found = f({
            introduced_name: "Dana Wu",
            introduced_email: "cole@kla.org",
          });
          await applied([found], ashby(), 1);
          expect(await to()).toEqual([cole.id]);
          expect(await foundNames()).toEqual([[]]);
          expect(
            await apply([{ ...found, stage: "introduced" }], conv.id, ashby()),
          ).toEqual({ added: 0, moved: 1, skipped: 0 });
          expect(await foundNames()).toEqual([[]]);
          // So a later "Dana Wu" from Toni isn't steered to Cole.
          expect(
            await judge(f({ introduced_name: "Dana Wu" }), {
              text: `${thread.text} dana wu`,
            }),
          ).toMatchObject({ ok: true, introduced: { name: "Dana Wu" } });
        });

        describe("a line he removed under that name, to another record", () => {
          /** An earlier read drew Toni → a name-only "Cole Ashby" (an
           * offer), as the reader makes one. */
          const placeholder = async () => {
            const p = (
              await pool.query<{ id: string }>(
                "INSERT INTO crm_people(user_id,name,normalized_name,source,hidden,hidden_reason,locked_fields) VALUES ($1,'Cole Ashby','cole ashby','sync',false,NULL,'{}') RETURNING id",
                [A],
              )
            ).rows[0];
            const line = (
              await pool.query<{ id: string }>(
                "INSERT INTO crm_person_links(user_id,kind,from_person_id,to_person_id,stage,offered_on,source,found_names) VALUES ($1,'intro',$2,$3,'offered',$4,'ai','{cole ashby}') RETURNING id",
                [A, toni.id, p.id, dayInNewYork(first)],
              )
            ).rows[0];
            return { person: p.id, line: line.id };
          };
          /** Every intro line from Toni: to whom, and whether removed. */
          const lines = async () =>
            (
              await pool.query<{ to_person_id: string; removed: boolean }>(
                "SELECT to_person_id,removed_at IS NOT NULL AS removed FROM crm_person_links WHERE user_id=$1 AND from_person_id=$2 ORDER BY created_at,id",
                [A, toni.id],
              )
            ).rows;

          /** He removed the earlier line; this later read reaches the real Cole. */
          const staysRemoved = async (one: FoundIntro, over: IntroThread) => {
            const earlier = await placeholder();
            await asA(() => removeLinks({ ids: [earlier.line] }));
            expect(await judge(one, over)).toEqual({
              ok: false,
              reason: "removed",
            });
            await applied([one], over, 0);
            expect(await lines()).toEqual([
              { to_person_id: earlier.person, removed: true },
            ]);
          };
          const byAddress = f({
            introduced_name: "Cole Ashby",
            introduced_email: "cole@kla.org",
          });

          it("stays removed when the lines name the real person (rule C)", () =>
            staysRemoved(f({ introduced_name: "Cole Ashby" }), ashby()));

          it("stays removed when his address on the lines decides (rule A)", () =>
            staysRemoved(byAddress, ashby()));

          it("stays removed when his address decides and the name is in the text", () =>
            staysRemoved(byAddress, thread));

          it("draws the line to the real person while the earlier one is live, and joins the earlier one to them", async () => {
            const earlier = await placeholder();
            await applied([f({ introduced_name: "Cole Ashby" })], ashby(), 1);
            expect(await lines()).toEqual([
              { to_person_id: cole.id, removed: false },
            ]);
            expect(
              (
                await pool.query(
                  "SELECT merged_into FROM crm_people WHERE id=$1",
                  [earlier.person],
                )
              ).rows[0].merged_into,
            ).toBe(cole.id);
          });

          it("doesn't stop it when he deleted the name-only person", async () => {
            const earlier = await placeholder();
            await asA(() => deleteRecords("people", { ids: [earlier.person] }));
            await applied([f({ introduced_name: "Cole Ashby" })], ashby(), 1);
            expect(await to()).toEqual([cole.id]);
          });
        });
      });

      describe("a full name whose only holder is no longer in the CRM", () => {
        const mergeInto = (keep_id: string, remove_id: string) =>
          asA(() => mergeRecords({ kind: "people", keep_id, remove_id }));

        it("uses the record a merged-away namesake was kept as, however many merges on", async () => {
          const jerry = await person("Jerry Rourke");
          const gerald = await person("Gerald Rourke", "gerald@example.org");
          const gerry = await person("Gerry R.");
          await mergeInto(gerald.id, jerry.id);
          const people = await peopleCount();
          expect(await judge(f({}))).toMatchObject({
            ok: true,
            introduced: { id: gerald.id },
          });
          // Merged once more: the last record kept.
          await mergeInto(gerry.id, gerald.id);
          expect(await judge(f({}))).toMatchObject({
            ok: true,
            introduced: { id: gerry.id },
          });
          expect(await apply([f({})])).toEqual({
            added: 1,
            moved: 0,
            skipped: 0,
          });
          expect(await peopleCount()).toBe(people);
          expect((await map()).links.map((l) => l.to)).toEqual([gerry.id]);
        });

        it("applies the usual checks to the record kept", async () => {
          const jerry = await person("Jerry Rourke");
          const gerald = await person("Gerald Rourke");
          await mergeInto(gerald.id, jerry.id);
          await hide(gerald.id, "user");
          expect(await judge(f({}))).toEqual({
            ok: false,
            reason: "hidden_by_user",
          });
          // Merged into the introducer herself.
          const sam = await person("Sam Lee");
          await mergeInto(toni.id, sam.id);
          expect(await judge(f({ introduced_name: "Sam Lee" }))).toEqual({
            ok: false,
            reason: "same_person",
          });
          // The line to the record kept was taken off the map.
          const nina = await person("Nina Park");
          const kept = await person("Nina P.");
          const { link_id } = await link({
            kind: "intro",
            from: { id: toni.id },
            to: { id: kept.id },
          });
          await mergeInto(kept.id, nina.id);
          await asA(() => removeLinks({ ids: [link_id] }));
          expect(await judge(f({ introduced_name: "Nina Park" }))).toEqual({
            ok: false,
            reason: "removed",
          });
        });

        it("refuses a name he deleted, and makes nobody", async () => {
          const jerry = await person("Jerry Rourke");
          await asA(() => deleteRecords("people", { ids: [jerry.id] }));
          const people = await peopleCount();
          expect(await judge(f({}))).toEqual({
            ok: false,
            reason: "hidden_by_user",
          });
          expect(await apply([f({ stage: "introduced" })])).toEqual({
            added: 0,
            moved: 0,
            skipped: 1,
          });
          expect(await peopleCount()).toBe(people);
          expect((await map()).links).toEqual([]);
          // Someone still in the CRM by that name is used, deleted namesake or not.
          const other = await asA(() =>
            createRecord("people", { name: "Jerry Rourke", same_name: "new" }),
          );
          expect(await judge(f({}))).toMatchObject({
            ok: true,
            introduced: { id: other.id },
          });
        });

        it("makes someone new when merged-away namesakes were kept as different people", async () => {
          const one = await person("Jerry Rourke");
          const two = await asA(() =>
            createRecord("people", { name: "Jerry Rourke", same_name: "new" }),
          );
          const a = await person("Gerald Rourke");
          const b = await person("Jeremiah Rourke");
          await mergeInto(a.id, one.id);
          await mergeInto(b.id, two.id);
          expect(await judge(f({}))).toMatchObject({
            ok: true,
            introduced: { name: "Jerry Rourke" },
          });
        });
      });

      it("never makes a person from an address: one nobody has is left out and the name decides", async () => {
        const jerry = await person("Jerry Rourke");
        const companies = async () =>
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM crm_companies WHERE user_id=$1",
              [A],
            )
          ).rows[0].n;
        const before = await companies();
        expect(
          await judge(
            f({
              introduced_name: "Jerry Rourke",
              introduced_email: "jerry@rourke.example",
            }),
          ),
        ).toMatchObject({ ok: true, introduced: { id: jerry.id } });
        expect(
          await judge(
            f({
              introduced_name: "Beth",
              introduced_email: "beth@new.example",
            }),
          ),
        ).toMatchObject({
          ok: true,
          introduced: { name: "Beth", company: null },
        });
        expect(
          await apply([
            f({
              introduced_name: "Jerry Rourke",
              introduced_email: "jerry@rourke.example",
            }),
            f({
              introduced_name: "Beth",
              introduced_email: "beth@new.example",
            }),
          ]),
        ).toEqual({ added: 2, moved: 0, skipped: 0 });
        const { links, people } = await map();
        expect(links.map((l) => l.to)).toContain(jerry.id);
        expect(people.find((p) => p.name === "Beth")).toMatchObject({
          name_only: true,
          company_name: null,
        });
        expect(await companies()).toBe(before);
      });

      it("refuses an address on Never track, by address and by domain", async () => {
        await pool.query(
          "INSERT INTO crm_never_track(user_id,kind,value) VALUES ($1,'email','nev@else.org'),($1,'domain','blocked.org')",
          [A],
        );
        const found = [
          f({ introduced_name: "Nev Else", introduced_email: "nev@else.org" }),
          f({
            introduced_name: "Bo Blocked",
            introduced_email: "bo@blocked.org",
          }),
          f({
            introduced_name: "Su Sub",
            introduced_email: "su@mail.blocked.org",
          }),
        ];
        for (const one of found)
          expect(await judge(one)).toEqual({
            ok: false,
            reason: "never_track",
          });
        const people = await peopleCount();
        expect(await apply(found)).toEqual({ added: 0, moved: 0, skipped: 3 });
        expect(await peopleCount()).toBe(people);
        expect((await map()).links).toHaveLength(0);
      });

      describe("a line found by name, after a merge or a rename", () => {
        const mergePeople = (keep_id: string, remove_id: string) =>
          asA(() => mergeRecords({ kind: "people", keep_id, remove_id }));
        const nameOnly = async (name: string) =>
          (
            await pool.query<{ id: string }>(
              "SELECT id FROM crm_people WHERE user_id=$1 AND name=$2 AND archived_at IS NULL",
              [A, name],
            )
          ).rows[0].id;
        const foundNames = async () =>
          (
            await pool.query<{ found_names: string[] }>(
              "SELECT found_names FROM crm_person_links WHERE user_id=$1",
              [A],
            )
          ).rows
            .map((r) => [...r.found_names].sort())
            .sort();

        it("finds the line again after he merges the person into another", async () => {
          await apply([f({ introduced_name: "Beth" })]);
          const beth = await nameOnly("Beth");
          const bethSmith = await person("Beth Smith", "beth@smith.example");
          await mergePeople(bethSmith.id, beth);
          const people = await peopleCount();
          expect(await apply([f({ introduced_name: "Beth" })])).toEqual({
            added: 0,
            moved: 0,
            skipped: 1,
          });
          expect(await peopleCount()).toBe(people);
          expect((await map()).links).toEqual([
            expect.objectContaining({ from: toni.id, to: bethSmith.id }),
          ]);
        });

        it("keeps a line he removed off after a merge", async () => {
          await apply([f({ introduced_name: "Beth" })]);
          const beth = await nameOnly("Beth");
          const lineId = (await map()).links[0].id;
          await asA(() => removeLinks({ ids: [lineId] }));
          const bethSmith = await person("Beth Smith", "beth@smith.example");
          await mergePeople(bethSmith.id, beth);
          const people = await peopleCount();
          expect(
            await apply([f({ introduced_name: "Beth", stage: "introduced" })]),
          ).toEqual({ added: 0, moved: 0, skipped: 1 });
          expect(await peopleCount()).toBe(people);
          expect((await map()).links).toHaveLength(0);
        });

        it("finds the line again after he renames the person", async () => {
          await apply([f({ introduced_name: "Beth" })]);
          await pool.query(
            "UPDATE crm_people SET name='Beth Smith',normalized_name='beth smith' WHERE id=$1",
            [await nameOnly("Beth")],
          );
          const people = await peopleCount();
          expect(
            await apply([f({ introduced_name: "Beth", stage: "introduced" })]),
          ).toEqual({ added: 0, moved: 1, skipped: 0 });
          expect(await peopleCount()).toBe(people);
          expect((await map()).links).toHaveLength(1);
          expect(await foundNames()).toEqual([["beth"]]);
        });

        it("keeps both names when two lines become one in a merge", async () => {
          await apply([
            f({ introduced_name: "Beth" }),
            f({ introduced_name: "Liz" }),
          ]);
          expect(await foundNames()).toEqual([["beth"], ["liz"]]);
          await mergePeople(await nameOnly("Beth"), await nameOnly("Liz"));
          expect(await foundNames()).toEqual([["beth", "liz"]]);
        });

        it("leaves his open question about a name alone", async () => {
          const beth = await person("Beth");
          const payload = {
            reason: "name_only",
            name: "Beth",
            identities: [],
            candidate_ids: [beth.id],
          };
          await pool.query(
            "INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES ($1,'identity_match',$2,$3::jsonb)",
            [
              A,
              createHash("sha256")
                .update(JSON.stringify(payload))
                .digest("hex"),
              JSON.stringify(payload),
            ],
          );
          expect(await apply([f({ introduced_name: "Beth" })])).toEqual({
            added: 1,
            moved: 0,
            skipped: 0,
          });
          expect(
            (
              await pool.query(
                "SELECT status,resolved_at FROM crm_review_items WHERE user_id=$1",
                [A],
              )
            ).rows,
          ).toEqual([{ status: "open", resolved_at: null }]);
        });
      });

      describe("Today, after the reader adds someone", () => {
        const now = new Date();
        /** Everything Today shows and counts, as the screen and the menu read it. */
        const today = async () => ({
          overview: await asA(() => todayOverview(now)),
          page: await asA(() => todayPage({ bucket: "not_contacted" }, now)),
          counts: await asA(() => todayCounts(now)),
        });
        const company = async (name: string) =>
          (
            await pool.query(
              "SELECT id,source,locked_fields FROM crm_companies WHERE user_id=$1 AND name=$2",
              [A, name],
            )
          ).rows;

        it("keeps a name-only person the reader made off Not contacted yet", async () => {
          // Someone he added by hand is listed, and stays listed.
          await person("Hana Okafor");
          const before = await today();
          expect(before.counts.not_contacted).toBe(1);
          expect(
            await apply([
              f({ introduced_name: "Nina Park", introduced_company: "Colby" }),
            ]),
          ).toEqual({ added: 1, moved: 0, skipped: 0 });
          // She is in People (shown), with only a name.
          expect(
            (
              await pool.query(
                "SELECT hidden,source FROM crm_people WHERE user_id=$1 AND name='Nina Park'",
                [A],
              )
            ).rows,
          ).toEqual([{ hidden: false, source: "sync" }]);
          expect(await today()).toEqual(before);
        });

        it("keeps a company the reader made off it too, once its person is merged away", async () => {
          const real = await person("Nina Park-Lee", "nina@colby.example");
          const before = await today();
          await apply([
            f({ introduced_name: "Nina Park", introduced_company: "Colby" }),
          ]);
          // The reader's own company: not his, so nothing about it is locked.
          expect(await company("Colby")).toEqual([
            { id: expect.any(String), source: "sync", locked_fields: [] },
          ]);
          const nina = (
            await pool.query<{ id: string }>(
              "SELECT id FROM crm_people WHERE user_id=$1 AND name='Nina Park'",
              [A],
            )
          ).rows[0].id;
          // "Same person as…": Colby is left with nobody in it.
          await asA(() =>
            mergeRecords({ kind: "people", keep_id: real.id, remove_id: nina }),
          );
          expect(await today()).toEqual(before);
        });

        it("files someone new under the one company by that name, and under none of two", async () => {
          const colby = await asA(() =>
            createRecord("companies", { name: "Colby" }),
          );
          await pool.query(
            "INSERT INTO crm_companies(user_id,name,source) VALUES ($1,'Acme','manual'),($1,'ACME','manual')",
            [A],
          );
          const companies = async () =>
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM crm_companies WHERE user_id=$1",
                [A],
              )
            ).rows[0].n;
          const before = await today();
          const had = await companies();
          await apply([
            f({ introduced_name: "Nina Park", introduced_company: " colby " }),
            f({ introduced_name: "Sam Lee", introduced_company: "Acme" }),
          ]);
          const people = (await map()).people;
          expect(people.find((p) => p.name === "Nina Park")?.company_name).toBe(
            "Colby",
          );
          expect(people.find((p) => p.name === "Sam Lee")?.company_name).toBe(
            null,
          );
          // His company stays his; no third Acme.
          expect(await company("Colby")).toEqual([
            { id: colby.id, source: "manual", locked_fields: ["name"] },
          ]);
          expect(await companies()).toBe(had);
          expect(await today()).toEqual(before);
        });
      });

      it("changes nothing else about the conversation", async () => {
        const before = await conversationRow(conv.id);
        await apply([f({})]);
        expect((await map()).links).toHaveLength(1);
        expect(await conversationRow(conv.id)).toEqual(before);
      });
    });

    describe("the reader pass, the start switch and the look-back", () => {
      const me = "a@goamaru.com";
      let lease: { owner: string };
      let toni: { id: string };
      let cole: { id: string };
      let conv: { id: string; external_id: string };
      let found: FoundIntro[];

      /** Toni's email introducing him to Cole, as Gmail gives it. */
      const mail = (threadId: string): SourceMessage => ({
        id: `${threadId}-m1`,
        threadId,
        version: "v1",
        labels: ["INBOX"],
        sentAt: daysAgo(1).toISOString(),
        text: "Arturo, meet Cole. Cole, meet Arturo.",
        headers: {
          from: "Toni Merriman <toni@example.org>",
          to: "Arturo <A@goamaru.com>",
          cc: '"Ashby, Cole" <Cole@kla.org>',
          subject: "Meet Cole",
        },
      });
      const source = (
        overrides: Partial<CrmSourceClient> = {},
      ): CrmSourceClient => ({
        profile: async () => ({ email: me, aliases: [me], historyId: "start" }),
        listMessages: async () => ({ ids: [], pageToken: null }),
        history: async () => ({ items: [], pageToken: null, cursor: "end" }),
        message: async (id) => mail(id),
        thread: async (id) => [mail(id)],
        calendarPage: async () => ({
          events: [],
          pageToken: null,
          cursor: "cal",
        }),
        event: async () => {
          throw Object.assign(new Error("not found"), { code: 404 });
        },
        draftPage: async () => ({ items: [], pageToken: null }),
        moveToSpam: async () => {},
        ...overrides,
      });
      const run = (thread?: CrmSourceClient["thread"]) =>
        asA(() =>
          runIntroReads(
            lease.owner,
            source(thread ? { thread } : {}),
            [me],
            () => true,
            new AbortController().signal,
          ),
        );
      /** An email conversation between Toni, Cole and him. message_count
       * stays 0 so a sync run's sorting leaves it alone. */
      async function convo({
        lastAt = daysAgo(1),
        channel = "email",
        archived = false,
        pitch = null,
      }: {
        lastAt?: Date;
        channel?: string;
        archived?: boolean;
        pitch?: string | null;
      } = {}) {
        const row = (
          await pool.query<{ id: string; external_id: string }>(
            `INSERT INTO crm_conversations(user_id,channel,external_id,first_message_at,last_message_at,archived_at,pitch)
             VALUES ($1,$2,$3,$4,$4,$5,$6) RETURNING id,external_id`,
            [
              A,
              channel,
              `thread-${++made}`,
              lastAt,
              archived ? new Date() : null,
              pitch,
            ],
          )
        ).rows[0];
        await pool.query(
          "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) SELECT $1,$2,unnest($3::uuid[])",
          [A, row.id, [toni.id, cole.id]],
        );
        await pool.query(
          "INSERT INTO crm_messages(user_id,conversation_id,channel,external_id,direction,sent_at,from_value,message_kind,source_version) VALUES ($1,$2,$3,$4,'in',$5,'toni@example.org','human','test')",
          [A, row.id, channel, `message-${made}`, lastAt],
        );
        return row;
      }
      const queue = (id: string, origin: "flag" | "lookback") =>
        pool.query(
          "INSERT INTO crm_intro_reads(user_id,conversation_id,origin) VALUES ($1,$2,$3)",
          [A, id, origin],
        );
      const readRow = async (id: string) =>
        (
          await pool.query(
            "SELECT * FROM crm_intro_reads WHERE user_id=$1 AND conversation_id=$2",
            [A, id],
          )
        ).rows[0];
      const reads = async () =>
        (
          await pool.query<{ conversation_id: string; origin: string }>(
            "SELECT conversation_id,origin,status FROM crm_intro_reads WHERE user_id=$1 ORDER BY created_at,conversation_id",
            [A],
          )
        ).rows;
      const receipt = async (key: string) =>
        (
          await pool.query(
            "SELECT action,result FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2",
            [A, key],
          )
        ).rows[0];
      const set = (sql: string, values: unknown[] = []) =>
        pool.query(`UPDATE crm_settings SET ${sql} WHERE user_id=$1`, [
          A,
          ...values,
        ]);

      beforeEach(async () => {
        await pool.query(
          "INSERT INTO crm_settings(user_id) VALUES ($1) ON CONFLICT DO NOTHING",
          [A],
        );
        await set("sync_enabled=true,test_drive_done_at=now(),ai_enabled=true");
        lease = (await asA(claimSyncLease))!;
        toni = await person("Toni Merriman", "toni@example.org");
        cole = await person("Cole Ashby", "cole@kla.org");
        conv = await convo();
        found = [
          {
            introducer_email: "toni@example.org",
            introduced_name: "Cole Ashby",
            introduced_email: "cole@kla.org",
            introduced_company: null,
            stage: "introduced",
          },
        ];
        model.complete.mockReset();
        model.configured.mockReset();
        model.complete.mockImplementation(async () => ({
          value: { introductions: found },
        }));
      });

      it("reads nothing until it is started", async () => {
        await queue(conv.id, "flag");
        expect(await run()).toEqual({ read: 0, added: 0 });
        expect(model.complete).not.toHaveBeenCalled();
        expect(await asA(startIntroReading)).toEqual({ ok: true });
        // Pressing Start twice is harmless.
        await asA(startIntroReading);
        expect(await receipt("intro_reading:start")).toMatchObject({
          action: "intro_reading_start",
        });
        expect((await run()).read).toBe(1);
      });

      it("reads a flagged conversation, adds what it finds and marks it read", async () => {
        await asA(startIntroReading);
        await queue(conv.id, "flag");
        expect(await run()).toEqual({ read: 1, added: 1 });
        expect(await readRow(conv.id)).toMatchObject({
          status: "done",
          attempts: 0,
          last_error: null,
        });
        expect((await readRow(conv.id)).read_at).toBeInstanceOf(Date);
        expect((await map()).links).toEqual([
          expect.objectContaining({
            from: toni.id,
            to: cole.id,
            stage: "introduced",
            source: "ai",
            thread_id: conv.external_id,
          }),
        ]);
        // The reader was told who he is, and the call was counted as the reader's.
        const told = JSON.parse(model.complete.mock.calls[0][0][1].content);
        expect(told.user).toEqual({ name: null, emails: [me] });
        expect(
          (
            await pool.query(
              "SELECT purpose FROM crm_ai_usage WHERE user_id=$1",
              [A],
            )
          ).rows,
        ).toEqual([{ purpose: "intro_reader" }]);
        // Read once: the next pass has nothing to do.
        expect(await run()).toEqual({ read: 0, added: 0 });
        expect(model.complete).toHaveBeenCalledTimes(1);
      });

      it("tells the gate who he is and what the reader saw", async () => {
        await asA(startIntroReading);
        await queue(conv.id, "flag");
        await pool.query("UPDATE public.users SET name='Cole Ashby' WHERE id=$1", [
          A,
        ]);
        try {
          // The reader names him as the person introduced: refused.
          expect(await run()).toEqual({ read: 1, added: 0 });
        } finally {
          await pool.query("UPDATE public.users SET name=NULL WHERE id=$1", [A]);
        }
        expect((await readRow(conv.id)).status).toBe("done");
        // A name that is only in the reader's answer: nobody is made.
        const two = await convo();
        await queue(two.id, "flag");
        found = [{ ...found[0], introduced_name: "Dana Wu", introduced_email: null }];
        const people = async () =>
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM crm_people WHERE user_id=$1",
              [A],
            )
          ).rows[0].n;
        const before = await people();
        expect(await run()).toEqual({ read: 1, added: 0 });
        expect(await people()).toBe(before);
        expect((await map()).links).toEqual([]);
      });

      it("checks a name against what the reader was sent, not the part that was cut to fit", async () => {
        await asA(startIntroReading);
        await queue(conv.id, "flag");
        // A setting small enough that a long email is cut short.
        await set("ai_max_input_tokens=4000");
        const long = `Arturo, meet Cole Ashby. ${"Some news first. ".repeat(110)}And meet Dana Wu.`;
        // The reader answers with a name from the part it was never sent.
        found = [
          ...found,
          { ...found[0], introduced_name: "Dana Wu", introduced_email: null },
        ];
        expect(
          await run(async (id) => [{ ...mail(id), text: long }]),
        ).toEqual({ read: 1, added: 1 });
        const told = JSON.parse(model.complete.mock.calls[0][0][1].content);
        expect(told.messages[0].text.length).toBeLessThan(long.length);
        expect(JSON.stringify(told)).not.toContain("Dana Wu");
        expect((await map()).people.map((p) => p.name).sort()).toEqual([
          "Cole Ashby",
          "Toni Merriman",
        ]);
      });

      it("queues the look-back once, from August 1, for eligible conversations only", async () => {
        // conv (yesterday) is already queued by the sorter: it keeps its row.
        await queue(conv.id, "flag");
        // 2026-07-31 23:00 and 2026-08-01 00:30, New York (EDT, UTC-4).
        await convo({ lastAt: new Date("2026-08-01T03:00:00Z") });
        const august = await convo({
          lastAt: new Date("2026-08-01T04:30:00Z"),
        });
        await convo({
          lastAt: new Date("2026-09-01T12:00:00Z"),
          archived: true,
        });
        await convo({
          lastAt: new Date("2026-09-01T12:00:00Z"),
          channel: "linkedin",
        });
        await convo({
          lastAt: new Date("2026-09-01T12:00:00Z"),
          pitch: "filtered",
        });
        await asA(startIntroReading);
        await asA(() => queueIntroLookback(lease.owner));
        await asA(() => queueIntroLookback(lease.owner));
        expect(
          (await reads())
            .filter((r) => r.origin === "lookback")
            .map((r) => r.conversation_id),
        ).toEqual([august.id]);
        expect((await readRow(conv.id)).origin).toBe("flag");
        expect(await receipt("intro_lookback:2026-08-01")).toEqual({
          action: "intro_lookback",
          result: { queued: 1 },
        });
        // Done once: a conversation that turns up later isn't added by it.
        const later = await convo({ lastAt: new Date("2026-09-02T12:00:00Z") });
        await asA(() => queueIntroLookback(lease.owner));
        expect(await readRow(later.id)).toBeUndefined();
      });

      it("doesn't queue the look-back before the start", async () => {
        await asA(() => queueIntroLookback(lease.owner));
        expect(await reads()).toEqual([]);
        expect(await receipt("intro_lookback:2026-08-01")).toBeUndefined();
        await asA(startIntroReading);
        await asA(() => queueIntroLookback(lease.owner));
        expect(await reads()).toEqual([
          { conversation_id: conv.id, origin: "lookback", status: "pending" },
        ]);
      });

      it("backs off a read whose thread Gmail can't give, and reads the others (Review Focus 4)", async () => {
        await asA(startIntroReading);
        const gone = await convo();
        await queue(gone.id, "flag");
        await queue(conv.id, "flag");
        // A refusal that is this thread's own (400), not an outage.
        const r = await run(async (id) => {
          if (id === gone.external_id)
            throw Object.assign(new Error("Bad Request"), {
              response: { status: 400 },
            });
          return [mail(id)];
        });
        expect(r.read).toBe(1);
        expect(await readRow(gone.id)).toMatchObject({
          status: "failed",
          attempts: 1,
          last_error: "400",
        });
        expect(
          (await readRow(gone.id)).next_attempt_at.getTime(),
        ).toBeGreaterThan(Date.now());
        expect((await readRow(conv.id)).status).toBe("done");
        // Not due yet: the next pass leaves it.
        expect(await run()).toEqual({ read: 0, added: 0 });
      });

      it("marks a conversation with nothing left in Gmail read, without asking the AI", async () => {
        await asA(startIntroReading);
        await queue(conv.id, "flag");
        expect(await run(async () => [])).toEqual({ read: 0, added: 0 });
        expect((await readRow(conv.id)).status).toBe("done");
        expect(model.complete).not.toHaveBeenCalled();
      });

      describe("drafts, Trash and Spam", () => {
        /** A message of his in this thread that the sorter would never see. */
        const unsent = (threadId: string, label: string): SourceMessage => ({
          ...mail(threadId),
          id: `${threadId}-${label}`,
          labels: [label],
          sentAt: new Date().toISOString(),
          text: "Wendy, could you introduce me to Dana Wu?",
          headers: {
            from: "Arturo <a@goamaru.com>",
            to: "Wendy Ortiz <wendy@example.org>",
            cc: "",
            subject: "Meet Cole",
          },
        });
        const told = () =>
          JSON.parse(model.complete.mock.calls[0][0][1].content) as {
            messages: Array<{ to: string; text: string }>;
          };

        it("doesn't give the reader a draft, or mail in Trash or Spam, nor count who is on them", async () => {
          await asA(startIntroReading);
          await queue(conv.id, "flag");
          await person("Wendy Ortiz", "wendy@example.org");
          // The reader answers as if it had seen the draft: Wendy isn't in
          // the conversation it was given, so that one is refused.
          found = [
            ...found,
            {
              introducer_email: "wendy@example.org",
              introduced_name: "Dana Wu",
              introduced_email: null,
              introduced_company: null,
              stage: "asked",
            },
          ];
          const r = await run(async (id) => [
            mail(id),
            unsent(id, "DRAFT"),
            unsent(id, "TRASH"),
            unsent(id, "SPAM"),
          ]);
          expect(r).toEqual({ read: 1, added: 1 });
          expect(told().messages).toHaveLength(1);
          expect(JSON.stringify(told())).not.toContain("Dana Wu");
          expect(JSON.stringify(told())).not.toContain("wendy@example.org");
          expect((await map()).links.map((l) => l.to)).toEqual([cole.id]);
        });

        it("lists who is on From, To and Cc of what the reader is given, names as written", () => {
          const view = readerView(
            [
              {
                ...mail("t"),
                headers: {
                  ...mail("t").headers,
                  cc: '"Ashby, Cole" <Cole@kla.org>, rosa.lind@kla.org',
                },
              },
              unsent("t", "DRAFT"),
            ],
            { name: "Arturo", emails: [me] },
            100_000,
          )!;
          expect(view.thread.entries).toEqual([
            { name: "Toni Merriman", email: "toni@example.org" },
            { name: "Arturo", email: "a@goamaru.com" },
            { name: "Ashby, Cole", email: "cole@kla.org" },
            { name: "", email: "rosa.lind@kla.org" },
          ]);
        });

        it("reads those names from the whole line, not the line cut to fit", () => {
          // A To line the reader's 500-character cut ends inside a quoted
          // name: read cut, Rosa's entry would carry the next one's words.
          const start = '"Lind, Rosa" <rosa@lind.org>, "Pad, ';
          const end = '" <pad@example.org>, ';
          const pad = "x".repeat(500 - start.length - end.length - '"Oka'.length);
          const to = `${start}${pad}${end}"Okafor, Rae" <rae@else.org>`;
          const message = { ...mail("t"), headers: { ...mail("t").headers, to } };
          const view = readerView([message], { name: "Arturo", emails: [me] }, 100_000)!;
          expect(view.input.messages[0].to).toBe(to.slice(0, 500));
          expect(view.thread.entries).toEqual([
            { name: "Toni Merriman", email: "toni@example.org" },
            { name: "Lind, Rosa", email: "rosa@lind.org" },
            { name: `Pad, ${pad}`, email: "pad@example.org" },
            { name: "Okafor, Rae", email: "rae@else.org" },
            { name: "Ashby, Cole", email: "cole@kla.org" },
          ]);
        });

        it("marks a thread with nothing else in it read, without asking the AI", async () => {
          await asA(startIntroReading);
          await queue(conv.id, "flag");
          expect(await run(async (id) => [unsent(id, "DRAFT")])).toEqual({
            read: 0,
            added: 0,
          });
          expect((await readRow(conv.id)).status).toBe("done");
          expect(model.complete).not.toHaveBeenCalled();
        });

        it("says a sample couldn't read a thread with nothing else in it", async () => {
          await pool.query(
            "UPDATE crm_conversations SET subject='Intros' WHERE user_id=$1 AND id=$2",
            [A, conv.id],
          );
          const result = await asA(() =>
            introSample(
              {},
              source({ thread: async (id) => [unsent(id, "TRASH")] }),
            ),
          );
          expect(result).toEqual({
            rows: [
              {
                subject: "Intros",
                day: expect.any(String),
                found: [],
                unread: true,
              },
            ],
          });
          expect(model.complete).not.toHaveBeenCalled();
        });
      });

      it("backs off a read the AI fails on, and never stores what it said", async () => {
        await asA(startIntroReading);
        await queue(conv.id, "flag");
        // A refusal of this request (400), its message holding an address.
        model.complete.mockRejectedValue(
          new OpenAIRequestError(
            "OpenAI request failed (400). Cole Ashby <cole@kla.org>",
            "http",
            400,
          ),
        );
        expect(await run()).toEqual({ read: 0, added: 0 });
        expect(await readRow(conv.id)).toMatchObject({
          status: "failed",
          attempts: 1,
          last_error: "400",
        });
      });

      describe("an outage pauses the pass; a conversation's own failure backs off only that read", () => {
        let two: { id: string; external_id: string };
        let threads: string[];
        const failing =
          (fail: (id: string) => unknown) => async (id: string) => {
            threads.push(id);
            const error = fail(id);
            if (error) throw error;
            return [mail(id)];
          };
        const rows = async () =>
          (
            await pool.query(
              "SELECT status,attempts,last_error FROM crm_intro_reads WHERE user_id=$1 ORDER BY status,last_error",
              [A],
            )
          ).rows;
        const untouched = { status: "pending", attempts: 0, last_error: null };
        /** A day ago and `seconds` on: newer than `conv`, so read before it. */
        const newer = (seconds: number) =>
          new Date(Date.now() - 86_400_000 + seconds * 1000);
        beforeEach(async () => {
          await asA(startIntroReading);
          two = await convo({ lastAt: newer(1) });
          await queue(conv.id, "flag");
          await queue(two.id, "flag");
          threads = [];
        });

        /** Minutes until a read is due again; null when it is due now. */
        const dueIn = async (id: string) => {
          const at = (await readRow(id)).next_attempt_at as Date | null;
          return at && Math.round((at.getTime() - Date.now()) / 60_000);
        };
        const http = (status: number) =>
          new OpenAIRequestError(
            `OpenAI request failed (${status}). Try again later.`,
            "http",
            status,
          );

        it("ends the pass when the AI isn't answering, counts no try, and starts the next run with a different read", async () => {
          for (const error of [
            http(503),
            http(401),
            http(403),
            http(408),
            http(429),
            new OpenAIRequestError(
              "Could not reach OpenAI. Try again later.",
              "network",
            ),
          ]) {
            await pool.query(
              "UPDATE crm_intro_reads SET next_attempt_at=NULL WHERE user_id=$1",
              [A],
            );
            threads = [];
            model.complete.mockRejectedValueOnce(error);
            expect(await run(failing(() => null))).toEqual({
              read: 0,
              added: 0,
            });
            // `two` is the newer conversation: read first, and put off.
            expect(threads).toEqual([two.external_id]);
            expect(await rows()).toEqual([untouched, untouched]);
            expect(await dueIn(two.id)).toBe(15);
            expect(await dueIn(conv.id)).toBeNull();
          }
          // The AI is back: the next run starts with the other read.
          threads = [];
          expect((await run(failing(() => null))).read).toBe(1);
          expect(threads).toEqual([conv.external_id]);
          expect(await readRow(two.id)).toMatchObject({
            status: "pending",
            attempts: 0,
          });
        });

        it("counts an AI timeout as that read's failed try, and ends the pass", async () => {
          model.complete.mockRejectedValue(
            new OpenAIRequestError(
              "KITT's request was cancelled or timed out.",
              "timeout",
            ),
          );
          expect(await run(failing(() => null))).toEqual({ read: 0, added: 0 });
          expect(threads).toEqual([two.external_id]);
          expect(await rows()).toEqual([
            { status: "failed", attempts: 1, last_error: "timeout" },
            untouched,
          ]);
          // A slow spell costs one read one try a run; a conversation the AI
          // can never finish is given up after five.
          for (let i = 2; i <= 5; i++) {
            await pool.query(
              "UPDATE crm_intro_reads SET next_attempt_at=NULL WHERE user_id=$1",
              [A],
            );
            await run(failing(() => null));
          }
          expect(await readRow(two.id)).toMatchObject({
            status: "failed",
            attempts: 5,
          });
          expect(await readRow(conv.id)).toMatchObject(untouched);
          await pool.query(
            "UPDATE crm_intro_reads SET next_attempt_at=NULL WHERE user_id=$1",
            [A],
          );
          model.complete.mockImplementation(async () => ({
            value: { introductions: found },
          }));
          threads = [];
          expect((await run(failing(() => null))).read).toBe(1);
          expect(threads).toEqual([conv.external_id]);
        });

        it("leaves a read as it was when the run's own time runs out mid-call", async () => {
          const cut = new AbortController();
          model.complete.mockImplementation(async () => {
            cut.abort();
            throw new OpenAIRequestError(
              "KITT's request was cancelled or timed out.",
              "timeout",
            );
          });
          expect(
            await asA(() =>
              runIntroReads(lease.owner, source(), [me], () => true, cut.signal),
            ),
          ).toEqual({ read: 0, added: 0 });
          expect(await rows()).toEqual([untouched, untouched]);
          expect(await dueIn(two.id)).toBeNull();
        });

        describe("a failure that hits every read", () => {
          const refused = () =>
            new OpenAIRequestError(
              "OpenAI request failed (400). Invalid schema for Cole Ashby <cole@kla.org>",
              "http",
              400,
            );
          let three: { id: string; external_id: string };
          let four: { id: string; external_id: string };
          beforeEach(async () => {
            // Read order, newest first: four, three, two, conv.
            three = await convo({ lastAt: newer(2) });
            four = await convo({ lastAt: newer(3) });
            await queue(three.id, "flag");
            await queue(four.id, "flag");
          });

          it("puts off three reads in a row that fail the same way, counts none, and ends the pass", async () => {
            model.complete.mockRejectedValue(refused());
            expect(await run(failing(() => null))).toEqual({
              read: 0,
              added: 0,
            });
            expect(threads).toEqual([
              four.external_id,
              three.external_id,
              two.external_id,
            ]);
            expect(await rows()).toEqual([
              untouched,
              untouched,
              untouched,
              untouched,
            ]);
            for (const read of [four, three, two])
              expect(await dueIn(read.id)).toBe(15);
            expect(await dueIn(conv.id)).toBeNull();
            // Nothing is spent: the look-back isn't "done" by a refusal.
            expect((await map()).reading).toEqual({ state: "running", left: 4 });
          });

          it("writes failures as failed once a success follows them", async () => {
            model.complete
              .mockRejectedValueOnce(refused())
              .mockRejectedValueOnce(refused());
            expect((await run(failing(() => null))).read).toBe(2);
            expect(threads).toHaveLength(4);
            expect(await rows()).toEqual([
              { status: "done", attempts: 0, last_error: null },
              { status: "done", attempts: 0, last_error: null },
              { status: "failed", attempts: 1, last_error: "400" },
              { status: "failed", attempts: 1, last_error: "400" },
            ]);
          });

          it("writes them as failed when the pass ends, and only the same code three times running trips it", async () => {
            // 413, then 400 three times: the 413 is the conversation's own.
            model.complete
              .mockRejectedValueOnce(http(413))
              .mockRejectedValue(refused());
            expect(await run(failing(() => null))).toEqual({
              read: 0,
              added: 0,
            });
            expect(threads).toHaveLength(4);
            expect(await rows()).toEqual([
              { status: "failed", attempts: 1, last_error: "413" },
              untouched,
              untouched,
              untouched,
            ]);
            expect(await dueIn(four.id)).toBe(1);
            for (const read of [three, two, conv])
              expect(await dueIn(read.id)).toBe(15);
            // 400, 413, 400, 413: no three alike in a row, so each counts.
            await pool.query(
              "UPDATE crm_intro_reads SET status='pending',attempts=0,next_attempt_at=NULL,last_error=NULL WHERE user_id=$1",
              [A],
            );
            model.complete
              .mockReset()
              .mockRejectedValueOnce(refused())
              .mockRejectedValueOnce(http(413))
              .mockRejectedValueOnce(refused())
              .mockRejectedValueOnce(http(413));
            await run(failing(() => null));
            expect(await rows()).toEqual([
              { status: "failed", attempts: 1, last_error: "400" },
              { status: "failed", attempts: 1, last_error: "400" },
              { status: "failed", attempts: 1, last_error: "413" },
              { status: "failed", attempts: 1, last_error: "413" },
            ]);
          });

          it("logs one line a pass, with counts and codes and no words from the email", async () => {
            const log = vi.spyOn(console, "log").mockImplementation(() => {});
            try {
              // four: refused (its own); three: read; two: the AI is down.
              model.complete
                .mockRejectedValueOnce(refused())
                .mockResolvedValueOnce({ value: { introductions: found } })
                .mockRejectedValueOnce(http(503));
              await run(failing(() => null));
              const lines = () =>
                log.mock.calls.filter((c) => c[0] === "[crm-sync] intro reads");
              expect(lines()).toEqual([
                [
                  "[crm-sync] intro reads",
                  { read: 1, added: 1, failed: 1, stopped: "ai_503" },
                ],
              ]);
              const said = JSON.stringify(log.mock.calls);
              for (const word of [
                "Cole",
                "Ashby",
                "Toni",
                "Merriman",
                "kla.org",
                "example.org",
                "goamaru",
                "Meet",
                "Invalid schema",
              ])
                expect(said).not.toContain(word);
              // A pass that reads cleanly says so without a stop.
              log.mockClear();
              await pool.query(
                "UPDATE crm_intro_reads SET next_attempt_at=NULL WHERE user_id=$1 AND status='pending'",
                [A],
              );
              model.complete.mockImplementation(async () => ({
                value: { introductions: found },
              }));
              await run(failing(() => null));
              expect(lines()).toEqual([
                ["[crm-sync] intro reads", { read: 2, added: 0, failed: 0 }],
              ]);
              // Nothing due: nothing said.
              log.mockClear();
              await run(failing(() => null));
              expect(lines()).toEqual([]);
            } finally {
              log.mockRestore();
            }
          });
        });

        it("backs off a read whose AI answer was invalid or too large, and reads the next", async () => {
          const three = await convo();
          await queue(three.id, "flag");
          model.complete
            .mockRejectedValueOnce(
              new OpenAIStructuredOutputError("Use exactly the schema."),
            )
            .mockRejectedValueOnce(
              new OpenAIRequestError(
                "OpenAI request failed (413). Try again later.",
                "http",
                413,
              ),
            );
          expect((await run(failing(() => null))).read).toBe(1);
          expect(await rows()).toEqual([
            { status: "done", attempts: 0, last_error: null },
            { status: "failed", attempts: 1, last_error: "413" },
            {
              status: "failed",
              attempts: 1,
              last_error: "AI_INVALID_STRUCTURED_OUTPUT",
            },
          ]);
        });

        it("ends the pass, reads untouched, when Gmail answers 503 or can't be reached", async () => {
          for (const error of [
            Object.assign(new Error("Backend Error"), {
              response: { status: 503 },
            }),
            Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
            // A timeout, as fetch reports it: on the error or on its cause.
            Object.assign(new Error("The operation timed out."), {
              name: "TimeoutError",
            }),
            Object.assign(new TypeError("fetch failed"), {
              cause: Object.assign(new Error("The operation timed out."), {
                name: "TimeoutError",
              }),
            }),
          ]) {
            threads = [];
            expect(await run(failing(() => error))).toEqual({
              read: 0,
              added: 0,
            });
            expect(threads).toHaveLength(1);
            expect(await rows()).toEqual([untouched, untouched]);
            // Gmail being down puts nothing off: the queue is as it was.
            expect(await dueIn(two.id)).toBeNull();
          }
          expect(model.complete).not.toHaveBeenCalled();
        });

        it("marks a thread Gmail says is gone read, without the AI, and goes on", async () => {
          const r = await run(
            failing((id) =>
              id === two.external_id
                ? Object.assign(new Error("Not Found"), {
                    response: { status: 404 },
                  })
                : null,
            ),
          );
          expect(r.read).toBe(1);
          expect(threads).toHaveLength(2);
          expect(model.complete).toHaveBeenCalledTimes(1);
          expect(await readRow(two.id)).toMatchObject({
            status: "done",
            attempts: 0,
          });
          expect((await readRow(conv.id)).status).toBe("done");
        });

        it("backs off a read whose introductions can't be saved, and reads the next", async () => {
          // Saving fails for `two` alone (read first: it is the newest).
          // A module mock can't reach the pass (intro-reads and intro-pass
          // import each other), so the database refuses instead.
          await pool.query(
            "UPDATE crm_conversations SET last_message_at=now() WHERE id=$1",
            [two.id],
          );
          await pool.query(`CREATE FUNCTION refuse_link_for_test() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
              IF NEW.source_conversation_id = '${two.id}' THEN RAISE EXCEPTION 'could not save'; END IF;
              RETURN NEW;
            END $$`);
          await pool.query(
            "CREATE TRIGGER refuse_link BEFORE INSERT ON crm_person_links FOR EACH ROW EXECUTE FUNCTION refuse_link_for_test()",
          );
          try {
            expect((await run(failing(() => null))).read).toBe(1);
          } finally {
            await pool.query("DROP TRIGGER refuse_link ON crm_person_links");
            await pool.query("DROP FUNCTION refuse_link_for_test()");
          }
          expect(threads).toEqual([two.external_id, conv.external_id]);
          expect(await readRow(two.id)).toMatchObject({
            status: "failed",
            attempts: 1,
            last_error: "P0001",
          });
          expect((await readRow(conv.id)).status).toBe("done");
        });
      });

      it("stops quietly when the day's AI budget is spent, leaving reads pending (Review Focus 5)", async () => {
        await asA(startIntroReading);
        await queue(conv.id, "flag");
        // Today's attempts (none) already reach the limit: reserveUsage says 429.
        /** The read was tried and put off 15 minutes; then it is made due again. */
        const putOff = async () => {
          const row = await readRow(conv.id);
          expect(row).toMatchObject({
            status: "pending",
            attempts: 0,
            last_error: null,
          });
          expect(
            Math.round((row.next_attempt_at.getTime() - Date.now()) / 60_000),
          ).toBe(15);
          await pool.query(
            "UPDATE crm_intro_reads SET next_attempt_at=NULL WHERE user_id=$1",
            [A],
          );
        };
        await set("ai_daily_limit=0");
        expect(await run()).toEqual({ read: 0, added: 0 });
        await putOff();
        // AI turned off (409), or not set up: the same.
        await set("ai_daily_limit=100,ai_enabled=false");
        expect(await run()).toEqual({ read: 0, added: 0 });
        await putOff();
        await set("ai_enabled=true");
        model.configured.mockRejectedValue(
          new OpenAIConfigurationError("OPENAI_API_KEY is missing."),
        );
        expect(await run()).toEqual({ read: 0, added: 0 });
        await putOff();
        expect(model.complete).not.toHaveBeenCalled();
      });

      it("leaves look-back reads for later once half the day's AI budget is used, and still reads flagged ones", async () => {
        await asA(startIntroReading);
        const old = await convo({ lastAt: daysAgo(40) });
        await queue(old.id, "lookback");
        await queue(conv.id, "flag");
        // Half of 2 attempts: the flagged read takes the first, so the
        // look-back read waits.
        await set("ai_daily_limit=2");
        expect((await run()).read).toBe(1);
        expect((await readRow(conv.id)).status).toBe("done");
        expect((await readRow(old.id)).status).toBe("pending");
        // Half of the day's dollars, measured, counts the same.
        await set("ai_daily_limit=100,ai_daily_budget_usd=1");
        await pool.query(
          "INSERT INTO crm_ai_usage(user_id,budget_day,purpose,status,reserved_cost_usd,actual_cost_usd) VALUES ($1,$2,'sorter','measured',0.5,0.5)",
          [A, dayInNewYork()],
        );
        expect((await run()).read).toBe(0);
        expect((await readRow(old.id)).status).toBe("pending");
        // Under half again: it is read, as the look-back's.
        await set("ai_daily_budget_usd=5");
        expect((await run()).read).toBe(1);
        expect((await readRow(old.id)).status).toBe("done");
        expect(
          (
            await pool.query(
              "SELECT purpose FROM crm_ai_usage WHERE user_id=$1 AND purpose LIKE 'intro%' ORDER BY created_at",
              [A],
            )
          ).rows.map((r) => r.purpose),
        ).toEqual(["intro_reader", "intro_lookback"]);
      });

      it("gives up on a read after five failures", async () => {
        await asA(startIntroReading);
        await queue(conv.id, "flag");
        // The look-back has run (it finds conv already queued).
        await asA(() => queueIntroLookback(lease.owner));
        const due = () =>
          pool.query(
            "UPDATE crm_intro_reads SET next_attempt_at=now()-interval '1 minute' WHERE user_id=$1",
            [A],
          );
        const pending = () =>
          asA(() => pendingIntroReads(lease.owner, 10, { lookback: true }));
        for (let i = 0; i < 4; i++)
          await asA(() => introReadFailed(lease.owner, conv.id, "500"));
        await due();
        expect(await pending()).toEqual([
          {
            conversation_id: conv.id,
            external_id: conv.external_id,
            origin: "flag",
          },
        ]);
        expect((await map()).reading).toEqual({ state: "running", left: 1 });
        await asA(() => introReadFailed(lease.owner, conv.id, "500"));
        await due();
        expect(await pending()).toEqual([]);
        expect(await run()).toEqual({ read: 0, added: 0 });
        expect((await map()).reading).toEqual({ state: "done", left: 0 });
      });

      it("backs off longer after each failure, up to an hour", async () => {
        await queue(conv.id, "flag");
        const wait = async () => {
          const r = await readRow(conv.id);
          return Math.round(
            (r.next_attempt_at.getTime() - r.updated_at.getTime()) / 1000,
          );
        };
        const waits = [];
        for (let i = 0; i < 8; i++) {
          await asA(() => introReadFailed(lease.owner, conv.id, "500"));
          waits.push(await wait());
        }
        expect(waits).toEqual([60, 120, 240, 480, 960, 1920, 3600, 3600]);
      });

      it("reports how much is left to read", async () => {
        const two = await convo();
        const three = await convo({ lastAt: daysAgo(40) });
        await queue(conv.id, "flag");
        await queue(two.id, "flag");
        await queue(three.id, "lookback");
        expect((await map()).reading).toEqual({ state: "off", left: 0 });
        await asA(startIntroReading);
        expect((await map()).reading).toEqual({ state: "running", left: 3 });
        // The look-back has run (everything is queued already).
        await asA(() => queueIntroLookback(lease.owner));
        await run();
        expect((await map()).reading).toEqual({ state: "done", left: 0 });
      });

      it("says it is reading from the moment he presses Start until the look-back has run", async () => {
        await asA(startIntroReading);
        // Nothing queued yet: the look-back hasn't run.
        expect((await map()).reading).toEqual({ state: "running", left: 0 });
        await asA(() => queueIntroLookback(lease.owner));
        expect(await receipt("intro_lookback:2026-08-01")).toMatchObject({
          result: { queued: 1 },
        });
        expect((await map()).reading).toEqual({ state: "running", left: 1 });
        await run();
        expect((await map()).reading).toEqual({ state: "done", left: 0 });
      });

      it("is done once the look-back finds nothing to queue", async () => {
        // The only conversation is from before August 1.
        await pool.query(
          "UPDATE crm_conversations SET last_message_at='2026-07-01T12:00:00Z' WHERE id=$1",
          [conv.id],
        );
        await asA(startIntroReading);
        expect((await map()).reading).toEqual({ state: "running", left: 0 });
        await asA(() => queueIntroLookback(lease.owner));
        expect(await receipt("intro_lookback:2026-08-01")).toMatchObject({
          result: { queued: 0 },
        });
        expect((await map()).reading).toEqual({ state: "done", left: 0 });
      });

      describe("Stop", () => {
        it("turns reading off whatever is queued, and Start resumes where it was", async () => {
          await asA(startIntroReading);
          // The look-back has run (conv is queued by it); one more is flagged.
          await asA(() => queueIntroLookback(lease.owner));
          const two = await convo();
          await queue(two.id, "flag");
          expect((await map()).reading).toEqual({ state: "running", left: 2 });
          expect(await asA(stopIntroReading)).toEqual({ ok: true });
          // Pressing it twice is harmless.
          expect(await asA(stopIntroReading)).toEqual({ ok: true });
          expect(await receipt("intro_reading:start")).toBeUndefined();
          expect((await map()).reading).toEqual({ state: "off", left: 0 });
          // Nothing is read, by a pass or a whole sync run.
          expect(await run()).toEqual({ read: 0, added: 0 });
          await asA(() => releaseSyncLease(lease.owner));
          await asA(() => runCrmSync({ client: source() }));
          lease = (await asA(claimSyncLease))!;
          expect(model.complete).not.toHaveBeenCalled();
          // The look-back's receipt and the queue are as they were.
          expect(await receipt("intro_lookback:2026-08-01")).toMatchObject({
            result: { queued: 1 },
          });
          expect(await reads()).toEqual([
            { conversation_id: conv.id, origin: "lookback", status: "pending" },
            { conversation_id: two.id, origin: "flag", status: "pending" },
          ]);
          // Start again: it goes on, and the look-back isn't queued twice.
          await asA(startIntroReading);
          expect((await map()).reading).toEqual({ state: "running", left: 2 });
          await asA(() => queueIntroLookback(lease.owner));
          expect(await reads()).toHaveLength(2);
          expect((await run()).read).toBe(2);
          expect((await map()).reading).toEqual({ state: "done", left: 0 });
        });

        it("starts no further read once it is pressed during a pass", async () => {
          await asA(startIntroReading);
          const two = await convo({
            lastAt: new Date(Date.now() - 86_400_000 + 1000),
          });
          await queue(conv.id, "flag");
          await queue(two.id, "flag");
          const fetched: string[] = [];
          const log = vi.spyOn(console, "log").mockImplementation(() => {});
          try {
            // He presses Stop while the first conversation is being fetched.
            const r = await run(async (id) => {
              fetched.push(id);
              await asA(stopIntroReading);
              return [mail(id)];
            });
            // The read under way finishes; the next isn't started.
            expect(r).toEqual({ read: 1, added: 1 });
            expect(fetched).toEqual([two.external_id]);
            expect(await readRow(conv.id)).toMatchObject({
              status: "pending",
              attempts: 0,
              next_attempt_at: null,
            });
            expect(
              log.mock.calls.filter((c) => c[0] === "[crm-sync] intro reads"),
            ).toEqual([
              [
                "[crm-sync] intro reads",
                { read: 1, added: 1, failed: 0, stopped: "off" },
              ],
            ]);
          } finally {
            log.mockRestore();
          }
        });
      });

      it("runs both chores inside a sync run", async () => {
        await asA(startIntroReading);
        await queue(conv.id, "flag");
        // runCrmSync claims its own lease.
        await asA(() => releaseSyncLease(lease.owner));
        const result = await asA(() => runCrmSync({ client: source() }));
        expect(result.locked).toBe(false);
        expect(result.run?.chores).toBeUndefined();
        expect((await map()).links).toEqual([
          expect.objectContaining({ from: toni.id, to: cole.id }),
        ]);
        expect(await receipt("intro_lookback:2026-08-01")).toMatchObject({
          result: { queued: 0 },
        });
        expect((await readRow(conv.id)).status).toBe("done");
      });

      it("reads last in a sync run, after summaries, and not at all with AI off", async () => {
        await asA(startIntroReading);
        await queue(conv.id, "flag");
        await asA(() => releaseSyncLease(lease.owner));
        const thread = async (id: string) => {
          watch.calls.push("thread");
          return [mail(id)];
        };
        await set("ai_enabled=false");
        watch.calls.length = 0;
        await asA(() => runCrmSync({ client: source({ thread }) }));
        expect(watch.calls).toEqual([]);
        expect((await readRow(conv.id)).status).toBe("pending");
        await set("ai_enabled=true");
        await asA(() => runCrmSync({ client: source({ thread }) }));
        expect(watch.calls).toEqual(["summaries", "thread"]);
        expect((await readRow(conv.id)).status).toBe("done");
      });

      describe("a sample before Start", () => {
        /** Row counts per table, for user A. */
        const counts = async (tables: string[]) =>
          Object.fromEntries(
            await Promise.all(
              tables.map(async (t) => [
                t,
                (
                  await pool.query<{ n: number }>(
                    `SELECT count(*)::int AS n FROM ${t} WHERE user_id=$1`,
                    [A],
                  )
                ).rows[0].n,
              ]),
            ),
          );
        const conversations = async () =>
          (
            await pool.query(
              "SELECT * FROM crm_conversations WHERE user_id=$1 ORDER BY id",
              [A],
            )
          ).rows;
        const subject = (id: string, words: string) =>
          pool.query(
            "UPDATE crm_conversations SET subject=$2 WHERE user_id=$1 AND id=$3",
            [A, words, id],
          );
        const sample = (input: unknown, client = source()) =>
          asA(() => introSample(input, client));

        it("samples without writing anything", async () => {
          await subject(conv.id, "Intros");
          found = [
            ...found,
            // Someone not in the conversation: shown by address, not added.
            {
              introducer_email: "jerry@example.org",
              introduced_name: "Pat Doe",
              introduced_email: null,
              introduced_company: null,
              stage: "offered",
            },
            // Someone new, by name: would be added, but nobody is made now.
            {
              introducer_email: "toni@example.org",
              introduced_name: "Dana Wu",
              introduced_email: null,
              introduced_company: "Genvia",
              stage: "asking",
            },
          ];
          const tables = [
            "crm_person_links",
            "crm_people",
            "crm_intro_reads",
            "crm_action_receipts",
            "crm_companies",
            "crm_person_identities",
            "crm_conversation_people",
          ];
          const before = await counts(tables);
          const conversationsBefore = await conversations();
          const introMail = {
            ...mail(conv.external_id),
            text: "Arturo, meet Cole Ashby. Cole, meet Arturo. I'll ask Dana Wu at Genvia too.",
          };
          const result = await sample(
            {},
            source({ thread: async () => [introMail] }),
          );
          expect(result).toEqual({
            rows: [
              {
                subject: "Intros",
                day: dayInNewYork(conversationsBefore[0].last_message_at),
                found: [
                  {
                    introducer: "Toni Merriman",
                    introduced: "Cole Ashby",
                    company: null,
                    stage: "introduced",
                    adds: true,
                    new_person: false,
                  },
                  {
                    introducer: "jerry@example.org",
                    introduced: "Pat Doe",
                    company: null,
                    stage: "offered",
                    adds: false,
                    new_person: false,
                    reason: "not_in_thread",
                  },
                  {
                    introducer: "Toni Merriman",
                    introduced: "Dana Wu",
                    company: "Genvia",
                    stage: "asking",
                    adds: true,
                    new_person: true,
                  },
                ],
              },
            ],
          });
          expect(await counts(tables)).toEqual(before);
          expect(await conversations()).toEqual(conversationsBefore);
          // Only the AI's usage is kept, under its own purpose.
          expect(
            (
              await pool.query(
                "SELECT purpose FROM crm_ai_usage WHERE user_id=$1",
                [A],
              )
            ).rows.map((r) => r.purpose),
          ).toEqual(["intro_sample"]);
          // The email's words never reach the browser.
          expect(JSON.stringify(result)).not.toContain("meet Arturo");
        });

        it("shows a name written another way on the Cc line as the person the CRM has, and writes nothing", async () => {
          await subject(conv.id, "Intros");
          await person("José Peña", "jose@example.org");
          found = [
            {
              introducer_email: "toni@example.org",
              introduced_name: "Jose Pena",
              introduced_email: null,
              introduced_company: null,
              stage: "introduced",
            },
          ];
          const tables = [
            "crm_person_links",
            "crm_people",
            "crm_companies",
            "crm_person_identities",
          ];
          const before = await counts(tables);
          const introMail = mail(conv.external_id);
          const result = await sample(
            {},
            source({
              thread: async () => [
                {
                  ...introMail,
                  text: "Arturo, meet José. José, meet Arturo.",
                  headers: {
                    ...introMail.headers,
                    cc: '"Peña, José" <jose@example.org>',
                  },
                },
              ],
            }),
          );
          expect(result.rows.map((r) => r.found)).toEqual([
            [
              {
                introducer: "Toni Merriman",
                introduced: "José Peña",
                company: null,
                stage: "introduced",
                adds: true,
                new_person: false,
              },
            ],
          ]);
          expect(await counts(tables)).toEqual(before);
        });

        it("samples at most ten conversations, and finds one by a name", async () => {
          await subject(conv.id, "Quarterly numbers");
          const words = [
            "Intro: Cole",
            "Let's CONNECT",
            "Meet Jon",
            "Introduction",
          ];
          const matching = [];
          for (let i = 0; i < 14; i++) {
            const row = await convo({ lastAt: daysAgo(2 + i) });
            await subject(row.id, words[i % 4]);
            matching.push(row);
          }
          // Before the look-back's first day (New York): never sampled.
          const old = await convo({ lastAt: new Date("2026-08-01T03:00:00Z") });
          await subject(old.id, "Intro from July");
          const wendy = await person("Wendy Ortiz", "wendy@example.org");
          await pool.query(
            "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES ($1,$2,$3)",
            [A, conv.id, wendy.id],
          );
          const threads: string[] = [];
          const client = source({
            thread: async (id) => {
              threads.push(id);
              return [mail(id)];
            },
          });
          const result = await sample({}, client);
          expect(result.rows).toHaveLength(SAMPLE_SIZE);
          // Newest first.
          expect(threads).toEqual(
            matching.slice(0, SAMPLE_SIZE).map((r) => r.external_id),
          );
          // His subject has none of the words; Wendy is in it.
          threads.length = 0;
          expect((await sample({ q: "  wendy " }, client)).rows).toMatchObject([
            { subject: "Quarterly numbers" },
          ]);
          expect(threads).toEqual([conv.external_id]);
          expect((await sample({ q: "jul" }, client)).rows).toEqual([]);
          // A wildcard in the box is just a character.
          for (const q of ["%", "_", "\\"])
            expect((await sample({ q }, client)).rows).toEqual([]);
          await expect(
            sample({ q: "x".repeat(101) }, client),
          ).rejects.toThrow();
          await expect(sample({ other: 1 }, client)).rejects.toThrow();
        });

        /** Three conversations matching the sample's words, newest first. */
        async function three() {
          await subject(conv.id, "Intros");
          const two = await convo({ lastAt: daysAgo(2) });
          await subject(two.id, "Meet Jon");
          const last = await convo({ lastAt: daysAgo(3) });
          await subject(last.id, "Connecting you");
          return { two, last };
        }

        it("goes on past a thread that's gone or empty, saying it couldn't read it, and keeps what it read when the AI budget runs out", async () => {
          const { two } = await three();
          const client = source({
            thread: async (id) => {
              if (id === conv.external_id)
                throw Object.assign(new Error("Not Found"), {
                  response: { status: 404 },
                });
              return id === two.external_id ? [] : [mail(id)];
            },
          });
          // Gmail says the first is gone, the second has no messages: both
          // unread, and the third is read.
          expect(await sample({}, client)).toEqual({
            rows: [
              expect.objectContaining({ subject: "Intros", found: [], unread: true }),
              expect.objectContaining({ subject: "Meet Jon", found: [], unread: true }),
              {
                subject: "Connecting you",
                day: expect.any(String),
                found: [expect.objectContaining({ adds: true })],
              },
            ],
          });
          // An AI answer that's invalid for one conversation: that one is
          // unread, the rest go on.
          model.complete.mockRejectedValueOnce(
            new OpenAIStructuredOutputError("Use exactly the schema."),
          );
          expect((await sample({}, source())).rows).toMatchObject([
            { subject: "Intros", found: [], unread: true },
            { subject: "Meet Jon", found: [{ adds: true }] },
            { subject: "Connecting you", found: [{ adds: true }] },
          ]);
          // One AI call left today (four are used): the first read is kept,
          // and the sample says why it stopped.
          await set("ai_daily_limit=5");
          expect(await sample({}, source())).toMatchObject({
            rows: [{ subject: "Intros", found: [{ adds: true }] }],
            stopped: "budget",
          });
          // Spent before anything was read: the reason comes through.
          await expect(sample({}, source())).rejects.toMatchObject({
            status: 429,
          });
          await set("ai_daily_limit=100,ai_enabled=false");
          await expect(sample({}, source())).rejects.toMatchObject({
            status: 409,
          });
          expect(await counts(["crm_person_links", "crm_intro_reads"])).toEqual(
            {
              crm_person_links: 0,
              crm_intro_reads: 0,
            },
          );
        });

        it("stops when Gmail pauses or signs out, as the reader pass does", async () => {
          await three();
          let fetched: string[] = [];
          const failingAt = (n: number, error: Error) =>
            source({
              thread: async (id) => {
                fetched.push(id);
                if (fetched.length === n) throw error;
                return [mail(id)];
              },
            });
          // The second fetch hits Gmail's limit: the first row is kept, the
          // third conversation is never fetched.
          expect(await sample({}, failingAt(2, new GmailQuotaError(30)))).toEqual({
            rows: [expect.objectContaining({ subject: "Intros" })],
            stopped: "gmail",
          });
          expect(fetched).toHaveLength(2);
          // On the first fetch: nothing read, so he's told why.
          fetched = [];
          await expect(
            sample({}, failingAt(1, new GmailQuotaError(30))),
          ).rejects.toMatchObject({
            status: 503,
            message: "Gmail isn't answering right now. Try again in a few minutes.",
          });
          expect(fetched).toHaveLength(1);
          fetched = [];
          await expect(
            sample(
              {},
              failingAt(
                1,
                Object.assign(new Error("Backend Error"), {
                  response: { status: 503 },
                }),
              ),
            ),
          ).rejects.toMatchObject({
            message: "Gmail isn't answering right now. Try again in a few minutes.",
          });
          // Signed out.
          fetched = [];
          await expect(
            sample({}, failingAt(1, new Error("invalid_grant"))),
          ).rejects.toMatchObject({
            message: "Google signed Motion out. Reconnect Google, then try again.",
          });
          // Only the first row, in the first sample, was read.
          expect(model.complete).toHaveBeenCalledTimes(1);
        });

        it("stops when the AI isn't answering, and says so", async () => {
          await three();
          const outage = () =>
            new OpenAIRequestError("Server error", "http", 503);
          model.complete.mockResolvedValueOnce({
            value: { introductions: found },
          });
          model.complete.mockRejectedValueOnce(outage());
          expect(await sample({}, source())).toMatchObject({
            rows: [{ subject: "Intros" }],
            stopped: "ai",
          });
          model.complete.mockRejectedValueOnce(outage());
          await expect(sample({}, source())).rejects.toMatchObject({
            status: 503,
            message: "The AI isn't answering right now. Try again in a few minutes.",
          });
        });
      });
    });
  },
);
