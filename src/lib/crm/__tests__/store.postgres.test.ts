const model = vi.hoisted(() => ({ complete: vi.fn(), configured: vi.fn() }));
vi.mock("@/lib/openai-responses", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/openai-responses")>()),
  completeOpenAIStructured: model.complete,
  assertOpenAIConfigured: model.configured,
}));
import { OpenAIConfigurationError } from "@/lib/openai-responses";
import { enrichCompany } from "../enrichment";
import {
  automaticSummaries,
  refreshSummary,
  summaryFacts,
} from "../summaries";
import {
  applyClassification,
  classificationContext,
  classificationFailed,
  pendingClassifications,
  rulesOnlyFallback,
} from "../store/classification";
import {
  filteredPitches,
  keepPitches,
  queuePitchRecheck,
  releaseStalePitches,
  trackPitch,
} from "../store/pitches";
import { linkConversationDeal, moveStageInTransaction } from "../store/deals";
import { withCrmRead, withCrmTransaction } from "../store/transaction";
import { saveTemplate, renderTemplate } from "../store/templates";
import { queueProactiveJobs, processProactiveJobs } from "../jobs";
import { PITCH_RULE, type Classification } from "../ai/sorter";
import { followupAction, undoFollowup, todayRows } from "../store/today";
import { importRows } from "../imports/store";
import { mergeRecords } from "../store/merge";
import { proposeAction, approveAction } from "../jobs";
import { getRecord } from "../store/records";
import { executeCrmTool } from "../kitt-tools";
import {
  blockedSenders,
  neverTrack,
  neverTrackChoices,
  neverTrackConversation,
  setNeverTrack,
  undoNeverTrack,
} from "../store/settings";
import { linkDealPerson, removeDealPerson } from "../store/deals";
import {
  addIdentity,
  changeIdentity,
  createRecord,
  deleteRecords,
  editRecord,
  listRecords,
  restoreRecords,
  type RecordFilters,
  type RecordKind,
} from "../store/records";
import { identifyEmail, logActivity, timeline } from "../store/activity";
import { settings, updateCrmSettings } from "../store/settings";
import { reserveUsage, finishUsage, usageToday } from "../store/usage";
import { moveDeal, undoStage, board } from "../store/deals";
import { resolveReview, reviews } from "../store/review";
import { runCrmSync } from "../sync/engine";
import { startTestDrive, runTestDrive, reviewTestDrive, sampleInput } from "../test-drive";
import {
  RESTORED_VERSION,
  type CrmSourceClient,
  type SourceMessage,
  type SourceEvent,
} from "../sync/contracts";
import {
  todayPage,
  todayOverview,
  todayCounts,
  todayWithCounts,
} from "../store/today";
import { selectHomeFollowUps } from "../obligations";
import { upcomingMeetings } from "../summaries";
import { todayBuckets, type EmailPipelineResult } from "../types";
import { crmStatus } from "../status";
import { GmailQuotaError } from "@/lib/gmail-quota";
import {
  reserveGmailRead,
  checkGmailCooldown,
  recordGmailCooldown,
  runCrmGmailRead,
} from "../sync/quota";
import { CRM_GMAIL_COOLDOWN_SQL } from "../quota-schema-sql";
import { CRM_WORKSPACE_SQL } from "../workspace-schema-sql";
import { CRM_FOLLOWUP_EVIDENCE_SQL } from "../followup-schema-sql";
import { CRM_USER_REPLY_SQL } from "../reply-schema-sql";
import { CRM_DRAFTS_HOURLY_SQL } from "../drafts-schema-sql";
import { CRM_PERSON_DEALS_SQL } from "../person-deals-schema-sql";
import { CRM_DEAL_REMOVED_PEOPLE_SQL } from "../deal-removed-people-schema-sql";
import { CRM_SYNC_HEALTH_SQL } from "../sync-health-schema-sql";
import { CRM_WORK_REVIEW_SQL } from "../work-review-schema-sql";
import { CRM_COMPANY_NAMES_SQL } from "../company-names-schema-sql";
import { CRM_COMPANY_NAME_GUESS_SQL } from "../company-name-guess-schema-sql";
import { CRM_FROZEN_BOXES_SQL } from "../frozen-boxes-schema-sql";
import {
  companyNameProposals,
  confirmCompanyName,
  nameCompaniesByAsking,
  nameCompaniesFromWebsites,
} from "../store/company-names";
import { applyTidyUp, tidyUp, undoTidyUp } from "../store/tidy-up";
import { recordSentEmail } from "../sent-email";
import {
  addEmailToPipeline,
  emailPipelinePreview,
} from "../store/email-pipeline";
import { ingestGmailThread, markSourceUnavailable } from "../store/ingest";
import {
  addWork,
  applyWaveInvoices,
  removeRate,
  removeWork,
  saveRate,
  setWaveCustomers,
} from "../store/billing";
import type { WaveInvoice } from "@/lib/wave/client";
import { findSearchCandidates } from "../store/search-people";
import { pendingSourceWork } from "../store/source-state";
import { businessDays, dayInNewYork } from "../dates";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pool } from "@/lib/db";
import { runAsUser } from "@/lib/acting-user";
import { ensureCrmTables } from "../schema";
import { CRM_RECORDS_SCHEMA_SQL } from "../schema-sql";
import {
  resolvePerson,
  getPerson,
  editPerson,
  archivePerson,
  adoptEmailName,
} from "../store/people";
import {
  claimSyncLease,
  releaseSyncLease,
  commitSourcePage,
  getCrmSettings,
  CrmLeaseLostError,
} from "../store/sync";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const asA = <T>(fn: () => Promise<T>) => runAsUser(A, fn);
const asB = <T>(fn: () => Promise<T>) => runAsUser(B, fn);
const email = (value: string) => ({ kind: "email" as const, value });
const evidence = {
  name: "Sam Example",
  identities: [email("sam@example.org")],
  source: "sync" as const,
};

// This suite runs only via the disposable-cluster script. Never use a shared DB.
describe.skipIf(!process.env.CRM_TEST_DATABASE_URL)(
  "CRM store against disposable Postgres",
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
      await pool.query(
        "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE crm_test_reader",
      );
      // Simulate Supabase default grants, which the migration must remove.
      await pool.query(
        "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated",
      );
      await pool.query("INSERT INTO public.users(id) VALUES ($1), ($2)", [
        A,
        B,
      ]);
      await Promise.all([ensureCrmTables(), ensureCrmTables()]);
      await pool.query(CRM_RECORDS_SCHEMA_SQL); // idempotent startup/replay
    });
    beforeEach(async () => {
      model.complete.mockReset();
      model.configured.mockReset().mockResolvedValue(undefined);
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

    it("executes the exact checked-in migration used by serverless startup", () => {
      expect(CRM_DEAL_REMOVED_PEOPLE_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261022090000_crm_deal_removed_people.sql",
          "utf8",
        ),
      );
      expect(CRM_PERSON_DEALS_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261021230000_crm_person_deals.sql",
          "utf8",
        ),
      );
      expect(CRM_DRAFTS_HOURLY_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261017140000_crm_drafts_hourly.sql",
          "utf8",
        ),
      );
      expect(CRM_SYNC_HEALTH_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261026150000_crm_sync_health.sql",
          "utf8",
        ),
      );
      expect(CRM_WORK_REVIEW_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261027050000_crm_work_review_ids.sql",
          "utf8",
        ),
      );
      expect(CRM_USER_REPLY_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261015150000_crm_user_replies.sql",
          "utf8",
        ),
      );
      expect(CRM_FOLLOWUP_EVIDENCE_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261008041822_crm_followup_evidence.sql",
          "utf8",
        ),
      );
      expect(CRM_RECORDS_SCHEMA_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261007222416_crm_record_foundation.sql",
          "utf8",
        ),
      );
    });
    it("creates hidden sync people and one work-domain company atomically", async () => {
      const result = await asA(() => resolvePerson(evidence));
      expect(result.status).toBe("created");
      if (result.status !== "created")
        throw new Error("Expected created person");
      expect(result.person).toMatchObject({
        user_id: A,
        hidden: true,
        hidden_reason: "unclassified",
      });
      expect(result.person.company_id).toBeTruthy();
      expect((await pool.query("SELECT name FROM crm_companies")).rows).toEqual(
        [{ name: "example.org" }],
      );
    });
    it("concurrent alias replays create no duplicate or orphan people", async () => {
      const inputs = [
        "s.am+one@gmail.com",
        "sam@googlemail.com",
        "sam@gmail.com",
      ];
      const results = await Promise.all(
        inputs.map((value) =>
          asA(() => resolvePerson({ ...evidence, identities: [email(value)] })),
        ),
      );
      expect(results.filter((r) => r.status === "created")).toHaveLength(1);
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(1);
      expect((await pool.query("SELECT id FROM crm_companies")).rowCount).toBe(
        0,
      );
    });
    it("keeps the same identity separate for different owners and denies cross-user edits", async () => {
      const first = await asA(() => resolvePerson(evidence));
      const second = await asB(() => resolvePerson(evidence));
      if (first.status !== "created" || second.status !== "created")
        throw new Error("Expected records");
      expect(first.person.id).not.toBe(second.person.id);
      expect(await asB(() => getPerson(first.person.id))).toBeNull();
      expect(
        await asB(() => editPerson(first.person.id, { name: "Intruder" })),
      ).toBeNull();
      expect(await asB(() => archivePerson(first.person.id))).toBe(false);
      await expect(
        asB(() =>
          editPerson(second.person.id, { company_id: first.person.company_id }),
        ),
      ).rejects.toMatchObject({ code: "23503" });
      await expect(
        pool.query(
          `INSERT INTO crm_person_identities (user_id, person_id, kind, value, source)
      VALUES ($1,$2,'email','x@other.org','sync')`,
          [B, first.person.id],
        ),
      ).rejects.toMatchObject({ code: "23503" });
    });
    it("preserves human locks and hides across later source evidence", async () => {
      const first = await asA(() => resolvePerson(evidence));
      if (first.status !== "created") throw new Error("Expected person");
      await asA(() =>
        editPerson(first.person.id, {
          title: "Founder",
          hidden: true,
          company_id: null,
        }),
      );
      const replay = await asA(() =>
        resolvePerson({ ...evidence, title: "Assistant", source: "calendar" }),
      );
      expect(replay).toMatchObject({
        status: "matched",
        person: {
          title: "Founder",
          company_id: null,
          hidden: true,
          hidden_reason: "user",
        },
      });
    });
    it("reviews name-only and conflicting identities without merging", async () => {
      const first = await asA(() => resolvePerson(evidence));
      expect(first.status).toBe("created");
      const nameOnly = await asA(() =>
        resolvePerson({
          ...evidence,
          identities: [email("sam@elsewhere.org")],
        }),
      );
      expect(nameOnly.status).toBe("review");
      expect(
        await asA(() =>
          resolvePerson({
            ...evidence,
            identities: [email("sam@elsewhere.org")],
          }),
        ),
      ).toEqual(nameOnly);
      await asA(() =>
        resolvePerson({
          ...evidence,
          name: "Another Sam",
          identities: [email("other@elsewhere.org")],
        }),
      );
      expect(
        (
          await asA(() =>
            resolvePerson({
              ...evidence,
              identities: [
                email("sam@example.org"),
                email("other@elsewhere.org"),
              ],
            }),
          )
        ).status,
      ).toBe("review");
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(2);
      expect(
        (await pool.query("SELECT id FROM crm_person_identities")).rowCount,
      ).toBe(2);
    });
    it("does not create internal or never-track people", async () => {
      expect(
        await asA(() =>
          resolvePerson({
            ...evidence,
            identities: [email("someone@goamaru.com")],
          }),
        ),
      ).toEqual({
        status: "excluded",
        reason: "internal",
        email: "someone@goamaru.com",
      });
      await pool.query(
        "INSERT INTO crm_never_track (user_id,kind,value) VALUES ($1,'domain','example.org')",
        [A],
      );
      expect(await asA(() => resolvePerson(evidence))).toEqual({
        status: "excluded",
        reason: "never_track",
        email: "sam@example.org",
        domain: "example.org",
      });
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(0);
    });
    it("does not unarchive source replays and makes imported people visible", async () => {
      const result = await asA(() =>
        resolvePerson({ ...evidence, source: "import" }),
      );
      if (result.status !== "created") throw new Error("Expected person");
      expect(result.person.hidden).toBe(false);
      await asA(() => archivePerson(result.person.id));
      expect((await asA(() => resolvePerson(evidence))).status).toBe("review");
      expect(
        (await asA(() => getPerson(result.person.id)))?.archived_at,
      ).toBeTruthy();
    });
    it("Add person with an email nobody has adds someone new to People, and says so", async () => {
      const added = await asA(() =>
        createRecord("people", {
          name: "Jo Rivera",
          identities: [email("jo@acme.org")],
        }),
      );
      expect(added).toMatchObject({
        name: "Jo Rivera",
        hidden: false,
        matched: false,
      });
      expect(
        (await asA(() => listRecords("people", {}))).items.map((p) => p.id),
      ).toEqual([added.id]);
    });
    it("Add person with someone's email leaves their record as it was, and says so", async () => {
      // Motion saw Sam in an email, then Arturo filled in Sam's record.
      const synced = await asA(() => resolvePerson(evidence));
      if (synced.status !== "created") throw new Error("Expected person");
      const sam = synced.person.id;
      await asA(() =>
        editRecord("people", sam, {
          title: "Director",
          notes: "Pilot signed in September",
          relationship: "customer",
          priority: "high",
          hidden: false,
        }),
      );
      const other = await asA(() =>
        createRecord("companies", { name: "Other Org" }),
      );
      const before = await asA(() => getRecord("people", sam));
      expect(before).toMatchObject({
        name: "Sam Example",
        title: "Director",
        notes: "Pilot signed in September",
        identities: [
          { kind: "email", value: "sam@example.org", is_primary: false },
        ],
      });
      // Add person, with Sam's email but another name, title, company and phone.
      const added = await asA(() =>
        createRecord("people", {
          name: "Sam E.",
          title: "Intern",
          company_id: other.id,
          identities: [
            email("sam@example.org"),
            { kind: "phone", value: "+16175550199" },
          ],
        }),
      );
      expect(await asA(() => getRecord("people", sam))).toEqual(before);
      expect(added).toMatchObject({ id: sam, matched: true });
    });
    it("Add person with the email of someone Motion keeps hidden shows them in People, and changes nothing else", async () => {
      // Motion saw Sam in an email and keeps a hidden record for Sam.
      const synced = await asA(() => resolvePerson(evidence));
      if (synced.status !== "created") throw new Error("Expected person");
      const sam = synced.person.id;
      const inPeople = async () =>
        (await asA(() => listRecords("people", {}))).items.map((p) => p.id);
      expect(await inPeople()).toEqual([]);
      const other = await asA(() =>
        createRecord("companies", { name: "Other Org" }),
      );
      const before = await asA(() => getRecord("people", sam));
      const added = await asA(() =>
        createRecord("people", {
          name: "Sam E.",
          title: "Intern",
          company_id: other.id,
          identities: [
            email("sam@example.org"),
            { kind: "phone", value: "+16175550199" },
          ],
        }),
      );
      // Shown as Show in CRM shows someone, so Hidden is now the user's box:
      // the AI can't hide Sam again, nor filter Sam's email as a stranger's.
      expect(before).toMatchObject({ locked_fields: [] });
      expect(await asA(() => getRecord("people", sam))).toEqual({
        ...before,
        hidden: false,
        hidden_reason: null,
        locked_fields: ["hidden"],
        updated_at: expect.any(Date),
      });
      expect(added).toMatchObject({
        id: sam,
        hidden: false,
        matched: true,
        was_hidden: true,
      });
      expect(await inPeople()).toEqual([sam]);
    });
    it("Add person says why it can't add an Amaru address or someone Motion doesn't track, and adds nothing", async () => {
      // Pat, seen in an email from a company on the Never track list.
      await asA(() =>
        resolvePerson({
          name: "Pat Lee",
          identities: [
            email("pat@spamco.com"),
            { kind: "phone", value: "+16175550142" },
          ],
          source: "sync",
        }),
      );
      await asA(() => setNeverTrack({ kind: "domain", value: "spamco.com" }));
      await asA(() =>
        setNeverTrack({ kind: "email", value: "pat.lee@gmail.com" }),
      );
      const add = (
        name: string,
        identity: { kind: "email" | "linkedin" | "phone"; value: string },
      ) =>
        asA(() =>
          createRecord("people", {
            name,
            identities: [identity],
            notes: "Met at the workforce summit",
            same_name: "ask",
          }),
        );
      await expect(add("Dana Cruz", email("dana@goamaru.com"))).rejects.toThrow(
        "dana@goamaru.com is an Amaru address, and Motion keeps Amaru people out of the CRM. To add them, use an email that isn't @goamaru.com.",
      );
      await expect(add("Pat Lee", email("pat@spamco.com"))).rejects.toThrow(
        "Motion doesn't track pat@spamco.com: spamco.com is on your Never track list in Settings. Remove it there or use another email, then Save.",
      );
      // The address as typed, though Motion saves Gmail ones without the dots.
      await expect(add("Pat Lee", email("Pat.Lee@gmail.com"))).rejects.toThrow(
        "Motion doesn't track Pat.Lee@gmail.com: it's on your Never track list in Settings. Remove it there or use another email, then Save.",
      );
      await expect(
        add("Pat Lee", { kind: "phone", value: "(617) 555-0142" }),
      ).rejects.toThrow(
        "That phone number is on Pat Lee's record, and Motion doesn't track Pat Lee (see Never track in Settings).",
      );
      // A Pat Lee with an email nobody has: asked about, then Same person.
      const asked = await add("Pat Lee", email("pat@newco.org"));
      expect(asked).toMatchObject({
        status: "same_name",
        person: { name: "Pat Lee", hidden: true },
      });
      await expect(
        asA(() =>
          createRecord("people", {
            name: "Pat Lee",
            identities: [email("pat@newco.org")],
            same_name: asked.person.id,
          }),
        ),
      ).rejects.toThrow(
        "Motion doesn't track Pat Lee (see Never track in Settings), so nothing was added.",
      );
      expect((await pool.query("SELECT name FROM crm_people")).rows).toEqual([
        { name: "Pat Lee" },
      ]);
      expect((await pool.query("SELECT id FROM crm_review_items")).rowCount).toBe(
        0,
      );
    });
    it("Add person asks about someone else with the same name, instead of filing Needs a look", async () => {
      const count = async (table: string) =>
        (await pool.query(`SELECT 1 FROM ${table}`)).rowCount;
      // Jo, whom Arturo added before, at Acme.
      const acme = await asA(() => createRecord("companies", { name: "Acme" }));
      const jo = await asA(() =>
        createRecord("people", {
          name: "Jo Rivera",
          company_id: acme.id,
          identities: [email("jo@acme.org")],
        }),
      );
      // Another Jo Rivera, typed in with an email nobody has.
      const typed = {
        name: "Jo Rivera",
        identities: [email("jo@newco.org")],
        relationship: "prospect",
        notes: "Met at the workforce summit",
      };
      expect(
        await asA(() => createRecord("people", { ...typed, same_name: "ask" })),
      ).toEqual({
        status: "same_name",
        person: {
          id: jo.id,
          name: "Jo Rivera",
          hidden: false,
          company_name: "Acme",
          email: "jo@acme.org",
        },
      });
      expect([
        await count("crm_people"),
        await count("crm_review_items"),
      ]).toEqual([1, 0]);
      // KITT, with nobody there to ask, files it in Needs a look as before.
      expect(
        await asA(() =>
          createRecord("people", {
            name: "Jo Rivera",
            identities: [email("jo@newco.org")],
          }),
        ),
      ).toMatchObject({ status: "review" });
      expect([
        await count("crm_people"),
        await count("crm_review_items"),
      ]).toEqual([1, 1]);
      // Add as someone new: everything typed is saved on a second Jo.
      const added = await asA(() =>
        createRecord("people", { ...typed, same_name: "new" }),
      );
      expect(added).toMatchObject({
        name: "Jo Rivera",
        relationship: "prospect",
        notes: "Met at the workforce summit",
        matched: false,
      });
      expect(added.id).not.toBe(jo.id);
      expect(await asA(() => getRecord("people", added.id))).toMatchObject({
        identities: [
          { kind: "email", value: "jo@newco.org", is_primary: false },
        ],
      });
      expect(await count("crm_people")).toBe(2);
    });
    it("Add person's Same person puts the email, LinkedIn or phone typed on the person you have, shows them in People, and changes nothing else", async () => {
      // Motion keeps a hidden record for Jo, from an email.
      const synced = await asA(() =>
        resolvePerson({
          name: "Jo Rivera",
          identities: [email("jo@acme.org")],
          source: "sync",
        }),
      );
      if (synced.status !== "created") throw new Error("Expected person");
      const jo = synced.person.id;
      const before = await asA(() => getRecord("people", jo));
      const added = await asA(() =>
        createRecord("people", {
          name: "Jo Rivera",
          title: "Intern",
          identities: [
            email("jo@newco.org"),
            { kind: "phone", value: "(617) 555-0199" },
          ],
          relationship: "prospect",
          notes: "Met at the workforce summit",
          same_name: jo,
        }),
      );
      expect(added).toMatchObject({
        id: jo,
        hidden: false,
        matched: true,
        was_hidden: true,
      });
      // Shown as Show in CRM shows someone, so Hidden is now the user's box.
      expect(before).toMatchObject({ locked_fields: [] });
      expect(await asA(() => getRecord("people", jo))).toEqual({
        ...before,
        hidden: false,
        hidden_reason: null,
        locked_fields: ["hidden"],
        updated_at: expect.any(Date),
        identities: [
          { kind: "email", value: "jo@acme.org", is_primary: false },
          { kind: "email", value: "jo@newco.org", is_primary: false },
          { kind: "phone", value: "+16175550199", is_primary: false },
        ],
      });
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(1);
    });
    it("Add person with the email of someone deleted opens their record as it is, to bring them back", async () => {
      const greg = await asA(() =>
        createRecord("people", {
          name: "Greg Alvarado",
          identities: [email("greg@wideviewcomm.com")],
        }),
      );
      await asA(() => deleteRecords("people", { ids: [greg.id] }));
      const before = await asA(() => getRecord("people", greg.id));
      const added = await asA(() =>
        createRecord("people", {
          name: "Greg A",
          identities: [email("greg@wideviewcomm.com")],
          notes: "Met again in Lowell",
          same_name: "ask",
        }),
      );
      expect(added).toMatchObject({
        id: greg.id,
        matched: true,
        archived_at: expect.any(Date),
      });
      expect(await asA(() => getRecord("people", greg.id))).toEqual(before);
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(1);
      expect((await pool.query("SELECT id FROM crm_review_items")).rowCount).toBe(
        0,
      );
    });
    it("Add person keeps the company from a work email, and locks only the boxes filled in", async () => {
      // Empty boxes as the form had them, and a priority picked.
      const added = await asA(() =>
        createRecord("people", {
          name: "Jo Rivera",
          identities: [email("jo@acme.org")],
          company_id: null,
          notes: "",
          category: null,
          priority: "high",
          relationship: null,
          same_name: "ask",
        }),
      );
      const domain = (
        await pool.query(
          "SELECT company_id FROM crm_company_domains WHERE domain='acme.org'",
        )
      ).rows[0];
      expect(await asA(() => getRecord("people", added.id))).toMatchObject({
        company_id: domain.company_id,
        priority: "high",
        relationship: null,
        notes: "",
      });
      const locked = (
        await pool.query("SELECT locked_fields FROM crm_people WHERE id=$1", [
          added.id,
        ])
      ).rows[0].locked_fields;
      expect(locked.sort()).toEqual(["name", "priority"]);
    });
    it("rejects owner injection and malformed identities before writing", async () => {
      await expect(
        asA(() =>
          resolvePerson({ ...evidence, user_id: B } as typeof evidence),
        ),
      ).rejects.toThrow();
      await expect(
        asA(() => resolvePerson({ ...evidence, identities: [email("bad")] })),
      ).rejects.toThrow();
      await expect(
        runAsUser("invalid", () => getCrmSettings()),
      ).rejects.toThrow("owner");
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(0);
    });
    it("removes Data API grants and enforces RLS for non-bypass server roles", async () => {
      await asA(() => resolvePerson(evidence));
      await asB(() => resolvePerson(evidence));
      const grants =
        await pool.query(`SELECT has_table_privilege('anon','crm_people','SELECT') AS anon,
      has_table_privilege('authenticated','crm_people','SELECT') AS authenticated`);
      expect(grants.rows[0]).toEqual({ anon: false, authenticated: false });
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "GRANT SELECT, UPDATE ON public.crm_people TO crm_test_reader",
        );
        await client.query("SET LOCAL ROLE crm_test_reader");
        expect((await client.query("SELECT id FROM crm_people")).rowCount).toBe(
          0,
        );
        await client.query("SELECT set_config('motion.crm_user_id',$1,true)", [
          A,
        ]);
        expect(
          (await client.query("SELECT user_id FROM crm_people")).rows,
        ).toEqual([{ user_id: A }]);
        await expect(
          client.query("UPDATE crm_people SET user_id = $1", [B]),
        ).rejects.toMatchObject({ code: "42501" });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
    it("keeps sync off and requires a reviewed test before an enabled lease", async () => {
      expect(await asA(getCrmSettings)).toMatchObject({
        sync_enabled: false,
        test_drive_done_at: null,
      });
      expect(await asA(claimSyncLease)).toBeNull();
      await expect(
        pool.query(
          "UPDATE crm_settings SET sync_enabled = true WHERE user_id = $1",
          [A],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    });

    async function enableFixture() {
      await asA(getCrmSettings);
      await pool.query(
        "UPDATE crm_settings SET test_drive_done_at = now(), sync_enabled = true WHERE user_id = $1",
        [A],
      );
    }
    it("allows one lease winner and rejects a stale owner's release and commit", async () => {
      await enableFixture();
      const leases = await Promise.all([
        asA(claimSyncLease),
        asA(claimSyncLease),
      ]);
      expect(leases.filter(Boolean)).toHaveLength(1);
      const first = leases.find(Boolean)!;
      await pool.query(
        "UPDATE crm_sync_state SET lock_until = now() - interval '1 second' WHERE user_id = $1",
        [A],
      );
      const second = (await asA(claimSyncLease))!;
      expect(second.owner).not.toBe(first.owner);
      expect(await asA(() => releaseSyncLease(first.owner))).toBe(false);
      await expect(
        asA(() =>
          commitSourcePage(
            first.owner,
            {
              source: "gmail",
              cursor: "10",
              pageToken: null,
              expectedRevision: 0,
            },
            [],
          ),
        ),
      ).rejects.toBeInstanceOf(CrmLeaseLostError);
      expect(await asB(() => releaseSyncLease(second.owner))).toBe(false);
      expect(await asA(() => releaseSyncLease(second.owner))).toBe(true);
    });
    it("queues pages atomically, deduplicates work and fences out-of-order checkpoints", async () => {
      await enableFixture();
      const lease = (await asA(claimSyncLease))!;
      const item = { externalId: "message-1", version: "10" };
      const intermediate = {
        source: "gmail" as const,
        cursor: null,
        pageToken: "page-2",
        expectedRevision: 0,
      };
      expect(
        await asA(() => commitSourcePage(lease.owner, intermediate, [item])),
      ).toBe(1);
      expect(
        (
          await pool.query(
            "SELECT gmail_history_id, gmail_history_page_token FROM crm_sync_state",
          )
        ).rows[0],
      ).toEqual({ gmail_history_id: null, gmail_history_page_token: "page-2" });
      expect(
        await asA(() =>
          commitSourcePage(
            lease.owner,
            {
              source: "gmail",
              cursor: "11",
              pageToken: null,
              expectedRevision: 1,
            },
            [item],
          ),
        ),
      ).toBe(2);
      await expect(
        asA(() =>
          commitSourcePage(lease.owner, intermediate, [
            { externalId: "stale", version: "9" },
          ]),
        ),
      ).rejects.toBeInstanceOf(CrmLeaseLostError);
      expect(
        (await pool.query("SELECT external_id FROM crm_sync_work")).rows,
      ).toEqual([{ external_id: "message-1" }]);
      expect(
        (await pool.query("SELECT gmail_history_id FROM crm_sync_state"))
          .rows[0].gmail_history_id,
      ).toBe("11");
    });
    it("rolls back inserted work if cursor persistence fails", async () => {
      await enableFixture();
      const lease = (await asA(claimSyncLease))!;
      await pool.query(
        "ALTER TABLE crm_sync_state ADD CONSTRAINT test_reject_cursor CHECK (gmail_history_id IS DISTINCT FROM 'reject')",
      );
      try {
        await expect(
          asA(() =>
            commitSourcePage(
              lease.owner,
              {
                source: "gmail",
                cursor: "reject",
                pageToken: null,
                expectedRevision: 0,
              },
              [{ externalId: "not-committed", version: "1" }],
            ),
          ),
        ).rejects.toMatchObject({ code: "23514" });
        expect(
          (await pool.query("SELECT id FROM crm_sync_work")).rowCount,
        ).toBe(0);
      } finally {
        await pool.query(
          "ALTER TABLE crm_sync_state DROP CONSTRAINT test_reject_cursor",
        );
      }
    });
    it("rejects email bodies and premature committed cursors in queue input", async () => {
      await expect(
        asA(() =>
          commitSourcePage(
            A,
            {
              source: "gmail",
              cursor: "10",
              pageToken: "more",
              expectedRevision: 0,
            },
            [],
          ),
        ),
      ).rejects.toThrow("Intermediate");
      await expect(
        asA(() =>
          commitSourcePage(
            A,
            {
              source: "calendar",
              cursor: "token",
              pageToken: null,
              expectedRevision: 0,
            },
            [
              { externalId: "event", version: "1", body: "private" } as {
                externalId: string;
                version: string;
              },
            ],
          ),
        ),
      ).rejects.toThrow();
    });
    it("keeps runtime workspace SQL identical to the migration", () => {
      expect(CRM_WORKSPACE_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261007225840_crm_workspace.sql",
          "utf8",
        ),
      );
    });
    it("keeps future recurring meetings out of history and pages upcoming meetings nearest first", async () => {
      const person = await asA(() =>
        createRecord("people", {
          name: "Timeline Person",
          identities: [email("timeline@firm.example")],
        }),
      );
      if (!("id" in person)) throw new Error("person expected");
      const deal = await asA(() =>
        createRecord("deals", {
          name: "Timeline deal",
          company_id: person.company_id,
        }),
      );
      if (!("id" in deal)) throw new Error("deal expected");
      const base = Date.now();
      const date = (days: number) =>
        new Date(base + days * 86400000).toISOString();
      const meeting = async (
        key: string,
        days: number,
        eligible = true,
        status = "confirmed",
      ) => {
        const row = (
          await pool.query(
            `INSERT INTO crm_meetings(user_id,google_event_id,title,starts_at,ends_at,status,eligible,source_version,deal_id)
           VALUES($1,$2,$2,$3,$3::timestamptz+interval '1 hour',$4,$5,'1',$6) RETURNING id`,
            [A, key, date(days), status, eligible, deal.id],
          )
        ).rows[0];
        await pool.query(
          "INSERT INTO crm_meeting_people(user_id,meeting_id,person_id) VALUES($1,$2,$3)",
          [A, row.id, person.id],
        );
        return row.id;
      };
      await meeting("Past meeting", -2);
      // More future rows than fit on a default page reproduces the screenshot.
      // Paired start times also exercise the cursor's ID tiebreaker.
      for (let n = 0; n < 60; n++)
        await meeting(`Recurring ${n}`, 1 + Math.floor(n / 2));
      await meeting("Cancelled future meeting", 0.5, false, "cancelled");
      await meeting("Declined future meeting", 0.5, false);
      const note = await asA(() =>
        logActivity({
          kind: "note",
          body_text: "Recent note",
          person_ids: [person.id],
          occurred_at: date(-1),
        }),
      );
      await asA(() =>
        logActivity({
          kind: "meeting",
          body_text: "Future manual log",
          person_ids: [person.id],
          occurred_at: date(1),
        }),
      );
      const conversation = (
        await pool.query(
          "INSERT INTO crm_conversations(user_id,channel,external_id) VALUES($1,'email','timeline-thread') RETURNING id",
          [A],
        )
      ).rows[0];
      await pool.query(
        "INSERT INTO crm_messages(user_id,conversation_id,channel,external_id,direction,sent_at,source_version,subject,from_value) VALUES($1,$2,'email','timeline-message','in',$3,'1','Recent email','timeline@firm.example')",
        [A, conversation.id, date(-0.5)],
      );
      await pool.query(
        "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES($1,$2,$3)",
        [A, conversation.id, person.id],
      );
      const history = await asA(() => timeline({ limit: 2 }));
      expect(history.total).toBe(3);
      expect(history.items.map((item) => item.title)).toEqual([
        "Recent email",
        "note",
      ]);
      expect(history.items[1].id).toBe(`activity:${note.id}`);
      const older = await asA(() =>
        timeline({ limit: 2, cursor: history.nextCursor! }),
      );
      expect(older.total).toBe(3);
      expect(older.items.map((item) => item.title)).toEqual(["Past meeting"]);
      expect(older.nextCursor).toBeNull();
      expect((await asA(() => timeline({ channel: "meeting" }))).total).toBe(1);
      const first = await asA(() => timeline({ period: "upcoming", limit: 3 }));
      expect(first.total).toBe(60);
      const all = [...first.items];
      let cursor = first.nextCursor;
      while (cursor) {
        const page = await asA(() =>
          timeline({ period: "upcoming", limit: 3, cursor: cursor! }),
        );
        expect(page.total).toBe(60);
        all.push(...page.items);
        cursor = page.nextCursor;
      }
      expect(all).toHaveLength(60);
      expect(new Set(all.map((item) => item.id)).size).toBe(60);
      expect(all.every((item) => item.title.startsWith("Recurring"))).toBe(
        true,
      );
      const times = all.map((item) => new Date(item.at).getTime());
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(times[0]).toBe(new Date(date(1)).getTime());
      expect(
        (
          await asA(() =>
            timeline({ period: "upcoming", kind: "people", id: person.id }),
          )
        ).total,
      ).toBe(60);
      expect(
        (
          await asA(() =>
            timeline({
              period: "upcoming",
              kind: "companies",
              id: person.company_id!,
            }),
          )
        ).total,
      ).toBe(60);
      expect(
        (
          await asA(() =>
            timeline({ period: "upcoming", kind: "deals", id: deal.id }),
          )
        ).total,
      ).toBe(60);
      expect((await asB(() => timeline({ period: "upcoming" }))).total).toBe(0);
      await expect(
        asA(() => timeline({ period: "invalid" })),
      ).rejects.toThrow();
      // Once a scheduled meeting starts, the same stored row moves to history.
      await pool.query(
        "UPDATE crm_meetings SET starts_at=$2,ends_at=$3 WHERE user_id=$1 AND google_event_id='Recurring 0'",
        [A, date(-0.1), date(-0.05)],
      );
      expect((await asA(() => timeline())).items[0].title).toBe("Recurring 0");
      expect((await asA(() => timeline({ period: "upcoming" }))).total).toBe(
        59,
      );
    });
    it("serves owner-scoped records and timelines without mixing deals", async () => {
      await asA(() => settings());
      const person = await asA(() =>
        createRecord("people", {
          name: "A Person",
          identities: [email("person@firm.example")],
        }),
      );
      if (!("id" in person)) throw new Error("person expected");
      const other = await asB(() =>
        createRecord("people", {
          name: "B Person",
          identities: [email("person@firm.example")],
        }),
      );
      if (!("id" in other)) throw new Error("person expected");
      const deal = await asA(() =>
        createRecord("deals", { name: "First", company_id: person.company_id }),
      );
      const second = await asA(() =>
        createRecord("deals", {
          name: "Second",
          company_id: person.company_id,
        }),
      );
      if (!("id" in deal) || !("id" in second))
        throw new Error("deals expected");
      await asA(() =>
        logActivity({
          kind: "note",
          body_text: "Only first deal",
          person_ids: [person.id],
          deal_id: deal.id,
        }),
      );
      await asB(() =>
        logActivity({
          kind: "call",
          body_text: "Other owner",
          person_ids: [other.id],
        }),
      );
      expect(
        (await asA(() => timeline({ kind: "deals", id: deal.id }))).total,
      ).toBe(1);
      expect(
        (await asA(() => timeline({ kind: "deals", id: second.id }))).total,
      ).toBe(0);
      expect(
        (
          await asA(() =>
            timeline({ kind: "companies", id: person.company_id! }),
          )
        ).items[0].body,
      ).toBe("Only first deal");
      await expect(
        asA(() =>
          logActivity({
            kind: "note",
            body_text: "Wrong owner",
            person_ids: [other.id],
          }),
        ),
      ).rejects.toMatchObject({ code: "23503" });
      expect(
        (await asA(() => listRecords("people", { q: "Person" }))).total,
      ).toBe(1);
    });
    it("keeps counts and search complete beyond a record page", async () => {
      for (let n = 0; n < 61; n++)
        await asA(() =>
          createRecord("companies", {
            name: `Company ${String(n).padStart(3, "0")}`,
          }),
        );
      const first = await asA(() => listRecords("companies", {}));
      expect(first.items).toHaveLength(50);
      expect(first.total).toBe(61);
      const second = await asA(() =>
        listRecords("companies", { cursor: first.nextCursor! }),
      );
      expect(second.items).toHaveLength(11);
      expect(second.total).toBe(61);
      expect(
        (await asA(() => listRecords("companies", { q: "060" }))).items[0].name,
      ).toBe("Company 060");
    });
    it("replaces an address-prefix name with the real name from a later email", async () => {
      // Calendar guests often arrive without a display name.
      expect(
        await asA(() =>
          resolvePerson({
            name: "mcheungr",
            identities: [email("mcheungr@wilton.edu")],
            source: "calendar",
          }),
        ),
      ).toMatchObject({ status: "created", person: { name: "mcheungr" } });
      expect(
        await asA(() =>
          resolvePerson({
            name: "Maria Jose Cheung Robles",
            identities: [email("mcheungr@wilton.edu")],
            source: "sync",
          }),
        ),
      ).toMatchObject({
        status: "matched",
        person: {
          name: "Maria Jose Cheung Robles",
          normalized_name: "maria jose cheung robles",
        },
      });
      // Gmail addresses are stored without dots; the prefix still counts.
      await asA(() =>
        resolvePerson({
          name: "vc.sofia",
          identities: [email("vc.sofia@gmail.com")],
          source: "sync",
        }),
      );
      expect(
        await asA(() =>
          resolvePerson({
            name: "Sofia Vance",
            identities: [email("vc.sofia@gmail.com")],
            source: "sync",
          }),
        ),
      ).toMatchObject({ person: { name: "Sofia Vance" } });
    });
    it("keeps names you set and names that are already real", async () => {
      // A name typed by hand stays, unless it only stands in for the address.
      const typed = await asA(() =>
        createRecord("people", {
          name: "Maria C.",
          identities: [email("maria@wilton.edu")],
        }),
      );
      await asA(() =>
        resolvePerson({
          name: "Maria Jose Cheung Robles",
          identities: [email("maria@wilton.edu")],
          source: "sync",
        }),
      );
      expect((await asA(() => getPerson(typed.id)))?.name).toBe("Maria C.");
      await asA(() =>
        resolvePerson({
          name: "Dana Reyes",
          identities: [email("dana@example.org")],
          source: "sync",
        }),
      );
      for (const name of ["Dana R.", "dana", "dana@example.org"])
        expect(
          await asA(() =>
            resolvePerson({
              name,
              identities: [email("dana@example.org")],
              source: "calendar",
            }),
          ),
        ).toMatchObject({ person: { name: "Dana Reyes" } });
    });
    it("takes the name from an email you open when the record only has the address", async () => {
      const created = await asA(() =>
        resolvePerson({
          name: "mcheungr",
          identities: [email("mcheungr@wilton.edu")],
          source: "calendar",
        }),
      );
      const id = (created as { person: { id: string } }).person.id;
      // Another owner's record is never touched.
      expect(
        await asB(() =>
          adoptEmailName({ email: "mcheungr@wilton.edu", name: "Maria" }),
        ),
      ).toEqual({ renamed: false });
      expect(
        await asA(() =>
          adoptEmailName({
            email: "MCheungr@wilton.edu",
            name: "Maria Jose Cheung Robles",
          }),
        ),
      ).toEqual({ renamed: true });
      expect((await asA(() => getPerson(id)))?.name).toBe(
        "Maria Jose Cheung Robles",
      );
      expect(
        await asA(() =>
          adoptEmailName({ email: "mcheungr@wilton.edu", name: "Someone Else" }),
        ),
      ).toEqual({ renamed: false });
      expect(
        await asA(() =>
          adoptEmailName({ email: "unknown@wilton.edu", name: "Unknown Person" }),
        ),
      ).toEqual({ renamed: false });
    });
    it("serves every CRM screen read while a write holds the owner lock", async () => {
      const person = await asA(() =>
        createRecord("people", {
          name: "Lock Reader",
          identities: [email("reader@example.org")],
        }),
      );
      await asA(() => settings());
      const writer = await pool.connect();
      try {
        await writer.query("BEGIN");
        await writer.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [`crm:owner:${A}`],
        );
        const started = Date.now();
        await asA(async () => {
          expect((await todayPage()).counts).toBeDefined();
          expect((await listRecords("people", {})).total).toBe(1);
          expect(
            (await listRecords("people", { basic: true })).items[0],
          ).toMatchObject({ name: "Lock Reader", followup_status: "none" });
          expect((await getRecord("people", person.id)).id).toBe(person.id);
          expect((await board()).stages.length).toBeGreaterThan(0);
          expect((await reviews()).total).toBe(0);
          expect((await settings()).stages.length).toBeGreaterThan(0);
          expect(
            (await timeline({ kind: "people", id: person.id })).total,
          ).toBe(0);
        });
        // Each read used to queue behind this lock and fail after 5 s (55P03).
        expect(Date.now() - started).toBeLessThan(4000);
      } finally {
        await writer.query("ROLLBACK");
        writer.release();
      }
    });
    it("refuses a write nested inside a read-only CRM snapshot", async () => {
      await expect(
        asA(() =>
          withCrmRead(() =>
            withCrmTransaction((c, u) =>
              c.query(
                "INSERT INTO crm_settings(user_id) VALUES($1) ON CONFLICT DO NOTHING",
                [u],
              ),
            ),
          ),
        ),
      ).rejects.toThrow("CRM write inside a read-only snapshot.");
    });
    it("applies stage changes and rejects undo after an intervening edit", async () => {
      await asA(() => settings());
      const company = await asA(() =>
        createRecord("companies", { name: "Acme" }),
      );
      if (!("id" in company)) throw new Error("company expected");
      const deal = await asA(() =>
        createRecord("deals", {
          name: "Deal",
          company_id: company.id,
          value_cents: 12500,
        }),
      );
      if (!("revision" in deal)) throw new Error("deal expected");
      const move = await asA(() =>
        moveDeal(deal.id, { stage: "meeting", revision: deal.revision }),
      );
      expect(move.changed).toBe(true);
      const undo = await asA(() => undoStage(move.eventId!));
      expect(undo).toMatchObject({
        changed: true,
        deal: { stage: "exploring" },
      });
      const again = await asA(() =>
        moveDeal(deal.id, {
          stage: "proposal",
          revision: move.deal.revision + 1,
        }),
      );
      await asA(() => editRecord("deals", deal.id, { notes: "New work" }));
      await expect(asA(() => undoStage(again.eventId!))).rejects.toMatchObject({
        status: 409,
      });
      expect((await asA(() => board())).totals).toMatchObject([
        { stage: "proposal", value_cents: "12500" },
      ]);
    });
    it("serializes concurrent budget admission and retains unknown-cost reservations", async () => {
      await asA(() => updateCrmSettings({ ai_daily_limit: 1 }));
      const results = await Promise.allSettled([
        asA(() => reserveUsage("test", 1000, 512)),
        asA(() => reserveUsage("test", 1000, 512)),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const success = results.find((r) => r.status === "fulfilled");
      if (success?.status !== "fulfilled") throw new Error("ticket expected");
      await asA(() => finishUsage(success.value));
      expect(await asA(() => usageToday())).toMatchObject({
        attempts: 1,
        unmeasured: 1,
      });
      await asA(() =>
        finishUsage(success.value, {
          input_tokens: 800,
          output_tokens: 100,
          total_tokens: 900,
        }),
      );
      await asA(() => finishUsage(success.value));
      expect(await asA(() => usageToday())).toMatchObject({
        attempts: 1,
        unmeasured: 0,
      });
    });
    it("resolves name-only review once and reuses the deliberate choice", async () => {
      const first = await asA(() =>
        resolvePerson({ ...evidence, source: "manual" }),
      );
      if (first.status !== "created") throw new Error("person expected");
      const collision = await asA(() =>
        resolvePerson({ ...evidence, identities: [] }),
      );
      if (collision.status !== "review") throw new Error("review expected");
      await asA(() =>
        resolveReview(collision.reviewId, {
          action: "create",
          name: "Different Sam",
        }),
      );
      const replay = await asA(() =>
        resolvePerson({ ...evidence, identities: [] }),
      );
      expect(replay.status).toBe("matched");
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(2);
    });
    const message = (
      id: string,
      threadId = id,
      sent = false,
    ): SourceMessage => ({
      id,
      threadId,
      version: "v1",
      labels: sent ? ["SENT"] : ["INBOX"],
      sentAt: "2026-10-01T14:00:00.000Z",
      text: "PRIVATE raw email never stored",
      headers: {
        from: sent
          ? "Arturo <arturo@goamaru.com>"
          : `${id} <${id}@example.org>`,
        to: sent ? `${id}@example.org` : "arturo@goamaru.com",
        cc: "",
        subject: "Outreach",
      },
    });
    const source = (
      overrides: Partial<CrmSourceClient> = {},
    ): CrmSourceClient => ({
      profile: async () => ({
        email: "arturo@goamaru.com",
        aliases: ["arturo@goamaru.com"],
        historyId: "start",
      }),
      listMessages: async () => ({ ids: ["m1"], pageToken: null }),
      history: async () => ({ items: [], pageToken: null, cursor: "finish" }),
      message: async (id) => message(id),
      thread: async (id) => [message(id)],
      calendarPage: async () => ({
        events: [],
        pageToken: null,
        cursor: "cal-final",
      }),
      event: async () => {
        throw Object.assign(new Error("not found"), { code: 404 });
      },
      draftPage: async () => ({ items: [], pageToken: null }),
      moveToSpam: async () => {},
      ...overrides,
    });
    async function enabled() {
      await asA(() => settings());
      await pool.query(
        "UPDATE crm_settings SET sync_enabled=true,test_drive_done_at=now(),ai_enabled=false WHERE user_id=$1",
        [A],
      );
    }
    // The day after the fixture mail: still within Needs review's 14 days.
    const nextDay = new Date("2026-10-02T16:00:00Z");
    it("fills in the boxes Add person left empty from email, and leaves the ones filled in", async () => {
      await enabled();
      await pool.query(
        "UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1",
        [A],
      );
      const acme = await asA(() => createRecord("companies", { name: "Acme" }));
      // Morgan, added with a title and a personal email, nothing else.
      const morgan = await asA(() =>
        createRecord("people", {
          name: "Morgan Lee",
          title: "Program lead",
          identities: [email("morgan.lee@gmail.com")],
          same_name: "ask",
        }),
      );
      // Then Morgan writes, signing as Director of Workforce at Acme.
      model.complete.mockResolvedValue({
        value: {
          is_business: true,
          latest_message_kind: "human",
          relationship: "prospect",
          summary: "Asked about the program",
          label: "Reply",
          needs_reply: true,
          followup_needed: true,
          wait_until: null,
          wait_reason: null,
          date_needs_review: false,
          not_interested: false,
          people: [
            {
              email: "morgan.lee@gmail.com",
              name: "Morgan Lee",
              title: "Director of Workforce",
              phone: null,
              linkedin_url: null,
              company_name: "Acme",
            },
          ],
          deal: { deal_id: null, confidence: "low" },
          stage_change: { to_stage: null, reason: null, confidence: "low" },
        },
      });
      const fromMorgan = (id: string): SourceMessage => ({
        ...message(id),
        headers: {
          ...message(id).headers,
          from: "Morgan Lee <morgan.lee@gmail.com>",
        },
      });
      const run = await asA(() =>
        runCrmSync({
          client: source({
            message: async (id) => fromMorgan(id),
            thread: async (id) => [fromMorgan(id)],
          }),
        }),
      );
      expect(run.classified).toBe(1);
      expect(await asA(() => getRecord("people", morgan.id))).toMatchObject({
        title: "Program lead",
        company_id: acme.id,
        relationship: "prospect",
      });
    });
    it("files email when Calendar fails, says which step on Today, and keeps sync on", async () => {
      await enabled();
      const run = await asA(() =>
        runCrmSync({
          client: source({
            calendarPage: async () => {
              throw Object.assign(new Error("Forbidden"), {
                response: { status: 403 },
              });
            },
          }),
        }),
      );
      expect(run.run?.steps).toEqual({
        gmail: { status: "ok" },
        calendar: { status: "failed", code: "403" },
        drafts: { status: "ok" },
      });
      // Calendar's failure didn't stop email: m1 was filed.
      expect(
        (await pool.query("SELECT external_id FROM crm_messages WHERE user_id=$1", [A]))
          .rows,
      ).toEqual([{ external_id: "m1" }]);
      const state = (
        await pool.query(
          "SELECT last_error,last_run_report FROM crm_sync_state WHERE user_id=$1",
          [A],
        )
      ).rows[0];
      expect(state.last_error).toBe("403");
      expect(state.last_run_report.steps.calendar).toMatchObject({
        status: "failed",
        code: "403",
      });
      expect((await asA(settings)).sync_enabled).toBe(true);
      // One bad run isn't news; a quarter of an hour of them is.
      expect((await asA(() => todayOverview())).sync).toEqual({
        note: null,
        action: null,
      });
      const later = new Date(Date.now() + 16 * 60_000);
      expect((await asA(() => todayOverview(later))).sync).toEqual({
        note: "Meetings aren't syncing: Google refused access. Email is still coming in.",
        action: "open_settings",
      });
      expect((await asA(crmStatus)).sync.steps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ label: "Email", trouble: false }),
          expect.objectContaining({
            label: "Meetings",
            text: expect.stringMatching(/^Not working since .*: Google refused access$/),
            trouble: true,
          }),
        ]),
      );
    });
    it("keeps sync on through a Google sign-out, asks for Google, and works again once it's reconnected", async () => {
      await enabled();
      const signedOut = Object.assign(new Error("invalid_grant"), {
        response: { data: { error: "invalid_grant" } },
      });
      const first = await asA(() =>
        runCrmSync({
          client: source({
            profile: async () => {
              throw signedOut;
            },
          }),
        }),
      );
      expect(first.run?.steps).toEqual({
        gmail: { status: "failed", code: "reconnect_google" },
        calendar: { status: "failed", code: "reconnect_google" },
      });
      expect((await asA(settings)).sync_enabled).toBe(true);
      expect((await asA(() => todayOverview())).sync).toEqual({
        note: "Google signed Motion out, so new email and meetings aren't reaching the CRM. Reconnect Google, and sync picks up again within five minutes.",
        action: "reconnect_google",
      });
      // Google reconnected: the next run works, and the note goes.
      const second = await asA(() => runCrmSync({ client: source() }));
      expect(second.run?.steps).toEqual({
        gmail: { status: "ok" },
        calendar: { status: "ok" },
        drafts: { status: "ok" },
      });
      expect((await asA(() => todayOverview())).sync).toEqual({
        note: null,
        action: null,
      });
      expect(
        (await pool.query("SELECT last_error FROM crm_sync_state WHERE user_id=$1", [A]))
          .rows[0].last_error,
      ).toBeNull();
    });
    it("syncs meetings while Gmail asks Motion to wait, and names a long wait on Today", async () => {
      await enabled();
      const run = await asA(() =>
        runCrmSync({
          client: source({
            listMessages: async () => {
              throw new GmailQuotaError(600);
            },
            calendarPage: async () => ({
              events: [{ id: "e1", version: "v1" } as SourceEvent],
              pageToken: null,
              cursor: "cal-final",
            }),
          }),
        }),
      );
      expect(run.run?.steps).toMatchObject({
        gmail: { status: "waiting", code: "GMAIL_QUOTA_EXCEEDED" },
        calendar: { status: "ok" },
      });
      // The meeting was read; email waits in the queue for the next run.
      expect(
        (await pool.query(
          "SELECT source,status FROM crm_sync_work WHERE user_id=$1 AND external_id='e1'",
          [A],
        )).rows,
      ).toEqual([{ source: "calendar", status: "done" }]);
      expect((await asA(() => todayOverview())).sync?.note).toMatch(
        /^Gmail asked Motion to slow down, so new email will come in after \d{1,2}:\d{2} [AP]M\.$/,
      );
    });
    it("still sorts the new email when reading Gmail drafts fails", async () => {
      await enabled();
      await pool.query("UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1", [A]);
      model.complete.mockResolvedValue({
        value: {
          is_business: true,
          latest_message_kind: "human",
          relationship: "prospect",
          summary: "Asked about the program",
          label: "Reply",
          needs_reply: true,
          followup_needed: true,
          wait_until: null,
          wait_reason: null,
          date_needs_review: false,
          not_interested: false,
          people: [],
          deal: { deal_id: null, confidence: "low" },
          stage_change: { to_stage: null, reason: null, confidence: "low" },
        },
      });
      const run = await asA(() =>
        runCrmSync({
          client: source({
            draftPage: async () => {
              throw Object.assign(new Error("Backend Error"), {
                response: { status: 500 },
              });
            },
          }),
        }),
      );
      expect(run.run?.steps).toMatchObject({
        gmail: { status: "ok" },
        drafts: { status: "failed", code: "500" },
        sorting: { status: "ok" },
      });
      expect(run.classified).toBe(1);
    });
    it("lets go of a thread deleted from Gmail before it was sorted, without failing sorting", async () => {
      await enabled();
      await pool.query("UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1", [A]);
      // Read once as it came in, then deleted for good before sorting reads it.
      const thread = vi.fn(async (id: string) => [message(id)]);
      thread.mockResolvedValueOnce([message("m1")]).mockRejectedValue(
        Object.assign(new Error("Requested entity was not found."), {
          response: { status: 404 },
        }),
      );
      const run = await asA(() => runCrmSync({ client: source({ thread }) }));
      expect(run.run?.steps).toMatchObject({
        gmail: { status: "ok" },
        sorting: { status: "ok" },
      });
      expect(run.classified).toBe(0);
      expect(
        model.complete.mock.calls.some((call) => call[1] === "crm_classification"),
      ).toBe(false);
      expect(
        (await pool.query(
          "SELECT m.source_available,c.message_count FROM crm_messages m JOIN crm_conversations c ON c.id=m.conversation_id WHERE m.user_id=$1",
          [A],
        )).rows,
      ).toEqual([{ source_available: false, message_count: 0 }]);
      // Nothing left in it to sort: the next run doesn't read it again.
      const reads = thread.mock.calls.length;
      await asA(() => runCrmSync({ client: source({ thread }) }));
      expect(thread.mock.calls.length).toBe(reads);
    });
    /** Two senders the CRM can't be sure of: each shares a name with someone
     * saved at another address, so each email waits on its own "Who is…?"
     * question. */
    async function twoUnsureSenders() {
      await enabled();
      const sam = await asA(() =>
        createRecord("people", {
          name: "Sam Rivera",
          identities: [email("sam@old.org")],
          same_name: "ask",
        }),
      );
      await asA(() =>
        createRecord("people", {
          name: "Lee Park",
          identities: [email("lee@old.org")],
          same_name: "ask",
        }),
      );
      const from: Record<string, string> = {
        m1: "Sam Rivera <sam@new.org>",
        m2: "Lee Park <lee@new.org>",
      };
      const fromThem = (id: string): SourceMessage => ({
        ...message(id),
        headers: { ...message(id).headers, from: from[id] },
      });
      const read = vi.fn(async (id: string) => fromThem(id));
      const client = () =>
        source({
          listMessages: async () => ({ ids: ["m1", "m2"], pageToken: null }),
          message: read,
          thread: async (id) => [fromThem(id)],
        });
      await asA(() => runCrmSync({ client: client() }));
      const askedAbout = async (name: string) =>
        (
          (await asA(() => reviews())).items as Array<{
            id: string;
            payload: { name?: string };
          }>
        ).find((item) => item.payload.name === name)!.id;
      return { sam, read, client, askedAbout };
    }
    const queued = async () =>
      Object.fromEntries(
        (
          await pool.query<{ external_id: string; status: string }>(
            "SELECT external_id,status FROM crm_sync_work WHERE user_id=$1 AND source='gmail'",
            [A],
          )
        ).rows.map((row) => [row.external_id, row.status]),
      );
    it("sends back through sync only the email waiting on the question answered", async () => {
      const { sam, read, client, askedAbout } = await twoUnsureSenders();
      expect(await queued()).toEqual({ m1: "review", m2: "review" });
      await asA(async () =>
        resolveReview(await askedAbout("Sam Rivera"), {
          action: "attach",
          person_id: sam.id,
        }),
      );
      // Lee's email still waits on Lee's question, so it isn't read again.
      expect(await queued()).toEqual({ m1: "pending", m2: "review" });
      read.mockClear();
      await asA(() => runCrmSync({ client: client() }));
      expect(read.mock.calls.map(([id]) => id)).toEqual(["m1"]);
      expect(await queued()).toEqual({ m1: "done", m2: "review" });
      expect(
        (
          await pool.query(
            "SELECT p.name FROM crm_messages m JOIN crm_conversation_people cp ON cp.user_id=m.user_id AND cp.conversation_id=m.conversation_id JOIN crm_people p ON p.user_id=cp.user_id AND p.id=cp.person_id WHERE m.user_id=$1 AND m.external_id='m1'",
            [A],
          )
        ).rows,
      ).toEqual([{ name: "Sam Rivera" }]);
    });
    it("sends back only the email that kept failing when Retry is chosen", async () => {
      await twoUnsureSenders();
      // An email that failed five times, as the sync leaves it: parked, with
      // a question whose key is its own queue row.
      const failed = (
        await pool.query<{ id: string }>(
          "INSERT INTO crm_sync_work(user_id,source,external_id,source_version,status,attempts,last_error_code) VALUES($1,'gmail','m3','9','review',5,'500') RETURNING id",
          [A],
        )
      ).rows[0].id;
      const question = (
        await pool.query<{ id: string }>(
          "INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES($1,'source_parse',$2,$3::jsonb) RETURNING id",
          [A, failed, JSON.stringify({ source: "gmail", external_id: "m3", code: "500" })],
        )
      ).rows[0].id;
      await asA(() => resolveReview(question, { action: "retry" }));
      expect(await queued()).toEqual({ m1: "review", m2: "review", m3: "pending" });
    });
    it("sends back, on the first answer, email parked before the CRM noted its question", async () => {
      const { sam, askedAbout } = await twoUnsureSenders();
      // Parked the old way, with no note of which question it waits on, and
      // one that kept failing, which waits for its own Retry.
      await pool.query(
        "INSERT INTO crm_sync_work(user_id,source,external_id,source_version,status,attempts,last_error_code) VALUES($1,'gmail','m3','9','review',0,NULL),($1,'gmail','m4','9','review',5,'500')",
        [A],
      );
      await asA(async () =>
        resolveReview(await askedAbout("Sam Rivera"), {
          action: "attach",
          person_id: sam.id,
        }),
      );
      expect(await queued()).toEqual({
        m1: "pending",
        m2: "review",
        m3: "pending",
        m4: "review",
      });
    });
    it("asks Google again, in the day's re-read of the calendar, only for events whose filing could change", async () => {
      await enabled();
      // Lee is saved at another address, so Lee's guest address waits on a
      // "Who is…?" question.
      await asA(() =>
        createRecord("people", {
          name: "Lee Park",
          identities: [email("lee@old.org")],
          same_name: "ask",
        }),
      );
      const start = Date.now() + 3 * 86_400_000;
      const meeting = (
        id: string,
        hour: number,
        guest?: { email: string; name: string },
      ): SourceEvent => ({
        id,
        version: "v1",
        title: `Meeting ${id}`,
        startsAt: new Date(start + hour * 3_600_000).toISOString(),
        endsAt: new Date(start + (hour + 1) * 3_600_000).toISOString(),
        status: "confirmed",
        organizer: "arturo@goamaru.com",
        organizerSelf: true,
        selfResponse: "accepted",
        attendees: guest
          ? [{ ...guest, self: false, resource: false, response: "accepted" }]
          : [],
      });
      const events = new Map(
        [
          // No one from outside: not a meeting the CRM follows up on.
          meeting("e1", 0),
          meeting("e2", 2, { email: "sam@acme.org", name: "Sam Acme" }),
          meeting("e3", 4, { email: "lee@new.org", name: "Lee Park" }),
          meeting("e4", 6, { email: "dana@pilot.org", name: "Dana Pilot" }),
          meeting("e5", 8, { email: "pat@change.org", name: "Pat Change" }),
          meeting("e6", 10, { email: "kim@missed.org", name: "Kim Missed" }),
          meeting("e7", 12, { email: "ray@rules.org", name: "Ray Rules" }),
          // Someone else's invitation, not accepted: not followed up on either.
          {
            ...meeting("e8", 14, { email: "host@invite.org", name: "Host" }),
            organizer: "host@invite.org",
            organizerSelf: false,
            selfResponse: "needsAction",
          },
        ].map((event) => [event.id, event]),
      );
      const event = vi.fn(async (id: string) => events.get(id)!);
      const client = () =>
        source({
          listMessages: async () => ({ ids: [], pageToken: null }),
          calendarPage: async () => ({
            events: [...events.values()],
            pageToken: null,
            cursor: "calendar",
          }),
          event,
        });
      await asA(() => runCrmSync({ client: client() }));
      expect(event.mock.calls.map(([id]) => id).sort()).toEqual([
        "e1",
        "e2",
        "e3",
        "e4",
        "e5",
        "e6",
        "e7",
        "e8",
      ]);
      // Since then: Dana is on a deal, Pat's meeting moved, a re-read missed
      // Kim's meeting and retired it, and Ray's was filed under older rules.
      const dana = (
        await pool.query<{ person_id: string }>(
          "SELECT person_id FROM crm_person_identities WHERE user_id=$1 AND value='dana@pilot.org'",
          [A],
        )
      ).rows[0].person_id;
      const pilot = await asA(() =>
        createRecord("deals", { name: "Pilot", person_ids: [dana] }),
      );
      events.set("e5", { ...events.get("e5")!, version: "v2" });
      await pool.query(
        "UPDATE crm_meetings SET eligible=false,status='cancelled' WHERE user_id=$1 AND google_event_id='e6'",
        [A],
      );
      await pool.query(
        "UPDATE crm_meetings SET updated_at='2026-10-01T00:00:00Z' WHERE user_id=$1 AND google_event_id='e7'",
        [A],
      );
      // A day on, the whole window is read again.
      await pool.query(
        "UPDATE crm_sync_state SET calendar_window_refreshed_at=now()-interval '2 days' WHERE user_id=$1",
        [A],
      );
      event.mockClear();
      await asA(() => runCrmSync({ client: client() }));
      // e1, e2 and e8 are as they were: nothing to ask Google about.
      expect(event.mock.calls.map(([id]) => id).sort()).toEqual([
        "e3",
        "e4",
        "e5",
        "e6",
        "e7",
      ]);
      expect(
        (
          await pool.query(
            "SELECT google_event_id,status,eligible,deal_id FROM crm_meetings WHERE user_id=$1 ORDER BY google_event_id",
            [A],
          )
        ).rows,
      ).toEqual([
        { google_event_id: "e1", status: "confirmed", eligible: false, deal_id: null },
        { google_event_id: "e2", status: "confirmed", eligible: true, deal_id: null },
        { google_event_id: "e3", status: "confirmed", eligible: true, deal_id: null },
        { google_event_id: "e4", status: "confirmed", eligible: true, deal_id: pilot.id },
        { google_event_id: "e5", status: "confirmed", eligible: true, deal_id: null },
        { google_event_id: "e6", status: "confirmed", eligible: true, deal_id: null },
        { google_event_id: "e7", status: "confirmed", eligible: true, deal_id: null },
        { google_event_id: "e8", status: "confirmed", eligible: false, deal_id: null },
      ]);
    });
    it("turns back on sync that a Google sign-out turned off before", async () => {
      await asA(() => settings());
      await asB(() => settings());
      await pool.query(
        "UPDATE crm_settings SET sync_enabled=false,test_drive_done_at=now() WHERE user_id IN ($1,$2)",
        [A, B],
      );
      await pool.query(
        "INSERT INTO crm_sync_state(user_id,last_error) VALUES($1,'reconnect_google'),($2,'403') ON CONFLICT(user_id) DO UPDATE SET last_error=EXCLUDED.last_error",
        [A, B],
      );
      await pool.query(CRM_SYNC_HEALTH_SQL);
      expect((await asA(settings)).sync_enabled).toBe(true);
      // Off for another reason: left as it is.
      expect((await asB(settings)).sync_enabled).toBe(false);
    });
    it("reconciles new source messages before classifying a stale stored conversation", async () => {
      await enabled();
      await asA(() => runCrmSync({ client: source() }));
      expect((await asA(() => todayPage({}, nextDay))).counts.needs_review).toBe(
        1,
      );
      await pool.query(
        "UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1",
        [A],
      );
      const reply = {
        ...message("reply", "m1", true),
        sentAt: "2026-10-02T14:00:00Z",
        headers: {
          ...message("reply", "m1", true).headers,
          to: "m1@example.org",
        },
        text: "Thanks, that is everything I needed.",
      };
      model.complete.mockResolvedValue({
        value: {
          is_business: true,
          latest_message_kind: "human",
          relationship: "partner",
          summary: "The requested information was received and acknowledged.",
          label: "Complete",
          needs_reply: false,
          followup_needed: false,
          wait_until: null,
          wait_reason: null,
          date_needs_review: false,
          not_interested: false,
          people: [],
          deal: { deal_id: null, confidence: "low" },
          stage_change: { to_stage: null, reason: null, confidence: "low" },
        },
      });
      const run = await asA(() =>
        runCrmSync({
          client: source({ thread: async () => [message("m1"), reply] }),
        }),
      );
      expect(run.classified).toBe(1);
      const request = model.complete.mock.calls.find(
        (call) => call[1] === "crm_classification",
      )!;
      expect(JSON.parse(request[0][1].content).messages.at(-1)).toMatchObject({
        direction: "out",
        text: reply.text,
      });
      expect(
        (
          await pool.query(
            "SELECT message_count,last_direction,followup_needed FROM crm_conversations",
          )
        ).rows[0],
      ).toMatchObject({
        message_count: 2,
        last_direction: "out",
        followup_needed: false,
      });
      expect(
        (await pool.query("SELECT body_text FROM crm_messages")).rows.every(
          (m) => m.body_text === null,
        ),
      ).toBe(true);
      expect(await asA(todayRows)).toEqual([]);
    });
    const voiceText: SourceMessage = {
      id: "v1",
      threadId: "v1",
      version: "v1",
      labels: ["INBOX"],
      sentAt: "2026-10-01T14:00:00.000Z",
      text: "Google Voice\nCan we move to Friday?\nTo respond to this text message, reply to this email or visit Google Voice.",
      headers: {
        from: "(617) 555-0142 <16175550142.abc123@txt.voice.google.com>",
        to: "arturo@goamaru.com",
        cc: "",
        subject: "New text message from (617) 555-0142",
      },
    };
    const voiceClient = (thread: SourceMessage[]) =>
      source({
        listMessages: async () => ({
          ids: thread.map((m) => m.id),
          pageToken: null,
        }),
        message: async (id) => thread.find((m) => m.id === id)!,
        thread: async () => thread,
      });
    const dana = async () => {
      const result = await asA(() =>
        resolvePerson({
          name: "Dana Reyes",
          source: "manual",
          identities: [{ kind: "phone", value: "+16175550142" }],
        }),
      );
      if (result.status !== "created") throw new Error("person expected");
      return result.person;
    };
    it("files nothing from a forwarded Google Voice text, even from a known number", async () => {
      await enabled();
      const person = await dana();
      const reply: SourceMessage = {
        ...message("v2", "v1", true),
        headers: {
          ...message("v2", "v1", true).headers,
          to: "16175550142.abc123@txt.voice.google.com",
        },
        text: "Friday works.",
      };
      await asA(() => runCrmSync({ client: voiceClient([voiceText, reply]) }));
      expect((await pool.query("SELECT id FROM crm_people")).rows).toEqual([
        { id: person.id },
      ]);
      expect((await pool.query("SELECT id FROM crm_companies")).rowCount).toBe(
        0,
      );
      expect(
        (await pool.query("SELECT id FROM crm_conversations")).rowCount,
      ).toBe(0);
      expect(
        (await pool.query("SELECT id FROM crm_review_items")).rowCount,
      ).toBe(0);
    });
    it("keeps texts saved before Voice tracking ended as they were, outside the sync counts", async () => {
      await enabled();
      const person = await dana();
      const conversation = (
        await pool.query(
          "INSERT INTO crm_conversations(user_id,channel,external_id,subject) VALUES($1,'text','+16175550142','New text message from (617) 555-0142') RETURNING id",
          [A],
        )
      ).rows[0].id;
      await pool.query(
        "INSERT INTO crm_messages(user_id,conversation_id,channel,external_id,direction,sent_at,from_value,body_text,source_version,source_thread_id,provenance) VALUES($1,$2,'text','v1','in','2026-10-01T14:00:00Z','+16175550142','Can we move to Friday?','saved','v1','notification_excerpt')",
        [A, conversation],
      );
      await pool.query(
        "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES($1,$2,$3)",
        [A, conversation, person.id],
      );
      const saved = (await pool.query("SELECT * FROM crm_messages")).rows;
      await asA(() => runCrmSync({ client: voiceClient([voiceText]) }));
      expect((await pool.query("SELECT * FROM crm_messages")).rows).toEqual(
        saved,
      );
      expect((await asA(crmStatus)).sync.channels).toEqual([]);
    });
    // What the Amaru Career Toolkit sends from the user's own Gmail.
    const toolkitDrip = (
      from = '"Amaru" <arturo@goamaru.com>',
    ): SourceMessage => ({
      id: "t1",
      threadId: "t1",
      version: "v1",
      labels: ["SENT"],
      sentAt: "2026-10-01T14:00:00.000Z",
      text: "Hey Sam,\nLog in and go to Phase 1.",
      headers: {
        from,
        to: "sam@example.org",
        cc: "",
        subject: "Let’s break this down into one simple step.",
      },
    });
    const toolkitReply: SourceMessage = {
      ...message("t2", "t1"),
      sentAt: "2026-10-01T15:00:00.000Z",
      text: "Thanks, I have a question about Phase 2.",
      headers: {
        ...message("t2", "t1").headers,
        from: "Sam <sam@example.org>",
        subject: "Re: Let’s break this down into one simple step.",
      },
    };
    const threads = (byThread: Record<string, SourceMessage[]>) =>
      source({
        listMessages: async () => ({
          ids: Object.values(byThread).flatMap((t) => t.map((m) => m.id)),
          pageToken: null,
        }),
        message: async (id) =>
          Object.values(byThread)
            .flat()
            .find((m) => m.id === id)!,
        thread: async (id) => byThread[id],
      });
    // A toolkit thread synced before the rule existed: saved as the user's own
    // outreach, and shown, as the sorter would have. Then the cleanup queues
    // it, and the sorter reads the real thread again.
    async function savedThenResorted(byThread: Record<string, SourceMessage[]>) {
      await enabled();
      await asA(() =>
        runCrmSync({
          client: threads({
            ...byThread,
            t1: [toolkitDrip("Arturo <arturo@goamaru.com>")],
          }),
        }),
      );
      expect(
        (await pool.query("SELECT hidden FROM crm_people")).rows,
      ).toEqual([{ hidden: false }]);
      await pool.query(
        "UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1",
        [A],
      );
      await pool.query(
        "UPDATE crm_conversations SET ai_status='pending',ai_attempts=0 WHERE external_id='t1'",
      );
      await asA(() =>
        runCrmSync({
          client: threads({ ...byThread, t1: [toolkitDrip(), toolkitReply] }),
        }),
      );
    }
    it("files nothing from an Amaru Toolkit email or the replies in its thread", async () => {
      await enabled();
      await asA(() =>
        runCrmSync({ client: threads({ t1: [toolkitDrip(), toolkitReply] }) }),
      );
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(0);
      expect(
        (await pool.query("SELECT id FROM crm_conversations")).rowCount,
      ).toBe(0);
    });
    it("takes a toolkit thread saved before the rule out of the CRM, and the person it alone brought in", async () => {
      await savedThenResorted({});
      // Nothing was left to sort, so the AI was never asked.
      expect(model.complete).not.toHaveBeenCalled();
      expect(
        (
          await pool.query(
            "SELECT archived_at IS NOT NULL AS archived,message_count FROM crm_conversations",
          )
        ).rows,
      ).toEqual([{ archived: true, message_count: 0 }]);
      expect(
        (await pool.query("SELECT excluded_reason FROM crm_messages")).rows,
      ).toEqual([{ excluded_reason: "amaru_toolkit" }]);
      expect(
        (await pool.query("SELECT hidden,hidden_reason FROM crm_people")).rows,
      ).toEqual([{ hidden: true, hidden_reason: "unclassified" }]);
      expect(await asA(todayRows)).toEqual([]);
      expect((await asA(() => todayPage({}, nextDay))).counts).toMatchObject({
        needs_review: 0,
        not_contacted: 0,
      });
      // Turning the AI off later brings back neither the thread nor Sam.
      await pool.query(
        "UPDATE crm_settings SET ai_enabled=false WHERE user_id=$1",
        [A],
      );
      await asA(() =>
        runCrmSync({ client: threads({ t1: [toolkitDrip(), toolkitReply] }) }),
      );
      expect(
        (await pool.query("SELECT hidden FROM crm_people")).rows,
      ).toEqual([{ hidden: true }]);
      expect(await asA(todayRows)).toEqual([]);
    });
    it("keeps a toolkit user the user also writes to elsewhere", async () => {
      const outreach: SourceMessage = {
        ...message("o1"),
        headers: { ...message("o1").headers, from: "Sam <sam@example.org>" },
      };
      await savedThenResorted({ o1: [outreach] });
      expect(
        (
          await pool.query(
            "SELECT external_id,archived_at IS NOT NULL AS archived FROM crm_conversations ORDER BY external_id",
          )
        ).rows,
      ).toEqual([
        { external_id: "o1", archived: false },
        { external_id: "t1", archived: true },
      ]);
      expect(
        (await pool.query("SELECT hidden FROM crm_people")).rows,
      ).toEqual([{ hidden: false }]);
    });
    it("archives toolkit mail saved before the rule on the next run, by its subject alone, once", async () => {
      const sent = (id: string, subject: string): SourceMessage => ({
        ...message(id, id, true),
        headers: { ...message(id, id, true).headers, subject },
      });
      // Saved by syncs before this release, as the user's own outreach. The
      // last mail is the user's own, under a subject anyone could write.
      const mailbox = () =>
        threads({
          t1: [toolkitDrip("Arturo <arturo@goamaru.com>"), toolkitReply],
          w1: [
            sent(
              "w1",
              "You're in. Here is how to use the Amaru Career Toolkit.",
            ),
          ],
          p1: [sent("p1", "Your invitation to the Amaru Career Toolkit pilot")],
        });
      await enabled();
      await asA(() => runCrmSync({ client: mailbox() }));
      await pool.query(
        "DELETE FROM crm_action_receipts WHERE action='toolkit_cleanup'",
      );
      const shown = async () =>
        (await asA(todayRows))
          .filter((r) => r.kind === "conversation")
          .map((r) => r.external_id)
          .sort();
      expect(await shown()).toEqual(["p1", "t1", "w1"]);
      await asA(() => runCrmSync({ client: mailbox() }));
      expect(await shown()).toEqual(["p1"]);
      expect(
        (
          await pool.query(
            "SELECT i.value,p.hidden,p.hidden_reason FROM crm_people p JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id AND i.kind='email' ORDER BY i.value",
          )
        ).rows,
      ).toEqual([
        { value: "p1@example.org", hidden: false, hidden_reason: null },
        {
          value: "sam@example.org",
          hidden: true,
          hidden_reason: "unclassified",
        },
        {
          value: "w1@example.org",
          hidden: true,
          hidden_reason: "unclassified",
        },
      ]);
      expect(
        (
          await pool.query(
            "SELECT result FROM crm_action_receipts WHERE action='toolkit_cleanup'",
          )
        ).rows,
      ).toEqual([{ result: { archived: 2 } }]);
      // Once: a thread brought back afterwards stays.
      await pool.query(
        "UPDATE crm_conversations SET archived_at=NULL WHERE external_id='t1'",
      );
      await asA(() => runCrmSync({ client: mailbox() }));
      expect(await shown()).toEqual(["p1", "t1"]);
    });
    it("keeps old meetings in history and preserves explicitly snoozed recaps on replay", async () => {
      await enabled();
      const event: SourceEvent = {
        id: "old-meeting",
        version: "1",
        title: "Program planning",
        startsAt: "2025-10-07T14:00:00Z",
        endsAt: "2025-10-07T15:00:00Z",
        status: "confirmed",
        organizer: "arturo@goamaru.com",
        organizerSelf: true,
        selfResponse: "accepted",
        attendees: [
          {
            email: "m1@example.org",
            name: "Sam Example",
            self: false,
            resource: false,
            response: "accepted",
          },
        ],
      };
      const client = source({
        listMessages: async () => ({ ids: [], pageToken: null }),
        calendarPage: async () => ({
          events: [event],
          pageToken: null,
          cursor: "calendar",
        }),
        event: async () => event,
      });
      await asA(() => runCrmSync({ client }));
      const recent = (
        await asA(() => todayRows(new Date("2025-10-08T16:00:00Z")))
      ).find((r) => r.kind === "meeting")!;
      expect(recent).toMatchObject({
        title: "Program planning",
        meeting: {
          starts_at: event.startsAt.replace("Z", ".000Z"),
          ends_at: event.endsAt.replace("Z", ".000Z"),
        },
      });
      expect(recent.context?.why).toContain(
        "no outstanding commitment has been confirmed",
      );
      expect(await asA(todayRows)).toEqual([]);
      expect(
        (await asA(() => timeline())).items.some((r) => r.kind === "meeting"),
      ).toBe(true);
      expect(
        await asB(() => todayRows(new Date("2025-10-08T16:00:00Z"))),
      ).toEqual([]);
      await asA(() =>
        followupAction({
          kind: "meeting",
          id: recent.id,
          action: "snooze",
          until: "2099-01-12",
        }),
      );
      event.version = "2";
      await asA(() => runCrmSync({ client }));
      expect((await asA(todayRows))[0]).toMatchObject({
        id: recent.id,
        due_on: "2099-01-12",
      });
      const handled = await asA(() =>
        followupAction({ kind: "meeting", id: recent.id, action: "handled" }),
      );
      expect(await asA(todayRows)).toEqual([]);
      await asA(() => undoFollowup(handled.undo_id));
      expect((await asA(todayRows))[0].id).toBe(recent.id);
    });
    it("preserves database calendar days through Gmail backfill, snoozes and record fields", async () => {
      await enabled();
      const listMessages = vi.fn(async (after: string, before: string) => {
        expect(after).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(before).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        return { ids: ["m1"], pageToken: null };
      });
      const run = await asA(() =>
        runCrmSync({ client: source({ listMessages }) }),
      );
      expect(run.errors).toBe(0);
      expect(listMessages).toHaveBeenCalled();
      const conversation = (
        await pool.query("SELECT id FROM crm_conversations")
      ).rows[0].id;
      await asA(() =>
        followupAction({
          kind: "conversation",
          id: conversation,
          action: "snooze",
          until: "2099-01-12",
        }),
      );
      const future = (await asA(() => todayRows())).find(
        (r) => r.id === conversation,
      );
      expect(future).toMatchObject({
        bucket: "coming_up",
        due_on: "2099-01-12",
        reason: "Snoozed",
      });
      const person = (await pool.query("SELECT * FROM crm_people")).rows[0];
      const created = await asA(() =>
        createRecord("deals", { name: "Dates", company_id: person.company_id }),
      );
      if (!("id" in created)) throw new Error("deal expected");
      // Saved before their boxes left the forms: Motion keeps them, unseen.
      await pool.query(
        "UPDATE crm_deals SET close_on='2027-02-03',next_step_on='2027-01-12' WHERE id=$1",
        [created.id],
      );
      const deal = await asA(() => getRecord("deals", created.id as string));
      expect(deal).toMatchObject({
        close_on: "2027-02-03",
        next_step_on: "2027-01-12",
      });
      const readers = await Promise.all([pool.connect(), pool.connect()]);
      try {
        for (const reader of readers)
          expect(
            (await reader.query("SELECT '2027-02-03'::date AS day")).rows[0]
              .day,
          ).toBeInstanceOf(Date);
      } finally {
        readers.forEach((r) => r.release());
      }
    });
    it("recovers expired Gmail history and preserves arrivals during backfill", async () => {
      await enabled();
      await pool.query(
        "INSERT INTO crm_sync_state(user_id,gmail_history_id) VALUES($1,'expired')",
        [A],
      );
      const checkpoints: string[] = [];
      const fake = source({
        history: async (cursor) => {
          checkpoints.push(cursor);
          if (cursor === "expired")
            throw Object.assign(new Error("expired"), { code: 404 });
          return {
            items: [{ id: "arrival", version: "v2" }],
            cursor: "finish",
            pageToken: null,
          };
        },
      });
      const result = await asA(() => runCrmSync({ client: fake }));
      expect(result.errors).toBe(0);
      expect(checkpoints).toEqual(["expired", "start"]);
      expect(
        (
          await pool.query(
            "SELECT external_id,body_text FROM crm_messages ORDER BY external_id",
          )
        ).rows,
      ).toEqual([
        { external_id: "arrival", body_text: null },
        { external_id: "m1", body_text: null },
      ]);
      expect((await asA(() => todayPage({}, nextDay))).counts.needs_review).toBe(
        2,
      );
      expect((await asA(() => todayPage({}, nextDay))).counts.your_move).toBe(0);
      // The Today screen loads every bucket from one computation.
      const overview = await asA(() => todayOverview(nextDay));
      for (const bucket of todayBuckets)
        expect(overview.buckets[bucket]).toEqual(
          await asA(() => todayPage({ bucket }, nextDay)),
        );
      expect(overview.counts.needs_review).toBe(2);
      expect(
        (await pool.query("SELECT gmail_history_id FROM crm_sync_state"))
          .rows[0].gmail_history_id,
      ).toBe("finish");
    });
    describe("Today's overview", () => {
      const now = new Date("2026-10-15T16:00:00Z");
      const company = async (name: string) =>
        (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_companies(user_id,name,source) VALUES($1,$2,'manual') RETURNING id",
            [A, name],
          )
        ).rows[0].id;
      const person = async (name: string, companyId: string | null) =>
        (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_people(user_id,name,normalized_name,hidden,source,company_id) VALUES($1,$2,lower($2),false,'sync',$3) RETURNING id",
            [A, name, companyId],
          )
        ).rows[0].id;
      it("names each person's company on Today's cards", async () => {
        const acme = await company("Acme Workforce");
        // Ria goes in first: Pat leading the card can only come from sorting.
        const ria = await person("Ria Shah", null);
        const pat = await person("Pat Lee", acme);
        // They wrote last and asked for a reply: a Your move card.
        const chat = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_conversations(user_id,channel,external_id,subject,ai_status,needs_reply,followup_needed,last_inbound_at,message_count) VALUES($1,'email','t-pricing','Pilot pricing','done',true,true,'2026-10-15T12:00:00Z',1) RETURNING id",
            [A],
          )
        ).rows[0].id;
        for (const id of [ria, pat])
          await pool.query(
            "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES($1,$2,$3)",
            [A, chat, id],
          );
        const card = async () =>
          (await asA(() => todayOverview(now))).buckets.your_move.items[0];
        expect((await card()).people).toEqual([
          {
            id: pat,
            name: "Pat Lee",
            company: { id: acme, name: "Acme Workforce" },
          },
          { id: ria, name: "Ria Shah", company: null },
        ]);
        // A deleted company reads as none.
        await pool.query(
          "UPDATE crm_companies SET archived_at=now() WHERE id=$1",
          [acme],
        );
        expect((await card()).people).toEqual([
          { id: pat, name: "Pat Lee", company: null },
          { id: ria, name: "Ria Shah", company: null },
        ]);
        // The menu's counts place the card without drawing it.
        expect((await asA(() => todayRows(now, false)))[0].people).toEqual([]);
      });
      it("says when Gmail last synced", async () => {
        const syncedAt = async () =>
          (await asA(() => todayOverview(now))).synced_at;
        expect(await syncedAt()).toBeNull();
        // A's Calendar pass and B's Gmail pass are not A's Gmail time.
        await pool.query(
          "INSERT INTO crm_sync_state(user_id,gmail_last_sync_at,calendar_last_sync_at) VALUES($2,'2026-10-15T15:55:00Z',NULL),($1,NULL,'2026-10-15T15:50:00Z')",
          [A, B],
        );
        expect(await syncedAt()).toBeNull();
        await pool.query(
          "UPDATE crm_sync_state SET gmail_last_sync_at='2026-10-15T15:42:07.123Z' WHERE user_id=$1",
          [A],
        );
        expect(await syncedAt()).toBe("2026-10-15T15:42:07.123Z");
      });
      // The menu polls the counts every minute. They place each row without
      // drawing it, so Gmail's sync time is no use to them.
      it("counts for the menu without reading Gmail's sync time", async () => {
        await pool.query(
          "INSERT INTO crm_conversations(user_id,channel,external_id,subject,ai_status,needs_reply,followup_needed,last_inbound_at,message_count) VALUES($1,'email','t-counted','Pilot pricing','done',true,true,'2026-10-15T12:00:00Z',1)",
          [A],
        );
        // With the sync state out of reach, any read of it fails.
        await pool.query(
          "ALTER TABLE crm_sync_state RENAME TO crm_sync_state_out_of_reach",
        );
        try {
          // The screen does read it (for "Synced 8 min ago"), so this is a real
          // test of reach, not a table nothing was ever going to touch.
          await expect(asA(() => todayOverview(now))).rejects.toThrow(
            /crm_sync_state/,
          );
          expect(await asA(() => todayCounts(now))).toMatchObject({
            your_move: 1,
            follow_up: 0,
            coming_up: 0,
            needs_review: 0,
            not_contacted: 0,
          });
          // The rows behind those counts come the same way.
          expect(await asA(() => todayRows(now, false))).toHaveLength(1);
        } finally {
          await pool.query(
            "ALTER TABLE crm_sync_state_out_of_reach RENAME TO crm_sync_state",
          );
        }
        // Back in reach, the screen has its sync time again.
        await pool.query(
          "INSERT INTO crm_sync_state(user_id,gmail_last_sync_at) VALUES($1,'2026-10-15T15:42:07.123Z')",
          [A],
        );
        expect((await asA(() => todayOverview(now))).synced_at).toBe(
          "2026-10-15T15:42:07.123Z",
        );
      });
      it("makes a meeting recap a follow-up due the next business day", async () => {
        await enabled();
        // Friday, 11 am to noon in New York.
        const event: SourceEvent = {
          id: "friday-meeting",
          version: "1",
          title: "Workshop planning",
          startsAt: "2026-10-16T15:00:00Z",
          endsAt: "2026-10-16T16:00:00Z",
          status: "confirmed",
          organizer: "arturo@goamaru.com",
          organizerSelf: true,
          selfResponse: "accepted",
          attendees: [
            {
              email: "sam@example.org",
              name: "Sam Example",
              self: false,
              resource: false,
              response: "accepted",
            },
          ],
        };
        await asA(() =>
          runCrmSync({
            client: source({
              listMessages: async () => ({ ids: [], pageToken: null }),
              calendarPage: async () => ({
                events: [event],
                pageToken: null,
                cursor: "calendar",
              }),
              event: async () => event,
            }),
          }),
        );
        // Ingest dates the recap Monday, the next business day.
        expect(
          (await pool.query("SELECT due_on::text FROM crm_followup_actions"))
            .rows,
        ).toEqual([{ due_on: "2026-10-19" }]);
        const acme = await company("Acme Workforce");
        await pool.query(
          "UPDATE crm_people SET company_id=$1 WHERE user_id=$2 AND name='Sam Example'",
          [acme, A],
        );
        const recapAt = async (at: Date) =>
          (await asA(() => todayRows(at))).find((r) => r.kind === "meeting");
        // Friday evening: due Monday, so it waits under Upcoming.
        const friday = new Date("2026-10-16T22:00:00Z");
        const onFriday = await recapAt(friday);
        expect(onFriday).toMatchObject({
          state: "waiting",
          bucket: "coming_up",
          due_on: "2026-10-19",
          people: [
            {
              name: "Sam Example",
              company: { id: acme, name: "Acme Workforce" },
            },
          ],
        });
        expect(onFriday).not.toHaveProperty("activity_at");
        // Not due yet, so there is no reason or day to give.
        expect(onFriday).not.toHaveProperty("due_reason");
        expect(onFriday).not.toHaveProperty("came_due_on");
        expect(await asA(() => todayCounts(friday))).toMatchObject({
          coming_up: 1,
          needs_review: 0,
        });
        // Monday morning: it is due, on its own day, so a follow-up and not a
        // reminder you set.
        const monday = new Date("2026-10-19T14:00:00Z");
        const onMonday = await recapAt(monday);
        expect(onMonday).toMatchObject({
          state: "waiting",
          bucket: "follow_up",
          due_on: "2026-10-19",
          due_reason: "nudge",
          came_due_on: "2026-10-19",
        });
        expect(onMonday).not.toHaveProperty("activity_at");
        expect(await asA(() => todayCounts(monday))).toMatchObject({
          follow_up: 1,
          needs_review: 0,
        });
      });
    });
    it("ingests calendar-only recaps and complete draft snapshots", async () => {
      await enabled();
      const event: SourceEvent = {
        id: "event",
        version: "1",
        title: "Intro",
        startsAt: "2026-09-01T14:00:00Z",
        endsAt: "2026-09-01T15:00:00Z",
        status: "confirmed",
        organizer: "arturo@goamaru.com",
        organizerSelf: true,
        selfResponse: "accepted",
        attendees: [
          {
            email: "m1@example.org",
            name: "m1",
            self: false,
            resource: false,
            response: "accepted",
          },
        ],
      };
      const fake = source({
        calendarPage: async () => ({
          events: [event],
          pageToken: null,
          cursor: "cal",
        }),
        event: async () => event,
        draftPage: async (token) =>
          token
            ? {
                items: [{ id: "draft2", to: "m1@example.org" }],
                pageToken: null,
              }
            : {
                items: [{ id: "draft1", to: "m1@example.org" }],
                pageToken: "next",
              },
      });
      const result = await asA(() => runCrmSync({ client: fake }));
      expect(result.errors).toBe(0);
      expect(
        (
          await pool.query("SELECT draft_ids FROM crm_people")
        ).rows[0].draft_ids.sort(),
      ).toEqual(["draft1", "draft2"]);
      expect(
        (await asA(() => todayRows(new Date("2026-09-02T16:00:00Z")))).some(
          (x) => x.kind === "meeting",
        ),
      ).toBe(true);
      expect(
        (await asA(() => timeline())).items.some((x) => x.kind === "meeting"),
      ).toBe(true);
    });
    it("makes no one from a calendar event whose organizer is a machine address", async () => {
      await enabled();
      // A webinar invite sent through Marketo: Google names its bounce
      // address as the organizer and lists it among the guests.
      const organizer =
        "251-olr-958.0.114586.0.0.15994.9.186248@info.kornferry.com";
      const event: SourceEvent = {
        id: "webinar",
        version: "1",
        title: "Korn Ferry webinar",
        startsAt: "2026-09-01T14:00:00Z",
        endsAt: "2026-09-01T15:00:00Z",
        status: "confirmed",
        organizer,
        organizerSelf: false,
        selfResponse: "accepted",
        attendees: [
          {
            email: organizer,
            name: "251-olr-958.0.114586.0.0.15994.9.186248",
            self: false,
            resource: false,
            response: "accepted",
          },
          {
            email: "arturo@goamaru.com",
            name: "arturo",
            self: true,
            resource: false,
            response: "accepted",
          },
        ],
      };
      const result = await asA(() =>
        runCrmSync({
          client: source({
            listMessages: async () => ({ ids: [], pageToken: null }),
            calendarPage: async () => ({
              events: [event],
              pageToken: null,
              cursor: "cal",
            }),
            event: async () => event,
          }),
        }),
      );
      expect(result.errors).toBe(0);
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(0);
      expect((await pool.query("SELECT id FROM crm_companies")).rowCount).toBe(
        0,
      );
      // A meeting with no one, so no recap comes due.
      expect(
        (await pool.query("SELECT eligible FROM crm_meetings")).rows,
      ).toEqual([{ eligible: false }]);
      expect(
        (await pool.query("SELECT id FROM crm_followup_actions")).rowCount,
      ).toBe(0);
    });
    it("files email with machine addresses under its real people only", async () => {
      await enabled();
      const sent = message("logged", "logged", true);
      // Saying yes to that webinar mails Marketo's bounce address.
      const rsvp: SourceMessage = {
        ...message("rsvp", "rsvp", true),
        headers: {
          ...sent.headers,
          to: "251-OLR-958.0.114586.0.0.15994.9.186248@info.kornferry.com",
          subject: "Accepted: Korn Ferry webinar",
        },
      };
      const logged: SourceMessage = {
        ...sent,
        headers: {
          ...sent.headers,
          to: "Jane Roe <jane@example.org>",
          cc: "46105685@bcc.hubspot.com",
          subject: "Proposal",
        },
      };
      const mail = [rsvp, logged];
      const result = await asA(() =>
        runCrmSync({
          client: source({
            listMessages: async () => ({
              ids: mail.map((m) => m.id),
              pageToken: null,
            }),
            message: async (id) => mail.find((m) => m.id === id)!,
            thread: async (id) => mail.filter((m) => m.threadId === id),
          }),
        }),
      );
      expect(result.errors).toBe(0);
      expect(
        (await pool.query("SELECT value FROM crm_person_identities")).rows,
      ).toEqual([{ value: "jane@example.org" }]);
      expect((await pool.query("SELECT name FROM crm_companies")).rows).toEqual(
        [{ name: "example.org" }],
      );
      expect(
        (await pool.query("SELECT external_id FROM crm_conversations")).rows,
      ).toEqual([{ external_id: "logged" }]);
    });
    it("keeps a deleted machine-address person deleted and out of Needs a look", async () => {
      await enabled();
      // Made by sync before machine addresses were left out, then deleted.
      const junk = await asA(() =>
        resolvePerson({
          name: "46105685",
          identities: [email("46105685@bcc.hubspot.com")],
          source: "sync",
        }),
      );
      if (junk.status !== "created") throw new Error("Expected a person");
      await asA(() => deleteRecords("people", { ids: [junk.person.id] }));
      const sent = message("logged", "logged", true);
      const logged: SourceMessage = {
        ...sent,
        headers: {
          ...sent.headers,
          to: "Jane Roe <jane@example.org>",
          cc: "46105685@bcc.hubspot.com",
          subject: "Proposal",
        },
      };
      await asA(() =>
        runCrmSync({
          client: source({
            message: async () => logged,
            thread: async () => [logged],
          }),
        }),
      );
      expect(
        (await pool.query("SELECT kind FROM crm_review_items")).rows,
      ).toEqual([]);
      expect(
        (
          await pool.query(
            "SELECT archived_at IS NOT NULL AS deleted FROM crm_people WHERE id=$1",
            [junk.person.id],
          )
        ).rows,
      ).toEqual([{ deleted: true }]);
    });
    it("paces concurrent CRM reads per owner and persists cooldowns without ingesting", async () => {
      expect(CRM_GMAIL_COOLDOWN_SQL).toBe(
        readFileSync(
          "supabase/migrations/20261008011200_crm_gmail_cooldown.sql",
          "utf8",
        ),
      );
      // Replay on existing tables is safe and keeps the original owner policies.
      await pool.query(CRM_GMAIL_COOLDOWN_SQL);
      const waits = await Promise.all(
        Array.from({ length: 3 }, () => asA(reserveGmailRead)),
      );
      waits.sort((a, b) => a - b); // Concurrent callers need not acquire the lock in submission order.
      expect(waits[0]).toBe(0);
      expect(waits[1]).toBeGreaterThan(700);
      expect(waits[2]).toBeGreaterThan(1600);
      expect(await asB(reserveGmailRead)).toBe(0);
      await asA(() => recordGmailCooldown(180));
      await asA(() => recordGmailCooldown(60));
      await expect(asA(reserveGmailRead)).rejects.toMatchObject({
        code: "GMAIL_QUOTA_EXCEEDED",
      });
      await expect(asA(checkGmailCooldown)).rejects.toMatchObject({
        retryAfterSeconds: 180,
      });
      await expect(asB(checkGmailCooldown)).resolves.toBeUndefined();
      const request = vi.fn(async () => "ok");
      await expect(
        asA(() => runCrmGmailRead(new AbortController().signal, request)),
      ).rejects.toBeInstanceOf(GmailQuotaError);
      expect(request).not.toHaveBeenCalled();
      await pool.query(
        "UPDATE crm_sync_state SET gmail_retry_after=now()-interval '1 second',gmail_next_request_at=NULL WHERE user_id=$1",
        [A],
      );
      expect(
        await asA(() => runCrmGmailRead(new AbortController().signal, request)),
      ).toBe("ok");
      const controller = new AbortController();
      const cancelled = asA(() => runCrmGmailRead(controller.signal, request));
      controller.abort();
      await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
      expect(request).toHaveBeenCalledTimes(1);
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(0);
      expect((await asA(settings)).sync_enabled).toBe(false);
    });
    it("saves provider cooldowns and prevents another CRM invocation from issuing reads", async () => {
      const request = vi.fn().mockRejectedValue({
        response: {
          status: 429,
          headers: new Headers({ "Retry-After": "150" }),
        },
      });
      await expect(
        asA(() => runCrmGmailRead(new AbortController().signal, request)),
      ).rejects.toMatchObject({ retryAfterSeconds: 150 });
      await expect(asA(reserveGmailRead)).rejects.toBeInstanceOf(
        GmailQuotaError,
      );
      await expect(asA(checkGmailCooldown)).rejects.toBeInstanceOf(
        GmailQuotaError,
      );
      expect(request).toHaveBeenCalledTimes(1);
    });
    it("keeps background reads paused for a minute when Gmail names no deadline", async () => {
      const request = vi.fn().mockRejectedValue({ response: { status: 429 } });
      await expect(
        asB(() => runCrmGmailRead(new AbortController().signal, request)),
      ).rejects.toMatchObject({ retryAfterSeconds: 60 });
      await expect(asB(checkGmailCooldown)).rejects.toMatchObject({
        retryAfterSeconds: 60,
      });
      await pool.query(
        "UPDATE crm_sync_state SET gmail_retry_after=now()-interval '1 second',gmail_next_request_at=NULL WHERE user_id=$1",
        [B],
      );
    });
    it("pauses before mailbox reads when AI configuration is missing and can resume", async () => {
      const run = await asA(startTestDrive);
      model.configured.mockRejectedValueOnce(new OpenAIConfigurationError("Missing key"));
      const profile = vi.fn(source().profile);
      const paused = await asA(() => runTestDrive(run.id, { client: source({ profile }) }));
      expect(paused).toMatchObject({ status: "sampling", next_item: 0, results: [],
        sample_scanned: 0, error_code: "AI_CONFIGURATION_ERROR", lock_until: null });
      expect(profile).not.toHaveBeenCalled();
      expect((await pool.query("SELECT id FROM crm_ai_usage")).rowCount).toBe(0);
      const resumed = await asA(() => runTestDrive(run.id, { client: source({
        profile, listMessages: async () => { throw new GmailQuotaError(90); },
      }) }));
      expect(profile).toHaveBeenCalledTimes(1);
      expect(resumed).toMatchObject({ next_item: 0, results: [], error_code: "GMAIL_QUOTA_EXCEEDED" });
    });
    it("preserves an evaluation item when configuration fails after the run preflight", async () => {
      const run = await asA(startTestDrive);
      const fake = source();
      const profile = await fake.profile();
      const samples = Array.from({ length: 50 }, (_, n) =>
        sampleInput([message(`m${n}`)], profile.aliases, [])!.sample);
      await pool.query("UPDATE crm_test_runs SET status='running',source_ids=$2 WHERE id=$1", [run.id, JSON.stringify(samples)]);
      model.configured.mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new OpenAIConfigurationError("Missing key"));
      const thread = vi.fn(fake.thread);
      const paused = await asA(() => runTestDrive(run.id, { client: source({ thread }) }));
      expect(paused).toMatchObject({ status: "running", next_item: 0, results: [],
        source_ids: samples, error_code: "AI_CONFIGURATION_ERROR", lock_until: null });
      expect(thread).toHaveBeenCalledExactlyOnceWith(samples[0].threadId);
      expect((await pool.query("SELECT id FROM crm_ai_usage")).rowCount).toBe(0);
      expect(model.complete).not.toHaveBeenCalled();
    });
    it("preserves the exact sampling checkpoint on quota and resumes only after cooldown", async () => {
      const run = await asA(startTestDrive);
      const read = vi.fn(async (id: string) => {
        if (id === "m2") throw new GmailQuotaError(120);
        return message(id);
      });
      const fake = source({
        listMessages: async () => ({
          ids: ["m1", "m2", "m3"],
          pageToken: "page2",
        }),
        message: read,
      });
      const paused = await asA(() => runTestDrive(run.id, { client: fake }));
      expect(paused).toMatchObject({
        status: "sampling",
        sample_scanned: 1,
        sample_queue: ["m2", "m3"],
        sample_page_token: "page2",
        error_code: "GMAIL_QUOTA_EXCEEDED",
        next_item: 0,
        results: [],
        lock_until: null,
      });
      expect(new Date(paused.retry_after).getTime()).toBeGreaterThan(
        Date.now() + 110000,
      );
      expect(new Date(paused.updated_at).getTime()).toBeGreaterThan(
        new Date(paused.started_at).getTime(),
      );
      const profile = vi.fn(fake.profile);
      await asA(() => runTestDrive(run.id, { client: { ...fake, profile } }));
      expect(profile).not.toHaveBeenCalled();
      expect(read).toHaveBeenCalledTimes(2);
      await pool.query(
        "UPDATE crm_test_runs SET retry_after=now()-interval '1 second' WHERE id=$1",
        [run.id],
      );
      const resumedRead = vi.fn(async (id: string) => {
        if (id === "m3") throw new GmailQuotaError(60);
        return message(id);
      });
      const resumed = await asA(() =>
        runTestDrive(run.id, { client: { ...fake, message: resumedRead } }),
      );
      expect(resumedRead.mock.calls[0]).toEqual(["m2"]);
      expect(resumed.sample_scanned).toBe(2);
      expect(resumed.source_ids).toHaveLength(2);
      expect(resumed.sample_queue).toEqual(["m3"]);
      expect((await asA(settings)).sync_enabled).toBe(false);
    });
    it("does not consume evaluation items or turn a mailbox quota error into 50 failed results", async () => {
      await asA(() => updateCrmSettings({ ai_enabled: false }));
      const run = await asA(startTestDrive);
      const seen = new Set<string>();
      const fake = source({
        listMessages: async () => ({
          ids: Array.from({ length: 50 }, (_, n) => `m${n}`),
          pageToken: null,
        }),
        thread: async (id: string) => {
          if (seen.has(id)) throw new GmailQuotaError(90);
          seen.add(id);
          return [message(id)];
        },
      });
      const paused = await asA(() => runTestDrive(run.id, { client: fake }));
      expect(paused).toMatchObject({
        status: "running",
        next_item: 0,
        results: [],
        error_code: "GMAIL_QUOTA_EXCEEDED",
      });
      expect(paused.source_ids).toHaveLength(50);
      await pool.query(
        "UPDATE crm_test_runs SET retry_after=now()-interval '1 second' WHERE id=$1",
        [run.id],
      );
      const thread = vi.fn(async (id: string) => [message(id)]);
      const completed = await asA(() =>
        runTestDrive(run.id, { client: source({ thread }) }),
      );
      expect(thread.mock.calls[0]).toEqual([paused.source_ids[0].threadId]);
      expect(completed).toMatchObject({
        status: "complete",
        next_item: 50,
        retry_after: null,
        error_code: null,
      });
      expect(completed.results).toHaveLength(50);
      expect(
        (await pool.query("SELECT id FROM crm_conversations")).rowCount,
      ).toBe(0);
    });
    it("requires review of a completed 50-source test drive and never ingests its sample", async () => {
      await expect(
        asA(() => updateCrmSettings({ sync_enabled: true })),
      ).rejects.toMatchObject({ status: 409 });
      await asA(() => updateCrmSettings({ ai_enabled: false }));
      const run = await asA(() => startTestDrive());
      await expect(asA(() => reviewTestDrive(run.id))).rejects.toMatchObject({
        status: 409,
      });
      const result = await asA(() =>
        runTestDrive(run.id, {
          client: source({
            listMessages: async () => ({
              ids: Array.from({ length: 50 }, (_, n) => `m${n}`),
              pageToken: null,
            }),
          }),
        }),
      );
      expect(result.status).toBe("complete");
      expect(result.results).toHaveLength(50);
      expect(result.results[0].error).toBeTruthy();
      expect(
        (
          await pool.query(
            "SELECT id FROM crm_people UNION ALL SELECT id FROM crm_conversations",
          )
        ).rowCount,
      ).toBe(0);
      await asA(() => reviewTestDrive(run.id));
      expect((await asA(() => settings())).sync_enabled).toBe(false);
      await asA(() => updateCrmSettings({ sync_enabled: true }));
      expect((await asA(() => settings())).sync_enabled).toBe(true);
    });
    it("returns owner-scoped follow-up context that ages without new mailbox events", async () => {
      await enabled();
      await asA(() => runCrmSync({ client: source() }));
      await pool.query(
        "UPDATE crm_conversations SET ai_status='done',ai_summary='Sam asked for the workshop outline.',needs_reply=true,followup_needed=true,last_inbound_at='2026-09-16T15:00:00Z',last_outbound_at=NULL WHERE user_id=$1",
        [A],
      );
      const now = new Date("2026-10-07T16:00:00Z");
      const row = (await asA(() => todayRows(now))).find(
        (r) => r.kind === "conversation",
      )!;
      expect(row.context).toEqual({
        elapsed: "Their last message was 21 days ago.",
        summary: "Sam asked for the workshop outline.",
        why: "Their latest message needs your response.",
      });
      expect(
        (await asA(() => todayRows(new Date("2026-10-08T16:00:00Z"))))[0]
          .context?.elapsed,
      ).toBe("Their last message was 22 days ago.");
      expect(await asB(() => todayRows(now))).toEqual([]);
      await pool.query(
        "UPDATE crm_conversations SET ai_status='pending' WHERE user_id=$1",
        [A],
      );
      expect((await asA(() => todayRows(now)))[0].context?.summary).toBeNull();
      await asA(() =>
        followupAction({ kind: "conversation", id: row.id, action: "done" }),
      );
      expect(
        (await asA(() => todayRows(now))).some((r) => r.id === row.id),
      ).toBe(false);
    });
    it("makes follow-up undo owner-scoped, idempotent, and stale-safe", async () => {
      await enabled();
      await asA(() => runCrmSync({ client: source() }));
      const id = (await pool.query("SELECT id FROM crm_conversations")).rows[0]
        .id;
      const done = await asA(() =>
        followupAction({ kind: "conversation", id, action: "done" }),
      );
      expect((await asA(todayPage)).counts.your_move).toBe(0);
      await expect(asB(() => undoFollowup(done.undo_id))).rejects.toMatchObject(
        { status: 404 },
      );
      await asA(() => undoFollowup(done.undo_id));
      expect((await asA(() => todayPage({}, nextDay))).counts.needs_review).toBe(
        1,
      );
      expect(await asA(() => undoFollowup(done.undo_id))).toMatchObject({
        replayed: true,
      });
      const hidden = await asA(() =>
        followupAction({ kind: "conversation", id, action: "hide" }),
      );
      await pool.query(
        "UPDATE crm_conversations SET revision=revision+1 WHERE id=$1",
        [id],
      );
      await expect(
        asA(() => undoFollowup(hidden.undo_id)),
      ).rejects.toMatchObject({ status: 409 });
    });
    /** A mailbox holding exactly these messages, each thread read whole. */
    const inbox = (messages: SourceMessage[]) =>
      source({
        listMessages: async () => ({
          ids: messages.map((m) => m.id),
          pageToken: null,
        }),
        message: async (id) => messages.find((m) => m.id === id)!,
        thread: async (id) => messages.filter((m) => m.threadId === id),
      });
    const person = async (address: string) =>
      (
        await pool.query(
          "SELECT p.* FROM crm_people p JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id WHERE i.kind='email' AND i.value=$1",
          [address],
        )
      ).rows[0];
    /** Add deal: `name` at `companyId`, with `personIds` in its People box
     * if given. */
    const newDeal = async (
      name: string,
      companyId: string,
      personIds?: string[],
    ) => {
      const deal = await asA(() =>
        createRecord("deals", {
          name,
          company_id: companyId,
          ...(personIds ? { person_ids: personIds } : {}),
        }),
      );
      if (!("id" in deal)) throw new Error("deal expected");
      return deal.id as string;
    };
    describe("deals pick up earlier email", () => {
      // Sam writes from a personal address, so the sync gives him no company.
      const fromSam = (id: string): SourceMessage => ({
        ...message(id),
        headers: {
          ...message(id).headers,
          from: "Sam Example <samexample@gmail.com>",
        },
      });
      const conversation = async (thread: string) =>
        (
          await pool.query(
            "SELECT deal_id,deal_link_source FROM crm_conversations WHERE user_id=$1 AND external_id=$2",
            [A, thread],
          )
        ).rows[0];

      it("Add deal from a person's record attaches their earlier thread", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: inbox([fromSam("s1")]) }));
        const sam = await person("samexample@gmail.com");
        expect(sam.company_id).toBeNull();
        const acme = await asA(() =>
          createRecord("companies", { name: "Acme" }),
        );
        if (!("id" in acme)) throw new Error("company expected");
        const deal = await newDeal("Acme pilot", acme.id);
        // Nothing ties Sam's thread to Acme until he is on the deal.
        expect((await conversation("s1")).deal_id).toBeNull();
        await asA(() => linkDealPerson(deal, sam.id));
        expect(await conversation("s1")).toEqual({
          deal_id: deal,
          deal_link_source: "rule",
        });
      });
      it("Add deal from a company's record takes no earlier email", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        const m1 = await person("m1@example.org");
        await newDeal("Pilot", m1.company_id);
        // A new deal's older email comes through its people, never its
        // company (D39), so one made with nobody on it takes none.
        expect(await conversation("m1")).toEqual({
          deal_id: null,
          deal_link_source: null,
        });
      });
      it("Add deal with ten people attaches all thirty of their threads at once", async () => {
        await enabled();
        // Ten people at example.org wrote three threads each.
        const threads = Array.from(
          { length: 30 },
          (_, i): SourceMessage => ({
            ...message(`t${i}`),
            headers: { ...message(`p${i % 10}`).headers },
          }),
        );
        await asA(() => runCrmSync({ client: inbox(threads) }));
        const people = await Promise.all(
          Array.from({ length: 10 }, (_, i) => person(`p${i}@example.org`)),
        );
        const deal = await newDeal(
          "Pilot",
          people[0].company_id,
          people.map((p) => p.id),
        );
        for (const { threadId } of threads)
          expect(await conversation(threadId)).toEqual({
            deal_id: deal,
            deal_link_source: "rule",
          });
        // Each of the ten is on the deal once.
        expect(
          (
            await pool.query(
              "SELECT role,count(*)::int AS n FROM crm_deal_people WHERE user_id=$1 AND deal_id=$2 GROUP BY role",
              [A, deal],
            )
          ).rows,
        ).toEqual([{ role: "involved", n: 10 }]);
      });
      it("leaves a thread on another deal, and one only the company ties to it, alone", async () => {
        await enabled();
        await asA(() =>
          runCrmSync({ client: inbox([message("m1"), message("m2")]) }),
        );
        const company = (await person("m1@example.org")).company_id;
        const first = await newDeal("First", company);
        // m1 is on the first deal by the user's choice; m2 and its people are
        // on no deal.
        await pool.query(
          "UPDATE crm_conversations SET deal_id=$2,deal_link_source='user' WHERE user_id=$1 AND external_id='m1'",
          [A, first],
        );
        await pool.query(
          "UPDATE crm_conversations SET deal_id=NULL,deal_link_source=NULL WHERE user_id=$1 AND external_id='m2'",
          [A],
        );
        await pool.query("DELETE FROM crm_deal_people WHERE user_id=$1", [A]);
        await newDeal("Second", company);
        expect(await conversation("m1")).toEqual({
          deal_id: first,
          deal_link_source: "user",
        });
        // Second has nobody on it, so it takes no earlier email (D39): m2 is
        // left for its next email to settle, and nothing asks "Which deal is
        // this about?" of an old thread.
        expect(await conversation("m2")).toEqual({
          deal_id: null,
          deal_link_source: null,
        });
        expect(
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM crm_review_items WHERE kind='deal_choice'",
            )
          ).rows[0].n,
        ).toBe(0);
      });
    });
    describe("adding an email to the pipeline", () => {
      // m1 <m1@example.org> wrote Arturo on Oct 1; thread "m1" holds just that.
      const read = (messages: SourceMessage[] = [message("m1")]) => ({
        thread: vi.fn(async () => messages),
      });
      const m1 = { email: "m1@example.org", name: "m1" };
      const request = (body: Record<string, unknown> = {}) => ({
        action_key: crypto.randomUUID(),
        thread_id: "m1",
        people: [m1],
        company: { name: "Example Org" },
        deal: { name: "Example Org" },
        ...body,
      });
      const save = (
        body: Record<string, unknown> = {},
        deps: Parameters<typeof addEmailToPipeline>[1] = read(),
      ) =>
        asA(() =>
          addEmailToPipeline(request(body), deps),
        ) as Promise<EmailPipelineResult>;
      const count = async (table: string) =>
        (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]
          .n as number;
      const conversation = async (thread: string) =>
        (
          await pool.query(
            "SELECT * FROM crm_conversations WHERE user_id=$1 AND external_id=$2",
            [A, thread],
          )
        ).rows[0];
      const company = async (name: string) =>
        (
          await pool.query(
            "SELECT * FROM crm_companies WHERE user_id=$1 AND name=$2",
            [A, name],
          )
        ).rows[0];
      /** The sync reads thread m1 again, now that m1 has written twice. */
      const syncAgain = async () => {
        const lease = (await asA(claimSyncLease))!;
        await asA(() =>
          ingestGmailThread(
            lease.owner,
            null,
            [
              message("m1"),
              {
                ...message("m1-again", "m1"),
                sentAt: "2026-10-02T14:00:00.000Z",
                headers: message("m1").headers,
              },
            ],
            ["arturo@goamaru.com"],
          ),
        );
        await asA(() => releaseSyncLease(lease.owner));
      };
      /** A deal straight into the table, last changed `changed`. */
      const dealAt = async (
        name: string,
        companyId: string,
        stage: string,
        changed: string,
        pricing = "fixed",
      ) =>
        (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_deals(user_id,name,company_id,stage,pricing,updated_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
            [A, name, companyId, stage, pricing, changed],
          )
        ).rows[0].id;

      it("adds a new sender with a typed company: person, company with the domain, deal in the first stage, email attached", async () => {
        const gmail = read();
        const result = await save({}, gmail);
        expect(gmail.thread).toHaveBeenCalledWith(
          "m1",
          expect.any(AbortSignal),
        );
        expect(result).toEqual({
          deal_id: expect.any(String),
          created_deal: true,
          attached: true,
          next_sync: false,
          earlier: 0,
          skipped: [],
          // The deal it went on, which takes the company's next email on
          // its own; it was on no deal before, and nobody was left out.
          deal: {
            id: result.deal_id,
            name: "Example Org",
            stage: "exploring",
            stage_label: "Exploring",
            company_name: "Example Org",
            collects: true,
          },
          moved_from: null,
          not_kept: null,
          left_out: [],
        });
        const typed = await company("Example Org");
        // No second company named after the domain: the typed one owns it.
        expect(await count("crm_companies")).toBe(1);
        expect(
          (
            await pool.query(
              "SELECT domain,company_id FROM crm_company_domains WHERE user_id=$1",
              [A],
            )
          ).rows,
        ).toEqual([{ domain: "example.org", company_id: typed.id }]);
        const sender = await person("m1@example.org");
        expect(sender).toMatchObject({
          relationship: "prospect",
          hidden: false,
          company_id: typed.id,
        });
        expect((await pool.query("SELECT * FROM crm_deals")).rows).toMatchObject(
          [
            {
              id: result.deal_id,
              name: "Example Org",
              company_id: typed.id,
              stage: "exploring",
              pricing: "fixed",
              value_cents: null,
            },
          ],
        );
        expect(await conversation("m1")).toMatchObject({
          deal_id: result.deal_id,
          deal_link_source: "user",
          is_business: true,
          hidden: false,
          message_count: 1,
        });
        expect(
          (
            await pool.query(
              "SELECT person_id FROM crm_deal_people WHERE deal_id=$1",
              [result.deal_id],
            )
          ).rows,
        ).toEqual([{ person_id: sender.id }]);
      });
      it("attaches a thread the sync already has, even one marked personal", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        await pool.query(
          "UPDATE crm_conversations SET is_business=false,hidden=true,hidden_by_user=true WHERE user_id=$1",
          [A],
        );
        const synced = await person("m1@example.org");
        const result = await save({ company: { id: synced.company_id } });
        expect(await conversation("m1")).toMatchObject({
          deal_id: result.deal_id,
          deal_link_source: "user",
          is_business: true,
          hidden: false,
          hidden_by_user: false,
        });
        expect(await count("crm_companies")).toBe(1);
      });
      it("saves the deal when Gmail can't be read, and the next sync attaches the email", async () => {
        await enabled();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const result = await save(
          {},
          {
            thread: vi.fn(async () => {
              throw new Error("Gmail is down");
            }),
          },
        );
        warn.mockRestore();
        expect(result).toMatchObject({
          created_deal: true,
          attached: false,
          next_sync: true,
          not_kept: null,
        });
        expect(await conversation("m1")).toBeUndefined();
        await asA(() => runCrmSync({ client: source() }));
        expect(await conversation("m1")).toMatchObject({
          deal_id: result.deal_id,
          deal_link_source: "rule",
        });
      });
      it("turns reminders back on for an email closed for good", async () => {
        await enabled();
        const lease = (await asA(claimSyncLease))!;
        const arrives = (messages: SourceMessage[]) =>
          asA(() =>
            ingestGmailThread(lease.owner, null, messages, ["arturo@goamaru.com"]),
          );
        await arrives([message("m1")]);
        const { id } = await conversation("m1");
        await asA(() =>
          followupAction({ kind: "conversation", id, action: "no_action" }),
        );
        await save();
        expect(await conversation("m1")).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });

        // And one that Delete closed: the mail still in Trash can't close it again.
        const later = {
          ...message("m1-later", "m1"),
          sentAt: "2026-10-03T14:00:00.000Z",
          headers: message("m1").headers,
        };
        const deleted = [{ ...message("m1"), labels: ["TRASH"] }, later];
        await asA(() =>
          followupAction({ kind: "conversation", id, action: "done" }),
        );
        await arrives(deleted);
        expect(await conversation("m1")).toMatchObject({ closed_reason: "deleted" });
        await save({}, read(deleted));
        expect(await conversation("m1")).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
        await arrives(deleted);
        expect((await conversation("m1")).closed_at).toBeNull();
        await asA(() => releaseSyncLease(lease.owner));
      });
      it("adds the email to an open deal instead of making another", async () => {
        const first = await save();
        const typed = await company("Example Org");
        const second = await asA(() =>
          addEmailToPipeline(
            request({
              thread_id: "m2",
              people: [{ email: "m2@example.org", name: "m2" }],
              company: { id: typed.id },
              deal: { id: first.deal_id },
            }),
            read([message("m2")]),
          ),
        );
        expect(second).toMatchObject({
          deal_id: first.deal_id,
          created_deal: false,
          attached: true,
        });
        expect(await count("crm_deals")).toBe(1);
        expect(await conversation("m2")).toMatchObject({
          deal_id: first.deal_id,
          deal_link_source: "user",
        });
      });
      it("a retry with the same action_key returns the same deal", async () => {
        const body = request();
        // A double click: both requests arrive before either is saved.
        const [one, two] = await Promise.all([
          asA(() => addEmailToPipeline(body, read())),
          asA(() => addEmailToPipeline(body, read())),
        ]);
        expect(two).toEqual(one);
        expect(await asA(() => addEmailToPipeline(body, read()))).toEqual(one);
        expect(await count("crm_deals")).toBe(1);
        expect(await count("crm_companies")).toBe(1);
      });
      it("refuses a sender Motion is unsure about and saves nothing", async () => {
        // Someone named m1 is already in Motion, with another address.
        await asA(() =>
          resolvePerson({
            name: "m1",
            identities: [email("m1@other.org")],
            source: "manual",
          }),
        );
        const companies = await count("crm_companies");
        await expect(save()).rejects.toMatchObject({
          status: 409,
          message: expect.stringContaining("Needs a look"),
        });
        expect(await count("crm_deals")).toBe(0);
        expect(await count("crm_companies")).toBe(companies);
        expect(await count("crm_conversations")).toBe(0);
        // The question the message points to is there to answer.
        expect(
          (
            await pool.query(
              "SELECT kind,status,payload->>'reason' AS reason FROM crm_review_items",
            )
          ).rows,
        ).toEqual([
          { kind: "identity_match", status: "open", reason: "name_only" },
        ]);
      });
      it("leaves out internal and never-tracked addresses, and says why", async () => {
        await asA(() =>
          setNeverTrack({ kind: "email", value: "blocked@example.org" }),
        );
        const result = await save({
          people: [
            m1,
            { email: "arturo@goamaru.com", name: "Arturo" },
            { email: "blocked@example.org", name: "Blocked" },
          ],
        });
        expect(result.skipped).toEqual([
          "arturo@goamaru.com",
          "blocked@example.org",
        ]);
        expect(result.left_out).toEqual([
          { email: "arturo@goamaru.com", reason: "internal" },
          {
            email: "blocked@example.org",
            reason: "never_track",
            entry: "blocked@example.org",
          },
        ]);
        expect(await person("arturo@goamaru.com")).toBeUndefined();
        expect(await person("blocked@example.org")).toBeUndefined();
        // With nobody left, the error names the address, as typed, and why.
        await expect(
          save({ people: [{ email: "arturo@goamaru.com", name: "Arturo" }] }),
        ).rejects.toMatchObject({
          status: 400,
          message:
            "arturo@goamaru.com is an Amaru address, and Motion keeps Amaru people out of the CRM.",
        });
        await expect(
          save({ people: [{ email: "Blocked@Example.org", name: "Blocked" }] }),
        ).rejects.toMatchObject({
          status: 400,
          message:
            "Motion doesn't track Blocked@Example.org: it's on your Never track list in Settings. Remove it there, then add this email again.",
        });
      });
      it("says who else was left out and why: a never-tracked domain, an Ignore in Needs a look, your own address, one that isn't an address", async () => {
        await asA(() =>
          setNeverTrack({ kind: "domain", value: "blocked.org" }),
        );
        // Sam at one.org is in Motion. Motion asked whether the Sam writing
        // from two.org is the same person, and that was set to Ignore.
        await asA(() =>
          resolvePerson({
            name: "Sam",
            identities: [email("sam@one.org")],
            source: "manual",
          }),
        );
        const asked = await asA(() =>
          resolvePerson({
            name: "Sam",
            identities: [email("sam@two.org")],
            source: "sync",
          }),
        );
        if (asked.status !== "review") throw new Error("question expected");
        await asA(() => resolveReview(asked.reviewId, { action: "dismiss" }));
        await pool.query(
          "UPDATE public.users SET email='arturo@goamaru.com' WHERE id=$1",
          [A],
        );
        try {
          const result = await save({
            people: [
              m1,
              { email: "Pat@Blocked.org", name: "Pat" },
              { email: "sam@two.org", name: "Sam" },
              { email: "arturo@goamaru.com", name: "Arturo" },
              { email: "team@goamaru.com", name: "Team" },
              { email: "not an address", name: "" },
            ],
          });
          expect(result.left_out).toEqual([
            {
              email: "Pat@Blocked.org",
              reason: "never_track",
              entry: "blocked.org",
            },
            { email: "sam@two.org", reason: "dismissed" },
            { email: "arturo@goamaru.com", reason: "yours" },
            { email: "team@goamaru.com", reason: "internal" },
            { email: "not an address", reason: "invalid" },
          ]);
          expect(result.skipped).toEqual(
            result.left_out!.map((left) => left.email),
          );
          await expect(
            save({ people: [{ email: "arturo@goamaru.com", name: "Arturo" }] }),
          ).rejects.toMatchObject({
            status: 400,
            message: "arturo@goamaru.com is your own address.",
          });
        } finally {
          await pool.query("UPDATE public.users SET email=NULL WHERE id=$1", [
            A,
          ]);
        }
        // With nobody else ticked, the error says which entry keeps them out.
        await expect(
          save({ people: [{ email: "pat@blocked.org", name: "Pat" }] }),
        ).rejects.toMatchObject({
          status: 400,
          message:
            "Motion doesn't track pat@blocked.org: blocked.org is on your Never track list in Settings. Remove it there, then add this email again.",
        });
        await expect(
          save({ people: [{ email: "sam@two.org", name: "Sam" }] }),
        ).rejects.toMatchObject({
          status: 400,
          message:
            "Motion asked who sam@two.org is in Today → Needs a look, and that was set to Ignore. Add them with People → Add person, then add this email again.",
        });
        await expect(
          save({ people: [{ email: "not an address", name: "" }] }),
        ).rejects.toMatchObject({
          status: 400,
          message: "not an address isn't an email address Motion can use.",
        });
        // Add person asks about Sam there and then, and the Ignore no longer
        // keeps the email out.
        expect(
          await asA(() =>
            createRecord("people", {
              name: "Sam",
              identities: [email("sam@two.org")],
              same_name: "ask",
            }),
          ),
        ).toMatchObject({ status: "same_name" });
        await asA(() =>
          createRecord("people", {
            name: "Sam",
            identities: [email("sam@two.org")],
            same_name: "new",
          }),
        );
        expect(
          (await save({ people: [{ email: "sam@two.org", name: "Sam" }] }))
            .left_out,
        ).toEqual([]);
      });
      it("names what to undo for someone hidden because another of their addresses is never tracked", async () => {
        // Pat has a work address and one at home; Pat's work domain went on
        // the Never track list, which hid Pat.
        await asA(() =>
          resolvePerson({
            name: "Pat",
            identities: [email("pat@blocked.org"), email("pat@home.net")],
            source: "manual",
          }),
        );
        await asA(() =>
          setNeverTrack({ kind: "domain", value: "blocked.org" }),
        );
        const result = await save({
          people: [m1, { email: "pat@home.net", name: "Pat" }],
        });
        // Not an entry of its own: nothing on the list is this address.
        expect(result.left_out).toEqual([
          { email: "pat@home.net", reason: "never_track" },
        ]);
        // The error names the entry that does it, though it isn't this
        // address's own.
        await expect(
          save({ people: [{ email: "pat@home.net", name: "Pat" }] }),
        ).rejects.toMatchObject({
          status: 400,
          message:
            "Motion doesn't track pat@home.net: blocked.org is on your Never track list in Settings. Remove it there, then add this email again.",
        });
        // Removing the entry there is what brings Pat back.
        await asA(() =>
          setNeverTrack({ kind: "domain", value: "blocked.org", remove: true }),
        );
        expect(
          (
            await save({ people: [{ email: "pat@home.net", name: "Pat" }] })
          ).left_out,
        ).toEqual([]);
      });
      it("names every Never track entry that keeps someone out, so one trip to Settings is enough", async () => {
        // Pat, at work and at home, was marked as spam with the work domain:
        // both addresses and the domain went on the list. Another entry
        // there has nothing to do with Pat.
        await asA(() =>
          resolvePerson({
            name: "Pat",
            identities: [email("pat@blocked.org"), email("pat@home.net")],
            source: "manual",
          }),
        );
        const entries = [
          { kind: "email", value: "pat@home.net" },
          { kind: "domain", value: "blocked.org" },
          { kind: "email", value: "pat@blocked.org" },
          { kind: "domain", value: "elsewhere.org" },
        ];
        for (const entry of entries) await asA(() => setNeverTrack(entry));
        // This address first, then its domain, then the rest.
        await expect(
          save({ people: [{ email: "Pat@Blocked.org", name: "Pat" }] }),
        ).rejects.toMatchObject({
          status: 400,
          message:
            "Motion doesn't track Pat@Blocked.org: pat@blocked.org, blocked.org and pat@home.net are on your Never track list in Settings. Remove them there, then add this email again.",
        });
        for (const entry of entries.slice(0, 3))
          await asA(() => setNeverTrack({ ...entry, remove: true }));
        expect(
          (
            await save({ people: [{ email: "pat@blocked.org", name: "Pat" }] })
          ).left_out,
        ).toEqual([]);
      });
      it("keeps each owner's records apart", async () => {
        const mine = await save();
        const typed = await company("Example Org");
        await expect(
          asB(() =>
            addEmailToPipeline(request({ company: { id: typed.id } }), read()),
          ),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
          asB(() =>
            addEmailToPipeline(
              request({ company: { name: "B Co" }, deal: { id: mine.deal_id } }),
              read(),
            ),
          ),
        ).rejects.toMatchObject({ status: 404 });
        expect(
          await asB(() =>
            emailPipelinePreview({ thread: "m1", emails: ["m1@example.org"] }),
          ),
        ).toMatchObject({
          deal: null,
          company: null,
          open_deals: [],
          people: [{ email: "m1@example.org", person_id: null, name: null }],
        });
        expect((await pool.query("SELECT user_id FROM crm_deals")).rows).toEqual(
          [{ user_id: A }],
        );
      });
      it("preview: the deal an email is on, the company guess and its open deals", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        const synced = await person("m1@example.org");
        const before = await asA(() =>
          emailPipelinePreview({
            thread: "m1",
            emails: ["m1@example.org", "nobody@else.org"],
          }),
        );
        expect(before).toEqual({
          deal: null,
          people: [
            { email: "m1@example.org", person_id: synced.id, name: "m1" },
            { email: "nobody@else.org", person_id: null, name: null },
          ],
          company: { id: synced.company_id, name: "example.org" },
          domain: "example.org",
          // Motion keeps one person for the thread: m1 (D39's group count).
          people_count: 1,
          open_deals: [],
          person_deals: [],
          stages: [
            { key: "exploring", label: "Exploring", kind: "open" },
            { key: "meeting", label: "Meeting", kind: "open" },
            { key: "proposal", label: "Proposal", kind: "open" },
            { key: "trial", label: "Trial", kind: "open" },
            { key: "customer", label: "Customer", kind: "won" },
            { key: "parked", label: "Parked", kind: "parked" },
            { key: "not_a_fit", label: "Not a fit", kind: "lost" },
          ],
        });
        // Someone new from a known domain gets the domain's company.
        expect(
          (
            await asA(() =>
              emailPipelinePreview({ thread: "t2", emails: ["new@example.org"] }),
            )
          ).company,
        ).toEqual({ id: synced.company_id, name: "example.org" });
        const saved = await save({
          company: { id: synced.company_id },
          deal: { name: "Pilot" },
        });
        const after = await asA(() =>
          emailPipelinePreview({ thread: "m1", emails: ["m1@example.org"] }),
        );
        const pilot = {
          id: saved.deal_id,
          name: "Pilot",
          stage: "exploring",
          stage_label: "Exploring",
          company_name: "example.org",
          collects: true,
        };
        expect(after.deal).toEqual(pilot);
        expect(after.open_deals).toEqual([pilot]);
        // A company picked in the form: its own deals.
        const other = await asA(() =>
          createRecord("companies", { name: "Other Co" }),
        );
        if (!("id" in other)) throw new Error("company expected");
        expect(
          await asA(() =>
            emailPipelinePreview({
              thread: "m1",
              emails: ["m1@example.org"],
              company: other.id,
            }),
          ),
        ).toMatchObject({
          company: { id: other.id, name: "Other Co" },
          open_deals: [],
        });
      });
      it("starts an ongoing engagement at Customer, and offers it for the company's next email", async () => {
        const result = await save({
          company: { name: "Crestmoor Medical School" },
          deal: { name: "Career Coaching", stage: "customer", pricing: "ongoing" },
        });
        expect(
          (await pool.query("SELECT stage,pricing,value_cents FROM crm_deals"))
            .rows,
        ).toEqual([{ stage: "customer", pricing: "ongoing", value_cents: null }]);
        expect((await person("m1@example.org")).relationship).toBe("customer");
        const next = await asA(() =>
          emailPipelinePreview({ thread: "m2", emails: ["m2@example.org"] }),
        );
        expect(next.company?.name).toBe("Crestmoor Medical School");
        expect(next.open_deals).toEqual([
          {
            id: result.deal_id,
            name: "Career Coaching",
            stage: "customer",
            stage_label: "Customer",
            company_name: "Crestmoor Medical School",
            collects: true,
          },
        ]);
        // A stage Settings hasn't is refused, and nothing is saved.
        await expect(
          save({ deal: { name: "Workshop", stage: "retired" } }),
        ).rejects.toMatchObject({
          status: 400,
          message: "Choose one of your configured stages.",
        });
        expect(await count("crm_deals")).toBe(1);
        // A deal with one amount can start at Customer too (D34): the email
        // moves to it, and later email doesn't join it on its own.
        const workshop = await save({
          deal: { name: "Workshop", stage: "customer" },
        });
        expect(workshop).toMatchObject({
          created_deal: true,
          attached: true,
          deal: { name: "Workshop", stage: "customer", collects: false },
          moved_from: { id: result.deal_id, name: "Career Coaching" },
        });
      });
      it("names a sender with no display name after the address, until an email gives the real name", async () => {
        await save({ people: [{ email: "lee@example.org", name: "" }] });
        expect((await person("lee@example.org")).name).toBe("lee");
        expect(
          await asA(() =>
            adoptEmailName({ email: "lee@example.org", name: "Lee Park" }),
          ),
        ).toEqual({ renamed: true });
        expect((await person("lee@example.org")).name).toBe("Lee Park");
      });
      it("ticking someone taken off the deal puts them back on it for good", async () => {
        const deal = (await save()).deal_id;
        const sender = await person("m1@example.org");
        const removed = () => count("crm_deal_removed_people");
        await asA(() =>
          removeDealPerson(deal, sender.id, { keepEmails: false }),
        );
        expect(await removed()).toBe(1);

        await save({
          company: { id: (await company("Example Org")).id },
          deal: { id: deal },
        });
        expect(await removed()).toBe(0);
        // So does Link person.
        await asA(() =>
          removeDealPerson(deal, sender.id, { keepEmails: false }),
        );
        await asA(() => linkDealPerson(deal, sender.id));
        expect(await removed()).toBe(0);
      });
      it("answers an open “Which deal is this about?” for the email", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        const synced = await person("m1@example.org");
        const one = await newDeal("One", synced.company_id);
        const two = await newDeal("Two", synced.company_id);
        await asA(() => linkDealPerson(one, synced.id));
        await asA(() => linkDealPerson(two, synced.id));
        // On both deals, the next email on the thread asks which it's about.
        const thread = (
          await pool.query(
            "SELECT id FROM crm_conversations WHERE external_id='m1'",
          )
        ).rows[0].id;
        await asA(() =>
          withCrmTransaction((c, u) => linkConversationDeal(c, u, thread)),
        );
        const question = "SELECT status FROM crm_review_items WHERE kind='deal_choice'";
        expect((await pool.query(question)).rows).toEqual([{ status: "open" }]);
        await save({ company: { id: synced.company_id }, deal: { id: two } });
        expect(await conversation("m1")).toMatchObject({
          deal_id: two,
          deal_link_source: "user",
        });
        expect((await pool.query(question)).rows).toEqual([
          { status: "resolved" },
        ]);
      });
      it("says so when Motion doesn't keep the email, rather than promising the next sync", async () => {
        // Bulk mail: the sync leaves it out until Arturo has written in it.
        const bulk: SourceMessage = {
          ...message("m1"),
          headers: {
            ...message("m1").headers,
            listUnsubscribe: "<mailto:leave@example.org>",
          },
        };
        const result = await save({}, read([bulk]));
        expect(result).toMatchObject({
          created_deal: true,
          attached: false,
          next_sync: false,
          // The sync's own reason, for the notice to say.
          not_kept: "bulk",
        });
        expect(await conversation("m1")).toBeUndefined();
      });
      it("says a Career Toolkit thread is why Motion doesn't keep the email", async () => {
        const result = await save(
          {
            thread_id: "t1",
            people: [{ email: "sam@example.org", name: "Sam" }],
          },
          read([toolkitDrip(), toolkitReply]),
        );
        expect(result).toMatchObject({
          created_deal: true,
          attached: false,
          next_sync: false,
          not_kept: "amaru_toolkit",
        });
        expect(await conversation("t1")).toBeUndefined();
      });
      it("files a new person under the company picked, even where another company has their domain", async () => {
        await enabled();
        // The sync filed m1 under a company named after example.org.
        await asA(() => runCrmSync({ client: source() }));
        const domainCompany = (await person("m1@example.org")).company_id;
        await save(
          {
            thread_id: "m2",
            people: [{ email: "m2@example.org", name: "m2" }, m1],
            company: { name: "Crestmoor MEDstudy" },
            deal: { name: "Coaching" },
          },
          read([message("m2")]),
        );
        const picked = await company("Crestmoor MEDstudy");
        expect((await person("m2@example.org")).company_id).toBe(picked.id);
        // Someone Motion had already keeps the company they're in.
        expect((await person("m1@example.org")).company_id).toBe(domainCompany);
      });
      it("an email you attached stays business when the AI calls it personal", async () => {
        await enabled();
        const result = await save();
        const conv = await conversation("m1");
        const lease = (await asA(claimSyncLease))!;
        const personal: Classification = {
          is_business: false,
          latest_message_kind: "human",
          relationship: "personal",
          summary: "A note between friends.",
          label: "Personal",
          needs_reply: false,
          followup_needed: false,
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
        expect(
          await asA(() =>
            applyClassification(
              lease.owner,
              conv.id,
              conv.revision,
              personal,
              "input",
              1,
            ),
          ),
        ).toBe(true);
        expect(await conversation("m1")).toMatchObject({
          is_business: true,
          hidden: false,
          deal_id: result.deal_id,
        });
        expect(
          (
            await asA(() => timeline({ kind: "deals", id: result.deal_id }))
          ).items.some((item) => item.kind === "email"),
        ).toBe(true);
        // Nor does its "personal" make the deal's people personal.
        expect((await person("m1@example.org")).relationship).toBe("prospect");
      });
      it("brings the sender's earlier emails along", async () => {
        await enabled();
        // m1 wrote twice: an older thread, then this one.
        const older: SourceMessage = {
          ...message("m0", "t0"),
          sentAt: "2026-09-20T14:00:00.000Z",
          headers: { ...message("m1").headers },
        };
        await asA(() => runCrmSync({ client: inbox([older, message("m1")]) }));
        const synced = await person("m1@example.org");
        const result = await save({ company: { id: synced.company_id } });
        expect(result.earlier).toBe(1);
        expect(await conversation("t0")).toMatchObject({
          deal_id: result.deal_id,
          deal_link_source: "rule",
        });
      });
      it("preview: offers a deal the sender is on under another company, as when the sync filed them under their domain", async () => {
        await enabled();
        // The sync filed m1 under a company named after example.org. The
        // engagement was made by hand, under the company's real name, with
        // m1 on it.
        await asA(() => runCrmSync({ client: source() }));
        const synced = await person("m1@example.org");
        const typed = await asA(() =>
          createRecord("companies", { name: "Stonefield Partners" }),
        );
        if (!("id" in typed)) throw new Error("company expected");
        const engagement = await asA(() =>
          createRecord("deals", {
            name: "Coaching engagement",
            company_id: typed.id,
            person_ids: [synced.id],
          }),
        );
        if (!("id" in engagement)) throw new Error("deal expected");
        const preview = await asA(() =>
          emailPipelinePreview({
            thread: "m1-next",
            emails: ["m1@example.org"],
          }),
        );
        expect(preview).toMatchObject({
          deal: null,
          company: { id: synced.company_id, name: "example.org" },
          open_deals: [],
        });
        expect(preview.person_deals).toEqual([
          {
            id: engagement.id,
            name: "Coaching engagement",
            stage: "exploring",
            stage_label: "Exploring",
            company_name: "Stonefield Partners",
            collects: true,
            sender_on: true,
          },
        ]);
      });
      it("preview: says which of those deals the sender is on, and which only someone else on the email is", async () => {
        // m1 wrote with m2 copied in. m1 is on Example Org's pilot; m2 is on
        // Beacon Labs' pilot, which m1 has nothing to do with.
        const add = async (name: string, address: string) => {
          const result = await asA(() =>
            resolvePerson({ name, identities: [email(address)], source: "manual" }),
          );
          if (result.status !== "created") throw new Error("person expected");
          return result.person.id;
        };
        const sender = await add("m1", "m1@example.org");
        const copied = await add("m2", "m2@beacon.org");
        const deal = async (name: string, companyName: string, who: string) => {
          const company = await asA(() =>
            createRecord("companies", { name: companyName }),
          );
          if (!("id" in company)) throw new Error("company expected");
          const id = await newDeal(name, company.id);
          await asA(() => linkDealPerson(id, who));
          return id;
        };
        await deal("Pilot", "Example Org", sender);
        await deal("Beacon pilot", "Beacon Labs", copied);
        const theirs = async (emails: string[]) =>
          (
            await asA(() => emailPipelinePreview({ thread: "m1", emails }))
          ).person_deals.map((d) => [d.name, d.sender_on]);
        // Most recently changed first, as before.
        expect(await theirs(["m1@example.org", "m2@beacon.org"])).toEqual([
          ["Beacon pilot", false],
          ["Pilot", true],
        ]);
        // A sender Motion doesn't have yet is on none of them.
        expect(await theirs(["new@example.org", "m2@beacon.org"])).toEqual([
          ["Beacon pilot", false],
        ]);
      });
      it("preview: offers every deal that isn't lost, those that take new email on their own first", async () => {
        // Example Org's Pilot has been open since September.
        const pilot = (await save({ deal: { name: "Pilot" } })).deal_id;
        await pool.query(
          "UPDATE crm_deals SET updated_at='2026-09-01' WHERE id=$1",
          [pilot],
        );
        const exampleOrg = (await company("Example Org")).id;
        // Changed since, but no new email joins them on its own: a workshop
        // with one amount that it bought, a deal parked, and one at a stage
        // since taken out of Settings. One that wasn't a fit isn't offered.
        const at = (name: string, stage: string, changed: string) =>
          dealAt(name, exampleOrg, stage, changed);
        const workshop = await at("Workshop", "customer", "2026-10-03");
        const later = await at("Later", "parked", "2026-10-02");
        const retired = await at("Old program", "retired", "2026-10-01");
        await at("Not now", "not_a_fit", "2026-10-04");
        // m1 is also on Other Co's ongoing engagement at Customer, a project
        // with one amount it finished, and one that wasn't a fit.
        const otherCo = await asA(() =>
          createRecord("companies", { name: "Other Co" }),
        );
        if (!("id" in otherCo)) throw new Error("company expected");
        const others = (name: string, stage: string, changed: string) =>
          dealAt(name, otherCo.id, stage, changed);
        const retainer = await dealAt(
          "Retainer",
          otherCo.id,
          "customer",
          "2026-09-15",
          "ongoing",
        );
        const wrapped = await others("Wrapped", "customer", "2026-10-05");
        const dropped = await others("Dropped", "not_a_fit", "2026-10-06");
        const sender = await person("m1@example.org");
        for (const deal of [retainer, wrapped, dropped])
          await pool.query(
            "INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) VALUES($1,$2,$3,'involved')",
            [A, deal, sender.id],
          );
        // Each deal as the form names it. A stage taken out of Settings goes
        // by its key.
        const labels: Record<string, string> = {
          exploring: "Exploring",
          customer: "Customer",
          parked: "Parked",
        };
        const offer = (
          id: string,
          name: string,
          stage: string,
          company_name: string,
          collects: boolean,
        ) => ({
          id,
          name,
          stage,
          stage_label: labels[stage] ?? stage,
          company_name,
          collects,
        });
        const preview = await asA(() =>
          emailPipelinePreview({ thread: "m2", emails: ["m1@example.org"] }),
        );
        expect(preview.company?.name).toBe("Example Org");
        expect(preview.open_deals).toEqual([
          offer(pilot, "Pilot", "exploring", "Example Org", true),
          offer(workshop, "Workshop", "customer", "Example Org", false),
          offer(later, "Later", "parked", "Example Org", false),
          offer(retired, "Old program", "retired", "Example Org", false),
        ]);
        // All three are deals the sender is on.
        const hers = (...deal: Parameters<typeof offer>) => ({
          ...offer(...deal),
          sender_on: true,
        });
        expect(preview.person_deals).toEqual([
          hers(retainer, "Retainer", "customer", "Other Co", true),
          hers(pilot, "Pilot", "exploring", "Example Org", true),
          hers(wrapped, "Wrapped", "customer", "Other Co", false),
        ]);
      });
      it("adds an email to a deal with one amount at Customer by hand, and later email on the thread keeps it there", async () => {
        await enabled();
        // m1 wrote twice: an older thread, then this one.
        const older: SourceMessage = {
          ...message("m0", "t0"),
          sentAt: "2026-09-20T14:00:00.000Z",
          headers: { ...message("m1").headers },
        };
        await asA(() => runCrmSync({ client: inbox([older, message("m1")]) }));
        const synced = await person("m1@example.org");
        // A workshop m1's company bought: one amount, and won, so no email
        // joins it on its own.
        const workshop = await dealAt(
          "Workshop",
          synced.company_id,
          "customer",
          "2026-10-01",
        );
        const result = await save({
          company: { id: synced.company_id },
          deal: { id: workshop },
        });
        expect(result).toMatchObject({
          deal_id: workshop,
          created_deal: false,
          attached: true,
          earlier: 0,
          moved_from: null,
          deal: {
            id: workshop,
            name: "Workshop",
            stage: "customer",
            stage_label: "Customer",
            company_name: "example.org",
            collects: false,
          },
        });
        expect(await conversation("m1")).toMatchObject({
          deal_id: workshop,
          deal_link_source: "user",
        });
        // Earlier email comes only by the automatic rule, and a won deal
        // with one amount takes none.
        expect(await conversation("t0")).toMatchObject({ deal_id: null });
        await syncAgain();
        expect(await conversation("m1")).toMatchObject({
          deal_id: workshop,
          deal_link_source: "user",
          message_count: 2,
        });
      });
      it("moves an email to another deal by hand: it stays there, and its people stay on the first", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        const synced = await person("m1@example.org");
        // Made with m1's sender, Pilot takes m1's email: through its people,
        // not its company (D39).
        const pilot = await newDeal("Pilot", synced.company_id, [synced.id]);
        expect(await conversation("m1")).toMatchObject({
          deal_id: pilot,
          deal_link_source: "rule",
        });
        const renewal = await newDeal("Renewal", synced.company_id);
        const result = await save({
          company: { id: synced.company_id },
          deal: { id: renewal },
        });
        expect(result).toMatchObject({
          deal_id: renewal,
          attached: true,
          moved_from: { id: pilot, name: "Pilot" },
        });
        expect(await conversation("m1")).toMatchObject({
          deal_id: renewal,
          deal_link_source: "user",
        });
        // m1 is still on Pilot, and nothing asks which deal it's about.
        expect(
          (
            await pool.query(
              "SELECT person_id FROM crm_deal_people WHERE deal_id=$1",
              [pilot],
            )
          ).rows,
        ).toEqual([{ person_id: synced.id }]);
        expect(
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM crm_review_items WHERE kind='deal_choice' AND status='open'",
            )
          ).rows[0].n,
        ).toBe(0);
        await syncAgain();
        expect(await conversation("m1")).toMatchObject({
          deal_id: renewal,
          deal_link_source: "user",
        });
        // Added again to the deal it's on: nothing moved.
        expect(
          (
            await save({
              company: { id: synced.company_id },
              deal: { id: renewal },
            })
          ).moved_from,
        ).toBeNull();
      });
      it("a hidden email on a deal reads as on no deal, and adding it puts it on the deal's page", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        const synced = await person("m1@example.org");
        // On Pilot by the rule, made with m1's sender (D39), then hidden, so
        // Pilot's page doesn't list it.
        const pilot = await newDeal("Pilot", synced.company_id, [synced.id]);
        expect(await conversation("m1")).toMatchObject({
          deal_id: pilot,
          deal_link_source: "rule",
        });
        await pool.query(
          "UPDATE crm_conversations SET hidden=true,hidden_by_user=true WHERE user_id=$1 AND external_id='m1'",
          [A],
        );
        const preview = () =>
          asA(() =>
            emailPipelinePreview({ thread: "m1", emails: ["m1@example.org"] }),
          );
        const onPage = async () =>
          (await asA(() => timeline({ kind: "deals", id: pilot }))).items.some(
            (item) => item.kind === "email",
          );
        expect((await preview()).deal).toBeNull();
        expect(await onPage()).toBe(false);
        const result = await save({
          company: { id: synced.company_id },
          deal: { id: pilot },
        });
        expect(result).toMatchObject({ attached: true, moved_from: null });
        expect(await conversation("m1")).toMatchObject({
          deal_id: pilot,
          deal_link_source: "user",
          hidden: false,
          hidden_by_user: false,
        });
        expect((await preview()).deal).toMatchObject({ id: pilot });
        expect(await onPage()).toBe(true);
      });
    });
    describe("deals with a person, not a company", () => {
      // Talia Clark writes from Gmail about coaching for herself.
      const fromAnja = (id: string): SourceMessage => ({
        ...message(id),
        headers: {
          ...message(id).headers,
          from: "Talia Clark <taliaclark@gmail.com>",
        },
      });
      const talia = { email: "taliaclark@gmail.com", name: "Talia Clark" };
      const addAnja = (body: Record<string, unknown> = {}) => {
        const thread = (body.thread_id as string | undefined) ?? "a1";
        return asA(() =>
          addEmailToPipeline(
            {
              action_key: crypto.randomUUID(),
              thread_id: thread,
              people: [talia],
              company: null,
              deal: { name: "Talia Clark" },
              ...body,
            },
            { thread: vi.fn(async () => [fromAnja(thread)]) },
          ),
        ) as Promise<EmailPipelineResult>;
      };
      const conversations = async (thread: string) =>
        (
          await pool.query(
            "SELECT deal_id FROM crm_conversations WHERE user_id=$1 AND external_id=$2",
            [A, thread],
          )
        ).rows;
      const deals = async () =>
        (await pool.query("SELECT id,name,company_id FROM crm_deals ORDER BY name"))
          .rows;
      const dealPeople = async (deal: string) =>
        (
          await pool.query(
            "SELECT person_id FROM crm_deal_people WHERE deal_id=$1",
            [deal],
          )
        ).rows;

      it("Add to pipeline with no company saves a deal with the person", async () => {
        const result = await addAnja();
        const saved = await person("taliaclark@gmail.com");
        expect(await deals()).toEqual([
          { id: result.deal_id, name: "Talia Clark", company_id: null },
        ]);
        expect(await dealPeople(result.deal_id)).toEqual([
          { person_id: saved.id },
        ]);
        expect(await conversations("a1")).toEqual([{ deal_id: result.deal_id }]);
        // No company is made up for her, and none is locked in: a later
        // signature can still say where she works.
        expect(saved).toMatchObject({
          company_id: null,
          relationship: "prospect",
          hidden: false,
        });
        expect(saved.locked_fields).not.toContain("company_id");
        expect(
          (await pool.query("SELECT count(*)::int AS n FROM crm_companies"))
            .rows[0].n,
        ).toBe(0);
      });
      it("her next email joins the deal on its own", async () => {
        await enabled();
        const result = await addAnja();
        await asA(() => runCrmSync({ client: inbox([fromAnja("a2")]) }));
        expect(await conversations("a2")).toEqual([{ deal_id: result.deal_id }]);
      });
      it("someone else with no company never lands on her deal", async () => {
        await enabled();
        await addAnja();
        // Sam writes from Gmail too and, like Talia, has no company.
        const fromSam: SourceMessage = {
          ...message("s1"),
          headers: {
            ...message("s1").headers,
            from: "Sam Example <samexample@gmail.com>",
          },
        };
        await asA(() => runCrmSync({ client: inbox([fromSam]) }));
        expect(await conversations("s1")).toEqual([{ deal_id: null }]);
      });
      it("preview: with no company, every deal her people are on, with a company or without one", async () => {
        const result = await addAnja();
        // A company deal she is on is offered too, with its company's name.
        const acme = await asA(() => createRecord("companies", { name: "Acme" }));
        if (!("id" in acme)) throw new Error("company expected");
        const pilot = await newDeal("Acme pilot", acme.id);
        const saved = await person("taliaclark@gmail.com");
        await asA(() => linkDealPerson(pilot, saved.id));
        const preview = await asA(() =>
          emailPipelinePreview({ thread: "a2", emails: [talia.email] }),
        );
        expect(preview).toMatchObject({
          deal: null,
          company: null,
          open_deals: [],
        });
        // Most recently changed first: Link person just changed Acme pilot.
        expect(preview.person_deals).toEqual([
          {
            id: pilot,
            name: "Acme pilot",
            stage: "exploring",
            stage_label: "Exploring",
            company_name: "Acme",
            collects: true,
            sender_on: true,
          },
          {
            id: result.deal_id,
            name: "Talia Clark",
            stage: "exploring",
            stage_label: "Exploring",
            company_name: null,
            collects: true,
            sender_on: true,
          },
        ]);
      });
      it("adds her next email to the deal she has instead of making another", async () => {
        const first = await addAnja();
        const second = await addAnja({
          thread_id: "a2",
          deal: { id: first.deal_id },
        });
        expect(second).toMatchObject({
          deal_id: first.deal_id,
          created_deal: false,
          attached: true,
        });
        expect(await deals()).toHaveLength(1);
        expect(await conversations("a2")).toEqual([{ deal_id: first.deal_id }]);
      });
      it("the board says who each deal is for: its company, or the people on one with none", async () => {
        const anjaDeal = await addAnja();
        const acme = await asA(() => createRecord("companies", { name: "Acme" }));
        if (!("id" in acme)) throw new Error("company expected");
        const pilot = await newDeal("Acme pilot", acme.id);
        const shown = (await asA(() => board())).deals;
        expect(shown.find((d) => d.id === pilot)).toMatchObject({
          company_name: "Acme",
          people: null,
        });
        expect(shown.find((d) => d.id === anjaDeal.deal_id)).toMatchObject({
          company_name: null,
          people: [
            { id: (await person("taliaclark@gmail.com")).id, name: "Talia Clark" },
          ],
        });
      });
      it("Add deal with just a person: no company, the person on it, and their earlier email joins", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: inbox([fromAnja("a1")]) }));
        const saved = await person("taliaclark@gmail.com");
        const deal = await asA(() =>
          createRecord("deals", { name: "Coaching", person_ids: [saved.id] }),
        );
        if (!("id" in deal)) throw new Error("deal expected");
        expect(deal).toMatchObject({ name: "Coaching", company_id: null });
        expect(await dealPeople(deal.id)).toEqual([{ person_id: saved.id }]);
        expect(await conversations("a1")).toEqual([{ deal_id: deal.id }]);
      });
      it("a deal needs a company or a person", async () => {
        await expect(
          asA(() => createRecord("deals", { name: "Nobody's" })),
        ).rejects.toMatchObject({
          status: 400,
          message: "A deal needs a company or a person.",
        });
        // Another owner's person doesn't count.
        const theirs = await asB(() =>
          createRecord("people", {
            name: "Talia Clark",
            identities: [email("taliaclark@gmail.com")],
          }),
        );
        if (!("id" in theirs)) throw new Error("person expected");
        await expect(
          asA(() =>
            createRecord("deals", { name: "Coaching", person_ids: [theirs.id] }),
          ),
        ).rejects.toMatchObject({ status: 400 });
        expect(await deals()).toEqual([]);
      });
      it("Edit deal drops the company only once someone is on the deal", async () => {
        const acme = await asA(() => createRecord("companies", { name: "Acme" }));
        if (!("id" in acme)) throw new Error("company expected");
        const deal = await newDeal("Acme pilot", acme.id);
        await expect(
          asA(() => editRecord("deals", deal, { company_id: null })),
        ).rejects.toMatchObject({
          status: 400,
          message: "Add someone to this deal before removing its company.",
        });
        const saved = await asA(() =>
          createRecord("people", {
            name: "Talia Clark",
            identities: [email("taliaclark@gmail.com")],
          }),
        );
        if (!("id" in saved)) throw new Error("person expected");
        await asA(() => linkDealPerson(deal, saved.id));
        expect(
          await asA(() => editRecord("deals", deal, { company_id: null })),
        ).toMatchObject({ company_id: null });
      });
      it("the deal page and the deal list say who it's with", async () => {
        const result = await addAnja();
        const saved = await person("taliaclark@gmail.com");
        expect(await asA(() => getRecord("deals", result.deal_id))).toMatchObject(
          {
            company_id: null,
            company_name: null,
            people: [{ id: saved.id, name: "Talia Clark" }],
          },
        );
        expect((await asA(() => listRecords("deals", {}))).items).toMatchObject([
          {
            id: result.deal_id,
            company_name: null,
            people: [{ id: saved.id, name: "Talia Clark" }],
          },
        ]);
      });
      it("a template fills in the deal for someone on it", async () => {
        const result = await addAnja();
        const saved = await person("taliaclark@gmail.com");
        const template = await asA(() =>
          saveTemplate({
            name: "Check-in",
            subject: "{{deal}}",
            body: "Hi {{first_name}}",
          }),
        );
        expect(
          await asA(() => renderTemplate(template.id, saved.id, result.deal_id)),
        ).toMatchObject({ subject: "Talia Clark", body: "Hi Talia" });
      });
      it("lets a database from before these deals keep one without a company, on the next cold start", async () => {
        // Production today: every deal must have a company.
        await pool.query(
          "ALTER TABLE crm_deals ALTER COLUMN company_id SET NOT NULL",
        );
        vi.resetModules();
        const instance = await import("@/lib/db");
        try {
          await (await import("../schema")).ensureCrmTables();
        } finally {
          await instance.pool.end();
        }
        expect(
          (
            await pool.query(
              "SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='crm_deals' AND column_name='company_id'",
            )
          ).rows,
        ).toEqual([{ is_nullable: "YES" }]);
        await addAnja();
        expect((await deals())[0]).toMatchObject({ company_id: null });
      });
    });
    describe("replies sent from Motion", () => {
      // Arturo answers m1's message (Oct 1, 14:00) on Friday, Oct 2 at 14:00.
      const reply = (version = "v1"): SourceMessage => ({
        ...message("reply1", "m1", true),
        version,
        sentAt: "2026-10-02T14:00:00.000Z",
        headers: {
          ...message("reply1", "m1", true).headers,
          to: "m1@example.org",
          subject: "Re: Outreach",
        },
      });
      const sent = {
        threadId: "m1",
        messageId: "reply1",
        mode: "reply" as const,
      };
      const thread = (messages: SourceMessage[]) =>
        vi.fn(async () => messages);
      const conversation = async () =>
        (
          await pool.query("SELECT * FROM crm_conversations WHERE user_id=$1", [
            A,
          ])
        ).rows[0];
      const todayRow = async (now?: Date) =>
        (await asA(() => todayRows(now))).find(
          (row) => row.kind === "conversation",
        );
      const afterReply = new Date("2026-10-02T16:00:00Z");

      it("records the reply at once, without the sync lease, and waits on them", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        // A sync run holds the lease; a send must not wait five minutes for it.
        expect(await asA(claimSyncLease)).not.toBeNull();
        const read = thread([message("m1"), reply()]);
        expect(await asA(() => recordSentEmail(sent, { thread: read }))).toMatchObject({
          status: "saved",
          confirmed: true,
        });
        expect(read).toHaveBeenCalledWith("m1", expect.any(AbortSignal));
        const stored = await conversation();
        expect(stored).toMatchObject({ message_count: 2, last_direction: "out" });
        expect(stored.reply_confirmed_at.toISOString()).toBe(
          "2026-10-02T14:00:00.000Z",
        );
        expect(await todayRow(afterReply)).toMatchObject({
          state: "waiting",
          bucket: "coming_up",
          due_on: "2026-10-08",
          not_sorted: false,
          replied_at: "2026-10-02T14:00:00.000Z",
          replied_another_way: false,
          reply_saved: true,
        });
        expect(await asB(() => todayRows(afterReply))).toEqual([]);
      });
      it("keeps waiting when the sync replays the thread with new Gmail versions", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        await asA(() =>
          recordSentEmail(sent, { thread: thread([message("m1"), reply()]) }),
        );
        const lease = (await asA(claimSyncLease))!;
        await asA(() =>
          ingestGmailThread(
            lease.owner,
            null,
            [{ ...message("m1"), version: "v2" }, reply("v2")],
            ["arturo@goamaru.com"],
          ),
        );
        expect((await conversation()).ai_status).toBe("pending");
        expect(await todayRow(afterReply)).toMatchObject({
          bucket: "coming_up",
          not_sorted: false,
        });
      });
      it("keeps waiting on them after the reminder changes, while the sorter is behind", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        await asA(() =>
          recordSentEmail(sent, { thread: thread([message("m1"), reply()]) }),
        );
        const id = (await conversation()).id;
        expect((await conversation()).ai_status).toBe("pending");
        await asA(() =>
          followupAction({
            kind: "conversation",
            id,
            action: "snooze",
            until: businessDays(dayInNewYork(), 2),
          }),
        );
        expect(await todayRow()).toMatchObject({
          bucket: "coming_up",
          due_on: businessDays(dayInNewYork(), 2),
          not_sorted: false,
          replied_another_way: false,
        });
      });
      it("does nothing while CRM sync is off", async () => {
        await asA(() => settings());
        const read = thread([message("m1"), reply()]);
        expect(await asA(() => recordSentEmail(sent, { thread: read }))).toEqual({
          status: "off",
        });
        expect(read).not.toHaveBeenCalled();
        expect(
          (await pool.query("SELECT count(*)::int AS n FROM crm_messages")).rows[0]
            .n,
        ).toBe(0);
      });
      it("waits on them without reading Gmail while Gmail asks Motion to wait", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        await asA(() => recordGmailCooldown(120));
        const request = vi.fn(async () => [message("m1"), reply()]);
        expect(
          await asA(() =>
            recordSentEmail(sent, {
              thread: (_id, signal) => runCrmGmailRead(signal, request),
            }),
          ),
        ).toMatchObject({ status: "deferred", confirmed: true });
        expect(request).not.toHaveBeenCalled();
        const stored = await conversation();
        expect(stored.message_count).toBe(1);
        expect(stored.reply_confirmed_at).not.toBeNull();
        // The email itself arrives with the regular sync; until then the card
        // waits on them but does not claim the reply is saved.
        expect(await todayRow()).toMatchObject({
          state: "waiting",
          reply_saved: false,
          replied_another_way: false,
        });
      });
      it("reopens a conversation you closed, and replaces an older snooze", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        await pool.query(
          "UPDATE crm_conversations SET closed_at='2026-10-01T20:00:00Z',closed_reason='done',snoozed_until='2026-11-01',snoozed_at='2026-10-01T20:00:00Z' WHERE user_id=$1",
          [A],
        );
        await asA(() =>
          recordSentEmail(sent, { thread: thread([message("m1"), reply()]) }),
        );
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
          snoozed_until: null,
          snoozed_at: null,
        });
        expect(await todayRow(afterReply)).toMatchObject({ bucket: "coming_up" });
      });
      it("records a new email but leaves its follow-up to the sorter", async () => {
        await enabled();
        const fresh = {
          ...message("new1", "t2", true),
          headers: {
            ...message("new1", "t2", true).headers,
            to: "Lee Park <lee@example.org>",
            subject: "Hello",
          },
        };
        expect(
          await asA(() =>
            recordSentEmail(
              { threadId: "t2", messageId: "new1", mode: "new" },
              { thread: thread([fresh]) },
            ),
          ),
        ).toMatchObject({ status: "saved", confirmed: false });
        expect(await conversation()).toMatchObject({
          external_id: "t2",
          last_direction: "out",
          reply_confirmed_at: null,
        });
      });
      it("waits on them from today after I replied another way, and undoes cleanly", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        const id = (await conversation()).id;
        await pool.query(
          "UPDATE crm_conversations SET ai_status='done',needs_reply=true,followup_needed=true WHERE id=$1",
          [id],
        );
        await pool.query(
          "INSERT INTO crm_followup_actions(user_id,kind,conversation_id,source_key,due_on) VALUES($1,'resume_contact',$2,'planned','2026-10-03')",
          [A, id],
        );
        expect((await asA(todayPage)).counts.your_move).toBe(1);
        // The card can name the reminder before anything is sent.
        expect((await todayRow())?.reminder_if_replied).toBe(
          businessDays(dayInNewYork(), 4),
        );
        const done = await asA(() =>
          followupAction({ kind: "conversation", id, action: "replied_elsewhere" }),
        );
        expect(await todayRow()).toMatchObject({
          state: "waiting",
          bucket: "coming_up",
          due_on: businessDays(dayInNewYork(), 4),
          replied_another_way: true,
          reply_saved: false,
          not_sorted: false,
        });
        expect(
          (
            await pool.query(
              "SELECT status FROM crm_followup_actions WHERE conversation_id=$1",
              [id],
            )
          ).rows,
        ).toEqual([{ status: "done" }]);
        await expect(
          asB(() => undoFollowup(done.undo_id)),
        ).rejects.toMatchObject({ status: 404 });
        await asA(() => undoFollowup(done.undo_id));
        expect((await asA(todayPage)).counts.your_move).toBe(1);
        expect(await conversation()).toMatchObject({
          replied_elsewhere_at: null,
          reply_confirmed_at: null,
        });
        await expect(
          asA(() =>
            followupAction({ kind: "meeting", id, action: "replied_elsewhere" }),
          ),
        ).rejects.toThrow();
      });
    });
    describe("Today holds still", () => {
      // m1 asked Arturo something, and the sorter said it needs his reply.
      const answer = (patch: Partial<Classification> = {}): Classification => ({
        is_business: true,
        latest_message_kind: "human",
        relationship: "prospect",
        summary: "m1 asked for the workshop outline.",
        label: "Workshop outline",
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
        ...patch,
      });
      const yourMove = { bucket: "your_move", not_sorted: false };
      const placeOf = async (id: string, now?: Date) => {
        const row = (await asA(() => todayRows(now))).find((r) => r.id === id);
        return row ? { bucket: row.bucket, not_sorted: row.not_sorted } : null;
      };
      const conversationOf = async (thread = "m1") =>
        (
          await pool.query(
            "SELECT * FROM crm_conversations WHERE user_id=$1 AND external_id=$2",
            [A, thread],
          )
        ).rows[0];
      const withAi = () =>
        pool.query("UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1", [
          A,
        ]);
      const threads = (ids: string[]) =>
        source({ listMessages: async () => ({ ids, pageToken: null }) });
      /** Sorts m1's conversation into Your move, then takes the AI away: from
       * then on a card stays put only if nothing sends it back to be sorted. */
      async function sortedCard(client = source()) {
        await enabled();
        await withAi();
        model.complete.mockResolvedValue({ value: answer() });
        await asA(() => runCrmSync({ client }));
        const conversation = await conversationOf();
        expect(await placeOf(conversation.id)).toEqual(yourMove);
        model.complete
          .mockReset()
          .mockRejectedValue(new Error("AI unavailable"));
        return conversation;
      }

      it("keeps a Your move card in place when its email is read or archived", async () => {
        const conversation = await sortedCard();
        // Gmail gives the message a new history ID and drops INBOX and UNREAD.
        const archived = { ...message("m1"), version: "h2", labels: [] };
        await asA(() =>
          runCrmSync({
            client: source({
              history: async () => ({
                items: [{ id: "m1", version: "h2" }],
                pageToken: null,
                cursor: "after-archive",
              }),
              message: async () => archived,
              thread: async () => [archived],
            }),
          }),
        );
        expect(model.complete).not.toHaveBeenCalled();
        expect(await placeOf(conversation.id)).toEqual(yourMove);
      });
      it("takes an email sent to Trash out as reading it again would, without reading it", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: threads(["m1", "m2"]) }));
        const before = {
          m1: await conversationOf("m1"),
          m2: await conversationOf("m2"),
        };
        const trashed = (id: string) => ({
          ...message(id),
          version: "h3",
          labels: ["TRASH"],
        });
        const read = vi.fn(async (id: string) => trashed(id));
        await asA(() =>
          runCrmSync({
            client: source({
              history: async () => ({
                items: [
                  // Downloaded again, as every change used to be.
                  { id: "m1", version: "h3" },
                  // Gmail's history already says where it went.
                  { id: "m2", version: "trashed:h4" },
                ],
                pageToken: null,
                cursor: "after-trash",
              }),
              message: read,
              thread: async (id) => [await read(id)],
            }),
          }),
        );
        expect(read.mock.calls.map(([id]) => id)).not.toContain("m2");
        const outcome = async (id: "m1" | "m2") => {
          const x = await conversationOf(id);
          return {
            message: (
              await pool.query(
                "SELECT excluded_reason,source_available,source_version FROM crm_messages WHERE user_id=$1 AND external_id=$2",
                [A, id],
              )
            ).rows[0],
            revisions: x.revision - before[id].revision,
            ai_status: x.ai_status,
            message_count: x.message_count,
            last_message_at: x.last_message_at,
            last_direction: x.last_direction,
            hidden: x.hidden,
          };
        };
        const m2 = await outcome("m2");
        expect(m2).toMatchObject({
          message: { excluded_reason: "label_excluded" },
          message_count: 0,
        });
        const m1 = await outcome("m1");
        expect({ ...m2, message: { ...m2.message, source_version: null } }).toEqual({
          ...m1,
          message: { ...m1.message, source_version: null },
        });
        expect(
          (
            await pool.query(
              "SELECT status FROM crm_sync_work WHERE user_id=$1 AND source_version='trashed:h4'",
              [A],
            )
          ).rows[0].status,
        ).toBe("done");
      });
      it("never undoes a restore from Trash that Gmail reported later", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        // The restore was read and settled first; the trip to Trash it
        // followed is only now retried after a failure.
        await pool.query(
          "INSERT INTO crm_sync_work(user_id,source,external_id,source_version,status,created_at) VALUES($1,'gmail','m1','h5','done',now()),($1,'gmail','m1','trashed:h4','retry',now()-interval '1 minute')",
          [A],
        );
        const read = vi.fn(async (id: string) => message(id));
        await asA(() =>
          runCrmSync({ client: source({ message: read, thread: async (id) => [await read(id)] }) }),
        );
        expect(read).not.toHaveBeenCalled();
        expect(
          (
            await pool.query(
              "SELECT excluded_reason FROM crm_messages WHERE user_id=$1 AND external_id='m1'",
              [A],
            )
          ).rows[0].excluded_reason,
        ).toBeNull();
        expect(
          (
            await pool.query(
              "SELECT status FROM crm_sync_work WHERE user_id=$1 AND source_version='trashed:h4'",
              [A],
            )
          ).rows[0].status,
        ).toBe("done");
      });
      it("reads nothing for mail sent to Trash that the CRM never kept", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        const read = vi.fn(async (id: string) => message(id));
        await asA(() =>
          runCrmSync({
            client: source({
              history: async () => ({
                items: [{ id: "newsletter", version: "trashed:h6" }],
                pageToken: null,
                cursor: "after-trash",
              }),
              message: read,
              thread: async (id) => [await read(id)],
            }),
          }),
        );
        expect(read).not.toHaveBeenCalled();
        expect(
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM crm_messages WHERE user_id=$1 AND external_id='newsletter'",
              [A],
            )
          ).rows[0].n,
        ).toBe(0);
        expect(
          (
            await pool.query(
              "SELECT status FROM crm_sync_work WHERE user_id=$1 AND source_version='trashed:h6'",
              [A],
            )
          ).rows[0].status,
        ).toBe("done");
      });
      it("keeps a Your move card in place when you edit the person, their company or their details", async () => {
        const conversation = await sortedCard();
        const person = (
          await pool.query("SELECT * FROM crm_people WHERE user_id=$1", [A])
        ).rows[0];
        await asA(() =>
          editRecord("companies", person.company_id, {
            notes: "Fixed a typo",
          }),
        );
        await asA(() =>
          editRecord("people", person.id, { title: "Program director" }),
        );
        await asA(() =>
          addIdentity(person.id, { kind: "phone", value: "+16175550143" }),
        );
        expect(await placeOf(conversation.id)).toEqual(yourMove);
        await asA(() => runCrmSync({ client: source() }));
        expect(model.complete).not.toHaveBeenCalled();
        expect(await placeOf(conversation.id)).toEqual(yourMove);
      });
      it("keeps a Your move card in place when you save pipeline stages", async () => {
        const conversation = await sortedCard();
        const { stages } = await asA(() => settings());
        await asA(() =>
          updateCrmSettings({
            stages: stages.map((s) =>
              s.key === "exploring" ? { ...s, label: "Early talks" } : s,
            ),
          }),
        );
        expect(await placeOf(conversation.id)).toEqual(yourMove);
        await asA(() => runCrmSync({ client: source() }));
        expect(model.complete).not.toHaveBeenCalled();
        expect(await placeOf(conversation.id)).toEqual(yourMove);
      });
      it("puts cards back as they were when a Never-track entry is removed", async () => {
        const bea: SourceMessage = {
          ...message("b1"),
          headers: { ...message("b1").headers, from: "Bea <bea@other.org>" },
        };
        const pick = (id: string) => (id === "b1" ? bea : message(id));
        const conversation = await sortedCard(
          source({
            listMessages: async () => ({ ids: ["m1", "b1"], pageToken: null }),
            message: async (id) => pick(id),
            thread: async (id) => [pick(id)],
          }),
        );
        const other = await conversationOf("b1");
        expect(await placeOf(other.id)).toEqual(yourMove);
        await asA(() =>
          setNeverTrack({ kind: "domain", value: "example.org" }),
        );
        expect(await placeOf(conversation.id)).toBeNull();
        await asA(() =>
          setNeverTrack({ kind: "domain", value: "example.org", remove: true }),
        );
        expect(await placeOf(conversation.id)).toEqual(yourMove);
        expect(
          (
            await pool.query(
              "SELECT p.hidden FROM crm_people p JOIN crm_person_identities i ON i.person_id=p.id WHERE i.value='m1@example.org'",
            )
          ).rows,
        ).toEqual([{ hidden: false }]);
        // Bea's conversation was never touched.
        expect(await conversationOf("b1")).toMatchObject({
          ai_status: "done",
          revision: other.revision,
        });
      });
      it("keeps a card's last answer while an AI update sorts it again", async () => {
        const conversation = await sortedCard();
        // As after a Motion update to the AI's instructions.
        await pool.query(
          "UPDATE crm_conversations SET ai_version='crm-sorter-0:crm-result-0',ai_input_hash='older-instructions' WHERE id=$1",
          [conversation.id],
        );
        await asA(() => runCrmSync({ client: source() }));
        expect(model.complete).toHaveBeenCalled();
        expect(await placeOf(conversation.id)).toEqual(yourMove);
      });
      it("re-uses the last answer without asking the AI when nothing it reads has changed", async () => {
        const conversation = await sortedCard();
        // Something the AI doesn't read changed, such as a much older message.
        await pool.query(
          "UPDATE crm_conversations SET ai_status='pending',revision=revision+1 WHERE id=$1",
          [conversation.id],
        );
        const run = await asA(() => runCrmSync({ client: source() }));
        expect(model.complete).not.toHaveBeenCalled();
        expect(run.errors).toBe(0);
        expect((await conversationOf()).ai_status).toBe("done");
        expect(await placeOf(conversation.id)).toEqual(yourMove);
      });
      it("sends a reply the last answer never saw to Needs review", async () => {
        // Arturo answered m1 on Oct 2; the sorter then expected nothing yet.
        const reply: SourceMessage = {
          ...message("r1", "m1", true),
          sentAt: "2026-10-02T14:00:00.000Z",
          headers: {
            ...message("r1", "m1", true).headers,
            to: "m1@example.org",
          },
        };
        await enabled();
        await withAi();
        model.complete.mockResolvedValue({
          value: answer({ needs_reply: false }),
        });
        await asA(() =>
          runCrmSync({
            client: source({ thread: async () => [message("m1"), reply] }),
          }),
        );
        const conversation = await conversationOf();
        const oct5 = new Date("2026-10-05T16:00:00Z");
        expect(await placeOf(conversation.id, oct5)).toEqual({
          bucket: "coming_up",
          not_sorted: false,
        });
        model.complete
          .mockReset()
          .mockRejectedValue(new Error("AI unavailable"));
        // m1 writes again on Oct 3.
        const again = {
          ...message("m1"),
          id: "m2",
          sentAt: "2026-10-03T14:00:00.000Z",
        };
        await asA(() =>
          runCrmSync({
            client: source({
              history: async () => ({
                items: [{ id: "m2", version: "h3" }],
                pageToken: null,
                cursor: "after-reply",
              }),
              message: async () => again,
              thread: async () => [message("m1"), reply, again],
            }),
          }),
        );
        expect(await placeOf(conversation.id, oct5)).toEqual({
          bucket: "needs_review",
          not_sorted: true,
        });
      });
      it("keeps sorting during a long email import", async () => {
        await enabled();
        const waiting = ["s1", "s2", "s3"];
        await asA(() => runCrmSync({ client: threads(waiting) }));
        await withAi();
        model.complete.mockResolvedValue({ value: answer() });
        // The 12-month import starts over, as after removing a Never-track entry.
        await pool.query(
          "UPDATE crm_sync_state SET gmail_history_id=NULL,gmail_recovery_history_id=NULL,backfill_status='not_started' WHERE user_id=$1",
          [A],
        );
        const slow = <T>(value: T) =>
          new Promise<T>((done) => setTimeout(() => done(value), 20));
        let page = 0;
        const run = await asA(() =>
          runCrmSync({
            // Three seconds to work with, and an import that would fill hours.
            deadline: Date.now() + 18000,
            client: source({
              listMessages: async () => ({
                ids: Array.from(
                  { length: 100 },
                  (_, i) => `import-${page}-${i}`,
                ),
                pageToken: `page-${++page}`,
              }),
              message: (id) => slow(message(id)),
              thread: (id) => slow([message(id)]),
            }),
          }),
        );
        expect(run.classified).toBe(3);
        for (const thread of waiting)
          expect(await placeOf((await conversationOf(thread)).id)).toEqual(
            yourMove,
          );
      }, 20_000);
      it("keeps sorting while Gmail holds hundreds of drafts", async () => {
        await enabled();
        const waiting = ["d1", "d2", "d3"];
        // Fifty drafts a page, a tenth of a second each, without end.
        const drafts = vi.fn(async (token: string | null) => {
          await new Promise((done) => setTimeout(done, 100));
          const page = Number(token ?? 0);
          return {
            items: Array.from({ length: 50 }, (_, i) => ({
              id: `draft-${page}-${i}`,
              to: "someone@example.org",
            })),
            pageToken: String(page + 1),
          };
        });
        await asA(() =>
          runCrmSync({
            deadline: Date.now() + 16000,
            client: source({
              listMessages: async () => ({ ids: waiting, pageToken: null }),
              draftPage: drafts,
            }),
          }),
        );
        const resumeFrom = (
          await pool.query("SELECT draft_page_token FROM crm_sync_state")
        ).rows[0].draft_page_token;
        expect(resumeFrom).not.toBeNull();
        await withAi();
        model.complete.mockResolvedValue({ value: answer() });
        const before = drafts.mock.calls.length;
        const run = await asA(() =>
          runCrmSync({
            deadline: Date.now() + 18000,
            client: source({ draftPage: drafts }),
          }),
        );
        expect(run.classified).toBe(3);
        // The unfinished pass over the drafts carried on in the same run.
        expect(drafts.mock.calls[before]?.[0]).toBe(resumeFrom);
        for (const thread of waiting)
          expect(await placeOf((await conversationOf(thread)).id)).toEqual(
            yourMove,
          );
      }, 20_000);
      it("downloads new mail before re-checking stored mail during an import", async () => {
        await enabled();
        const lease = (await asA(claimSyncLease))!;
        await pool.query(
          "INSERT INTO crm_sync_work(user_id,source,external_id,source_version,created_at) VALUES($1,'gmail','imported','backfill:h1',now()-interval '2 hours'),($1,'gmail','stored','reconcile:g1',now()-interval '1 hour'),($1,'gmail','new','h9',now())",
          [A],
        );
        expect(
          (await asA(() => pendingSourceWork(lease.owner, 3))).map(
            (work) => work.external_id,
          ),
        ).toEqual(["new", "imported", "stored"]);
      });
      it("downloads new mail before the day's re-read of the calendar", async () => {
        await enabled();
        const lease = (await asA(claimSyncLease))!;
        // The re-read queued an event first; then an event changed and an
        // email came in.
        await pool.query(
          "INSERT INTO crm_sync_work(user_id,source,external_id,source_version,created_at) VALUES($1,'calendar','reread','g1|v1',now()-interval '2 hours'),($1,'calendar','moved','delta|v2',now()-interval '1 minute'),($1,'gmail','new','h9',now())",
          [A],
        );
        expect(
          (await asA(() => pendingSourceWork(lease.owner, 3))).map(
            (work) => work.external_id,
          ),
        ).toEqual(["moved", "new", "reread"]);
      });
      it("leaves a card alone when Gmail reports a message gone that was already gone", async () => {
        const conversation = await sortedCard();
        await pool.query(
          "UPDATE crm_messages SET source_available=false WHERE external_id='m1'",
        );
        // An import re-checks every stored message, deleted ones included.
        const work = (
          await pool.query(
            "INSERT INTO crm_sync_work(user_id,source,external_id,source_version) VALUES($1,'gmail','m1','reconcile:g2') RETURNING *",
            [A],
          )
        ).rows[0];
        const lease = (await asA(claimSyncLease))!;
        await asA(() => markSourceUnavailable(lease.owner, work));
        expect(await conversationOf()).toMatchObject({
          ai_status: "done",
          revision: conversation.revision,
        });
      });
      it("reads Gmail drafts at most once an hour", async () => {
        await enabled();
        const drafts = vi.fn(async () => ({
          items: [{ id: "ready", to: "m1@example.org" }],
          pageToken: null,
        }));
        const client = source({ draftPage: drafts });
        await asA(() => runCrmSync({ client }));
        await asA(() => runCrmSync({ client }));
        expect(drafts).toHaveBeenCalledTimes(1);
        await pool.query(
          "UPDATE crm_sync_state SET drafts_refreshed_at=now()-interval '61 minutes' WHERE user_id=$1",
          [A],
        );
        await asA(() => runCrmSync({ client }));
        expect(drafts).toHaveBeenCalledTimes(2);
      });
      it("keeps Needs review to the last 14 days, newest first", async () => {
        await enabled();
        const mail = [
          ["old", "2026-09-15", "A month old"],
          ["older", "2026-09-30", "Fifteen days old"],
          ["aaa", "2026-10-14", "Aardvark"],
          ["zzz", "2026-10-15", "Zebra"],
        ].map(([id, day, subject]): SourceMessage => ({
          ...message(id),
          sentAt: `${day}T14:00:00.000Z`,
          headers: { ...message(id).headers, subject },
        }));
        const pick = (id: string) => mail.find((m) => m.id === id)!;
        await asA(() =>
          runCrmSync({
            client: source({
              listMessages: async () => ({
                ids: mail.map((m) => m.id),
                pageToken: null,
              }),
              message: async (id) => pick(id),
              thread: async (id) => [pick(id)],
            }),
          }),
        );
        const now = new Date("2026-10-15T16:00:00Z");
        expect(
          (
            await asA(() => todayPage({ bucket: "needs_review" }, now))
          ).items.map((r) => r.title),
        ).toEqual(["Zebra", "Aardvark"]);
        expect((await asA(() => todayCounts(now))).needs_review).toBe(2);
        // The conversations' own records still list the older ones.
        expect(
          (await asA(() => todayRows(now)))
            .filter((r) => r.bucket === "needs_review")
            .map((r) => r.title),
        ).toEqual(["Zebra", "Aardvark", "Fifteen days old", "A month old"]);
      });
      it("stops sorting when the day's AI budget is spent, without giving up on anyone", async () => {
        await enabled();
        await pool.query(
          "UPDATE crm_settings SET ai_enabled=true,ai_daily_budget_usd=0 WHERE user_id=$1",
          [A],
        );
        await asA(() => runCrmSync({ client: threads(["p1", "p2", "p3"]) }));
        expect(model.complete).not.toHaveBeenCalled();
        expect(
          (await pool.query("SELECT DISTINCT ai_status FROM crm_conversations"))
            .rows,
        ).toEqual([{ ai_status: "pending" }]);
        // Their people stay out of sight until the AI has looked at them.
        expect(
          (await pool.query("SELECT DISTINCT hidden FROM crm_people")).rows,
        ).toEqual([{ hidden: true }]);
      });
      it("re-sorts settled cards a few per run after an AI update, and still sorts new mail", async () => {
        await enabled();
        await withAi();
        model.complete.mockResolvedValue({ value: answer() });
        const settled = Array.from({ length: 7 }, (_, i) => `k${i}`);
        await asA(() => runCrmSync({ client: threads(settled) }));
        await pool.query(
          "UPDATE crm_conversations SET ai_version='crm-sorter-0:crm-result-0',ai_input_hash='older-instructions' WHERE user_id=$1",
          [A],
        );
        const fresh = {
          ...message("new1"),
          sentAt: "2026-10-02T14:00:00.000Z",
        };
        const pick = (id: string) => (id === "new1" ? fresh : message(id));
        await asA(() =>
          runCrmSync({
            client: source({
              history: async () => ({
                items: [{ id: "new1", version: "h9" }],
                pageToken: null,
                cursor: "after-update",
              }),
              message: async (id) => pick(id),
              thread: async (id) => [pick(id)],
            }),
          }),
        );
        expect(await placeOf((await conversationOf("new1")).id)).toEqual(
          yourMove,
        );
        const resorted = (
          await pool.query(
            "SELECT count(*)::int AS n FROM crm_conversations WHERE user_id=$1 AND external_id<>'new1' AND ai_input_hash<>'older-instructions'",
            [A],
          )
        ).rows[0].n;
        expect(resorted).toBeGreaterThan(0);
        expect(resorted).toBeLessThan(settled.length);
        // The rest keep their last answer until their turn comes.
        for (const thread of settled)
          expect(await placeOf((await conversationOf(thread)).id)).toEqual(
            yourMove,
          );
      });
    });
    /* Closed for good (D36): No action needed, and a conversation deleted
       while their word was last. Dana's emails and his, in thread t1. */
    describe("Closed for good", () => {
      const T1 = "t1";
      const at = (day: number, hour = 14) =>
        `2026-10-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
      const their = (id: string, day: number, hour = 14): SourceMessage => ({
        ...message("dana", T1),
        id,
        sentAt: at(day, hour),
      });
      const mine = (id: string, day: number, hour = 14): SourceMessage => ({
        ...message("dana", T1, true),
        id,
        sentAt: at(day, hour),
      });
      const arrives = async (messages: SourceMessage[]) => {
        const lease = (await asA(claimSyncLease))!;
        await asA(() =>
          ingestGmailThread(lease.owner, null, messages, ["arturo@goamaru.com"]),
        );
        await asA(() => releaseSyncLease(lease.owner));
      };
      const conversation = async () =>
        (
          await pool.query(
            "SELECT * FROM crm_conversations WHERE user_id=$1 AND channel='email' AND external_id=$2",
            [A, T1],
          )
        ).rows[0];
      const now = new Date("2026-10-08T16:00:00Z");
      const onToday = async () =>
        (await asA(() => todayRows(now))).some(
          (row) => row.kind === "conversation" && row.external_id === T1,
        );
      const close = (reason: string, when: string) =>
        pool.query(
          "UPDATE crm_conversations SET closed_at=$3,closed_reason=$4 WHERE user_id=$1 AND external_id=$2",
          [A, T1, when, reason],
        );

      it("keeps a for-good close when they write again", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        expect(await onToday()).toBe(true);
        await noAction((await conversation()).id);
        await arrives([their("m1", 1), their("m2", 3)]);
        expect(await conversation()).toMatchObject({ closed_reason: "no_action" });
        expect((await conversation()).closed_at).not.toBeNull();
        expect(await onToday()).toBe(false);
      });
      it("still reopens a Done conversation when they write again", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await close("done", at(2, 0));
        await arrives([their("m1", 1), their("m2", 3)]);
        expect((await conversation()).closed_at).toBeNull();
        expect(await onToday()).toBe(true);
      });
      it("opens it fully when he writes from Gmail afterwards", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await noAction((await conversation()).id);
        await arrives([their("m1", 1), their("m2", 3)]);
        await arrives([their("m1", 1), their("m2", 3), mine("a1", 4)]);
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
      });
      it("lifts the close for an answer he sent before pressing, found afterwards", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        // Pressed on a card that hadn't caught up with the answer he had sent.
        await noAction((await conversation()).id);
        await arrives([their("m1", 1), mine("a1", 2, 9)]);
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
      });
      /** An email of theirs that arrives a minute from now: after anything he
       * has pressed in the test. */
      const soon = (id: string): SourceMessage => ({
        ...message("dana", T1),
        id,
        sentAt: new Date(Date.now() + 60_000).toISOString(),
      });
      /** An automatic reply, theirs or his: nobody's word. */
      const automatic = (m: SourceMessage): SourceMessage => ({
        ...m,
        headers: { ...m.headers, subject: "Automatic reply: Outreach" },
      });
      /** Whether Remind me again has overridden a Delete of this conversation. */
      const kept = async (id: string) =>
        (
          await pool.query(
            "SELECT 1 FROM crm_action_receipts WHERE user_id=$1 AND action_key=$2",
            [A, `deleted_kept:${id}`],
          )
        ).rowCount === 1;
      const noAction = (id: string) =>
        asA(() =>
          followupAction({ kind: "conversation", id, action: "no_action" }),
        );
      const personOf = async () =>
        (
          await pool.query(
            "SELECT p.id,p.hidden,p.hidden_reason FROM crm_people p JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id WHERE p.user_id=$1 AND i.value='dana@example.org'",
            [A],
          )
        ).rows[0];
      const reachOut = async (conversationId: string) =>
        (
          await pool.query(
            "INSERT INTO crm_followup_actions(user_id,kind,conversation_id,source_key,due_on) VALUES($1,'resume_contact',$2,'test:circle-back','2026-11-02') RETURNING id",
            [A, conversationId],
          )
        ).rows[0].id as string;
      const statusOf = async (actionId: string) =>
        (
          await pool.query(
            "SELECT status FROM crm_followup_actions WHERE user_id=$1 AND id=$2",
            [A, actionId],
          )
        ).rows[0].status;

      it("No action needed closes for good and keeps the person", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        // Dana, sorted as someone he works with: shown in People.
        await pool.query(
          "UPDATE crm_people SET hidden=false,hidden_reason=NULL WHERE user_id=$1",
          [A],
        );
        const dana = await personOf();
        const { id } = await conversation();
        const planned = await reachOut(id);

        expect(await noAction(id)).toMatchObject({ ok: true });

        expect(await conversation()).toMatchObject({ closed_reason: "no_action" });
        expect((await conversation()).closed_at).not.toBeNull();
        expect(await statusOf(planned)).toBe("done");
        expect(await onToday()).toBe(false);
        // Her only email, and she is still tracked, with it in her history.
        expect(await personOf()).toEqual(dana);
        expect(
          (await asA(() => listRecords("people", {}))).items.map((p) => p.id),
        ).toContain(dana.id);
        expect(
          (
            await asA(() => timeline({ kind: "people", id: dana.id }))
          ).items.map((item) => item.external_id),
        ).toEqual(["m1"]);
        // And the next mail check changes none of it.
        await arrives([their("m1", 1), their("m2", 3)]);
        expect(await onToday()).toBe(false);
        expect(await personOf()).toEqual(dana);
      });
      it("Undo puts the conversation and its planned reach-out back", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        const { id } = await conversation();
        const planned = await reachOut(id);
        const { undo_id } = await noAction(id);
        await asA(() => undoFollowup(undo_id));
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
        expect(await statusOf(planned)).toBe("open");
        expect(await onToday()).toBe(true);
      });
      it("refuses No action needed when his word is last, and changes nothing", async () => {
        await enabled();
        await arrives([their("m1", 1), mine("a1", 2)]);
        const { id } = await conversation();
        await expect(noAction(id)).rejects.toThrow(
          "You wrote last in this conversation, so their answer will still show. Use Done to stop reminders.",
        );
        expect((await conversation()).closed_at).toBeNull();
      });
      it("refuses No action needed on a LinkedIn conversation", async () => {
        await enabled();
        const id = (
          await pool.query(
            "INSERT INTO crm_conversations(user_id,channel,external_id,subject,last_inbound_at) VALUES($1,'linkedin','dana-li','LinkedIn message',now()) RETURNING id",
            [A],
          )
        ).rows[0].id as string;
        await expect(noAction(id)).rejects.toThrow(
          "That action is unavailable for this conversation.",
        );
      });
      it("reopen clears No action needed, and remembers a Delete it overrode", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        const { id } = await conversation();
        const reopen = () =>
          asA(() => followupAction({ kind: "conversation", id, action: "reopen" }));
        await noAction(id);
        await reopen();
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
        expect(await onToday()).toBe(true);
        expect(await kept(id)).toBe(false);
        await close("deleted", at(2, 0));
        await reopen();
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
        // Remembered apart from the reason, which the next press replaces.
        expect(await kept(id)).toBe(true);
      });
      it("keeps the close when his only email is older than theirs", async () => {
        await enabled();
        await arrives([mine("a0", 1, 10), their("m1", 1)]);
        await noAction((await conversation()).id);
        await arrives([mine("a0", 1, 10), their("m1", 1), their("m2", 3)]);
        expect(await conversation()).toMatchObject({ closed_reason: "no_action" });
        expect((await conversation()).closed_at).not.toBeNull();
        expect(await onToday()).toBe(false);
      });

      it("marks the emails of a for-good conversation No reminders in history, until he reopens it", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await pool.query(
          "UPDATE crm_people SET hidden=false,hidden_reason=NULL WHERE user_id=$1",
          [A],
        );
        const dana = await personOf();
        const { id } = await conversation();
        // A note on her record: never an email, so never marked.
        await asA(() =>
          logActivity({
            kind: "note",
            body_text: "Met at the fair",
            person_ids: [dana.id],
          }),
        );
        const marks = async () =>
          Object.fromEntries(
            (
              await asA(() => timeline({ kind: "people", id: dana.id }))
            ).items.map((item) => [item.kind, item.no_reminders]),
          );
        expect(await marks()).toEqual({ email: false, note: false });
        await noAction(id);
        expect(await marks()).toEqual({ email: true, note: false });
        await asA(() =>
          followupAction({ kind: "conversation", id, action: "reopen" }),
        );
        expect(await marks()).toEqual({ email: false, note: false });
      });

      /* Their answer to something he sent always shows: what the review found. */
      it("shows their reply when his answer and it were both sent before the press", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        // He answered at 9:00 and they replied at 10:00, then he pressed on a
        // card that still showed only m1.
        await noAction((await conversation()).id);
        await arrives([their("m1", 1), mine("a1", 2, 9), their("m2", 2, 10)]);
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
        expect(await onToday()).toBe(true);
      });
      it("counts his email as the later word when it carries the same second as theirs", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await noAction((await conversation()).id);
        await arrives([their("m1", 1), mine("a1", 1)]);
        expect((await conversation()).closed_at).toBeNull();
      });
      it("doesn't take their automatic reply for their word", async () => {
        await enabled();
        await arrives([their("m1", 1), automatic(their("o1", 2, 10))]);
        await noAction((await conversation()).id);
        // His 9:00 answer, found late: later than m1, their last word.
        await arrives([
          their("m1", 1),
          mine("a1", 2, 9),
          automatic(their("o1", 2, 10)),
        ]);
        expect((await conversation()).closed_at).toBeNull();
      });
      it("lifts No action needed for an answer he sent from Gmail and deleted before Motion read it", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await noAction((await conversation()).id);
        await arrives([
          trashed(their("m1", 1)),
          trashed(mine("a1", 2)),
          their("m2", 3),
        ]);
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
        expect(await onToday()).toBe(true);
      });
      it("tells whoever is mid-write that the close was lifted", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await noAction((await conversation()).id);
        const before = (await conversation()).revision;
        // Nothing Motion keeps changes: his answer is in Trash, never saved.
        await arrives([their("m1", 1), trashed(mine("a1", 2))]);
        expect(await conversation()).toMatchObject({
          closed_at: null,
          revision: before + 1,
        });
      });

      /* Delete: what Gmail's Trash holds decides (design §5.3). */
      const trashed = (m: SourceMessage): SourceMessage => ({
        ...m,
        labels: ["TRASH"],
      });

      it("keeps a reply in a deleted conversation quiet", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await arrives([trashed(their("m1", 1)), their("m2", 3)]);
        expect(await conversation()).toMatchObject({ closed_reason: "deleted" });
        expect((await conversation()).closed_at).not.toBeNull();
        expect(await onToday()).toBe(false);
      });
      it("keeps it quiet when Motion never read the email he deleted", async () => {
        await enabled();
        await arrives([trashed(their("m1", 1)), their("m2", 3)]);
        expect(await conversation()).toMatchObject({ closed_reason: "deleted" });
        expect(await onToday()).toBe(false);
      });
      it("shows their reply when he had answered before deleting", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        // His answer went out from Gmail, and to Trash, before Motion saw it.
        await arrives([
          trashed(their("m1", 1)),
          trashed(mine("a1", 2)),
          their("m2", 3),
        ]);
        expect((await conversation()).closed_at).toBeNull();
        expect(await onToday()).toBe(true);
      });
      it("undoes it when the conversation comes out of Trash", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await arrives([trashed(their("m1", 1)), their("m2", 3)]);
        expect(await onToday()).toBe(false);
        await arrives([their("m1", 1), their("m2", 3)]);
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
        expect(await onToday()).toBe(true);
      });
      it("closes nothing when one email of several was deleted", async () => {
        await enabled();
        await arrives([their("m1", 1), trashed(their("m2", 2)), their("m3", 3)]);
        expect((await conversation()).closed_at).toBeNull();
        expect(await onToday()).toBe(true);
      });
      it("closes nothing for mail Gmail filed under Spam", async () => {
        await enabled();
        await arrives([{ ...their("m1", 1), labels: ["SPAM"] }, their("m2", 3)]);
        expect((await conversation()).closed_at).toBeNull();
        expect(await onToday()).toBe(true);
      });
      it("keeps a No action needed pressed before the delete, through a restore", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await noAction((await conversation()).id);
        await arrives([trashed(their("m1", 1)), their("m2", 3)]);
        expect(await conversation()).toMatchObject({ closed_reason: "no_action" });
        await arrives([their("m1", 1), their("m2", 3)]);
        expect(await conversation()).toMatchObject({ closed_reason: "no_action" });
        expect((await conversation()).closed_at).not.toBeNull();
        expect(await onToday()).toBe(false);
      });
      it("isn't weakened by a Done pressed before the delete", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await close("done", at(1, 18));
        await arrives([trashed(their("m1", 1)), their("m2", 3)]);
        expect(await conversation()).toMatchObject({ closed_reason: "deleted" });
        expect(await onToday()).toBe(false);
      });
      it("leaves a Done pressed before deleting as it was, while nothing new arrives", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await close("done", at(1, 18));
        // Deleted, and the whole thread read again with nothing new in it.
        await arrives([trashed(their("m1", 1))]);
        expect(await conversation()).toMatchObject({ closed_reason: "done" });
        // Out of Trash: still Done, as before the delete.
        await arrives([their("m1", 1)]);
        expect(await conversation()).toMatchObject({ closed_reason: "done" });
        expect((await conversation()).closed_at).not.toBeNull();
        expect(await onToday()).toBe(false);
      });
      it("leaves Remind me again standing at the next mail check", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await arrives([trashed(their("m1", 1)), their("m2", 3)]);
        const { id } = await conversation();
        await asA(() =>
          followupAction({ kind: "conversation", id, action: "reopen" }),
        );
        expect(await onToday()).toBe(true);
        // He reads m2: Gmail reports the change and the thread is filed again,
        // with m1 still in Trash.
        await arrives([trashed(their("m1", 1)), { ...their("m2", 3), labels: [] }]);
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
        expect(await onToday()).toBe(true);
      });
      it("leaves Remind me again standing through a Done pressed afterwards", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await arrives([trashed(their("m1", 1)), their("m2", 3)]);
        const { id } = await conversation();
        await asA(() =>
          followupAction({ kind: "conversation", id, action: "reopen" }),
        );
        // Done: "It comes back if they write again." And they do.
        await asA(() => followupAction({ kind: "conversation", id, action: "done" }));
        expect(await onToday()).toBe(false);
        await arrives([trashed(their("m1", 1)), their("m2", 3), soon("m3")]);
        expect((await conversation()).closed_at).toBeNull();
        expect(await onToday()).toBe(true);
      });
      it("leaves Remind me again standing through Replied elsewhere", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await arrives([trashed(their("m1", 1)), their("m2", 3)]);
        const { id } = await conversation();
        await asA(() =>
          followupAction({ kind: "conversation", id, action: "reopen" }),
        );
        await asA(() =>
          followupAction({ kind: "conversation", id, action: "replied_elsewhere" }),
        );
        await arrives([trashed(their("m1", 1)), their("m2", 3), soon("m3")]);
        expect((await conversation()).closed_at).toBeNull();
        expect(await onToday()).toBe(true);
      });
      it("shows their answer when he had replied another way before deleting", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        const { id } = await conversation();
        // A call or a booking link, then Delete on the card: Trash and Done.
        await asA(() =>
          followupAction({ kind: "conversation", id, action: "replied_elsewhere" }),
        );
        await asA(() => followupAction({ kind: "conversation", id, action: "done" }));
        await arrives([trashed(their("m1", 1)), soon("m2")]);
        expect(await conversation()).toMatchObject({
          closed_at: null,
        });
        expect((await conversation()).closed_reason).not.toBe("deleted");
        expect(await onToday()).toBe(true);
      });
      it("stays quiet when Gmail empties Trash", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await arrives([trashed(their("m1", 1)), their("m2", 3)]);
        // Thirty days on, m1 is gone for good and the thread is filed again.
        await arrives([their("m2", 3)]);
        expect(await conversation()).toMatchObject({ closed_reason: "deleted" });
        expect(await onToday()).toBe(false);
        await arrives([their("m2", 3), their("m3", 5)]);
        expect(await conversation()).toMatchObject({ closed_reason: "deleted" });
        expect(await onToday()).toBe(false);
      });
      it("undoes it when everything comes out of Trash at once", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await arrives([trashed(their("m1", 1)), their("m2", 3)]);
        // He deletes the reply too, then restores the whole conversation.
        await arrives([trashed(their("m1", 1)), trashed(their("m2", 3))]);
        expect(await conversation()).toMatchObject({ closed_reason: "deleted" });
        await arrives([their("m1", 1), their("m2", 3)]);
        expect(await conversation()).toMatchObject({
          closed_at: null,
          closed_reason: null,
        });
        expect(await onToday()).toBe(true);
      });
      it("leaves his own automatic reply in Trash out of it", async () => {
        await enabled();
        await arrives([their("m1", 1)]);
        await arrives([
          trashed(their("m1", 1)),
          trashed(automatic(mine("o2", 2))),
          their("m2", 3),
        ]);
        expect(await conversation()).toMatchObject({ closed_reason: "deleted" });
        expect(await onToday()).toBe(false);
      });
      it("doesn't end a conversation over a deleted newsletter", async () => {
        await enabled();
        const newsletter: SourceMessage = {
          ...their("n1", 1),
          headers: {
            ...their("n1", 1).headers,
            listUnsubscribe: "<mailto:leave@example.org>",
          },
        };
        await arrives([trashed(newsletter), their("m2", 3)]);
        expect((await conversation()).closed_at).toBeNull();
        expect(await onToday()).toBe(true);
      });
      it("leaves a LinkedIn alert in the same Gmail thread out of it", async () => {
        await enabled();
        const alert: SourceMessage = {
          ...their("l0", 1),
          text: "Dana wrote to you. https://www.linkedin.com/in/dana-reyes",
          headers: {
            from: "LinkedIn <messages-noreply@linkedin.com>",
            to: "arturo@goamaru.com",
            cc: "",
            subject: "Dana Reyes sent you a message",
          },
        };
        await arrives([trashed(alert), their("m2", 3)]);
        expect((await conversation()).closed_at).toBeNull();
        expect(await onToday()).toBe(true);
      });
      it("leaves a LinkedIn conversation open when its alert emails are deleted", async () => {
        await enabled();
        const alert = (id: string, day: number): SourceMessage => ({
          ...message("li", "li-thread"),
          id,
          sentAt: at(day),
          text: "Dana wrote to you. https://www.linkedin.com/in/dana-reyes",
          headers: {
            from: "LinkedIn <messages-noreply@linkedin.com>",
            to: "arturo@goamaru.com",
            cc: "",
            subject: "Dana Reyes sent you a message",
          },
        });
        await arrives([alert("l1", 1)]);
        await arrives([trashed(alert("l1", 1)), alert("l2", 3)]);
        expect(
          (
            await pool.query(
              "SELECT closed_at,closed_reason FROM crm_conversations WHERE user_id=$1 AND channel='linkedin'",
              [A],
            )
          ).rows,
        ).toEqual([{ closed_at: null, closed_reason: null }]);
      });
    });
    it("sorts uncontacted prospects by priority and excludes meeting-only contacts", async () => {
      const a = await asA(() =>
        createRecord("people", {
          name: "Z Top",
          identities: [email("ztop@gmail.com")],
        }),
      );
      const b = await asA(() =>
        createRecord("people", {
          name: "A Explore",
          identities: [email("aexplore@gmail.com")],
        }),
      );
      if (!("id" in a) || !("id" in b)) throw new Error("Expected people");
      await asA(() => editRecord("people", a.id, { priority: "top10" }));
      await asA(() => editRecord("people", b.id, { priority: "explore" }));
      expect((await asA(() => todayRows())).map((r) => r.id)).toEqual([
        a.id,
        b.id,
      ]);
      await asA(() =>
        logActivity({
          kind: "call",
          body_text: "Already spoke",
          person_ids: [a.id],
        }),
      );
      expect((await asA(() => todayRows())).map((r) => r.id)).toEqual([b.id]);
    });
    it("replays LinkedIn imports without duplicate messages, identity drift or AI requeue", async () => {
      const rows = [
        {
          key: "sent1",
          name: "Sam",
          linkedin: "https://www.linkedin.com/in/sam",
          direction: "out",
          content: "Hello",
          sent_at: "2026-10-01T12:00:00Z",
          conversation: "thread",
        },
        {
          key: "received2",
          name: "Sam",
          linkedin: "https://www.linkedin.com/in/sam",
          direction: "in",
          content: "Thanks",
          sent_at: "2026-10-02T12:00:00Z",
          conversation: "thread",
        },
      ];
      const first = await asA(() =>
        importRows({ source: "linkedin_messages", rows }),
      );
      expect(first.results.every((r) => r.status === "imported")).toBe(true);
      const before = (
        await pool.query(
          "SELECT source_version,revision FROM crm_conversations",
        )
      ).rows[0];
      await asA(() =>
        importRows({ source: "linkedin_messages", rows: [...rows].reverse() }),
      );
      expect(
        (
          await pool.query(
            "SELECT source_version,revision FROM crm_conversations",
          )
        ).rows[0],
      ).toEqual(before);
      expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(1);
      expect(
        (
          await pool.query(
            "SELECT direction FROM crm_messages ORDER BY sent_at",
          )
        ).rows,
      ).toEqual([{ direction: "out" }, { direction: "in" }]);
    });
    describe("Spam on a Today card", () => {
      // Jordan, at a lead-generation firm, pitched Arturo and copied Ana.
      const pitch: SourceMessage = {
        id: "s1",
        threadId: "s1",
        version: "v1",
        labels: ["INBOX"],
        sentAt: "2026-10-01T14:00:00.000Z",
        text: "Can we get 15 minutes about your hiring pipeline?",
        headers: {
          from: "Jordan Pike <jordan@leadflow.io>",
          to: "arturo@goamaru.com",
          cc: "Ana Ruiz <ana@leadflow.io>",
          subject: "Quick question about your pipeline",
        },
      };
      const answer: Classification = {
        is_business: true,
        latest_message_kind: "human",
        relationship: "prospect",
        summary: "Jordan asked for a call.",
        label: "Call request",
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
      const placeOf = async (id: string) =>
        (await asA(() => todayRows())).find((r) => r.id === id)?.bucket ??
        null;
      const conversationOf = async () =>
        (
          await pool.query(
            "SELECT * FROM crm_conversations WHERE user_id=$1 AND external_id='s1'",
            [A],
          )
        ).rows[0];
      const personAt = async (address: string) =>
        (
          await pool.query(
            "SELECT p.id,p.hidden,p.hidden_reason FROM crm_people p JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id WHERE p.user_id=$1 AND i.value=$2",
            [A, address],
          )
        ).rows[0];
      const entries = async () =>
        (
          await pool.query(
            "SELECT kind,value FROM crm_never_track WHERE user_id=$1 ORDER BY kind,value",
            [A],
          )
        ).rows;
      const cursor = async () =>
        (
          await pool.query(
            "SELECT gmail_history_id,backfill_status FROM crm_sync_state WHERE user_id=$1",
            [A],
          )
        ).rows[0];
      /** Syncs Jordan's pitch and sorts it into Your move. */
      async function pitchCard() {
        await enabled();
        await pool.query(
          "UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1",
          [A],
        );
        model.complete.mockResolvedValue({ value: answer });
        await asA(() =>
          runCrmSync({
            client: source({
              listMessages: async () => ({ ids: ["s1"], pageToken: null }),
              message: async () => pitch,
              thread: async () => [pitch],
            }),
          }),
        );
        const conversation = await conversationOf();
        expect(await placeOf(conversation.id)).toBe("your_move");
        return conversation;
      }
      const jordanOf = async (id: string) =>
        (await asA(() => neverTrackChoices(id))).people.find(
          (p) => p.name === "Jordan Pike",
        )!;

      it("offers the people on the card, says who wrote, and names each work domain with who else is there", async () => {
        const conversation = await pitchCard();
        // Sam is someone else at the firm, added by hand.
        await asA(() =>
          createRecord("people", {
            name: "Sam Lee",
            identities: [email("sam@leadflow.io")],
          }),
        );
        expect(await asA(() => neverTrackChoices(conversation.id))).toEqual({
          people: [
            {
              id: (await personAt("ana@leadflow.io")).id,
              name: "Ana Ruiz",
              emails: ["ana@leadflow.io"],
              wrote: false,
            },
            {
              id: (await personAt("jordan@leadflow.io")).id,
              name: "Jordan Pike",
              emails: ["jordan@leadflow.io"],
              wrote: true,
            },
          ],
          domains: [{ domain: "leadflow.io", others: 1 }],
        });
        await expect(
          asB(() => neverTrackChoices(conversation.id)),
        ).rejects.toMatchObject({ status: 404 });
      });
      it("never tracks who you tick, takes the card off Today, and Undo puts it all back", async () => {
        const conversation = await pitchCard();
        const before = await cursor();
        const jordan = await jordanOf(conversation.id);
        const spam = await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: [],
          }),
        );
        expect(spam).toEqual({
          undo_id: expect.any(String),
          entries: ["jordan@leadflow.io"],
          blocked: [],
        });
        expect(await placeOf(conversation.id)).toBeNull();
        expect(await entries()).toEqual([
          { kind: "email", value: "jordan@leadflow.io" },
        ]);
        expect(await personAt("jordan@leadflow.io")).toMatchObject({
          hidden: true,
          hidden_reason: "never_track",
        });
        // Ana was only copied: she stays.
        expect(await personAt("ana@leadflow.io")).toMatchObject({
          hidden: false,
        });
        expect((await conversationOf()).hidden).toBe(true);
        // Someone else's Undo is not found.
        await expect(
          asB(() => undoNeverTrack(spam.undo_id)),
        ).rejects.toMatchObject({ status: 404 });

        expect(await asA(() => undoNeverTrack(spam.undo_id))).toEqual({
          ok: true,
          reread: false,
        });
        expect(await entries()).toEqual([]);
        expect(await personAt("jordan@leadflow.io")).toMatchObject({
          hidden: false,
          hidden_reason: null,
        });
        expect((await conversationOf()).hidden).toBe(false);
        expect(await placeOf(conversation.id)).toBe("your_move");
        // No sync ran in between, so none of their mail was skipped: the
        // mailbox isn't read again.
        expect(await cursor()).toEqual(before);
        expect(await asA(() => undoNeverTrack(spam.undo_id))).toEqual({
          ok: true,
          replayed: true,
        });
      });
      it("reads the mailbox again on Undo when a sync may have skipped their mail", async () => {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        const later = await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: [],
          }),
        );
        // A sync ran after Spam.
        await pool.query(
          "UPDATE crm_sync_state SET last_run_at=now()+interval '1 minute' WHERE user_id=$1",
          [A],
        );
        expect(await asA(() => undoNeverTrack(later.undo_id))).toEqual({
          ok: true,
          reread: true,
        });
        expect(await cursor()).toEqual({
          gmail_history_id: null,
          backfill_status: "not_started",
        });
        expect(await placeOf(conversation.id)).toBe("your_move");

        // A sync was under way at the moment of Spam.
        await pool.query(
          "UPDATE crm_sync_state SET backfill_status='done',gmail_history_id='h9',last_run_at=now()-interval '1 minute',lock_owner=gen_random_uuid(),lock_until=now()+interval '5 minutes' WHERE user_id=$1",
          [A],
        );
        const during = await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: [],
          }),
        );
        await pool.query(
          "UPDATE crm_sync_state SET lock_owner=NULL,lock_until=NULL WHERE user_id=$1",
          [A],
        );
        expect(await asA(() => undoNeverTrack(during.undo_id))).toEqual({
          ok: true,
          reread: true,
        });
      });
      it("takes everyone at a ticked domain off, and Undo returns each as they were", async () => {
        const conversation = await pitchCard();
        const sam = await asA(() =>
          createRecord("people", {
            name: "Sam Lee",
            identities: [email("sam@leadflow.io")],
          }),
        );
        // Lee was hidden by hand before.
        const lee = await asA(() =>
          createRecord("people", {
            name: "Lee Park",
            identities: [email("lee@eu.leadflow.io")],
          }),
        );
        await asA(() => editRecord("people", lee.id, { hidden: true }));
        const jordan = await jordanOf(conversation.id);
        const spam = await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: ["leadflow.io"],
          }),
        );
        expect(spam.entries).toEqual(["jordan@leadflow.io", "leadflow.io"]);
        for (const address of [
          "jordan@leadflow.io",
          "ana@leadflow.io",
          "sam@leadflow.io",
          "lee@eu.leadflow.io",
        ])
          expect(await personAt(address)).toMatchObject({
            hidden: true,
            hidden_reason: "never_track",
          });
        await asA(() => undoNeverTrack(spam.undo_id));
        expect(await entries()).toEqual([]);
        expect(await personAt("sam@leadflow.io")).toMatchObject({
          id: sam.id,
          hidden: false,
          hidden_reason: null,
        });
        expect(await personAt("lee@eu.leadflow.io")).toMatchObject({
          hidden: true,
          hidden_reason: "user",
        });
        expect(await personAt("ana@leadflow.io")).toMatchObject({
          hidden: false,
        });
        expect(await placeOf(conversation.id)).toBe("your_move");
      });
      it("leaves someone hidden on Undo when another entry still covers them", async () => {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        const spam = await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: [],
          }),
        );
        // Meanwhile the whole firm went on the list in Settings.
        await asA(() => setNeverTrack({ kind: "domain", value: "leadflow.io" }));
        await asA(() => undoNeverTrack(spam.undo_id));
        expect(await entries()).toEqual([
          { kind: "domain", value: "leadflow.io" },
        ]);
        expect(await personAt("jordan@leadflow.io")).toMatchObject({
          hidden: true,
          hidden_reason: "never_track",
        });
        expect(await placeOf(conversation.id)).toBeNull();
      });
      it("refuses anyone or any domain that isn't on the card, and free email domains", async () => {
        const conversation = await pitchCard();
        const outsider = await asA(() =>
          createRecord("people", {
            name: "Pat Doe",
            identities: [email("pat@gmail.com")],
          }),
        );
        const jordan = await jordanOf(conversation.id);
        for (const [people, domains, message] of [
          [[], [], "Tick who to stop tracking."],
          [[outsider.id], [], "Pick people on this conversation."],
          [[jordan.id], ["gmail.com"], "Pick a domain from this conversation."],
          [[jordan.id], ["example.org"], "Pick a domain from this conversation."],
        ] as const)
          await expect(
            asA(() =>
              neverTrackConversation({
                id: conversation.id,
                people: [...people],
                domains: [...domains],
              }),
            ),
          ).rejects.toThrow(message);
        await expect(
          asA(() =>
            neverTrackConversation({
              id: crypto.randomUUID(),
              people: [jordan.id],
              domains: [],
            }),
          ),
        ).rejects.toMatchObject({ status: 404 });
        expect(await entries()).toEqual([]);
        expect(await placeOf(conversation.id)).toBe("your_move");
      });

      // The tick "Move this email to Gmail's Spam and block them" (D36).
      /** The Never track list, each entry with whether it is blocked. */
      const list = async () =>
        (
          await pool.query(
            "SELECT kind,value,blocked_at IS NOT NULL AS blocked FROM crm_never_track WHERE user_id=$1 ORDER BY kind,value",
            [A],
          )
        ).rows;
      it("blocks who you tick, and Undo unblocks them and takes them off", async () => {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        const spam = await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: [],
            block: true,
          }),
        );
        expect(spam).toEqual({
          undo_id: expect.any(String),
          entries: ["jordan@leadflow.io"],
          blocked: ["jordan@leadflow.io"],
        });
        expect(await list()).toEqual([
          { kind: "email", value: "jordan@leadflow.io", blocked: true },
        ]);
        const blocked = await asA(() => blockedSenders());
        expect(blocked).toEqual([
          {
            kind: "email",
            value: "jordan@leadflow.io",
            blocked_at: expect.any(Date),
          },
        ]);
        // Blocked from now, not from some earlier time.
        expect(blocked[0].blocked_at.getTime()).toBeLessThanOrEqual(Date.now());
        expect(blocked[0].blocked_at.getTime()).toBeGreaterThan(
          Date.now() - 60_000,
        );
        // Someone else's list has no one on it.
        expect(await asB(() => blockedSenders())).toEqual([]);
        // The rest is as Spam always was.
        expect(await placeOf(conversation.id)).toBeNull();
        expect(await personAt("jordan@leadflow.io")).toMatchObject({
          hidden: true,
          hidden_reason: "never_track",
        });

        await asA(() => undoNeverTrack(spam.undo_id));
        expect(await list()).toEqual([]);
        expect(await asA(() => blockedSenders())).toEqual([]);
        expect(await placeOf(conversation.id)).toBe("your_move");
      });
      it("blocks no one with the tick off", async () => {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        expect(
          await asA(() =>
            neverTrackConversation({
              id: conversation.id,
              people: [jordan.id],
              domains: [],
              block: false,
            }),
          ),
        ).toEqual({
          undo_id: expect.any(String),
          entries: ["jordan@leadflow.io"],
          blocked: [],
        });
        expect(await list()).toEqual([
          { kind: "email", value: "jordan@leadflow.io", blocked: false },
        ]);
        expect(await asA(() => blockedSenders())).toEqual([]);
      });
      it("blocks an entry that was already on the list, and Undo leaves it there, unblocked", async () => {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        // The firm went on the list in Settings, where no one is blocked.
        await asA(() => setNeverTrack({ kind: "domain", value: "leadflow.io" }));
        const spam = await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: ["leadflow.io"],
            block: true,
          }),
        );
        expect(spam).toEqual({
          undo_id: expect.any(String),
          entries: ["jordan@leadflow.io"],
          blocked: ["jordan@leadflow.io", "leadflow.io"],
        });
        expect(await list()).toEqual([
          { kind: "domain", value: "leadflow.io", blocked: true },
          { kind: "email", value: "jordan@leadflow.io", blocked: true },
        ]);
        await asA(() => undoNeverTrack(spam.undo_id));
        expect(await list()).toEqual([
          { kind: "domain", value: "leadflow.io", blocked: false },
        ]);
        // The firm is still on the list, so Jordan stays hidden.
        expect(await personAt("jordan@leadflow.io")).toMatchObject({
          hidden: true,
          hidden_reason: "never_track",
        });
      });
      it("keeps the time of the first block when Spam is pressed again", async () => {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        const press = () =>
          asA(() =>
            neverTrackConversation({
              id: conversation.id,
              people: [jordan.id],
              domains: [],
              block: true,
            }),
          );
        await press();
        await pool.query(
          "UPDATE crm_never_track SET blocked_at='2026-10-02T00:00:00Z' WHERE user_id=$1",
          [A],
        );
        const again = await press();
        expect(again).toEqual({
          undo_id: expect.any(String),
          entries: [],
          blocked: [],
        });
        expect(
          (await asA(() => blockedSenders()))[0].blocked_at.toISOString(),
        ).toBe("2026-10-02T00:00:00.000Z");
        // The second press changed nothing, so its Undo takes nothing back.
        await asA(() => undoNeverTrack(again.undo_id));
        expect(await list()).toEqual([
          { kind: "email", value: "jordan@leadflow.io", blocked: true },
        ]);
      });
      it("adds unblocked entries in Settings, and removing one there unblocks it", async () => {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        await asA(() => setNeverTrack({ kind: "domain", value: "example.org" }));
        await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: [],
            block: true,
          }),
        );
        const inSettings = [
          { kind: "domain", value: "example.org", blocked: false },
          { kind: "email", value: "jordan@leadflow.io", blocked: true },
        ];
        expect(await asA(() => neverTrack())).toEqual(inSettings);
        // Nothing sent from Settings can block: the flag is read and ignored.
        await asA(() =>
          setNeverTrack({ kind: "domain", value: "example.org", blocked: true }),
        );
        await asA(() =>
          setNeverTrack({ kind: "email", value: "sam@other.org", blocked: true }),
        );
        expect(
          (await asA(() => blockedSenders())).map((entry) => entry.value),
        ).toEqual(["jordan@leadflow.io"]);
        await asA(() =>
          setNeverTrack({ kind: "email", value: "sam@other.org", remove: true }),
        );
        expect((await asA(crmStatus)).excluded).toEqual(inSettings);
        // Adding one that is blocked already leaves it blocked.
        await asA(() =>
          setNeverTrack({ kind: "email", value: "jordan@leadflow.io" }),
        );
        expect(await asA(() => neverTrack())).toEqual(inSettings);
        // Off the list and on again by hand: on it, and no longer blocked.
        // A Settings page loaded before this sends back all it was given.
        await asA(() =>
          setNeverTrack({
            kind: "email",
            value: "jordan@leadflow.io",
            blocked: true,
            remove: true,
          }),
        );
        expect(await asA(() => blockedSenders())).toEqual([]);
        await asA(() =>
          setNeverTrack({ kind: "email", value: "jordan@leadflow.io" }),
        );
        expect(await asA(() => neverTrack())).toEqual([
          { kind: "domain", value: "example.org", blocked: false },
          { kind: "email", value: "jordan@leadflow.io", blocked: false },
        ]);
      });
      it("undoes a Spam saved before blocking existed", async () => {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        const spam = await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: [],
          }),
        );
        // As its receipt was written then: with no word about blocking.
        await pool.query(
          "UPDATE crm_action_receipts SET result=result-'blocked' WHERE user_id=$1 AND action_key=$2",
          [A, spam.undo_id],
        );
        expect(await asA(() => undoNeverTrack(spam.undo_id))).toEqual({
          ok: true,
          reread: false,
        });
        expect(await list()).toEqual([]);
        expect(await placeOf(conversation.id)).toBe("your_move");
      });

      // The block at each mail check (D36): a blocked sender's new email
      // goes to Gmail's Spam.
      /** Jordan's pitch on a card, Spam pressed with the tick on, and the
       * block dated October 2: after the pitch, before anything later. */
      async function blockedJordan() {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: [],
            block: true,
          }),
        );
        await pool.query(
          "UPDATE crm_never_track SET blocked_at='2026-10-02T00:00:00Z' WHERE user_id=$1 AND blocked_at IS NOT NULL",
          [A],
        );
        model.complete.mockClear();
        return conversation;
      }
      /** A new email of October 3, in the Inbox, in a thread of its own. */
      const later = (
        id: string,
        from: string,
        patch: Partial<SourceMessage> = {},
        headers: Partial<SourceMessage["headers"]> = {},
      ): SourceMessage => ({
        ...pitch,
        id,
        threadId: id,
        sentAt: "2026-10-03T09:00:00.000Z",
        ...patch,
        headers: {
          ...pitch.headers,
          from,
          cc: "",
          subject: "Following up",
          ...headers,
        },
      });
      const fromJordan = "Jordan Pike <jordan@leadflow.io>";
      /** A mail check that finds these emails new. `moveToSpam` is what the
       * check asks of Gmail for a blocked sender's email. */
      function check(
        mail: SourceMessage[],
        moveToSpam = vi.fn(async (id: string) => void id),
        overrides: Partial<CrmSourceClient> = {},
      ) {
        const run = () =>
          asA(() =>
            runCrmSync({
              client: source({
                history: async () => ({
                  items: mail.map((m) => ({ id: m.id, version: `h-${m.id}` })),
                  pageToken: null,
                  cursor: "after",
                }),
                message: async (id) => mail.find((m) => m.id === id)!,
                thread: async (id) => {
                  const found = mail.filter((m) => m.threadId === id);
                  return found.length ? found : [pitch];
                },
                moveToSpam,
                ...overrides,
              }),
            }),
          );
        return { moveToSpam, run };
      }
      const savedIds = async () =>
        (
          await pool.query(
            "SELECT external_id FROM crm_messages WHERE user_id=$1 ORDER BY external_id",
            [A],
          )
        ).rows.map((row) => row.external_id);
      const work = async (id: string) =>
        (
          await pool.query(
            "SELECT status,attempts FROM crm_sync_work WHERE user_id=$1 AND external_id=$2 AND source_version=$3",
            [A, id, `h-${id}`],
          )
        ).rows[0];
      const stillGone = async () => {
        expect(await asA(() => todayRows())).toEqual([]);
        expect(await personAt("jordan@leadflow.io")).toMatchObject({
          hidden: true,
          hidden_reason: "never_track",
        });
      };

      it("moves a blocked sender's new email to Gmail's Spam, and nothing about it shows in the CRM", async () => {
        await blockedJordan();
        const { moveToSpam, run } = check([later("s2", fromJordan)]);
        const result = await run();
        expect(moveToSpam.mock.calls).toEqual([["s2"]]);
        expect(result.run?.steps.gmail).toEqual({ status: "ok" });
        expect(result.run?.counts).toMatchObject({ spam_moved: 1 });
        expect(result.run?.counts).not.toHaveProperty("spam_move_errors");
        // Filed and left out, as their mail was before the block.
        expect(await work("s2")).toMatchObject({ status: "done" });
        expect(await savedIds()).toEqual(["s1"]);
        await stillGone();
        expect(model.complete).not.toHaveBeenCalled();
      });
      it("leaves alone what the block doesn't cover", async () => {
        await blockedJordan();
        // Sam is on Never track through Settings, where no one is blocked.
        await asA(() => setNeverTrack({ kind: "email", value: "sam@other.org" }));
        const { moveToSpam, run } = check([
          // Arrived before the block, and only read now.
          later("old", fromJordan, { sentAt: "2026-10-01T18:00:00.000Z" }),
          // From someone else, with Jordan copied.
          later("copied", "Ana Ruiz <ana@leadflow.io>", {}, { cc: "jordan@leadflow.io" }),
          // His own email to Jordan.
          later("mine", "Arturo <arturo@goamaru.com>", { labels: ["SENT"] }, { to: "jordan@leadflow.io" }),
          // Gmail's own filter got there first, or he deleted it.
          later("spammed", fromJordan, { labels: ["SPAM"] }),
          later("binned", fromJordan, { labels: ["TRASH"] }),
          // He, or a filter of his, took it out of the Inbox.
          later("filed", fromJordan, { labels: ["Label_7"] }),
          later("listed", "Sam Lee <sam@other.org>"),
        ]);
        const result = await run();
        expect(result.processed).toBe(7);
        expect(moveToSpam).not.toHaveBeenCalled();
        expect(result.run?.counts).not.toHaveProperty("spam_moved");
        // The skip of never-tracked mail is as it was: none of it is saved.
        expect(await savedIds()).toEqual(["s1"]);
        await stillGone();
      });
      it("moves only their email when they write into someone else's conversation", async () => {
        await blockedJordan();
        // Dana, whom he tracks, wrote; Jordan answered into her conversation.
        const dana = later("d1", "Dana Reyes <dana@brightlab.org>", {
          sentAt: "2026-10-03T08:00:00.000Z",
        });
        const reply = later(
          "d2",
          fromJordan,
          { threadId: "d1" },
          { to: "arturo@goamaru.com, dana@brightlab.org" },
        );
        const { moveToSpam, run } = check([dana, reply]);
        await run();
        expect(moveToSpam.mock.calls).toEqual([["d2"]]);
        // Dana's email is filed and shows; Jordan's is left out of it.
        expect(await savedIds()).toEqual(["d1", "s1"]);
        expect(
          (await asA(() => todayRows())).map((row) => row.external_id),
        ).toEqual(["d1"]);
      });
      it("tries a move Gmail refuses again, and the rest of the run goes on", async () => {
        await blockedJordan();
        const mail = [
          later("s2", fromJordan),
          later("d1", "Dana Reyes <dana@brightlab.org>"),
        ];
        const refuses = vi.fn(async (id: string) => {
          throw Object.assign(new Error(`Backend Error ${id}`), {
            response: { status: 500 },
          });
        });
        const first = await check(mail, refuses).run();
        expect(refuses.mock.calls).toEqual([["s2"]]);
        // The run went on: Dana's email is filed, and Gmail's step worked.
        expect(await savedIds()).toEqual(["d1", "s1"]);
        expect(first.run?.steps.gmail).toEqual({ status: "ok" });
        expect(first.run?.counts).toMatchObject({ source_errors: 1 });
        // Jordan's waits to be tried again, and nothing of it is saved.
        expect(await work("s2")).toEqual({ status: "retry", attempts: 1 });

        // After a few tries it stays in the Inbox, filed and left out as before.
        await pool.query(
          "UPDATE crm_sync_work SET attempts=4,next_attempt_at=now() WHERE user_id=$1 AND external_id='s2'",
          [A],
        );
        const last = await check(mail, refuses).run();
        expect(refuses).toHaveBeenCalledTimes(2);
        expect(await work("s2")).toMatchObject({ status: "done" });
        expect(last.run?.counts).toMatchObject({ spam_move_errors: 1 });
        expect(last.run?.counts).not.toHaveProperty("spam_moved");
        expect(await savedIds()).toEqual(["d1", "s1"]);
        // And it asks nothing of him in Needs a look.
        expect(
          (await pool.query("SELECT 1 FROM crm_review_items WHERE user_id=$1", [A]))
            .rowCount,
        ).toBe(0);
      });
      it("waits out Gmail's pause, and moves the email on the next check", async () => {
        await blockedJordan();
        const mail = [later("s2", fromJordan)];
        const paused = vi.fn(async (id: string) => {
          void id;
          throw new GmailQuotaError(600);
        });
        const first = await check(mail, paused).run();
        expect(paused).toHaveBeenCalledTimes(1);
        // Gmail's step waits; the others went on.
        expect(first.run?.steps).toMatchObject({
          gmail: { status: "waiting", code: "GMAIL_QUOTA_EXCEEDED" },
          calendar: { status: "ok" },
        });
        // It stays in the queue as it was, and nothing of it is saved.
        expect(await work("s2")).toEqual({ status: "pending", attempts: 0 });
        expect(await savedIds()).toEqual(["s1"]);

        // However often it has been tried, a pause is never its last try.
        await pool.query(
          "UPDATE crm_sync_work SET attempts=4 WHERE user_id=$1 AND external_id='s2'",
          [A],
        );
        const again = await check(mail, paused).run();
        expect(again.run?.counts).not.toHaveProperty("spam_move_errors");
        expect(await work("s2")).toEqual({ status: "pending", attempts: 4 });
        // Nor is a Google sign-out: it waits for Google to be reconnected.
        const signedOut = vi.fn(async (id: string) => {
          throw Object.assign(new Error(`invalid_grant ${id}`), {
            response: { data: { error: "invalid_grant" } },
          });
        });
        const out = await check(mail, signedOut).run();
        expect(out.run?.steps.gmail).toEqual({
          status: "failed",
          code: "reconnect_google",
        });
        expect(out.run?.counts).not.toHaveProperty("spam_move_errors");
        expect(await work("s2")).toEqual({ status: "pending", attempts: 4 });
        expect(await savedIds()).toEqual(["s1"]);

        const { moveToSpam, run } = check(mail);
        await run();
        expect(moveToSpam.mock.calls).toEqual([["s2"]]);
        expect(await work("s2")).toMatchObject({ status: "done" });
        await stillGone();
      });
      it("moves an email only once: one he takes back out of Spam in Gmail stays out", async () => {
        await blockedJordan();
        const s2 = later("s2", fromJordan);
        const first = check([s2]);
        await first.run();
        expect(first.moveToSpam.mock.calls).toEqual([["s2"]]);

        // He presses Not spam on it in Gmail: it is back in the Inbox, and
        // Gmail's history reports its Spam label gone.
        const rescued = check([s2], undefined, {
          history: async () => ({
            items: [{ id: "s2", version: "h-not-spam" }],
            pageToken: null,
            cursor: "after-rescue",
          }),
        });
        const result = await rescued.run();
        expect(result.processed).toBe(1);
        expect(rescued.moveToSpam).not.toHaveBeenCalled();
        expect(result.run?.counts).not.toHaveProperty("spam_moved");
        // It is still left out of the CRM: they are on Never track.
        expect(await savedIds()).toEqual(["s1"]);

        // Nor is it moved when the whole mailbox is read again, which lists it
        // once more (here, after another entry is removed in Settings).
        await asA(() => setNeverTrack({ kind: "domain", value: "example.org" }));
        await asA(() =>
          setNeverTrack({ kind: "domain", value: "example.org", remove: true }),
        );
        const again = vi.fn(async (id: string) => void id);
        const reread = await asA(() =>
          runCrmSync({
            client: source({
              listMessages: async () => ({ ids: ["s1", "s2"], pageToken: null }),
              message: async (id) => (id === "s2" ? s2 : pitch),
              thread: async (id) => (id === "s2" ? [s2] : [pitch]),
              moveToSpam: again,
            }),
          }),
        );
        expect(reread.processed).toBe(2);
        expect(again).not.toHaveBeenCalled();

        // Their next email is another matter: it goes to Spam.
        const next = check([later("s3", fromJordan)]);
        await next.run();
        expect(next.moveToSpam.mock.calls).toEqual([["s3"]]);
      });
      it("leaves an email he takes out of Spam alone, whoever had put it there", async () => {
        await blockedJordan();
        // Gmail's own filter sent Jordan's next email straight to Spam, so
        // the check had nothing to move, and nothing to remember.
        const filtered = check([later("s2", fromJordan, { labels: ["SPAM"] })]);
        await filtered.run();
        expect(filtered.moveToSpam).not.toHaveBeenCalled();

        // He presses Not spam in Gmail. Its history says the Spam label went,
        // and the email is in the Inbox.
        const s2 = later("s2", fromJordan);
        const rescued = check([s2], undefined, {
          history: async () => ({
            items: [{ id: "s2", version: `${RESTORED_VERSION}h9` }],
            pageToken: null,
            cursor: "after-rescue",
          }),
        });
        const result = await rescued.run();
        expect(result.processed).toBe(1);
        expect(rescued.moveToSpam).not.toHaveBeenCalled();
        expect(result.run?.counts).not.toHaveProperty("spam_moved");

        // That is his answer for good: a later re-read of the whole mailbox,
        // which lists the email again, leaves it too.
        await asA(() => setNeverTrack({ kind: "domain", value: "example.org" }));
        await asA(() =>
          setNeverTrack({ kind: "domain", value: "example.org", remove: true }),
        );
        const again = vi.fn(async (id: string) => void id);
        const reread = await asA(() =>
          runCrmSync({
            client: source({
              listMessages: async () => ({ ids: ["s1", "s2"], pageToken: null }),
              message: async (id) => (id === "s2" ? s2 : pitch),
              thread: async (id) => (id === "s2" ? [s2] : [pitch]),
              moveToSpam: again,
            }),
          }),
        );
        expect(reread.processed).toBe(2);
        expect(again).not.toHaveBeenCalled();
      });
      it("doesn't move their email after Undo, even in a mail check that had already begun", async () => {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        const spam = await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: [],
            block: true,
          }),
        );
        await pool.query(
          "UPDATE crm_never_track SET blocked_at='2026-10-02T00:00:00Z' WHERE user_id=$1",
          [A],
        );
        const dana = later("d1", "Dana Reyes <dana@brightlab.org>");
        const s2 = later("s2", fromJordan);
        // Two emails wait to be filed, Dana's first.
        await pool.query(
          "INSERT INTO crm_sync_work(user_id,source,external_id,source_version,created_at) VALUES($1,'gmail','d1','h-d1',now()-interval '2 seconds'),($1,'gmail','s2','h-s2',now()-interval '1 second')",
          [A],
        );
        const moveToSpam = vi.fn(async (id: string) => void id);
        const order: string[] = [];
        await asA(() =>
          runCrmSync({
            client: source({
              message: async (id) => {
                order.push(id);
                // Dana's email is filed, and the check knows who is blocked.
                // Then, as it turns to Jordan's, he presses Undo.
                if (id === "s2") await undoNeverTrack(spam.undo_id);
                return id === "d1" ? dana : s2;
              },
              thread: async (id) => (id === "d1" ? [dana] : [s2]),
              moveToSpam,
            }),
          }),
        );
        expect(order).toEqual(["d1", "s2"]);
        expect(await list()).toEqual([]);
        expect(moveToSpam).not.toHaveBeenCalled();
      });
      it("leaves their answer to an email he sent them after the block in his Inbox", async () => {
        const conversation = await pitchCard();
        const jordan = await jordanOf(conversation.id);
        // He blocks the whole firm over Jordan's pitch.
        await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [jordan.id],
            domains: ["leadflow.io"],
            block: true,
          }),
        );
        await pool.query(
          "UPDATE crm_never_track SET blocked_at='2026-10-02T00:00:00Z' WHERE user_id=$1",
          [A],
        );
        const fromHim = (id: string, sentAt: string, to: string) =>
          later("" + id, "Arturo <arturo@goamaru.com>", { labels: ["SENT"], sentAt }, { to });
        // Later he writes to Priya, a director there, and she answers.
        const his = fromHim("o1", "2026-10-05T09:00:00.000Z", "Priya Nair <priya@leadflow.io>");
        const hers = later(
          "o2",
          "Priya Nair <priya@leadflow.io>",
          { threadId: "o1", sentAt: "2026-10-06T09:00:00.000Z" },
          { to: "arturo@goamaru.com" },
        );
        // Jordan chases an old conversation, where all Arturo wrote came
        // before the block.
        const old = fromHim("p1", "2026-09-30T09:00:00.000Z", "jordan@leadflow.io");
        const chaser = later("p2", fromJordan, { threadId: "p1" });
        const { moveToSpam, run } = check([his, hers, old, chaser]);
        const result = await run();
        expect(result.processed).toBe(4);
        expect(moveToSpam.mock.calls).toEqual([["p2"]]);
      });
      it("still moves their email in a conversation where he has since written to someone else", async () => {
        await blockedJordan();
        // Dana wrote, he answered her, and then Jordan wrote into it.
        const dana = later("d1", "Dana Reyes <dana@brightlab.org>", {
          sentAt: "2026-10-03T08:00:00.000Z",
        });
        const answer = later(
          "d2",
          "Arturo <arturo@goamaru.com>",
          { threadId: "d1", labels: ["SENT"], sentAt: "2026-10-03T08:30:00.000Z" },
          { to: "Dana Reyes <dana@brightlab.org>" },
        );
        const intruding = later(
          "d3",
          fromJordan,
          { threadId: "d1" },
          { to: "arturo@goamaru.com, dana@brightlab.org" },
        );
        const { moveToSpam, run } = check([dana, answer, intruding]);
        await run();
        expect(moveToSpam.mock.calls).toEqual([["d3"]]);
        expect(await savedIds()).toEqual(["d1", "d2", "s1"]);
      });
      it("covers everyone at a ticked domain, and no one at a domain that only ends alike", async () => {
        const conversation = await pitchCard();
        await asA(() =>
          neverTrackConversation({
            id: conversation.id,
            people: [],
            domains: ["leadflow.io"],
            block: true,
          }),
        );
        await pool.query(
          "UPDATE crm_never_track SET blocked_at='2026-10-02T00:00:00Z' WHERE user_id=$1",
          [A],
        );
        const { moveToSpam, run } = check([
          later("a1", "Ana Ruiz <ana@leadflow.io>"),
          later("l1", "Lee Park <lee@eu.leadflow.io>"),
          later("n1", "Pat Doe <pat@notleadflow.io>"),
        ]);
        await run();
        expect(moveToSpam.mock.calls.map(([id]) => id).sort()).toEqual(["a1", "l1"]);
      });
      it("brings nothing back when the mail check sees the press's own move to Spam", async () => {
        await blockedJordan();
        // Gmail's history says what the press did: the pitch went to Spam.
        const inSpam = { ...pitch, labels: ["SPAM"] };
        const sees = (items: Array<{ id: string; version: string }>) =>
          check([], undefined, {
            history: async () => ({ items, pageToken: null, cursor: "after-spam" }),
            message: async () => inSpam,
            thread: async () => [inSpam],
          });
        const first = sees([{ id: "s1", version: "trashed:h5" }]);
        await first.run();
        // And a check after it, for anything the first sent back to be sorted.
        await sees([]).run();
        expect(first.moveToSpam).not.toHaveBeenCalled();
        // No card for the conversation, Jordan stays out, and the AI isn't
        // asked about an email that is in Spam.
        const rows = await asA(() => todayRows());
        expect(rows.filter((row) => row.kind === "conversation")).toEqual([]);
        expect(await personAt("jordan@leadflow.io")).toMatchObject({
          hidden: true,
          hidden_reason: "never_track",
        });
        expect(model.complete).not.toHaveBeenCalled();
        // Ana was copied and wasn't ticked, so she is in the CRM as before.
        // With her only email gone from the Inbox she reads as never
        // contacted, as anyone does whose only email he deletes.
        expect(rows.map((row) => [row.kind, row.title, row.reason])).toEqual([
          ["person", "Ana Ruiz", "Not contacted yet"],
        ]);
      });
    });
    describe("deleting records", () => {
      async function person(name: string, address: string) {
        const row = await asA(() =>
          createRecord("people", { name, identities: [email(address)] }),
        );
        if (!("id" in row)) throw new Error("Expected a person");
        return row;
      }
      const names = async (kind: RecordKind, filters: RecordFilters = {}) =>
        (await asA(() => listRecords(kind, filters))).items.map((r) => r.name);

      it("takes someone out of People and the pickers, and Undo brings them back as they were", async () => {
        const junk = await person(
          "0100019cbe73f611",
          "0100019cbe73f611@amazonses.com",
        );
        await person("Greg Alvarado", "greg@wideviewcomm.com");
        expect(
          await asA(() => deleteRecords("people", { ids: [junk.id] })),
        ).toEqual({
          deleted: [{ id: junk.id, name: "0100019cbe73f611" }],
          kept: [],
        });
        expect(await names("people")).toEqual(["Greg Alvarado"]);
        expect(await names("people", { q: "0100", basic: true })).toEqual([]);
        expect(await names("people", { includeHidden: true })).toEqual([
          "Greg Alvarado",
        ]);

        expect(
          await asA(() => restoreRecords("people", { ids: [junk.id] })),
        ).toEqual({ restored: [{ id: junk.id, name: "0100019cbe73f611" }] });
        expect(await names("people")).toEqual([
          "0100019cbe73f611",
          "Greg Alvarado",
        ]);
        expect(await asA(() => getRecord("people", junk.id))).toMatchObject({
          identities: [
            { kind: "email", value: "0100019cbe73f611@amazonses.com" },
          ],
        });
      });
      it("keeps a company that still has people or deals, and says what it has", async () => {
        const acme = await asA(() =>
          createRecord("companies", { name: "Acme" }),
        );
        const junk = await asA(() =>
          createRecord("companies", { name: "tldrnewsletter.com" }),
        );
        const ann = await asA(() =>
          createRecord("people", {
            name: "Ann",
            company_id: acme.id,
            identities: [email("ann@gmail.com")],
          }),
        );
        await asA(() =>
          createRecord("deals", { name: "Acme pilot", company_id: acme.id }),
        );
        expect(
          await asA(() =>
            deleteRecords("companies", { ids: [acme.id, junk.id] }),
          ),
        ).toEqual({
          deleted: [{ id: junk.id, name: "tldrnewsletter.com" }],
          kept: [{ id: acme.id, name: "Acme", people: 1, deals: 1 }],
        });
        expect(await names("companies")).toEqual(["Acme"]);
        // Deleted people and deals don't count.
        if (!("id" in ann)) throw new Error("Expected a person");
        await asA(() => deleteRecords("people", { ids: [ann.id] }));
        expect(
          (await asA(() => deleteRecords("companies", { ids: [acme.id] })))
            .kept,
        ).toEqual([{ id: acme.id, name: "Acme", people: 0, deals: 1 }]);
      });
      it("deletes a company whose only people are hidden, and takes them off it", async () => {
        const hidden = await asA(() =>
          resolvePerson({
            name: "0100019cbe73f611",
            identities: [email("0100019cbe73f611@amazonses.com")],
            source: "sync",
          }),
        );
        if (hidden.status !== "created") throw new Error("Expected a person");
        expect(hidden.person.hidden).toBe(true);
        const company = hidden.person.company_id!;
        expect(
          await asA(() => deleteRecords("companies", { ids: [company] })),
        ).toEqual({ deleted: [{ id: company, name: "amazonses.com" }], kept: [] });
        expect((await asA(() => getPerson(hidden.person.id)))?.company_id).toBeNull();
      });
      it("brings a deal back as it was, without moving it up the board", async () => {
        const acme = await asA(() =>
          createRecord("companies", { name: "Acme" }),
        );
        const deal = await asA(() =>
          createRecord("deals", { name: "Acme pilot", company_id: acme.id }),
        );
        const updated = async () =>
          (
            await pool.query("SELECT updated_at FROM crm_deals WHERE id=$1", [
              deal.id,
            ])
          ).rows[0].updated_at;
        const before = await updated();
        await asA(() => deleteRecords("deals", { ids: [deal.id] }));
        await asA(() => restoreRecords("deals", { ids: [deal.id] }));
        expect(await updated()).toEqual(before);
      });
      it("leaves deleted people and deals out of timelines", async () => {
        const acme = await asA(() =>
          createRecord("companies", { name: "Acme" }),
        );
        const [sam, lee] = await Promise.all(
          ["Sam", "Lee"].map(async (name) => {
            const row = await asA(() =>
              createRecord("people", {
                name,
                company_id: acme.id,
                identities: [email(`${name.toLowerCase()}@gmail.com`)],
              }),
            );
            if (!("id" in row)) throw new Error("Expected a person");
            return row;
          }),
        );
        await asA(() =>
          logActivity({
            kind: "call",
            body_text: "Planning call",
            person_ids: [sam.id, lee.id],
          }),
        );
        await asA(() =>
          logActivity({ kind: "note", body_text: "Lee's note", person_ids: [lee.id] }),
        );
        const deal = await asA(() =>
          createRecord("deals", { name: "Acme pilot", company_id: acme.id }),
        );
        await asA(() =>
          moveDeal(deal.id, { stage: "meeting", revision: deal.revision }),
        );
        const entries = async () =>
          (await asA(() => timeline({ kind: "companies", id: acme.id }))).items
            .map((i) => `${i.kind}:${i.people.map((p) => p.name).sort()}`)
            .sort();
        expect(await entries()).toEqual(["call:Lee,Sam", "note:Lee", "stage:"]);
        await asA(() => deleteRecords("people", { ids: [lee.id] }));
        await asA(() => deleteRecords("deals", { ids: [deal.id] }));
        expect(await entries()).toEqual(["call:Sam"]);
      });
      it("still knows a deleted person's address, so their contact card can bring them back", async () => {
        const greg = await person("Greg Alvarado", "greg@wideviewcomm.com");
        await asA(() => deleteRecords("people", { ids: [greg.id] }));
        expect(
          await asA(() => identifyEmail("greg@wideviewcomm.com")),
        ).toMatchObject({
          id: greg.id,
          name: "Greg Alvarado",
          archived_at: expect.any(Date),
        });
      });
      it("says in Needs a look whose deleted record has the address, and brings them back from there", async () => {
        const greg = await person("Greg Alvarado", "greg@wideviewcomm.com");
        await asA(() => deleteRecords("people", { ids: [greg.id] }));
        // Their next email.
        expect(
          (
            await asA(() =>
              resolvePerson({
                name: "Greg Alvarado",
                identities: [email("greg@wideviewcomm.com")],
                source: "sync",
              }),
            )
          ).status,
        ).toBe("review");
        const [item] = (await asA(() => reviews())).items;
        expect(item.deleted_people).toEqual([
          { id: greg.id, name: "Greg Alvarado" },
        ]);
        await expect(
          asA(() => resolveReview(item.id, { action: "create", name: "Greg A" })),
        ).rejects.toMatchObject({
          status: 409,
          message:
            "Greg Alvarado has this address and was deleted. Bring them back instead.",
        });
        await asA(() => restoreRecords("people", { ids: [greg.id] }));
        expect(
          await asA(() =>
            resolveReview(item.id, { action: "attach", person_id: greg.id }),
          ),
        ).toMatchObject({ ok: true, person_id: greg.id });
        expect((await asA(() => reviews())).items).toEqual([]);
      });
      it("lets go of a thread's deal once the deal is deleted, so sorting the thread still works", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        const conversation = (
          await pool.query("SELECT * FROM crm_conversations WHERE user_id=$1", [A])
        ).rows[0];
        const acme = await asA(() =>
          createRecord("companies", { name: "Acme" }),
        );
        const deal = await asA(() =>
          createRecord("deals", { name: "Acme pilot", company_id: acme.id }),
        );
        // Linked by hand, as Add to pipeline and "Which deal is this about?" do.
        await pool.query(
          "UPDATE crm_conversations SET deal_id=$2,deal_link_source='user' WHERE id=$1",
          [conversation.id, deal.id],
        );
        await asA(() => deleteRecords("deals", { ids: [deal.id] }));
        const lease = (await asA(claimSyncLease))!;
        expect(
          await asA(() =>
            applyClassification(
              lease.owner,
              conversation.id,
              conversation.revision,
              {
                is_business: true,
                latest_message_kind: "human",
                relationship: "prospect",
                summary: "m1 asked for a proposal.",
                label: "Proposal",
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
                stage_change: {
                  to_stage: "proposal",
                  reason: "They asked for a proposal.",
                  confidence: "high",
                },
              },
              "after-the-deal-went",
              1,
            ),
          ),
        ).toBe(true);
        expect(
          (
            await pool.query("SELECT deal_id FROM crm_conversations WHERE id=$1", [
              conversation.id,
            ])
          ).rows[0].deal_id,
        ).toBeNull();
      });
      it("touches only your own records, and never brings back someone merged into another", async () => {
        const sam = await person("Sam", "sam@example.org");
        expect(
          await asB(() => deleteRecords("people", { ids: [sam.id] })),
        ).toEqual({ deleted: [], kept: [] });
        expect(await names("people")).toEqual(["Sam"]);
        await asA(() => deleteRecords("people", { ids: [sam.id] }));
        expect(
          await asB(() => restoreRecords("people", { ids: [sam.id] })),
        ).toEqual({ restored: [] });
        expect(await names("people")).toEqual([]);
        await asA(() => restoreRecords("people", { ids: [sam.id] }));

        const twin = await person("Sam Two", "sam2@example.org");
        await asA(() =>
          mergeRecords({ kind: "people", keep_id: sam.id, remove_id: twin.id }),
        );
        expect(
          await asA(() => restoreRecords("people", { ids: [twin.id] })),
        ).toEqual({ restored: [] });
        expect(await names("people")).toEqual(["Sam"]);
      });
      it("keeps a group thread on Today for whoever is left in it, and takes it off when everyone is deleted", async () => {
        await enabled();
        const group = (id: string): SourceMessage => {
          const m = message(id);
          return { ...m, headers: { ...m.headers, cc: "Lee <lee@example.org>" } };
        };
        await asA(() =>
          runCrmSync({
            client: source({
              message: async (id) => group(id),
              thread: async (id) => [group(id)],
            }),
          }),
        );
        const onToday = async () =>
          (await asA(() => todayRows(nextDay)))
            .filter((r) => r.kind === "conversation")
            .map((r) => (r.people ?? []).map((p) => p.name).sort());
        const idOf = async (name: string) =>
          (
            await pool.query(
              "SELECT id FROM crm_people WHERE user_id=$1 AND name=$2",
              [A, name],
            )
          ).rows[0].id;
        expect(await onToday()).toEqual([["Lee", "m1"]]);
        const [m1, lee] = [await idOf("m1"), await idOf("Lee")];

        // Someone you hid keeps the thread off, deleted or not.
        await asA(() => editRecord("people", m1, { hidden: true }));
        expect(await onToday()).toEqual([]);
        await asA(() => deleteRecords("people", { ids: [m1] }));
        expect(await onToday()).toEqual([]);
        await asA(() => restoreRecords("people", { ids: [m1] }));
        await asA(() => editRecord("people", m1, { hidden: false }));
        expect(await onToday()).toEqual([["Lee", "m1"]]);

        // A deleted person just drops out of it.
        await asA(() => deleteRecords("people", { ids: [m1] }));
        expect(await onToday()).toEqual([["Lee"]]);
        await asA(() => deleteRecords("people", { ids: [lee] }));
        expect(await onToday()).toEqual([]);
      });
    });
    it("merges identities and linked history once while preserving separate owners", async () => {
      const a = await asA(() =>
        createRecord("people", {
          name: "One",
          identities: [email("one@gmail.com")],
        }),
      );
      const b = await asA(() =>
        createRecord("people", {
          name: "Two",
          identities: [email("two@gmail.com")],
        }),
      );
      if (!("id" in a) || !("id" in b)) throw new Error("Expected people");
      await asA(() =>
        editRecord("people", b.id, {
          title: "Director",
          notes: "Keep this note",
        }),
      );
      await asA(() =>
        logActivity({
          kind: "call",
          body_text: "Their history",
          person_ids: [b.id],
        }),
      );
      await expect(
        asB(() =>
          mergeRecords({ kind: "people", keep_id: a.id, remove_id: b.id }),
        ),
      ).rejects.toMatchObject({ status: 404 });
      await asA(() =>
        mergeRecords({
          kind: "people",
          keep_id: a.id,
          remove_id: b.id,
          take_from_removed: ["title"],
        }),
      );
      const kept = await asA(() => getRecord("people", a.id));
      expect(kept).toMatchObject({ title: "Director" });
      expect(kept.notes).toContain("Keep this note");
      expect(
        (await asA(() => timeline({ kind: "people", id: a.id }))).total,
      ).toBe(1);
      expect(
        (
          await pool.query("SELECT person_id FROM crm_person_identities")
        ).rows.every((r) => r.person_id === a.id),
      ).toBe(true);
      await expect(
        asA(() =>
          mergeRecords({ kind: "people", keep_id: a.id, remove_id: b.id }),
        ),
      ).rejects.toMatchObject({ status: 404 });
    });
    describe("changing someone's LinkedIn profile or phone", () => {
      const profile = (name: string) => `https://www.linkedin.com/in/${name}`;
      const linkedin = (value: string) => ({
        kind: "linkedin" as const,
        value,
      });
      const phone = (value: string) => ({ kind: "phone" as const, value });
      /** Sam, with an email and the LinkedIn profile they started with. */
      async function sam() {
        const person = await asA(() =>
          createRecord("people", {
            name: "Sam Example",
            identities: [
              email("sam@example.org"),
              linkedin(profile("sam-old")),
            ],
          }),
        );
        if (!("id" in person)) throw new Error("Expected a person");
        return person.id;
      }
      const identitiesOf = async (id: string) =>
        (
          await pool.query(
            "SELECT kind,value FROM crm_person_identities WHERE person_id=$1 ORDER BY kind,value",
            [id],
          )
        ).rows;
      it("swaps their profile for the one you typed, and removes it when the box is cleared", async () => {
        const id = await sam();
        expect(
          await asA(() =>
            changeIdentity(id, {
              kind: "linkedin",
              from: profile("sam-old"),
              to: " linkedin.com/in/Sam-New/ ",
            }),
          ),
        ).toEqual({ value: profile("sam-new") });
        expect(await identitiesOf(id)).toEqual([
          email("sam@example.org"),
          linkedin(profile("sam-new")),
        ]);
        // Saving the profile it already has, typed another way, keeps it.
        await asA(() =>
          changeIdentity(id, {
            kind: "linkedin",
            from: profile("sam-new"),
            to: "https://linkedin.com/in/sam-new",
          }),
        );
        expect(await identitiesOf(id)).toEqual([
          email("sam@example.org"),
          linkedin(profile("sam-new")),
        ]);
        expect(
          await asA(() =>
            changeIdentity(id, {
              kind: "linkedin",
              from: profile("sam-new"),
              to: "  ",
            }),
          ),
        ).toEqual({ value: null });
        expect(await identitiesOf(id)).toEqual([email("sam@example.org")]);
        // With none saved, the one typed is added.
        await asA(() =>
          changeIdentity(id, {
            kind: "linkedin",
            from: null,
            to: "linkedin.com/in/sam-again",
          }),
        );
        expect(await identitiesOf(id)).toEqual([
          email("sam@example.org"),
          linkedin(profile("sam-again")),
        ]);
      });
      it("refuses a link that isn't a profile, or one on someone else's record, and says whose", async () => {
        const id = await sam();
        const jo = await asA(() =>
          createRecord("people", {
            name: "Jo Rivera",
            identities: [linkedin(profile("jo-rivera"))],
          }),
        );
        if (!("id" in jo)) throw new Error("Expected a person");
        const notAProfile = {
          status: 400,
          message: expect.stringContaining("LinkedIn profile link"),
        };
        const jos = {
          status: 409,
          message: expect.stringContaining("Jo Rivera"),
        };
        await expect(
          asA(() =>
            changeIdentity(id, {
              kind: "linkedin",
              from: profile("sam-old"),
              to: "linkedin.com/company/example",
            }),
          ),
        ).rejects.toMatchObject(notAProfile);
        await expect(
          asA(() =>
            changeIdentity(id, {
              kind: "linkedin",
              from: profile("sam-old"),
              to: "https://www.linkedin.com/in/JO-RIVERA",
            }),
          ),
        ).rejects.toMatchObject(jos);
        // Add identity and Add person say the same.
        await expect(
          asA(() => addIdentity(id, linkedin("linkedin.com/in/jo-rivera"))),
        ).rejects.toMatchObject(jos);
        await expect(
          asA(() => addIdentity(id, linkedin("not a link"))),
        ).rejects.toMatchObject(notAProfile);
        await expect(
          asA(() =>
            createRecord("people", {
              name: "Typo",
              identities: [linkedin("linkedin.com/in/")],
            }),
          ),
        ).rejects.toMatchObject(notAProfile);
        expect(await identitiesOf(id)).toEqual([
          email("sam@example.org"),
          linkedin(profile("sam-old")),
        ]);
        expect(await identitiesOf(jo.id)).toEqual([
          linkedin(profile("jo-rivera")),
        ]);
        expect((await pool.query("SELECT id FROM crm_people")).rowCount).toBe(
          2,
        );
      });
      it("removes a phone number the same way", async () => {
        const id = await sam();
        await asA(() => addIdentity(id, phone("(617) 555-0143")));
        await asA(() =>
          changeIdentity(id, { kind: "phone", from: "+16175550143", to: null }),
        );
        expect(await identitiesOf(id)).toEqual([
          email("sam@example.org"),
          linkedin(profile("sam-old")),
        ]);
      });
      it("changes only your own people, and leaves emails alone", async () => {
        const id = await sam();
        await expect(
          asB(() =>
            changeIdentity(id, {
              kind: "linkedin",
              from: profile("sam-old"),
              to: null,
            }),
          ),
        ).rejects.toMatchObject({ status: 404 });
        // Sync files mail by address, so an email can't be taken off here.
        await expect(
          asA(() =>
            changeIdentity(id, {
              kind: "email",
              from: "sam@example.org",
              to: null,
            }),
          ),
        ).rejects.toMatchObject({ name: "ZodError" });
        expect(await identitiesOf(id)).toEqual([
          email("sam@example.org"),
          linkedin(profile("sam-old")),
        ]);
      });
      it("keeps a profile you took off from coming back from their email signature", async () => {
        await enabled();
        await asA(() => runCrmSync({ client: source() }));
        const conv = (await pool.query("SELECT * FROM crm_conversations"))
            .rows[0],
          person = (await pool.query("SELECT * FROM crm_people")).rows[0];
        // The AI read a wrong profile from m1's signature earlier.
        await pool.query(
          "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,'linkedin',$3,'ai_signature')",
          [A, person.id, profile("m1-wrong")],
        );
        const lease = (await asA(claimSyncLease))!;
        const readSignature = (revision: number) =>
          asA(() =>
            applyClassification(
              lease.owner,
              conv.id,
              revision,
              {
                is_business: true,
                latest_message_kind: "human",
                relationship: "prospect",
                summary: "Business conversation",
                label: "Follow up",
                needs_reply: true,
                followup_needed: true,
                cold_pitch: false,
                has_introduction: false,
                wait_until: null,
                wait_reason: null,
                date_needs_review: false,
                not_interested: false,
                people: [
                  {
                    email: "m1@example.org",
                    name: "m1",
                    title: null,
                    phone: "+16175550143",
                    linkedin_url: profile("m1-wrong"),
                    company_name: null,
                  },
                ],
                deal: { deal_id: null, confidence: "low" },
                stage_change: {
                  to_stage: null,
                  reason: null,
                  confidence: "low",
                },
              },
              "after-removal",
              1,
            ),
          );
        await asA(() =>
          changeIdentity(person.id, {
            kind: "linkedin",
            from: profile("m1-wrong"),
            to: null,
          }),
        );
        // An answer worked out before the change is not applied.
        expect(await readSignature(conv.revision)).toBe(false);
        const current = await asA(() => classificationContext(conv.id));
        expect(await readSignature(current.conversation.revision)).toBe(true);
        // The phone in the same signature is taken; the profile isn't.
        expect(await identitiesOf(person.id)).toEqual([
          email("m1@example.org"),
          phone("+16175550143"),
        ]);
      });
    });
    it("commits concurrent KITT approvals once and refuses a stale edit proposal", async () => {
      const input = {
        action: "create",
        record_type: "companies",
        record_id: null,
        fields: { name: "Reviewed company" },
        reason: "Requested",
      };
      const proposed = await asA(() =>
        proposeAction(input, "session1", "request1"),
      );
      expect(
        (await asA(() => proposeAction(input, "session1", "request1"))).id,
      ).toBe(proposed.id);
      await expect(
        asB(() => approveAction(proposed.id, true)),
      ).rejects.toMatchObject({ status: 404 });
      const results = await Promise.all([
        asA(() => approveAction(proposed.id, true)),
        asA(() => approveAction(proposed.id, true)),
      ]);
      expect(results.filter((r) => "replayed" in r && r.replayed)).toHaveLength(
        1,
      );
      const record = (await pool.query("SELECT id FROM crm_companies")).rows;
      expect(record).toHaveLength(1);
      const edit = await asA(() =>
        proposeAction(
          {
            action: "edit",
            record_type: "companies",
            record_id: record[0].id,
            fields: { name: "AI suggestion" },
            reason: "Requested",
          },
          "session1",
          "request2",
        ),
      );
      await asA(() =>
        editRecord("companies", record[0].id, { name: "Later user edit" }),
      );
      await expect(
        asA(() => approveAction(edit.id, true)),
      ).rejects.toMatchObject({ status: 409 });
      expect((await asA(() => getRecord("companies", record[0].id))).name).toBe(
        "Later user edit",
      );
    });
    it("links one relevant deal without AI and keeps other deals' follow-ups separate", async () => {
      await enabled();
      await asA(() => runCrmSync({ client: source() }));
      const person = (await pool.query("SELECT * FROM crm_people")).rows[0];
      const deal = await asA(() =>
        createRecord("deals", { name: "First", company_id: person.company_id }),
      );
      const other = await asA(() =>
        createRecord("deals", { name: "Other", company_id: person.company_id }),
      );
      if (!("id" in deal) || !("id" in other))
        throw new Error("Expected deals");
      await asA(() => linkDealPerson(deal.id, person.id));
      expect(
        (await asA(() => getRecord("deals", deal.id))).followUps,
      ).toHaveLength(1);
      expect(
        (await asA(() => getRecord("deals", other.id))).followUps,
      ).toHaveLength(0);
      // On Other too, their thread stays on First, and nothing asks.
      await asA(() => linkDealPerson(other.id, person.id));
      expect(
        (await pool.query("SELECT deal_id FROM crm_conversations")).rows[0]
          .deal_id,
      ).toBe(deal.id);
      expect(
        (
          await pool.query(
            "SELECT kind FROM crm_review_items WHERE status='open'",
          )
        ).rows,
      ).not.toContainEqual({ kind: "deal_choice" });
      expect(
        (await asA(() => getRecord("deals", other.id))).followUps,
      ).toHaveLength(0);
    });
    it("keeps closed-deal history and includes participants added after a deliberate link", async () => {
      await enabled();
      await asA(() => runCrmSync({ client: source() }));
      const person = (await pool.query("SELECT * FROM crm_people")).rows[0];
      const deal = await asA(() =>
        createRecord("deals", { name: "Pilot", company_id: person.company_id }),
      );
      if (!("revision" in deal)) throw new Error("deal expected");
      await asA(() => linkDealPerson(deal.id, person.id));
      const conversation = (
        await pool.query("SELECT id FROM crm_conversations")
      ).rows[0].id;
      await asA(() => moveDeal(deal.id, { stage: "customer", revision: 1 }));
      await asA(() =>
        withCrmTransaction((c, u) => linkConversationDeal(c, u, conversation)),
      );
      expect(
        (await pool.query("SELECT deal_id FROM crm_conversations")).rows[0]
          .deal_id,
      ).toBe(deal.id);
      const extra = await asA(() =>
        resolvePerson({
          name: "Second person",
          identities: [email("second@example.org")],
          source: "manual",
        }),
      );
      if (extra.status !== "created") throw new Error("person expected");
      await pool.query(
        "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES($1,$2,$3)",
        [A, conversation, extra.person.id],
      );
      await pool.query("UPDATE crm_conversations SET deal_link_source='user'");
      await asA(() =>
        withCrmTransaction((c, u) => linkConversationDeal(c, u, conversation)),
      );
      expect(
        (
          await pool.query(
            "SELECT person_id FROM crm_deal_people WHERE deal_id=$1",
            [deal.id],
          )
        ).rows.map((r) => r.person_id),
      ).toContain(extra.person.id);
      expect(
        (await asA(() => timeline())).items.find((x) => x.kind === "stage")
          ?.deal_id,
      ).toBe(deal.id);
    });
    describe("a person added to or removed from a deal", () => {
      // One message alone in its thread, from `from`, copying in `cc`.
      const mail = (id: string, from: string, cc = ""): SourceMessage => ({
        ...message(id),
        headers: { ...message(id).headers, from, cc },
      });
      const range = (prefix: string, n: number) =>
        Array.from({ length: n }, (_, i) => `${prefix}-${i}`);
      const company = async (name: string) =>
        (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_companies(user_id,name,source) VALUES($1,$2,'manual') RETURNING id",
            [A, name],
          )
        ).rows[0].id;
      // Straight into the table, so a new deal links no thread by itself.
      const deal = async (
        name: string,
        companyId: string,
        stage = "exploring",
      ) =>
        (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_deals(user_id,name,company_id,stage) VALUES($1,$2,$3,$4) RETURNING id",
            [A, name, companyId, stage],
          )
        ).rows[0].id;
      const join = (dealId: string, personId: string) =>
        pool.query(
          "INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) VALUES($1,$2,$3,'involved')",
          [A, dealId, personId],
        );
      const setLink = (
        threads: string[],
        dealId: string | null,
        linkSource: string | null,
      ) =>
        pool.query(
          "UPDATE crm_conversations SET deal_id=$3,deal_link_source=$4 WHERE user_id=$1 AND external_id=ANY($2)",
          [A, threads, dealId, linkSource],
        );
      /** Each thread's deal link, by thread. */
      const links = async () =>
        Object.fromEntries(
          (
            await pool.query(
              "SELECT external_id,deal_id,deal_link_source FROM crm_conversations WHERE user_id=$1",
              [A],
            )
          ).rows.map((r) => [
            r.external_id,
            { deal_id: r.deal_id, deal_link_source: r.deal_link_source },
          ]),
        );
      const each = <T>(threads: string[], value: T) =>
        Object.fromEntries(threads.map((thread) => [thread, value]));
      const peopleOn = async (dealId: string) =>
        (
          await pool.query<{ person_id: string }>(
            "SELECT person_id FROM crm_deal_people WHERE user_id=$1 AND deal_id=$2",
            [A, dealId],
          )
        ).rows
          .map((r) => r.person_id)
          .sort();
      const dealsOf = async (personId: string) =>
        (
          await pool.query<{ deal_id: string }>(
            "SELECT deal_id FROM crm_deal_people WHERE user_id=$1 AND person_id=$2",
            [A, personId],
          )
        ).rows
          .map((r) => r.deal_id)
          .sort();
      /** linkDealPerson, counting the queries it sends under the owner's lock. */
      const countedLink = (dealId: string, personId: string) =>
        asA(() =>
          withCrmTransaction(async (c) => {
            const query = vi.spyOn(c, "query");
            try {
              await linkDealPerson(dealId, personId);
              return query.mock.calls.length;
            } finally {
              query.mockRestore();
            }
          }),
        );
      const worksAt = (personId: string, companyId: string) =>
        pool.query("UPDATE crm_people SET company_id=$2 WHERE id=$1", [
          personId,
          companyId,
        ]);
      /** Open "Which deal is this about?" questions. */
      const questions = async () =>
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM crm_review_items WHERE kind='deal_choice' AND status='open'",
          )
        ).rows[0].n;
      /** A thread's messages as the sync next reads them. */
      const arrives = async (messages: SourceMessage[]) => {
        const lease = (await asA(claimSyncLease))!;
        await asA(() =>
          ingestGmailThread(lease.owner, null, messages, [
            "arturo@goamaru.com",
          ]),
        );
        await asA(() => releaseSyncLease(lease.owner));
      };

      it("Link person brings in their threads on no deal and leaves those on another deal where they are, in a few queries", async () => {
        await enabled();
        const pat = "Pat <pat@example.org>";
        const quinn = "Quinn <quinn@example.org>";
        // Thirty threads of Pat's, by who else is on them and how they are
        // linked before Pat joins Pilot.
        const alone = range("alone", 11); // Pat alone, on no deal
        const withSol = range("sol", 6); // with Sol, who is on no deal
        const withQuinn = range("quinn", 6); // with Quinn, on Renewal by rule
        const chosen = range("chosen", 2); // with Quinn, put on Pilot by hand
        const won = range("won", 2); // with Wren, on last year's won deal
        // Pat alone: on an archived won deal by hand, on it by rule, and on
        // Renewal by the AI.
        const archivedByHand = "archived-hand";
        const archivedByRule = "archived-rule";
        const byAi = "by-ai";
        await asA(() =>
          runCrmSync({
            client: inbox([
              ...[...alone, archivedByHand, archivedByRule, byAi].map((id) =>
                mail(id, pat),
              ),
              ...withSol.map((id) => mail(id, pat, "Sol <sol@example.org>")),
              ...[...withQuinn, ...chosen].map((id) => mail(id, pat, quinn)),
              ...won.map((id) => mail(id, pat, "Wren <wren@example.org>")),
            ]),
          }),
        );
        const [p, sol, q] = await Promise.all(
          ["pat", "sol", "quinn"].map((name) => person(`${name}@example.org`)),
        );
        // The deals are Acme's and nobody here works there, so every
        // candidate comes from the people on a deal.
        const acme = await company("Acme");
        const pilot = await deal("Pilot", acme);
        const renewal = await deal("Renewal", acme);
        const lastYear = await deal("Last year", acme, "customer");
        // Deleted deals, which keep no email: Sol was on Shelved, and Retired
        // was won.
        const shelved = await deal("Shelved", acme);
        const retired = await deal("Retired", acme, "customer");
        await pool.query(
          "UPDATE crm_deals SET archived_at=now() WHERE id=ANY($1)",
          [[shelved, retired]],
        );
        await join(renewal, q.id);
        await join(shelved, sol.id);
        await setLink(withQuinn, renewal, "rule");
        await setLink(chosen, pilot, "user");
        await setLink(won, lastYear, "rule");
        await setLink([archivedByHand], retired, "user");
        await setLink([archivedByRule], retired, "rule");
        await setLink([byAi], renewal, "ai");
        const ids: Record<string, string> = Object.fromEntries(
          (
            await pool.query(
              "SELECT external_id,id FROM crm_conversations WHERE user_id=$1",
              [A],
            )
          ).rows.map((r) => [r.external_id, r.id]),
        );
        expect(Object.keys(ids)).toHaveLength(30);
        // Quinn's first thread already asks which deal it's about; Arturo
        // dismissed the same question about the second.
        await pool.query(
          "INSERT INTO crm_review_items(user_id,kind,source_key,payload,status) VALUES($1,'deal_choice',$2,$3,'open'),($1,'deal_choice',$4,$5,'dismissed')",
          [
            A,
            ids["quinn-0"],
            { conversation_id: ids["quinn-0"], candidate_ids: [renewal] },
            ids["quinn-1"],
            { conversation_id: ids["quinn-1"], candidate_ids: [renewal] },
          ],
        );

        const queries = await countedLink(pilot, p.id);

        expect(await links()).toEqual({
          // Nobody else on these is on another deal that isn't deleted, so
          // they join Pilot (D39): Sol's deal is deleted. A deleted deal
          // keeps nothing, not even a link made by hand.
          ...each([...alone, ...withSol, archivedByHand, archivedByRule], {
            deal_id: pilot,
            deal_link_source: "rule",
          }),
          // Threads already on another deal stay there, by whatever put them
          // there, and nothing asks which deal they're about.
          ...each(withQuinn, { deal_id: renewal, deal_link_source: "rule" }),
          [byAi]: { deal_id: renewal, deal_link_source: "ai" },
          ...each(chosen, { deal_id: pilot, deal_link_source: "user" }),
          ...each(won, { deal_id: lastYear, deal_link_source: "rule" }),
        });
        // The questions are as they were: none new, none changed.
        expect(
          (
            await pool.query(
              "SELECT r.source_key,r.status,r.payload->'candidate_ids' AS candidates FROM crm_review_items r WHERE r.user_id=$1 AND r.kind='deal_choice' ORDER BY r.status DESC",
              [A],
            )
          ).rows,
        ).toEqual([
          { source_key: ids["quinn-0"], status: "open", candidates: [renewal] },
          {
            source_key: ids["quinn-1"],
            status: "dismissed",
            candidates: [renewal],
          },
        ]);
        // The people of each thread it brought in join Pilot.
        expect(await peopleOn(pilot)).toEqual([p.id, sol.id].sort());
        expect(await peopleOn(renewal)).toEqual([q.id]);
        expect(await peopleOn(lastYear)).toEqual([]);
        expect(await peopleOn(retired)).toEqual([]);
        expect(await peopleOn(shelved)).toEqual([sol.id]);
        // A few queries for all thirty, where one thread at a time took four
        // or five each, all while holding the owner's write lock.
        expect(queries).toBeLessThanOrEqual(10);
      });
      it("Remove, taking their emails off: those still about the deal stay, the rest go to their one other deal or none, unasked", async () => {
        await enabled();
        const pat = "Pat <pat@example.org>";
        await asA(() =>
          runCrmSync({
            client: inbox([
              mail("kickoff", pat, "Uma <uma@example.org>"),
              mail("acme-mail", pat, "Zed <zed@example.org>"),
              mail("alone", pat),
              mail("contract", pat),
              mail("with-tess", pat, "Tess <tess@tern.org>"),
              mail(
                "with-two",
                pat,
                "Reed <reed@example.org>, Quinn <quinn@example.org>",
              ),
              mail("with-quinn", pat, "Quinn <quinn@example.org>"),
            ]),
          }),
        );
        const [p, uma, zed, r, q, t] = await Promise.all(
          [
            "pat@example.org",
            "uma@example.org",
            "zed@example.org",
            "reed@example.org",
            "quinn@example.org",
            "tess@tern.org",
          ].map(person),
        );
        const acme = await company("Acme");
        const pilot = await deal("Pilot", acme);
        const renewal = await deal("Renewal", await company("Beta"));
        const expansion = await deal("Expansion", await company("Gamma"));
        // Tern's own deal, which a thread can be about through Tess.
        const tern = await deal("Tern pilot", t.company_id);
        // Zed works at Acme, whose deal Pilot is.
        await worksAt(zed.id, acme);
        await join(pilot, p.id);
        await join(pilot, uma.id);
        await join(renewal, q.id);
        await join(expansion, r.id);
        await setLink(
          ["kickoff", "acme-mail", "alone", "with-tess"],
          pilot,
          "rule",
        );
        await setLink(["contract", "with-two"], pilot, "user");
        // Pilot or Renewal while Pat is on Pilot: on neither.
        await setLink(["with-quinn"], null, null);

        await asA(() => removeDealPerson(pilot, p.id, { keepEmails: false }));

        expect(await links()).toEqual({
          // Uma is still on Pilot.
          kickoff: { deal_id: pilot, deal_link_source: "rule" },
          // Pilot is still the deal of Zed's company.
          "acme-mail": { deal_id: pilot, deal_link_source: "rule" },
          // Nothing else ties these to a deal, even one linked by hand.
          alone: { deal_id: null, deal_link_source: null },
          contract: { deal_id: null, deal_link_source: null },
          // Tess's company has one deal.
          "with-tess": { deal_id: tern, deal_link_source: "rule" },
          // Expansion or Renewal: on neither, and nothing asks.
          "with-two": { deal_id: null, deal_link_source: null },
          // Not on Pilot, so left as it was.
          "with-quinn": { deal_id: null, deal_link_source: null },
        });
        expect(await questions()).toBe(0);
        expect(await peopleOn(pilot)).toEqual([uma.id]);
        // Each thread is judged before any adds its people to a deal: the
        // thread with Tess puts Pat on Tern pilot, and Pat's thread alone,
        // judged after that, would have gone there too.
        expect(await dealsOf(p.id)).toEqual([tern]);
        expect(await peopleOn(tern)).toEqual([p.id, t.id].sort());
      });
      it("Remove, keeping their emails: each stays on the deal for good", async () => {
        await enabled();
        const pat = "Pat <pat@example.org>";
        const alone = mail("alone", pat);
        await asA(() =>
          runCrmSync({
            client: inbox([
              mail("kickoff", pat, "Uma <uma@example.org>"),
              alone,
              mail("contract", pat),
              mail("elsewhere", pat, "Quinn <quinn@example.org>"),
            ]),
          }),
        );
        const [p, uma, q] = await Promise.all(
          ["pat@example.org", "uma@example.org", "quinn@example.org"].map(
            person,
          ),
        );
        const pilot = await deal("Pilot", await company("Acme"));
        const renewal = await deal("Renewal", await company("Beta"));
        await join(pilot, p.id);
        await join(pilot, uma.id);
        await join(renewal, q.id);
        await setLink(["kickoff", "alone"], pilot, "rule");
        await setLink(["contract"], pilot, "user");
        await setLink(["elsewhere"], renewal, "rule");

        await asA(() => removeDealPerson(pilot, p.id, { keepEmails: true }));

        // Kept as if put there by hand, so no later email moves them.
        const kept = { deal_id: pilot, deal_link_source: "user" };
        expect(await links()).toEqual({
          kickoff: kept,
          alone: kept,
          contract: kept,
          // Not on Pilot, so left as it was.
          elsewhere: { deal_id: renewal, deal_link_source: "rule" },
        });
        expect(await peopleOn(pilot)).toEqual([uma.id]);
        // Pat writes again on a kept thread: it stays, without Pat.
        await arrives([
          alone,
          {
            ...mail("alone-again", pat),
            threadId: "alone",
            sentAt: "2026-10-02T14:00:00.000Z",
          },
        ]);
        expect((await links()).alone).toEqual(kept);
        expect(await dealsOf(p.id)).toEqual([]);
      });
      it("Remove from a won deal, taking their emails off: those someone still on it is on stay", async () => {
        await enabled();
        const pat = "Pat <pat@example.org>";
        await asA(() =>
          runCrmSync({
            client: inbox([
              mail("renewal-talk", pat, "Uma <uma@example.org>"),
              mail("thanks", pat),
            ]),
          }),
        );
        const [p, uma] = await Promise.all(
          ["pat@example.org", "uma@example.org"].map(person),
        );
        const lastYear = await deal(
          "Last year",
          await company("Acme"),
          "customer",
        );
        await join(lastYear, p.id);
        await join(lastYear, uma.id);
        await setLink(["renewal-talk", "thanks"], lastYear, "rule");

        await asA(() =>
          removeDealPerson(lastYear, p.id, { keepEmails: false }),
        );

        // A won deal collects no new email, but Uma is still on this one.
        expect(await links()).toEqual({
          "renewal-talk": { deal_id: lastYear, deal_link_source: "rule" },
          thanks: { deal_id: null, deal_link_source: null },
        });
        expect(await peopleOn(lastYear)).toEqual([uma.id]);
      });
      it("someone taken off a deal stays off it, whatever adds people by itself, until Link person", async () => {
        await enabled();
        const pat = "Pat <pat@example.org>";
        const quinn = "Quinn <quinn@example.org>";
        const kickoff = mail("kickoff", pat, quinn);
        const which = mail("which", pat, `${quinn}, Reed <reed@example.org>`);
        await asA(() =>
          runCrmSync({
            client: inbox([
              kickoff,
              which,
              mail("with-sol", pat, "Sol <sol@example.org>"),
              mail("quick", pat),
            ]),
          }),
        );
        const [p, q, sol, r] = await Promise.all(
          [
            "pat@example.org",
            "quinn@example.org",
            "sol@example.org",
            "reed@example.org",
          ].map(person),
        );
        // Pat and Quinn work at Acme, and Pilot is Acme's only deal.
        const acme = await company("Acme");
        const pilot = await deal("Pilot", acme);
        const expansion = await deal("Expansion", await company("Gamma"));
        await worksAt(p.id, acme);
        await worksAt(q.id, acme);
        await join(pilot, p.id);
        await join(pilot, q.id);
        await join(expansion, r.id);
        await setLink(["kickoff", "quick"], pilot, "rule");
        await asA(() => removeDealPerson(pilot, p.id, { keepEmails: false }));
        expect(await peopleOn(pilot)).toEqual([q.id]);
        // Pat's own email isn't Pilot's because Pat works at Acme any more.
        expect((await links()).quick).toEqual({
          deal_id: null,
          deal_link_source: null,
        });
        const later = (id: string, from: string) => ({
          ...mail(id, from),
          sentAt: "2026-10-02T14:00:00.000Z",
        });

        // Quinn replies on the thread with Pat: it stays Pilot's, through
        // Quinn, and its people join Pilot, but not Pat.
        await arrives([kickoff, { ...later("kickoff-2", quinn), threadId: "kickoff" }]);
        expect((await links()).kickoff).toEqual({
          deal_id: pilot,
          deal_link_source: "rule",
        });
        expect(await dealsOf(p.id), "a reply").toEqual([]);
        // Pat writes on their own: Pilot is Acme's deal, but not for Pat's
        // email any more.
        await arrives([later("solo", pat)]);
        expect((await links()).solo).toEqual({
          deal_id: null,
          deal_link_source: null,
        });
        // Sol joins Pilot, and with Sol their thread with Pat, but not Pat.
        await asA(() => linkDealPerson(pilot, sol.id));
        expect((await links())["with-sol"]).toEqual({
          deal_id: pilot,
          deal_link_source: "rule",
        });
        expect(await dealsOf(p.id), "Link person of someone else").toEqual(
          [],
        );
        // Quinn is on Pilot and Reed on Expansion: the next email asks, and
        // the answer puts the thread's people on Pilot, but not Pat.
        await arrives([which, { ...later("which-2", pat), threadId: "which" }]);
        const asked = (
          await pool.query<{ id: string }>(
            "SELECT id FROM crm_review_items WHERE kind='deal_choice' AND status='open'",
          )
        ).rows;
        expect(asked).toHaveLength(1);
        await asA(() =>
          resolveReview(asked[0].id, { action: "link_deal", deal_id: pilot }),
        );
        expect(await peopleOn(pilot)).toEqual([q.id, sol.id, r.id].sort());
        // A meeting with Pat and Quinn is Pilot's, through Quinn, and its
        // people join Pilot, but not Pat.
        const meeting: SourceEvent = {
          id: "pilot-review",
          version: "v1",
          title: "Pilot review",
          startsAt: new Date(Date.now() + 86400000).toISOString(),
          endsAt: new Date(Date.now() + 90000000).toISOString(),
          status: "confirmed",
          organizer: "arturo@goamaru.com",
          organizerSelf: true,
          selfResponse: "accepted",
          attendees: ["pat@example.org", "quinn@example.org"].map((email) => ({
            email,
            name: email,
            self: false,
            resource: false,
            response: "accepted" as const,
          })),
        };
        await asA(() =>
          runCrmSync({
            client: source({
              listMessages: async () => ({ ids: [], pageToken: null }),
              calendarPage: async () => ({
                events: [meeting],
                pageToken: null,
                cursor: "meeting-token",
              }),
              event: async () => meeting,
            }),
          }),
        );
        expect(
          (await pool.query("SELECT deal_id FROM crm_meetings")).rows,
        ).toEqual([{ deal_id: pilot }]);
        expect(await dealsOf(p.id), "a meeting").toEqual([]);

        // Link person puts Pat back, and Pat's own email comes to Pilot again.
        await asA(() => linkDealPerson(pilot, p.id));
        expect(await dealsOf(p.id)).toEqual([pilot]);
        expect((await links()).solo).toEqual({
          deal_id: pilot,
          deal_link_source: "rule",
        });
        expect(
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM crm_deal_removed_people",
            )
          ).rows[0].n,
        ).toBe(0);
      });
      it("a thread Remove moves to another deal doesn't put back someone taken off that one", async () => {
        await enabled();
        await asA(() =>
          runCrmSync({
            client: inbox([
              mail("with-tess", "Pat <pat@example.org>", "Tess <tess@tern.org>"),
            ]),
          }),
        );
        const [p, t] = await Promise.all(
          ["pat@example.org", "tess@tern.org"].map(person),
        );
        const pilot = await deal("Pilot", await company("Acme"));
        const tern = await deal("Tern pilot", t.company_id);
        await join(pilot, p.id);
        await join(tern, p.id);
        await asA(() => removeDealPerson(tern, p.id, { keepEmails: false }));
        await setLink(["with-tess"], pilot, "rule");

        await asA(() => removeDealPerson(pilot, p.id, { keepEmails: false }));

        expect((await links())["with-tess"]).toEqual({
          deal_id: tern,
          deal_link_source: "rule",
        });
        expect(await peopleOn(tern)).toEqual([t.id]);
      });
      it("Remove leaves a deal that's with people, not a company, at least one of them", async () => {
        await enabled();
        await asA(() =>
          runCrmSync({
            client: inbox([
              mail("coaching", "Talia <talia@example.org>", "Ben <ben@example.org>"),
            ]),
          }),
        );
        const [talia, ben] = await Promise.all(
          ["talia@example.org", "ben@example.org"].map(person),
        );
        const coaching = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_deals(user_id,name,stage) VALUES($1,'Coaching','exploring') RETURNING id",
            [A],
          )
        ).rows[0].id;
        await join(coaching, talia.id);
        await join(coaching, ben.id);

        await asA(() =>
          removeDealPerson(coaching, ben.id, { keepEmails: true }),
        );
        await expect(
          asA(() => removeDealPerson(coaching, talia.id, { keepEmails: true })),
        ).rejects.toMatchObject({ status: 400 });
        expect(await peopleOn(coaching)).toEqual([talia.id]);
      });
      it("merging two people keeps them off a deal either was taken off", async () => {
        await enabled();
        const kickoff = mail(
          "kickoff",
          "Pat <pat@example.org>",
          "Quinn <quinn@example.org>, Pat Lee <pat.lee@example.org>",
        );
        await asA(() => runCrmSync({ client: inbox([kickoff]) }));
        const [p, lee, q] = await Promise.all(
          ["pat@example.org", "pat.lee@example.org", "quinn@example.org"].map(
            person,
          ),
        );
        const pilot = await deal("Pilot", await company("Acme"));
        await join(pilot, p.id);
        await join(pilot, q.id);
        await setLink(["kickoff"], pilot, "rule");
        await asA(() => removeDealPerson(pilot, p.id, { keepEmails: false }));

        // Pat Lee is the same person: Pat's record goes into theirs.
        await asA(() =>
          mergeRecords({ kind: "people", keep_id: lee.id, remove_id: p.id }),
        );
        await arrives([
          kickoff,
          {
            ...mail("kickoff-2", "Quinn <quinn@example.org>"),
            threadId: "kickoff",
            sentAt: "2026-10-02T14:00:00.000Z",
          },
        ]);
        expect(await peopleOn(pilot)).toEqual([q.id]);
      });
      it("Link person decides again a thread linked by hand to a deleted deal", async () => {
        await enabled();
        await asA(() =>
          runCrmSync({
            client: inbox([mail("sol-chose", "Sol <sol@example.org>")]),
          }),
        );
        const sol = await person("sol@example.org");
        const acme = await company("Acme");
        const pilot = await deal("Pilot", acme);
        const old = await deal("Old pilot", acme);
        // Arturo put the thread on Old pilot by hand, then deleted it.
        await setLink(["sol-chose"], old, "user");
        await asA(() => deleteRecords("deals", { ids: [old] }));

        // Putting Sol on Pilot decides Sol's thread: Pilot is its only deal.
        await asA(() => linkDealPerson(pilot, sol.id));

        // A deleted deal keeps nothing, not even a link made by hand.
        expect(await links()).toEqual({
          "sol-chose": { deal_id: pilot, deal_link_source: "rule" },
        });
        expect(await peopleOn(old)).toEqual([]);
      });
      it("Link person says how many earlier conversations joined, and whether new email joins the deal on its own", async () => {
        await enabled();
        const pat = "Pat <pat@example.org>";
        await asA(() =>
          runCrmSync({
            client: inbox([mail("first", pat), mail("second", pat)]),
          }),
        );
        const p = await person("pat@example.org");
        const acme = await company("Acme");
        const pilot = await deal("Pilot", acme);
        // A workshop with one amount, won: no email joins it on its own, so
        // none of Pat's comes along.
        const workshop = await deal("Workshop", acme, "customer");
        expect(await asA(() => linkDealPerson(workshop, p.id))).toEqual({
          ok: true,
          linked: 0,
          collects: false,
        });
        expect(await links()).toEqual(
          each(["first", "second"], { deal_id: null, deal_link_source: null }),
        );
        // Pat is on Workshop now, so their earlier email is Workshop's as much
        // as Pilot's, and none of it joins Pilot either (D39).
        expect(await asA(() => linkDealPerson(pilot, p.id))).toEqual({
          ok: true,
          linked: 0,
          collects: true,
        });
        // Taken off Workshop by hand, Pat's email is Pilot's alone.
        await asA(() => removeDealPerson(workshop, p.id, { keepEmails: true }));
        expect(await asA(() => linkDealPerson(pilot, p.id))).toEqual({
          ok: true,
          linked: 2,
          collects: true,
        });
        // Linked again: their email is on the deal already.
        expect(await asA(() => linkDealPerson(pilot, p.id))).toEqual({
          ok: true,
          linked: 0,
          collects: true,
        });
      });
    });
    it("links a calendar meeting to its single matching opportunity", async () => {
      await enabled();
      await asA(() => runCrmSync({ client: source() }));
      const person = (await pool.query("SELECT * FROM crm_people")).rows[0];
      const deal = await asA(() =>
        createRecord("deals", { name: "Pilot", company_id: person.company_id }),
      );
      if (!("id" in deal)) throw new Error("deal expected");
      await asA(() => linkDealPerson(deal.id, person.id));
      const event: SourceEvent = {
        id: "affinity",
        version: "v1",
        title: "Pilot meeting",
        startsAt: new Date(Date.now() + 86400000).toISOString(),
        endsAt: new Date(Date.now() + 90000000).toISOString(),
        status: "confirmed",
        organizer: "arturo@goamaru.com",
        organizerSelf: true,
        selfResponse: "accepted",
        attendees: [
          {
            email: "m1@example.org",
            name: "m1",
            self: false,
            resource: false,
            response: "accepted",
          },
        ],
      };
      await asA(() =>
        runCrmSync({
          client: source({
            calendarPage: async () => ({
              events: [event],
              pageToken: null,
              cursor: "meeting-token",
            }),
            event: async () => event,
          }),
        }),
      );
      expect(
        (await pool.query("SELECT deal_id FROM crm_meetings")).rows[0].deal_id,
      ).toBe(deal.id);
      expect(
        (
          await asA(() =>
            timeline({ kind: "deals", id: deal.id, period: "upcoming" }),
          )
        ).items.some((x) => x.kind === "meeting"),
      ).toBe(true);
    });
    it("never-track hides existing follow-ups; removal brings them back and re-reads the mailbox", async () => {
      await enabled();
      await asA(() => runCrmSync({ client: source() }));
      const sorted = (await pool.query("SELECT ai_status FROM crm_conversations"))
        .rows[0].ai_status;
      await asA(() => setNeverTrack({ kind: "domain", value: "example.org" }));
      expect((await asA(() => todayRows(nextDay))).length).toBe(0);
      await asA(() =>
        setNeverTrack({ kind: "domain", value: "example.org", remove: true }),
      );
      // Rules-only sorting had made the conversation business, so m1 shows again.
      expect(
        (await pool.query("SELECT hidden,hidden_reason FROM crm_people")).rows[0],
      ).toEqual({ hidden: false, hidden_reason: null });
      // Mail Motion skipped while the domain was never-tracked is read again.
      expect(
        (
          await pool.query(
            "SELECT gmail_history_id,backfill_status FROM crm_sync_state",
          )
        ).rows[0],
      ).toMatchObject({
        gmail_history_id: null,
        backfill_status: "not_started",
      });
      expect(
        (await pool.query("SELECT ai_status,hidden FROM crm_conversations"))
          .rows[0],
      ).toEqual({ ai_status: sorted, hidden: false });
      expect((await asA(() => todayRows(nextDay))).length).toBe(1);
    });
    it("reconciles Calendar 410 only after the replacement snapshot completes", async () => {
      await enabled();
      const event: SourceEvent = {
        id: "old-event",
        version: "1",
        title: "Old meeting",
        startsAt: "2026-09-01T14:00:00Z",
        endsAt: "2026-09-01T15:00:00Z",
        status: "confirmed",
        organizer: "arturo@goamaru.com",
        organizerSelf: true,
        selfResponse: "accepted",
        attendees: [
          {
            email: "m1@example.org",
            name: "m1",
            self: false,
            resource: false,
            response: "accepted",
          },
        ],
      };
      await asA(() =>
        runCrmSync({
          client: source({
            calendarPage: async () => ({
              events: [event],
              pageToken: null,
              cursor: "old-token",
            }),
            event: async () => event,
          }),
        }),
      );
      const calls: Array<string | null> = [];
      await asA(() =>
        runCrmSync({
          client: source({
            calendarPage: async ({ cursor }) => {
              calls.push(cursor);
              if (cursor)
                throw Object.assign(new Error("expired"), { code: 410 });
              return { events: [], pageToken: null, cursor: "new-token" };
            },
          }),
        }),
      );
      expect(calls).toEqual(["old-token", null]);
      expect(
        (await pool.query("SELECT eligible FROM crm_meetings")).rows[0]
          .eligible,
      ).toBe(false);
      expect(
        (await pool.query("SELECT status FROM crm_followup_actions")).rows[0]
          .status,
      ).toBe("cancelled");
    });
    it("rejects stale classification and preserves human edits and seven-day stage guards", async () => {
      await enabled();
      await asA(() => runCrmSync({ client: source() }));
      const conv = (await pool.query("SELECT * FROM crm_conversations"))
          .rows[0],
        person = (await pool.query("SELECT * FROM crm_people")).rows[0];
      const lease = (await asA(claimSyncLease))!;
      const value: Classification = {
        is_business: true,
        latest_message_kind: "human",
        relationship: "prospect",
        summary: "Business conversation",
        label: "Follow up",
        needs_reply: true,
        followup_needed: true,
        cold_pitch: false,
        has_introduction: false,
        wait_until: null,
        wait_reason: null,
        date_needs_review: false,
        not_interested: false,
        people: [
          {
            email: "m1@example.org",
            name: "m1",
            title: "AI title",
            phone: null,
            linkedin_url: null,
            company_name: null,
          },
        ],
        deal: { deal_id: null, confidence: "low" },
        stage_change: {
          to_stage: "proposal",
          reason: "Asked for pricing",
          confidence: "high",
        },
      };
      await asA(() =>
        editRecord("people", person.id, {
          title: "User title",
          relationship: "customer",
        }),
      );
      expect(
        await asA(() =>
          applyClassification(
            lease.owner,
            conv.id,
            conv.revision,
            value,
            "old",
            1,
          ),
        ),
      ).toBe(false);
      const deal = await asA(() =>
        createRecord("deals", { name: "Deal", company_id: person.company_id }),
      );
      if (!("revision" in deal)) throw new Error("Expected deal");
      await asA(() => linkDealPerson(deal.id, person.id));
      await asA(() =>
        moveDeal(deal.id, { stage: "meeting", revision: deal.revision + 1 }),
      );
      const current = await asA(() => classificationContext(conv.id));
      expect(
        await asA(() =>
          applyClassification(
            lease.owner,
            conv.id,
            current.conversation.revision,
            value,
            "current",
            1,
          ),
        ),
      ).toBe(true);
      expect(await asA(() => getRecord("people", person.id))).toMatchObject({
        title: "User title",
        relationship: "customer",
      });
      expect(await asA(() => getRecord("deals", deal.id))).toMatchObject({
        stage: "meeting",
      });
      await pool.query(
        "UPDATE crm_deals SET stage_user_changed_at=now()-interval '8 days',stage_evidence_at='2026-10-05' WHERE id=$1",
        [deal.id],
      );
      const historical = await asA(() =>
        withCrmTransaction((c, u) =>
          moveStageInTransaction(c, u, deal.id, "proposal", null, {
            sourceKey: "old-source",
            conversationId: conv.id,
            at: "2026-10-01",
            reason: "Old evidence",
          }),
        ),
      );
      expect(historical.changed).toBe(false);
    });
    it("keeps completed meeting recaps closed on calendar replay and carries drafts into Today", async () => {
      await enabled();
      const event: SourceEvent = {
        id: "recap-event",
        version: "1",
        title: "Recap test",
        startsAt: "2026-09-01T14:00:00Z",
        endsAt: "2026-09-01T15:00:00Z",
        status: "confirmed",
        organizer: "arturo@goamaru.com",
        organizerSelf: true,
        selfResponse: "accepted",
        attendees: [
          {
            email: "m1@example.org",
            name: "m1",
            self: false,
            resource: false,
            response: "accepted",
          },
        ],
      };
      const fake = source({
        calendarPage: async () => ({
          events: [event],
          pageToken: null,
          cursor: "token",
        }),
        event: async () => event,
        draftPage: async () => ({
          items: [{ id: "ready", to: "m1@example.org" }],
          pageToken: null,
        }),
      });
      await asA(() => runCrmSync({ client: fake }));
      const recap = (await pool.query("SELECT id FROM crm_followup_actions"))
        .rows[0];
      const action = await asA(() =>
        followupAction({ kind: "meeting", id: recap.id, action: "handled" }),
      );
      await asA(() => runCrmSync({ client: fake }));
      expect(
        (await pool.query("SELECT status FROM crm_followup_actions")).rows[0]
          .status,
      ).toBe("done");
      expect(
        (await asA(todayRows)).find((r) => r.kind === "conversation")
          ?.draft_ids,
      ).toEqual(["ready"]);
      // Calendar replay increments the recap version; an older undo cannot revive it.
      await expect(
        asA(() => undoFollowup(action.undo_id)),
      ).rejects.toMatchObject({ status: 409 });
    });
    it("fills owned templates with explicit missing fields and refuses cross-owner data", async () => {
      await pool.query("UPDATE users SET name='Arturo' WHERE id=$1", [A]);
      const person = await asA(() =>
        createRecord("people", {
          name: "Sam Example",
          identities: [email("sam@gmail.com")],
        }),
      );
      if (!("id" in person)) throw new Error("Expected person");
      const template = await asA(() =>
        saveTemplate({
          name: "Intro",
          subject: "Hello {{first_name}}",
          body: "At {{company}}. From {{your_name}}",
        }),
      );
      expect(
        await asA(() => renderTemplate(template.id, person.id)),
      ).toMatchObject({
        to: "sam@gmail.com",
        subject: "Hello Sam",
        body: "At . From Arturo",
        missing: ["company"],
      });
      await expect(
        asB(() => renderTemplate(template.id, person.id)),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        asA(() =>
          saveTemplate({ name: "Bad", subject: "", body: "{{password}}" }),
        ),
      ).rejects.toThrow("Unknown template");
    });
    it("requires proactive opt-in and fences late summary writes after a job lease is replaced", async () => {
      await asA(() => createRecord("companies", { name: "Public company" }));
      expect(await asA(queueProactiveJobs)).toBe(0);
      await asA(() => updateCrmSettings({ proactive_enabled: true }));
      model.complete.mockImplementation(
        async (_m, _n, _s, _signal, options) => {
          await options.onUsage({
            input_tokens: 100,
            output_tokens: 50,
            total_tokens: 150,
          });
          await pool.query(
            "UPDATE crm_agent_runs SET lock_owner=$1,lock_until=now()+interval '6 minutes' WHERE status='running'",
            [B],
          );
          return { value: { summary: "Stale worker text" } };
        },
      );
      expect(await asA(() => processProactiveJobs(Date.now() + 20000))).toEqual(
        { completed: 0 },
      );
      expect(
        (await pool.query("SELECT ai_summary FROM crm_companies")).rows[0]
          .ai_summary,
      ).toBeNull();
      expect(
        (await pool.query("SELECT lock_owner,status FROM crm_agent_runs"))
          .rows[0],
      ).toEqual({ lock_owner: B, status: "running" });
      expect((await asA(usageToday)).attempts).toBe(1);
    });
    describe("Today's dates, recaps and counts", () => {
      const now = new Date("2026-10-15T16:00:00Z");
      const person = async (name: string, address: string) => {
        const id = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_people(user_id,name,normalized_name,hidden,source) VALUES($1,$2,lower($2),false,'sync') RETURNING id",
            [A, name],
          )
        ).rows[0].id;
        await pool.query(
          "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,'email',$3,'sync')",
          [A, id, address],
        );
        return id;
      };
      // You wrote last and expect an answer: with no date of its own, the
      // conversation waits for the first nudge.
      const conversation = async (thread: string, ...people: string[]) => {
        const id = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_conversations(user_id,channel,external_id,subject,ai_status,needs_reply,followup_needed,last_inbound_at,last_outbound_at,human_outbound_count,message_count) VALUES($1,'email',$2,$2,'done',false,true,'2026-10-13T15:00:00Z','2026-10-14T15:00:00Z',1,2) RETURNING id",
            [A, thread],
          )
        ).rows[0].id;
        for (const p of people)
          await pool.query(
            "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES($1,$2,$3)",
            [A, id, p],
          );
        return id;
      };
      const meeting = async (
        key: string,
        endsAt: string,
        eligible: boolean,
        ...people: string[]
      ) => {
        const id = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_meetings(user_id,google_event_id,title,starts_at,ends_at,status,eligible,source_version) VALUES($1,$2,$2,$3::timestamptz-interval '1 hour',$3,'confirmed',$4,'v1') RETURNING id",
            [A, key, endsAt, eligible],
          )
        ).rows[0].id;
        for (const p of people)
          await pool.query(
            "INSERT INTO crm_meeting_people(user_id,meeting_id,person_id) VALUES($1,$2,$3)",
            [A, id, p],
          );
        return id;
      };
      const plan = (
        conversationId: string,
        key: string,
        due: string,
        status = "open",
      ) =>
        pool.query(
          "INSERT INTO crm_followup_actions(user_id,kind,conversation_id,source_key,due_on,status) VALUES($1,'resume_contact',$2,$3,$4,$5)",
          [A, conversationId, key, due, status],
        );
      const rowFor = async (id: string) =>
        (await asA(() => todayRows(now))).find((r) => r.id === id);

      it("dates a conversation by the soonest eligible meeting still ahead with anyone in it", async () => {
        const pat = await person("Pat Lee", "pat@example.org");
        const ria = await person("Ria Shah", "ria@example.org");
        const both = await conversation("t-both", pat, ria);
        const quiet = await conversation(
          "t-quiet",
          await person("Quinn Moss", "quinn@example.org"),
        );
        await meeting("over", "2026-10-14T15:00:00Z", true, pat, ria);
        await meeting("not-tracked", "2026-10-16T15:00:00Z", false, pat);
        await meeting("pat-next", "2026-10-22T15:00:00Z", true, pat);
        await meeting("ria-next", "2026-10-19T15:00:00Z", true, ria);
        await meeting("pat-weekly", "2026-10-29T15:00:00Z", true, pat);
        expect(await rowFor(both)).toMatchObject({
          bucket: "coming_up",
          reason: "Meeting scheduled",
          due_on: "2026-10-19",
        });
        expect(await rowFor(quiet)).toMatchObject({
          reason: "Follow-up 1 of 3",
          due_on: "2026-10-20",
        });
      });

      // Everyone with a meeting ahead dates all their conversations by it, so
      // a busy calendar can fill Upcoming's first page with meetings alone.
      it("lists the next business day's follow-ups however many meetings come first", async () => {
        const kit = await person("Kit Ray", "kit@example.org");
        for (let i = 0; i < 51; i++)
          await conversation(`t-a-kit-${String(i).padStart(2, "0")}`, kit);
        await meeting("kit-today", "2026-10-15T20:00:00Z", true, kit);
        const followup = await conversation(
          "t-z-friday",
          await person("Zoe Park", "zoe@example.org"),
        );
        await plan(followup, "friday", "2026-10-16");
        // A meeting that day is one of Upcoming's lines, not a card.
        const lee = await person("Lee Wu", "lee@example.org");
        await conversation("t-lee", lee);
        await meeting("lee-friday", "2026-10-16T15:00:00Z", true, lee);

        const overview = await asA(() => todayOverview(now));
        // Kit's 51 conversations are one meeting line; Lee's meeting comes
        // before the follow-up on its day.
        expect(overview.buckets.coming_up.items.map((r) => [r.kind, r.title])).toEqual([
          ["upcoming_meeting", "kit-today"],
          ["upcoming_meeting", "lee-friday"],
          ["conversation", "t-z-friday"],
        ]);
        expect(overview.buckets.coming_up.items[0]).toMatchObject({ conversations_waiting: 51 });
        expect(overview.next_day.day).toBe("2026-10-16");
        expect(overview.next_day.items.map((r) => r.id)).toEqual([followup]);
        expect(overview.next_day.items[0]).toMatchObject({
          bucket: "coming_up",
          reason: "Follow-up scheduled",
          due_on: "2026-10-16",
          people: [expect.objectContaining({ name: "Zoe Park" })],
        });
      });

      it("lists each upcoming meeting once on Upcoming, and counts it once", async () => {
        const kit = await person("Kit Ray", "kit@example.org");
        const ria = await person("Ria Shah", "ria@example.org");
        for (const thread of ["t-kit-1", "t-kit-2", "t-kit-3"]) await conversation(thread, kit);
        await conversation("t-ria", ria);
        // New people stay hidden until they're sorted: still named, and their
        // conversations count. Someone you never track is neither.
        const una = await person("Una Park", "una@example.org");
        const nev = await person("Nev Stone", "nev@example.org");
        await pool.query("UPDATE crm_people SET hidden=true,hidden_reason='unclassified' WHERE id=$1", [una]);
        await pool.query("UPDATE crm_people SET hidden=true,hidden_reason='never_track' WHERE id=$1", [nev]);
        await conversation("t-una", una);
        await conversation("t-nev", nev);
        const coaching = await meeting("kit-coaching", "2026-10-16T15:00:00Z", true, kit, ria, una, nev);
        // A reach-out you planned the same week stays its own line.
        const planned = await conversation(
          "t-planned",
          await person("Sam Kim", "sam@example.org"),
        );
        await plan(planned, "later", "2026-10-21");

        const overview = await asA(() => todayOverview(now));
        const lines = overview.buckets.coming_up.items;
        expect(lines.map((line) => line.kind)).toEqual(["upcoming_meeting", "conversation"]);
        expect(lines[0]).toMatchObject({
          id: coaching,
          title: "kit-coaching",
          bucket: "coming_up",
          due_on: "2026-10-16",
          reason: "Meeting scheduled",
          conversations_waiting: 5,
          meeting: {
            starts_at: "2026-10-16T14:00:00.000Z",
            ends_at: "2026-10-16T15:00:00.000Z",
          },
        });
        expect(lines[0].people?.map((p) => p.name)).toEqual(["Kit Ray", "Ria Shah", "Una Park"]);
        expect(lines[1]).toMatchObject({ id: planned, reason: "Follow-up scheduled" });
        // Upcoming counts the meeting once, on the screen and for the menu.
        expect(overview.counts.coming_up).toBe(2);
        expect(overview.buckets.coming_up.total).toBe(2);
        expect((await asA(() => todayCounts(now))).coming_up).toBe(2);
        expect((await asA(() => todayPage({ bucket: "coming_up" }, now))).items).toHaveLength(2);
        // Home still reads every conversation that waits on it.
        expect(
          (await asA(() => todayRows(now))).filter((r) => r.reason === "Meeting scheduled"),
        ).toHaveLength(5);
      });

      it("dates a conversation by its earliest open planned reach-out", async () => {
        const planned = await conversation(
          "t-planned",
          await person("Sam Kim", "sam@example.org"),
        );
        const missed = await conversation(
          "t-missed",
          await person("Ola Ade", "ola@example.org"),
        );
        await plan(planned, "later", "2026-10-27");
        await plan(planned, "sooner", "2026-10-21");
        await plan(planned, "finished", "2026-10-16", "done");
        await plan(planned, "dropped", "2026-10-17", "cancelled");
        await plan(missed, "missed", "2026-10-09");
        expect(await rowFor(planned)).toMatchObject({
          bucket: "coming_up",
          reason: "Follow-up scheduled",
          due_on: "2026-10-21",
        });
        expect(await rowFor(missed)).toMatchObject({
          bucket: "follow_up",
          reason: "Time to resume contact",
          due_on: "2026-10-09",
        });
      });

      it("closes a meeting recap once you email someone who was there, after it ended", async () => {
        await pool.query("INSERT INTO crm_settings(user_id) VALUES($1)", [A]);
        const pat = await person("Pat Lee", "pat@example.org");
        const ria = await person("Ria Shah", "ria@example.org");
        const chat = await conversation("t-chat", pat, ria);
        const met = await meeting("met", "2026-10-13T15:00:00Z", true, pat);
        const recap = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_followup_actions(user_id,kind,meeting_id,source_key,due_on) VALUES($1,'meeting_recap',$2,'recap-met','2026-10-14') RETURNING id",
            [A, met],
          )
        ).rows[0].id;
        let sentCount = 0;
        const email = (
          at: string,
          to: string[],
          {
            direction = "out",
            kind = "human",
            available = true,
            excluded = null as string | null,
          } = {},
        ) =>
          pool.query(
            "INSERT INTO crm_messages(user_id,conversation_id,channel,external_id,direction,sent_at,from_value,to_values,message_kind,source_available,excluded_reason,source_version) VALUES($1,$2,'email',$3,$4,$5,$6,$7,$8,$9,$10,'v1')",
            [
              A,
              chat,
              `m${++sentCount}`,
              direction,
              at,
              direction === "in" ? "ria@example.org" : "arturo@goamaru.com",
              to,
              kind,
              available,
              excluded,
            ],
          );
        const status = async () =>
          (
            await pool.query(
              "SELECT status FROM crm_followup_actions WHERE id=$1",
              [recap],
            )
          ).rows[0].status;
        // None of these answer it: sent before the meeting ended, written by
        // someone else, to someone who wasn't there, automated, excluded, or
        // gone from Gmail.
        await email("2026-10-13T14:00:00Z", ["pat@example.org"]);
        await email("2026-10-14T12:00:00Z", ["pat@example.org"], {
          direction: "in",
        });
        await email("2026-10-14T12:05:00Z", ["ria@example.org"]);
        await email("2026-10-14T12:10:00Z", ["pat@example.org"], {
          kind: "automated",
        });
        await email("2026-10-14T12:15:00Z", ["pat@example.org"], {
          excluded: "user",
        });
        await email("2026-10-14T12:20:00Z", ["pat@example.org"], {
          available: false,
        });
        expect((await rowFor(recap))?.kind).toBe("meeting");
        expect(await status()).toBe("open");
        await email("2026-10-14T13:00:00Z", ["ria@example.org", "pat@example.org"]);
        expect(await rowFor(recap)).toBeUndefined();
        expect(await status()).toBe("done");
      });

      it("counts Today's buckets for the workspace menu", async () => {
        await pool.query("INSERT INTO crm_settings(user_id) VALUES($1)", [A]);
        const yours = await conversation("t-yours");
        await pool.query(
          "UPDATE crm_conversations SET needs_reply=true,last_inbound_at='2026-10-15T12:00:00Z' WHERE id=$1",
          [yours],
        );
        const unsorted = await conversation("t-unsorted");
        await pool.query(
          "UPDATE crm_conversations SET ai_status='pending',last_inbound_at='2026-10-15T12:00:00Z' WHERE id=$1",
          [unsorted],
        );
        await plan(await conversation("t-due"), "due", "2026-10-09");
        const pat = await person("Pat Lee", "pat@example.org");
        await conversation("t-meeting", pat);
        await meeting("next", "2026-10-19T15:00:00Z", true, pat);
        await person("Nia Cole", "nia@example.org");
        expect(await asA(() => todayCounts(now))).toEqual({
          your_move: 1,
          follow_up: 1,
          coming_up: 1,
          needs_review: 1,
          not_contacted: 1,
        });
      });
    });

    describe("Home's pick", () => {
      const now = new Date("2026-10-21T16:00:00Z");
      const person = async (name: string, address: string) => {
        const id = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_people(user_id,name,normalized_name,hidden,source) VALUES($1,$2,lower($2),false,'sync') RETURNING id",
            [A, name],
          )
        ).rows[0].id;
        await pool.query(
          "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,'email',$3,'sync')",
          [A, id, address],
        );
        return id;
      };
      // A conversation with just the columns a test is about; the rest keep
      // their defaults.
      const conversation = async (key: string, set: Record<string, unknown>) => {
        const columns = Object.keys(set);
        return (
          await pool.query<{ id: string }>(
            `INSERT INTO crm_conversations(user_id,channel,external_id,subject,message_count,${columns.join(",")}) VALUES($1,'email',$2,$2,1,${columns.map((_, n) => `$${n + 3}`).join(",")}) RETURNING id`,
            [A, key, ...Object.values(set)],
          )
        ).rows[0].id;
      };
      const rowFor = async (id: string, at = now) =>
        (await asA(() => todayRows(at))).find((r) => r.id === id);
      // The day before the Oct 20 dates below, those items are still ahead.
      const dayBefore = new Date("2026-10-19T16:00:00Z");

      it("finds a two-day-old request among hundreds of old reminders", async () => {
        // 300 replies they're waiting on and 120 follow-ups, all months old.
        await pool.query(
          `INSERT INTO crm_conversations(user_id,channel,external_id,subject,ai_status,needs_reply,followup_needed,last_inbound_at,message_count)
           SELECT $1,'email','old-ask-'||g,'Old request '||g,'done',true,true,timestamptz '2026-02-02 15:00Z'+g*interval '1 hour',1 FROM generate_series(1,300) g`,
          [A],
        );
        await pool.query(
          `INSERT INTO crm_conversations(user_id,channel,external_id,subject,ai_status,needs_reply,followup_needed,last_outbound_at,human_outbound_count,message_count)
           SELECT $1,'email','old-nudge-'||g,'Old outreach '||g,'done',false,true,timestamptz '2026-03-02 15:00Z'+g*interval '1 hour',1,1 FROM generate_series(1,120) g`,
          [A],
        );
        const jordan = await person("Jordan Ellis", "jordan@example.org");
        const fresh = await conversation("fresh-ask", {
          ai_status: "done",
          needs_reply: true,
          followup_needed: true,
          last_inbound_at: "2026-10-19T18:02:00Z",
          ai_summary: "Jordan needs the workshop agenda and a speaker bio.",
        });
        await pool.query(
          "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES($1,$2,$3)",
          [A, fresh, jordan],
        );
        // Jordan's leads Today's own list too (D37). By due date alone it was
        // the 301st reply, which Today's first page never reached.
        const page = await asA(() => todayPage({ bucket: "your_move" }, now));
        expect(page.items[0].id).toBe(fresh);
        expect(page.nextOffset).toBe(50);
        const { rows, counts } = await asA(() => todayWithCounts(now));
        const home = selectHomeFollowUps(rows, "2026-10-21");
        expect(home.current.map((row) => row.id)).toEqual([fresh]);
        expect(home.current[0]).toMatchObject({
          due_reason: "request",
          came_due_on: "2026-10-19",
        });
        // The row carries when they wrote, as the database has it.
        expect(new Date(home.current[0].last_inbound_at!).toISOString()).toBe(
          "2026-10-19T18:02:00.000Z",
        );
        expect(home.older).toBe(420);
        expect(counts.your_move + counts.follow_up).toBe(421);
      });

      it("brings a snoozed reply back as your reminder", async () => {
        // They wrote in August and you snoozed it two days later; the snooze
        // ended yesterday.
        const snoozed = await conversation("snoozed-ask", {
          ai_status: "done",
          needs_reply: true,
          followup_needed: true,
          last_inbound_at: "2026-08-01T15:00:00Z",
          snoozed_at: "2026-08-03T15:00:00Z",
          snoozed_until: "2026-10-20",
        });
        expect(await rowFor(snoozed)).toMatchObject({
          bucket: "your_move",
          due_reason: "reminder",
          came_due_on: "2026-10-20",
        });
        const before = await rowFor(snoozed, dayBefore);
        expect(before).toMatchObject({ bucket: "coming_up" });
        expect(before).not.toHaveProperty("came_due_on");
      });

      it("shows a new email Motion hasn't sorted yet", async () => {
        const unsorted = await conversation("new-email", {
          ai_status: "pending",
          needs_reply: null,
          followup_needed: null,
          last_inbound_at: "2026-10-21T13:00:00Z",
        });
        expect(await rowFor(unsorted)).toMatchObject({
          bucket: "needs_review",
          due_reason: "unsorted",
          came_due_on: "2026-10-21",
        });
      });

      it("dates a moved meeting recap by the day you moved it to", async () => {
        const met = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_meetings(user_id,google_event_id,title,starts_at,ends_at,status,eligible,source_version) VALUES($1,'kickoff','Kickoff call','2026-10-01T14:00:00Z','2026-10-01T15:00:00Z','confirmed',true,'v1') RETURNING id",
            [A],
          )
        ).rows[0].id;
        const pat = await person("Pat Lee", "pat@example.org");
        await pool.query(
          "INSERT INTO crm_meeting_people(user_id,meeting_id,person_id) VALUES($1,$2,$3)",
          [A, met, pat],
        );
        // Due the day after the meeting at first; you moved it to Oct 20.
        const recap = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_followup_actions(user_id,kind,meeting_id,source_key,due_on) VALUES($1,'meeting_recap',$2,'recap-kickoff','2026-10-20') RETURNING id",
            [A, met],
          )
        ).rows[0].id;
        expect(await rowFor(recap)).toMatchObject({
          kind: "meeting",
          bucket: "follow_up",
          due_reason: "reminder",
          came_due_on: "2026-10-20",
        });
        const before = await rowFor(recap, dayBefore);
        expect(before).toMatchObject({ bucket: "coming_up" });
        expect(before).not.toHaveProperty("came_due_on");
      });

      // getRecord and listRecords read the real clock, so these seed relative
      // to it. Every gap is wide enough that no calendar edge moves an item
      // across the two-week mark.
      describe("the record header and the records list", () => {
        const daysAgo = (days: number) =>
          new Date(Date.now() - days * 86_400_000).toISOString();
        const thread = async (
          personId: string,
          key: string,
          set: Record<string, unknown>,
        ) => {
          const id = await conversation(key, { ai_status: "done", ...set });
          await pool.query(
            "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) VALUES($1,$2,$3)",
            [A, id, personId],
          );
          return id;
        };
        // They wrote at `wrote` and you owe a reply: due the next business day.
        const request = (personId: string, key: string, wrote: string) =>
          thread(personId, key, {
            needs_reply: true,
            followup_needed: true,
            last_inbound_at: wrote,
          });
        const dueAfter = (wrote: string) =>
          businessDays(dayInNewYork(wrote), 1);
        // The conversations in the order the record's header lists them.
        const header = async (id: string, kind: RecordKind = "people") =>
          (await asA(() => getRecord(kind, id))).followUps.map((row) => row.id);
        // The record's row in the records list.
        const listed = async (id: string, kind: RecordKind = "people") =>
          (await asA(() => listRecords(kind, { ids: [id] }))).items[0];
        // A company with these people at it.
        const company = async (name: string, ...members: string[]) => {
          const id = (
            await pool.query<{ id: string }>(
              "INSERT INTO crm_companies(user_id,name,source) VALUES($1,$2,'manual') RETURNING id",
              [A, name],
            )
          ).rows[0].id;
          await pool.query(
            "UPDATE crm_people SET company_id=$2 WHERE user_id=$1 AND id=ANY($3::uuid[])",
            [A, id, members],
          );
          return id;
        };

        it("heads a person's record with their newest request, not their oldest", async () => {
          const riley = await person("Riley Chen", "riley@example.org");
          const old = await request(riley, "riley-old", daysAgo(237));
          const wrote = daysAgo(2);
          const recent = await request(riley, "riley-recent", wrote);
          expect(await header(riley)).toEqual([recent, old]);
          // The list says the same: this person's row is the newer request.
          expect(await listed(riley)).toMatchObject({
            followup_status: "your_move",
            next_followup: dueAfter(wrote),
          });
        });

        it("opens Replies on the longest wait of the last two weeks, with older replies after it", async () => {
          // Today's own list, in Home's order (D37): by due date alone it
          // opened on the stalest email.
          const jo = await person("Jo Park", "jo@example.org");
          const stale = await request(jo, "jo-280", daysAgo(280));
          const old = await request(jo, "jo-51", daysAgo(51));
          const nine = await request(jo, "jo-9", daysAgo(9));
          const twelve = await request(jo, "jo-12", daysAgo(12));
          const mine = new Set([stale, old, nine, twelve]);
          const replies = (
            await asA(() => todayPage({ bucket: "your_move" }))
          ).items
            .map((row) => row.id)
            .filter((id) => mine.has(id));
          expect(replies).toEqual([twelve, nine, old, stale]);
        });

        it("heads a person whose items are all old by the latest one", async () => {
          const casey = await person("Casey Ng", "casey@example.org");
          const older = await request(casey, "casey-200", daysAgo(200));
          const wrote = daysAgo(60);
          const newer = await request(casey, "casey-60", wrote);
          expect(await header(casey)).toEqual([newer, older]);
          expect(await listed(casey)).toMatchObject({
            followup_status: "your_move",
            next_followup: dueAfter(wrote),
          });
        });

        it("reads Follow up for someone whose only request is old but has a follow-up due this week", async () => {
          const sage = await person("Sage Rowe", "sage@example.org");
          const old = await request(sage, "sage-old", daysAgo(100));
          // You wrote 8 days ago and heard nothing: the first nudge, 4 business
          // days after, came due in the last few days.
          const sent = daysAgo(8);
          const nudge = await thread(sage, "sage-nudge", {
            needs_reply: false,
            followup_needed: true,
            last_outbound_at: sent,
            human_outbound_count: 1,
          });
          expect(await header(sage)).toEqual([nudge, old]);
          expect(await listed(sage)).toMatchObject({
            followup_status: "follow_up",
            next_followup: businessDays(dayInNewYork(sent), 4),
          });
        });

        it("gives a company's list row the item its header leads with", async () => {
          // The same status: Alex wrote 2 days ago, Blair 237 days ago.
          const alex = await person("Alex Doe", "alex@example.org");
          const blair = await person("Blair Roe", "blair@example.org");
          const wrote = daysAgo(2);
          const alexAsks = await request(alex, "alex-asks", wrote);
          await request(blair, "blair-asks", daysAgo(237));
          const delta = await company("Delta Co", alex, blair);
          expect((await header(delta, "companies"))[0]).toBe(alexAsks);
          expect(await listed(delta, "companies")).toMatchObject({
            followup_status: "your_move",
            next_followup: dueAfter(wrote),
          });
          // Different statuses: Avery's follow-up came due this week, Bailey's
          // request is 100 days old.
          const avery = await person("Avery Lin", "avery@example.org");
          const bailey = await person("Bailey Cho", "bailey@example.org");
          const sent = daysAgo(8);
          const averyNudge = await thread(avery, "avery-nudge", {
            needs_reply: false,
            followup_needed: true,
            last_outbound_at: sent,
            human_outbound_count: 1,
          });
          await request(bailey, "bailey-asks", daysAgo(100));
          const echo = await company("Echo Co", avery, bailey);
          expect((await header(echo, "companies"))[0]).toBe(averyNudge);
          expect(await listed(echo, "companies")).toMatchObject({
            followup_status: "follow_up",
            next_followup: businessDays(dayInNewYork(sent), 4),
          });
        });

        it("finds a company however its name is spaced or punctuated, and by a domain it owns", async () => {
          const found = async (kind: RecordKind, q: string) =>
            (await asA(() => listRecords(kind, { q }))).items
              .map((row) => row.name)
              .sort();
          await company("StoneField, Inc.");
          // The sync names a company after its domain.
          await company("stonefield.org");
          await company("Field Stone");
          const northwind = await company("Northwind");
          await pool.query(
            "INSERT INTO crm_company_domains(user_id,domain,company_id) VALUES($1,'nwtraders.com',$2)",
            [A, northwind],
          );
          expect(await found("companies", "Stone Field")).toEqual(
            ["StoneField, Inc.", "stonefield.org"].sort(),
          );
          // Postgres leaves out the same letters from what is typed as from
          // the name, whatever letters its locale knows.
          await company("L'Oréal Société");
          expect(await found("companies", "L Oréal")).toEqual([
            "L'Oréal Société",
          ]);
          // At least three must be left as Postgres counts them: under the
          // test database's C locale "é" isn't a letter, so "é é é" has none
          // left and finds nothing rather than every name.
          expect(await found("companies", "é é é")).toEqual([]);
          // Too short with its punctuation gone, it is matched as typed: "st."
          // doesn't find every name with "st" in it.
          expect(await found("companies", "st.")).toEqual([]);
          // Typed as one word, it is matched as typed: no "Field Stone".
          expect(await found("companies", "fieldstone")).toEqual([]);
          expect(await found("companies", "nwtraders")).toEqual(["Northwind"]);
          expect(await found("companies", "NWTraders.com")).toEqual([
            "Northwind",
          ]);
          // Another owner's domain finds nothing.
          const theirs = (
            await pool.query<{ id: string }>(
              "INSERT INTO crm_companies(user_id,name,source) VALUES($1,'Contoso','manual') RETURNING id",
              [B],
            )
          ).rows[0].id;
          await pool.query(
            "INSERT INTO crm_company_domains(user_id,domain,company_id) VALUES($1,'contoso.com',$2)",
            [B, theirs],
          );
          expect(await found("companies", "contoso")).toEqual([]);
          // People and deals are searched by name and notes, as they were.
          await person("Stonefield Admin", "admin@stonefield.org");
          await pool.query(
            "INSERT INTO crm_deals(user_id,name,company_id,stage) VALUES($1,'StoneField renewal',$2,'exploring')",
            [A, northwind],
          );
          expect(await found("people", "Stone Field")).toEqual([]);
          expect(await found("people", "stonefield")).toEqual([
            "Stonefield Admin",
          ]);
          expect(await found("deals", "Stone Field")).toEqual([]);
          expect(await found("deals", "stonefield")).toEqual([
            "StoneField renewal",
          ]);
        });
      });
    });

    describe("one set of deal fields", () => {
      // A deal with Acme, typed in Add deal, on the Add to pipeline card of
      // m1's email (m1 <m1@example.org>), or asked of KITT and approved.
      const acme = async () => {
        const company = await asA(() =>
          createRecord("companies", { name: "Acme" }),
        );
        if (!("id" in company)) throw new Error("company expected");
        return company.id as string;
      };
      const addDeal = async (company: string, fields: object) => {
        const deal = await asA(() =>
          createRecord("deals", { ...fields, company_id: company }),
        );
        if (!("id" in deal)) throw new Error("deal expected");
        return deal.id as string;
      };
      const fromEmail = async (company: string, fields: object) =>
        (
          (await asA(() =>
            addEmailToPipeline(
              {
                action_key: crypto.randomUUID(),
                thread_id: "m1",
                people: [{ email: "m1@example.org", name: "m1" }],
                company: { id: company },
                deal: fields,
              },
              { thread: vi.fn(async () => [message("m1")]) },
            ),
          )) as EmailPipelineResult
        ).deal_id;
      const byKitt = async (company: string, fields: object) => {
        const proposed = await asA(() =>
          proposeAction(
            {
              action: "create",
              record_type: "deals",
              record_id: null,
              fields: { ...fields, company_id: company },
              reason: "Asked for it",
            },
            "kitt",
            crypto.randomUUID(),
          ),
        );
        const approved = await asA(() => approveAction(proposed.id, true));
        return (approved as { result: { id: string } }).result.id;
      };
      /** A deal's row as its boxes hold it, and whether its stage is the
       * user's as a hand move makes it (D16). */
      const dealRow = async (id: string) =>
        (
          await pool.query(
            "SELECT name,company_id,stage,pricing,value_cents::int AS value_cents,currency,close_on::text AS close_on,next_step,next_step_on::text AS next_step_on,notes,locked_fields,source,stage_user_changed_at IS NOT NULL AS stage_by_hand,stage_evidence_at IS NOT NULL AS stage_evidence FROM crm_deals WHERE id=$1",
            [id],
          )
        ).rows[0];
      const deals = async () =>
        (await pool.query("SELECT count(*)::int AS n FROM crm_deals")).rows[0]
          .n as number;

      it("makes the same deal from Add deal as from an email's card", async () => {
        const company = await acme();
        const typed = {
          name: "Acme training",
          value_cents: 450000,
          currency: "eur",
          next_step: "Send the invite",
          notes: "Fixed price, in November.",
          stage: "meeting",
        };
        const added = await addDeal(company, typed);
        const carded = await fromEmail(company, typed);
        expect(await dealRow(carded)).toEqual(await dealRow(added));
        expect(await dealRow(carded)).toEqual({
          name: "Acme training",
          company_id: company,
          stage: "meeting",
          pricing: "fixed",
          value_cents: 450000,
          currency: "EUR",
          // Neither writes a date: no form has one now.
          close_on: null,
          next_step: "Send the invite",
          next_step_on: null,
          notes: "Fixed price, in November.",
          locked_fields: [],
          source: "manual",
          stage_by_hand: true,
          stage_evidence: true,
        });
      });

      it("starts a deal in the same stages from Add deal, an email and KITT", async () => {
        const company = await acme();
        const places: Record<string, (fields: object) => Promise<string>> = {
          "Add deal": (fields) => addDeal(company, fields),
          "the email's card": (fields) => fromEmail(company, fields),
          KITT: (fields) => byKitt(company, fields),
        };
        // The stage it starts in; null: refused.
        const table: Array<[object, string | null]> = [
          [{ stage: "meeting" }, "meeting"],
          // Any stage in Settings, however the deal is priced (D34): a
          // customer who paid once, someone to come back to, a no.
          [{ stage: "customer" }, "customer"],
          [{ stage: "customer", pricing: "ongoing" }, "customer"],
          [{ stage: "parked" }, "parked"],
          [{ stage: "not_a_fit" }, "not_a_fit"],
          [{ stage: "parked", pricing: "ongoing" }, "parked"],
          // Not one Settings has.
          [{ stage: "retired" }, null],
          // None picked: the first open stage.
          [{}, "exploring"],
        ];
        for (const [place, make] of Object.entries(places))
          for (const [fields, stage] of table) {
            const said = `${place}: ${JSON.stringify(fields)}`;
            const typed = { name: "Acme pilot", ...fields };
            if (stage) {
              expect((await dealRow(await make(typed))).stage, said).toBe(
                stage,
              );
              continue;
            }
            const before = await deals();
            await expect(make(typed), said).rejects.toMatchObject({
              status: 400,
              message: "Choose one of your configured stages.",
            });
            expect(await deals(), said).toBe(before);
          }
      });

      it.each([
        // An open stage, for comparison: later email joins it on its own.
        ["meeting", "Meeting", true, "prospect"],
        ["customer", "Customer", false, "customer"],
        ["parked", "Parked", false, "prospect"],
        ["not_a_fit", "Not a fit", false, "prospect"],
      ] as const)(
        "starts a one-amount deal at %s from an email, with the email on it",
        async (stage, label, collects, relationship) => {
          const company = await acme();
          const result = (await asA(() =>
            addEmailToPipeline(
              {
                action_key: crypto.randomUUID(),
                thread_id: "m1",
                people: [{ email: "m1@example.org", name: "m1" }],
                company: { id: company },
                deal: { name: "Acme pilot", stage },
              },
              { thread: vi.fn(async () => [message("m1")]) },
            ),
          )) as EmailPipelineResult;
          // The card's notice says later email won't follow when it doesn't
          // collect: one amount at Customer, Parked and Not a fit.
          const deal = {
            id: result.deal_id,
            name: "Acme pilot",
            stage,
            stage_label: label,
            company_name: "Acme",
            collects,
          };
          expect(result).toMatchObject({
            created_deal: true,
            attached: true,
            deal,
          });
          // Picked by you, as a hand move there is.
          expect(await dealRow(result.deal_id)).toMatchObject({
            stage,
            pricing: "fixed",
            stage_by_hand: true,
          });
          // Ticked on the card: Customer on a deal at Customer, else Prospect,
          // as for anyone put by hand on a deal at that stage.
          expect(
            (
              await pool.query(
                "SELECT p.relationship FROM crm_people p JOIN crm_person_identities i ON i.user_id=p.user_id AND i.person_id=p.id WHERE i.kind='email' AND i.value='m1@example.org'",
              )
            ).rows,
          ).toEqual([{ relationship }]);
          // Opened again, the card shows the email in the pipeline at that
          // stage, at Not a fit too, though its lists leave lost deals out.
          const after = await asA(() =>
            emailPipelinePreview({ thread: "m1", emails: ["m1@example.org"] }),
          );
          expect(after.deal).toEqual(deal);
          expect(after.open_deals.map((d) => d.id)).toEqual(
            stage === "not_a_fit" ? [] : [result.deal_id],
          );
        },
      );

      it("keeps a stage picked for a new deal from the AI, as a hand move does, and lets the AI move one left at the first stage", async () => {
        const company = await acme();
        const read = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_conversations(user_id,channel,external_id) VALUES($1,'email','ai-read') RETURNING id",
            [A],
          )
        ).rows[0].id;
        // Read just now: newer than anything the user did.
        const aiMove = (id: string) =>
          asA(() =>
            withCrmTransaction((c, u) =>
              moveStageInTransaction(c, u, id, "trial", null, {
                sourceKey: `ai-read:${id}`,
                conversationId: read,
                at: new Date(Date.now() + 60_000).toISOString(),
                reason: "They asked for a trial",
              }),
            ),
          );
        const picked = [
          await addDeal(company, {
            name: "Picked in Add deal",
            stage: "proposal",
          }),
          await fromEmail(company, {
            name: "Picked on the card",
            stage: "proposal",
          }),
        ];
        const first = [
          await addDeal(company, { name: "Left in Add deal" }),
          await fromEmail(company, {
            name: "Left on the card",
            stage: "exploring",
          }),
        ];
        for (const id of picked) {
          expect(await dealRow(id)).toMatchObject({
            stage: "proposal",
            stage_by_hand: true,
            stage_evidence: true,
          });
          expect((await aiMove(id)).changed).toBe(false);
          expect((await dealRow(id)).stage).toBe("proposal");
        }
        for (const id of first) {
          expect(await dealRow(id)).toMatchObject({
            stage: "exploring",
            stage_by_hand: false,
            stage_evidence: false,
          });
          expect((await aiMove(id)).changed).toBe(true);
          expect((await dealRow(id)).stage).toBe("trial");
        }
      });

      it("an ongoing deal from an email takes its Value as its first rate, as Add deal does", async () => {
        const company = await acme();
        const id = await fromEmail(company, {
          name: "Acme coaching",
          pricing: "ongoing",
          value_cents: 80000,
        });
        expect(await dealRow(id)).toMatchObject({
          pricing: "ongoing",
          value_cents: null,
          locked_fields: ["value_cents"],
        });
        expect(
          (
            await pool.query(
              "SELECT name,amount_cents::int AS amount_cents,unit FROM crm_deal_rates WHERE deal_id=$1",
              [id],
            )
          ).rows,
        ).toEqual([{ name: "Rate", amount_cents: 80000, unit: "flat" }]);
      });

      it("imports an Attio deal whose currency is in small letters", async () => {
        const { results } = await asA(() =>
          importRows({
            source: "attio_deals",
            rows: [
              {
                key: "attio-1",
                name: "Acme renewal",
                company: "Acme",
                value_cents: 120000,
                currency: "usd",
              },
              {
                key: "attio-2",
                name: "Acme pilot",
                company: "Acme",
                currency: " eur ",
              },
            ],
          }),
        );
        expect(results.map((r) => r.status)).toEqual(["imported", "imported"]);
        expect(
          (
            await pool.query(
              "SELECT name,currency FROM crm_deals ORDER BY name",
            )
          ).rows,
        ).toEqual([
          { name: "Acme pilot", currency: "EUR" },
          { name: "Acme renewal", currency: "USD" },
        ]);
      });

      it("Edit deal moves the stage as a hand move does, and never locks it", async () => {
        const company = await acme();
        const id = await addDeal(company, { name: "Acme pilot" });
        const saved = await asA(() =>
          editRecord("deals", id, { stage: "proposal", next_step: "x" }),
        );
        expect(saved).toMatchObject({ stage: "proposal", next_step: "x" });
        const events = async () =>
          (
            await pool.query(
              "SELECT from_stage,to_stage,changed_by,reason,applied_revision FROM crm_deal_stage_events WHERE deal_id=$1",
              [id],
            )
          ).rows;
        const [moved] = await events();
        // A hand move has no reason of its own: "Moved by you" says it all.
        expect(moved).toMatchObject({
          from_stage: "exploring",
          to_stage: "proposal",
          changed_by: "user",
          reason: null,
        });
        // As a move on the board: the deal is at the revision the move made.
        expect(moved.applied_revision).toBe(saved.revision);
        expect(await dealRow(id)).toMatchObject({
          stage: "proposal",
          next_step: "x",
          stage_by_hand: true,
          locked_fields: ["next_step"],
        });
        // The stage it is at already isn't a move.
        await asA(() =>
          editRecord("deals", id, { stage: "proposal", notes: "Still here" }),
        );
        expect(await events()).toHaveLength(1);
        expect((await dealRow(id)).locked_fields.sort()).toEqual([
          "next_step",
          "notes",
        ]);
        // A stage Settings no longer has is refused, and nothing is saved.
        await expect(
          asA(() =>
            editRecord("deals", id, { stage: "pilot", next_step: "y" }),
          ),
        ).rejects.toMatchObject({
          status: 400,
          message: "Choose one of your configured stages.",
        });
        expect(await dealRow(id)).toMatchObject({
          stage: "proposal",
          next_step: "x",
        });
      });

      it("saves an edit that sends back the stage a deal is at, though Settings no longer has it", async () => {
        const company = await acme();
        const id = await addDeal(company, { name: "Acme pilot" });
        // Brought back after its stage was taken out of Settings.
        await pool.query("UPDATE crm_deals SET stage='pilot' WHERE id=$1", [
          id,
        ]);
        expect(
          await asA(() =>
            editRecord("deals", id, { stage: "pilot", next_step: "y" }),
          ),
        ).toMatchObject({ stage: "pilot", next_step: "y" });
        // KITT reads the deal and sends its stage along with the edit.
        const proposed = await asA(() =>
          proposeAction(
            {
              action: "edit",
              record_type: "deals",
              record_id: id,
              fields: { stage: "pilot", notes: "From KITT" },
              reason: "Asked for it",
            },
            "kitt",
            crypto.randomUUID(),
          ),
        );
        await asA(() => approveAction(proposed.id, true));
        // Neither is a move.
        expect(await dealRow(id)).toMatchObject({
          stage: "pilot",
          next_step: "y",
          notes: "From KITT",
          stage_by_hand: false,
        });
        expect(
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM crm_deal_stage_events WHERE deal_id=$1",
              [id],
            )
          ).rows[0].n,
        ).toBe(0);
      });

      it("KITT adds a person with Add person's boxes, without an address", async () => {
        const ask = (fields: object) =>
          asA(() =>
            proposeAction(
              {
                action: "create",
                record_type: "people",
                record_id: null,
                fields,
                reason: "Asked for it",
              },
              "kitt",
              crypto.randomUUID(),
            ),
          );
        const proposed = await ask({
          name: "Jo Rivera",
          notes: "Met at the workforce summit",
          relationship: "prospect",
          priority: "high",
        });
        expect(proposed.status).toBe("needs_review");
        const approved = await asA(() => approveAction(proposed.id, true));
        const id = (approved as { result: { id: string } }).result.id;
        expect(
          (
            await pool.query(
              "SELECT name,notes,relationship,priority,hidden,source FROM crm_people WHERE id=$1",
              [id],
            )
          ).rows[0],
        ).toEqual({
          name: "Jo Rivera",
          notes: "Met at the workforce summit",
          relationship: "prospect",
          priority: "high",
          hidden: false,
          source: "manual",
        });
        // Add person's question about a namesake is the form's, not KITT's.
        await expect(
          ask({ name: "Jo Rivera", same_name: "new" }),
        ).rejects.toMatchObject({ name: "ZodError" });
      });

      it("keeps no reason for a hand move, and the timeline says each move in its stages' names", async () => {
        const company = await acme();
        const id = await addDeal(company, { name: "Acme pilot" });
        const { revision } = (
          await pool.query("SELECT revision FROM crm_deals WHERE id=$1", [id])
        ).rows[0];
        await asA(() => moveDeal(id, { stage: "not_a_fit", revision }));
        expect(
          (
            await pool.query(
              "SELECT changed_by,reason FROM crm_deal_stage_events WHERE deal_id=$1",
              [id],
            )
          ).rows,
        ).toEqual([{ changed_by: "user", reason: null }]);
        // Earlier moves: the AI's to a stage Settings no longer has, and a
        // hand move saved, as they were until now, with "Moved by you".
        await pool.query(
          "INSERT INTO crm_deal_stage_events(user_id,deal_id,from_stage,to_stage,changed_by,reason,applied_revision,created_at) VALUES($1,$2,'exploring','pilot','ai','They asked for a trial',0,now()-interval '2 days'),($1,$2,'meeting','proposal','user','Moved by you',0,now()-interval '1 day')",
          [A, id],
        );
        const { items } = await asA(() =>
          timeline({ kind: "deals", id, channel: "stage" }),
        );
        expect(items.map((item) => [item.title, item.body])).toEqual([
          ["Acme pilot", "Exploring → Not a fit · Moved by you"],
          ["Acme pilot", "Meeting → Proposal · Moved by you"],
          [
            "Acme pilot",
            "Exploring → pilot · Moved by AI: They asked for a trial",
          ],
        ]);
      });

      it("names each deal's stage in the deals list, and a stage Settings no longer has by its code", async () => {
        const company = await acme();
        await addDeal(company, { name: "Acme pilot", stage: "meeting" });
        const gone = await addDeal(company, { name: "Acme trial" });
        await pool.query("UPDATE crm_deals SET stage='pilot' WHERE id=$1", [
          gone,
        ]);
        const { items } = await asA(() => listRecords("deals", {}));
        expect(
          (
            items as Array<{
              name: string;
              stage: string;
              stage_label?: string;
            }>
          ).map((d) => [d.name, d.stage, d.stage_label]),
        ).toEqual([
          ["Acme pilot", "meeting", "Meeting"],
          ["Acme trial", "pilot", "pilot"],
        ]);
      });

      // The owner took Next step date and Target close date off deals on
      // 2026-10-28. Deals keep the dates they had, unseen.
      it("refuses a Next step date or a Target close date from Add deal, the email's card, Edit deal and KITT, and saves nothing", async () => {
        const company = await acme();
        const id = await addDeal(company, {
          name: "Acme pilot",
          next_step: "Send the invite",
        });
        const [row, count] = [await dealRow(id), await deals()];
        const makes = {
          "Add deal": (fields: object) => addDeal(company, fields),
          "the email's card": (fields: object) => fromEmail(company, fields),
          KITT: (fields: object) => byKitt(company, fields),
        };
        const edits = {
          "Edit deal": (fields: object) =>
            asA(() => editRecord("deals", id, fields)),
          "KITT's edit": (fields: object) =>
            asA(() =>
              proposeAction(
                {
                  action: "edit",
                  record_type: "deals",
                  record_id: id,
                  fields,
                  reason: "Asked for it",
                },
                "kitt",
                crypto.randomUUID(),
              ),
            ),
        };
        for (const key of ["close_on", "next_step_on"]) {
          for (const [place, make] of Object.entries(makes))
            await expect(
              make({ name: "Acme training", [key]: "2026-11-30" }),
              `${place}: ${key}`,
            ).rejects.toMatchObject({ name: "ZodError" });
          for (const [place, edit] of Object.entries(edits))
            await expect(
              edit({ next_step: "Call Bo", [key]: "2026-11-30" }),
              `${place}: ${key}`,
            ).rejects.toMatchObject({ name: "ZodError" });
        }
        expect(await deals()).toBe(count);
        expect(await dealRow(id)).toEqual(row);
        // Nothing waits in Settings for the user to approve.
        expect(
          (await pool.query("SELECT count(*)::int AS n FROM crm_agent_runs"))
            .rows[0].n,
        ).toBe(0);
      });

      it("keeps a deal's saved dates through an edit, and KITT reads the deal without them", async () => {
        const company = await acme();
        const bo = await asA(() => createRecord("people", { name: "Bo Chen" }));
        if (!("id" in bo)) throw new Error("person expected");
        const id = await addDeal(company, {
          name: "Acme pilot",
          next_step: "Send the invite",
          person_ids: [bo.id],
        });
        await pool.query(
          "UPDATE crm_deals SET close_on='2026-11-30',next_step_on='2026-10-30' WHERE id=$1",
          [id],
        );
        await asA(() =>
          editRecord("deals", id, { next_step: "Call Bo", notes: "Edited" }),
        );
        const proposed = await asA(() =>
          proposeAction(
            {
              action: "edit",
              record_type: "deals",
              record_id: id,
              fields: { notes: "From KITT" },
              reason: "Asked for it",
            },
            "kitt",
            crypto.randomUUID(),
          ),
        );
        await asA(() => approveAction(proposed.id, true));
        expect(await dealRow(id)).toMatchObject({
          next_step: "Call Bo",
          notes: "From KITT",
          close_on: "2026-11-30",
          next_step_on: "2026-10-30",
        });
        const read = (args: object) =>
          asA(() =>
            executeCrmTool("crm_read", args, "kitt", crypto.randomUUID()),
          );
        const reads = {
          deal: await read({
            view: "record",
            record_type: "deals",
            record_id: id,
          }),
          person: await read({
            view: "record",
            record_type: "people",
            record_id: bo.id,
          }),
          list: await read({ view: "deals" }),
          pipeline: await read({ view: "pipeline" }),
        };
        for (const [name, result] of Object.entries(reads)) {
          const text = JSON.stringify(result);
          expect(text, name).toContain("Call Bo");
          expect(text, name).not.toMatch(
            /close_on|next_step_on|2026-11-30|2026-10-30/,
          );
        }
      });

      it("sorts deals asked for by their next step's date as Recently changed, and asks for the first page again from a page of the old sort", async () => {
        const company = await acme();
        // Deal 01 changed last, and its next step's date is the latest, so
        // the two sorts put the deals in opposite orders.
        await pool.query(
          "INSERT INTO crm_deals(user_id,name,company_id,next_step_on,updated_at) SELECT $1,'Deal '||lpad(n::text,2,'0'),$2,DATE '2026-11-01'-n,now()-n*interval '1 hour' FROM generate_series(1,52) n",
          [A, company],
        );
        const names = (page: { items: Array<{ name: string }> }) =>
          page.items.map((d) => d.name);
        const changed = await asA(() =>
          listRecords("deals", { sort: "last_contact" }),
        );
        const asked = await asA(() =>
          listRecords("deals", { sort: "next_followup" }),
        );
        expect(names(asked).slice(0, 2)).toEqual(["Deal 01", "Deal 02"]);
        expect(names(asked)).toEqual(names(changed));
        // Its next page follows on.
        const next = await asA(() =>
          listRecords("deals", {
            sort: "next_followup",
            cursor: asked.nextCursor!,
          }),
        );
        expect(names(next)).toEqual(["Deal 51", "Deal 52"]);
        // The next page of a list opened before, sorted by the date.
        const old = Buffer.from(
          JSON.stringify({
            sort: "next_followup",
            value: "2026-09-30",
            id: asked.items[0].id,
          }),
        ).toString("base64url");
        await expect(
          asA(() =>
            listRecords("deals", { sort: "next_followup", cursor: old }),
          ),
        ).rejects.toMatchObject({
          status: 400,
          message: "Reset the page after changing sort.",
        });
      });
    });

    describe("CRM fixes from the review", () => {
      /** Someone an email brought in, as the sync adds them: no title, and
       * a company named after their address's domain. */
      const synced = async (name: string, address: string) => {
        const result = await asA(() =>
          resolvePerson({ name, identities: [email(address)], source: "sync" }),
        );
        if (result.status !== "created")
          throw new Error(`Expected ${name} created`);
        return { ...result.person, company_id: result.person.company_id! };
      };
      /** The boxes that are the user's, so nothing else writes them. */
      const locks = async (
        table: "crm_people" | "crm_companies" | "crm_deals",
        id: string,
      ) =>
        (
          await pool.query<{ locked_fields: string[] }>(
            `SELECT locked_fields FROM ${table} WHERE id=$1`,
            [id],
          )
        ).rows[0].locked_fields.sort();
      const acme = async () => {
        const company = await asA(() =>
          createRecord("companies", { name: "Acme" }),
        );
        if (!("id" in company)) throw new Error("company expected");
        return company.id as string;
      };
      const newDeal = async (fields: object) => {
        const deal = await asA(() => createRecord("deals", fields));
        if (!("id" in deal)) throw new Error("deal expected");
        return deal.id as string;
      };
      const live = async () =>
        (
          await pool.query(
            "SELECT name FROM crm_people WHERE archived_at IS NULL ORDER BY name",
          )
        ).rows.map((p) => p.name);

      it("Edit locks only what changed, so a later email still fills in an empty box", async () => {
        const jane = await synced("Jane Doe", "jane@northwind.org");
        // Edit person sends every box back, as the form opened with them.
        const form = {
          name: "Jane Doe",
          notes: "",
          title: null,
          company_id: jane.company_id,
          relationship: null,
          category: null,
          priority: null,
        };
        // Saved as it was, none of it is the user's.
        await asA(() => editRecord("people", jane.id, form));
        expect(await locks("crm_people", jane.id)).toEqual([]);
        await asA(() =>
          editRecord("people", jane.id, { ...form, notes: "Met at the fair" }),
        );
        expect(await locks("crm_people", jane.id)).toEqual(["notes"]);
        // Her next email's signature gives her a title.
        await asA(() =>
          resolvePerson({
            name: "Jane Doe",
            identities: [email("jane@northwind.org")],
            source: "sync",
            title: "CEO",
          }),
        );
        expect(
          (
            await pool.query("SELECT title,notes FROM crm_people WHERE id=$1", [
              jane.id,
            ])
          ).rows[0],
        ).toEqual({ title: "CEO", notes: "Met at the fair" });
      });

      it("Edit locks only what changed on a company, so Read public website can still fill in What they do", async () => {
        const { company_id: company } = await synced(
          "Jane Doe",
          "jane@northwind.org",
        );
        // Edit company sends every box back. The sync named it by its domain.
        await asA(() =>
          editRecord("companies", company, {
            name: "northwind.org",
            notes: "Training budget in Q1",
            category: null,
            priority: null,
            website: null,
            description: null,
          }),
        );
        // Read public website fills What they do while it isn't locked.
        expect(await locks("crm_companies", company)).toEqual(["notes"]);
      });

      it("Edit deal locks only the boxes changed, whether a company, an amount or text", async () => {
        const jane = await synced("Jane Doe", "jane@northwind.org");
        const typed = {
          name: "Career coaching",
          value_cents: 450000,
          currency: "USD",
          next_step: "Send the invite",
          notes: "",
        };
        const deal = await newDeal({ ...typed, person_ids: [jane.id] });
        // Edit deal sends every box back, and no company for a deal with
        // a person.
        await asA(() =>
          editRecord("deals", deal, { ...typed, company_id: null }),
        );
        expect(await locks("crm_deals", deal)).toEqual([]);
        const changed = {
          ...typed,
          company_id: await acme(),
          value_cents: 500000,
          next_step: "Send the invite on Monday",
        };
        await asA(() => editRecord("deals", deal, changed));
        expect(await locks("crm_deals", deal)).toEqual([
          "company_id",
          "next_step",
          "value_cents",
        ]);
        // Saved again as it now is: nothing more.
        await asA(() => editRecord("deals", deal, changed));
        expect(await locks("crm_deals", deal)).toEqual([
          "company_id",
          "next_step",
          "value_cents",
        ]);
      });

      it("KITT's approved edit locks only what it changes too", async () => {
        const jane = await synced("Jane Doe", "jane@northwind.org");
        const proposed = await asA(() =>
          proposeAction(
            {
              action: "edit",
              record_type: "people",
              record_id: jane.id,
              fields: {
                name: "Jane Doe",
                title: null,
                notes: "Asked about the November training",
              },
              reason: "From the call",
            },
            "kitt",
            crypto.randomUUID(),
          ),
        );
        await asA(() => approveAction(proposed.id, true));
        expect(await locks("crm_people", jane.id)).toEqual(["notes"]);
      });

      it("Add company keeps what you typed, and leaves the empty boxes open", async () => {
        // Add company sends every box, the empty ones as nothing.
        const company = await asA(() =>
          createRecord("companies", {
            name: "Stonefield",
            notes: "",
            category: null,
            priority: null,
            website: null,
            description: "Workforce training for hospitals",
          }),
        );
        if (!("id" in company)) throw new Error("company expected");
        // Read public website can't replace What they do.
        expect(await locks("crm_companies", company.id)).toEqual([
          "description",
          "name",
        ]);
      });

      it("saves a title and a category without the spaces around them", async () => {
        const jane = await synced("Jane Doe", "jane@northwind.org");
        await asA(() =>
          editRecord("people", jane.id, {
            title: " CEO  ",
            category: "  Workforce ",
          }),
        );
        await asA(() =>
          editRecord("companies", jane.company_id, { category: " Workforce " }),
        );
        expect(
          (
            await pool.query(
              "SELECT p.title,p.category,c.category AS company_category FROM crm_people p JOIN crm_companies c ON c.id=p.company_id WHERE p.id=$1",
              [jane.id],
            )
          ).rows[0],
        ).toEqual({
          title: "CEO",
          category: "Workforce",
          company_category: "Workforce",
        });
      });

      it("Edit counts an empty box as empty, whether it was saved blank or as nothing", async () => {
        // An import file with an empty Position column saves a blank title.
        await asA(() =>
          importRows({
            source: "tracker",
            rows: [
              {
                key: "r1",
                name: "Jane Doe",
                title: "",
                email: "jane@northwind.org",
              },
            ],
          }),
        );
        const jane = (
          await pool.query(
            "SELECT id,title,company_id,relationship FROM crm_people",
          )
        ).rows[0];
        expect(jane.title).toBe("");
        // Edit person shows it as an empty box and sends it back as nothing.
        await asA(() =>
          editRecord("people", jane.id, {
            name: "Jane Doe",
            notes: "Met at the fair",
            title: null,
            company_id: jane.company_id,
            relationship: jane.relationship,
            category: null,
            priority: null,
          }),
        );
        expect(await locks("crm_people", jane.id)).toEqual(["notes"]);
        // KITT sending only spaces for an empty title changes nothing either.
        const bo = await synced("Bo Chen", "bo@stonefield.org");
        await asA(() => editRecord("people", bo.id, { title: "  " }));
        expect(await locks("crm_people", bo.id)).toEqual([]);
        // Their next emails' signatures give them titles.
        for (const [name, address] of [
          ["Jane Doe", "jane@northwind.org"],
          ["Bo Chen", "bo@stonefield.org"],
        ])
          await asA(() =>
            resolvePerson({
              name,
              identities: [email(address)],
              source: "sync",
              title: "CEO",
            }),
          );
        expect(
          (
            await pool.query(
              "SELECT name,title FROM crm_people ORDER BY name",
            )
          ).rows,
        ).toEqual([
          { name: "Bo Chen", title: "CEO" },
          { name: "Jane Doe", title: "CEO" },
        ]);
      });

      it("Hide on someone Motion already keeps hidden makes it the user's, so a business email doesn't show them again", async () => {
        await enabled();
        // The sync brings in m1, kept hidden until the AI sorts their email.
        const lease = (await asA(claimSyncLease))!;
        await asA(() =>
          ingestGmailThread(lease.owner, null, [message("m1")], [
            "arturo@goamaru.com",
          ]),
        );
        const hidden = async () =>
          (
            await pool.query(
              "SELECT id,hidden,hidden_reason FROM crm_people WHERE name='m1'",
            )
          ).rows[0];
        const m1 = await hidden();
        expect(m1).toMatchObject({ hidden: true, hidden_reason: "unclassified" });
        // Stop tracking, from a card opened before Motion hid them, or KITT.
        await asA(() => editRecord("people", m1.id, { hidden: true }));
        expect(await locks("crm_people", m1.id)).toEqual(["hidden"]);
        // The AI then sorts their email as business.
        const conv = (
          await pool.query("SELECT id,revision FROM crm_conversations")
        ).rows[0];
        expect(
          await asA(() =>
            applyClassification(
              lease.owner,
              conv.id,
              conv.revision,
              {
                is_business: true,
                latest_message_kind: "human",
                relationship: "prospect",
                summary: "Asked about the November training",
                label: "Follow up",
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
              },
              "review",
              1,
            ),
          ),
        ).toBe(true);
        expect(await hidden()).toEqual({
          id: m1.id,
          hidden: true,
          hidden_reason: "user",
        });
      });

      it("won't take a deal's company away when only someone deleted is on it", async () => {
        const bo = await synced("Bo Chen", "bo@stonefield.org");
        const deal = await newDeal({
          name: "Acme pilot",
          company_id: await acme(),
          person_ids: [bo.id],
        });
        // The deal has a company, so Bo can be deleted.
        await asA(() => deleteRecords("people", { ids: [bo.id] }));
        await expect(
          asA(() => editRecord("deals", deal, { company_id: null })),
        ).rejects.toMatchObject({
          message: "Add someone to this deal before removing its company.",
        });
        expect(
          (
            await pool.query("SELECT company_id FROM crm_deals WHERE id=$1", [
              deal,
            ])
          ).rows[0].company_id,
        ).not.toBeNull();
      });

      it("won't take the last person still in Motion off a deal with no company", async () => {
        const jane = await synced("Jane Doe", "jane@northwind.org");
        const bo = await synced("Bo Chen", "bo@stonefield.org");
        const deal = await newDeal({
          name: "Career coaching",
          person_ids: [jane.id, bo.id],
        });
        // Jane is still on it, so Bo can be deleted.
        await asA(() => deleteRecords("people", { ids: [bo.id] }));
        await expect(
          asA(() => removeDealPerson(deal, jane.id, { keepEmails: true })),
        ).rejects.toMatchObject({
          message:
            "Add a company or someone else to this deal before taking them off.",
        });
        expect(
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM crm_deal_people WHERE deal_id=$1 AND person_id=$2",
              [deal, jane.id],
            )
          ).rows[0].n,
        ).toBe(1);
      });

      it("won't delete the last people on a deal with no company, and names the deal", async () => {
        const jane = await synced("Jane Doe", "jane@northwind.org");
        const bo = await synced("Bo Chen", "bo@stonefield.org");
        const deal = await newDeal({
          name: "Career coaching",
          person_ids: [jane.id],
        });
        const refused = (who: string) => ({
          message: `Add a company or someone else to Career coaching before deleting ${who}.`,
        });
        await expect(
          asA(() => deleteRecords("people", { ids: [jane.id] })),
        ).rejects.toMatchObject(refused("Jane Doe"));
        // Deleting several at once deletes none of them.
        await expect(
          asA(() => deleteRecords("people", { ids: [bo.id, jane.id] })),
        ).rejects.toMatchObject(refused("Jane Doe"));
        expect(await live()).toEqual(["Bo Chen", "Jane Doe"]);
        // With Bo on it too, either can go, but not both.
        await asA(() => linkDealPerson(deal, bo.id));
        await expect(
          asA(() => deleteRecords("people", { ids: [jane.id, bo.id] })),
        ).rejects.toMatchObject(refused("Bo Chen and Jane Doe"));
        await asA(() => deleteRecords("people", { ids: [jane.id] }));
        expect(await live()).toEqual(["Bo Chen"]);
        // Jane, deleted, isn't someone left on it.
        await expect(
          asA(() => deleteRecords("people", { ids: [bo.id] })),
        ).rejects.toMatchObject(refused("Bo Chen"));
        // Once the deal is deleted, nobody has to stay for it.
        await asA(() => deleteRecords("deals", { ids: [deal] }));
        await asA(() => deleteRecords("people", { ids: [bo.id] }));
        expect(await live()).toEqual([]);
      });

      /** An ongoing deal, and Edit deal switching it back to One amount with
       * a Value and a note. */
      const ongoing = async () =>
        newDeal({
          name: "Acme coaching",
          company_id: await acme(),
          pricing: "ongoing",
        });
      const backToOneAmount = (deal: string) =>
        asA(() =>
          editRecord("deals", deal, {
            pricing: "fixed",
            value_cents: 450000,
            notes: "Back to one amount",
          }),
        );
      const billingShown = (steps: string) => ({
        status: 409,
        message: `This deal's billing shows only while it's ongoing. To switch it to One amount, first ${steps}, or keep it ongoing.`,
      });
      const pricingRow = async (id: string) =>
        (
          await pool.query(
            "SELECT pricing,value_cents::int AS value_cents,notes FROM crm_deals WHERE id=$1",
            [id],
          )
        ).rows[0];
      /** A Northwind invoice, as Wave's client hands it over. */
      const invoice: WaveInvoice = {
        id: "inv-north-1",
        invoiceNumber: "1001",
        invoiceDate: "2026-10-01",
        dueDate: "2026-10-31",
        status: "SENT",
        currency: "USD",
        totalCents: 30000,
        paidCents: 0,
        dueCents: 30000,
        viewUrl: null,
        modifiedAt: "2026-10-01T15:00:00.000Z",
        customer: { id: "cust-north", name: "Northwind" },
        lines: [
          {
            description: "Coaching, 2 hours",
            quantity: "2",
            totalCents: 30000,
          },
        ],
      };

      it("won't switch an ongoing deal back to One amount while that hides its billing, and says what to clear", async () => {
        const deal = await ongoing();
        const rate = await asA(() =>
          saveRate(deal, {
            name: "Coaching",
            amount_cents: 15000,
            unit: "hour",
          }),
        );
        await expect(backToOneAmount(deal)).rejects.toMatchObject(
          billingShown("remove its rates"),
        );
        await asA(() => removeRate(rate.id));
        const work = await asA(() =>
          addWork(deal, {
            worked_on: "2026-10-12",
            description: "Coaching, 2 hours",
            amount_cents: 30000,
          }),
        );
        await expect(backToOneAmount(deal)).rejects.toMatchObject(
          billingShown("remove its work under To bill"),
        );
        await asA(() => removeWork(work.id));
        // A Wave customer with no invoices yet would stop syncing, and no
        // other deal could take it.
        await asA(() =>
          setWaveCustomers(deal, {
            customers: [{ id: "cust-north", name: "Northwind" }],
          }),
        );
        await expect(backToOneAmount(deal)).rejects.toMatchObject(
          billingShown("untick its Wave customers under Invoices"),
        );
        // Refused, nothing changed.
        expect(await pricingRow(deal)).toEqual({
          pricing: "ongoing",
          value_cents: null,
          notes: "",
        });
        await asA(() => setWaveCustomers(deal, { customers: [] }));
        // With no billing left, it switches as a deal with none always has.
        await backToOneAmount(deal);
        expect(await pricingRow(deal)).toEqual({
          pricing: "fixed",
          value_cents: 450000,
          notes: "Back to one amount",
        });
      });

      it("names all of an ongoing deal's billing to clear at once, in the order to clear it", async () => {
        const deal = await ongoing();
        await asA(() =>
          saveRate(deal, {
            name: "Coaching",
            amount_cents: 15000,
            unit: "hour",
          }),
        );
        await asA(() =>
          addWork(deal, {
            worked_on: "2026-10-12",
            description: "Coaching, 2 hours",
            amount_cents: 30000,
          }),
        );
        await asA(() =>
          setWaveCustomers(deal, {
            customers: [{ id: "cust-north", name: "Northwind" }],
          }),
        );
        await asA(() => applyWaveInvoices("cust-north", [invoice], "full"));
        await expect(backToOneAmount(deal)).rejects.toMatchObject(
          billingShown(
            "untick its Wave customers under Invoices, remove its work under To bill and remove its rates",
          ),
        );
        // Unticking the customer takes its invoice off the deal as well.
        await asA(() => setWaveCustomers(deal, { customers: [] }));
        await expect(backToOneAmount(deal)).rejects.toMatchObject(
          billingShown("remove its work under To bill and remove its rates"),
        );
      });

      it("says how to clear the invoices an ongoing deal kept when it was deleted and brought back, and then switches", async () => {
        const deal = await ongoing();
        await asA(() =>
          setWaveCustomers(deal, {
            customers: [{ id: "cust-north", name: "Northwind" }],
          }),
        );
        await asA(() => applyWaveInvoices("cust-north", [invoice], "full"));
        // Undo after Delete: the deal let its Wave customer go, which another
        // deal took meanwhile, and kept its invoice.
        await asA(() => deleteRecords("deals", { ids: [deal] }));
        const renewal = await newDeal({
          name: "Acme renewal",
          company_id: await acme(),
          pricing: "ongoing",
        });
        await asA(() =>
          setWaveCustomers(renewal, {
            customers: [{ id: "cust-north", name: "Northwind" }],
          }),
        );
        await asA(() => restoreRecords("deals", { ids: [deal] }));
        const billing = async (id: string) =>
          (
            await pool.query(
              "SELECT (SELECT count(*)::int FROM crm_deal_wave_customers WHERE deal_id=$1) AS customers,(SELECT count(*)::int FROM crm_deal_invoices WHERE deal_id=$1) AS invoices",
              [id],
            )
          ).rows[0];
        expect(await billing(deal)).toEqual({ customers: 0, invoices: 1 });
        // Nothing to untick, so it says what clears the invoice instead.
        await expect(backToOneAmount(deal)).rejects.toMatchObject(
          billingShown(
            "open Connect Wave customers under Invoices and save it with none ticked",
          ),
        );
        await asA(() => setWaveCustomers(deal, { customers: [] }));
        expect(await billing(deal)).toEqual({ customers: 0, invoices: 0 });
        await backToOneAmount(deal);
        expect(await pricingRow(deal)).toEqual({
          pricing: "fixed",
          value_cents: 450000,
          notes: "Back to one amount",
        });
        // The deal with the customer now brings the invoice in.
        await asA(() => applyWaveInvoices("cust-north", [invoice], "full"));
        expect(await billing(renewal)).toEqual({ customers: 1, invoices: 1 });
      });

      /** The companies in Motion, by name. */
      const companies = async () =>
        (
          await pool.query(
            "SELECT name FROM crm_companies WHERE archived_at IS NULL ORDER BY name",
          )
        ).rows.map((c) => c.name);
      /** The name of the company a person or a deal is saved with. */
      const companyOf = async (table: "crm_people" | "crm_deals", id: string) =>
        (
          await pool.query(
            `SELECT c.name FROM ${table} r JOIN crm_companies c ON c.id=r.company_id WHERE r.id=$1`,
            [id],
          )
        ).rows[0]?.name;
      const addCompany = async (fields: object) => {
        const company = await asA(() => createRecord("companies", fields));
        if (!("id" in company)) throw new Error("company expected");
        return company.id as string;
      };
      /** Add to pipeline on an email from `people`, with Gmail not read. */
      const fromEmail = (
        people: Array<{ email: string; name: string }>,
        company: object,
      ) =>
        asA(() =>
          addEmailToPipeline(
            {
              action_key: crypto.randomUUID(),
              thread_id: "t-review",
              people,
              company,
              deal: { name: "Pilot" },
            },
            { thread: async () => [] },
          ),
        ) as Promise<EmailPipelineResult>;

      it("adds a company typed in Add deal with the deal, or not at all", async () => {
        // Refused for its currency before anything is written.
        await expect(
          asA(() =>
            createRecord("deals", {
              name: "NewCo pilot",
              company: { name: "NewCo" },
              currency: "US",
            }),
          ),
        ).rejects.toMatchObject({ issues: [{ path: ["currency"] }] });
        // Refused once the company would be there: it goes with the deal.
        await expect(
          asA(() =>
            createRecord("deals", {
              name: "NewCo pilot",
              company: { name: "NewCo" },
              stage: "retired",
            }),
          ),
        ).rejects.toMatchObject({
          message: "Choose one of your configured stages.",
        });
        expect(await companies()).toEqual([]);
        const deal = await newDeal({
          name: "NewCo pilot",
          company: { name: "NewCo" },
          currency: "usd",
        });
        expect(await companies()).toEqual(["NewCo"]);
        expect(await companyOf("crm_deals", deal)).toBe("NewCo");
        // Its name was typed, as in Add company.
        const newCo = (
          await pool.query("SELECT id FROM crm_companies WHERE name='NewCo'")
        ).rows[0].id;
        expect(await locks("crm_companies", newCo)).toEqual(["name"]);
        // Typed again, spaced or punctuated another way, it's the same one.
        const renewal = await newDeal({
          name: "NewCo renewal",
          company: { name: "New Co." },
        });
        expect(await companyOf("crm_deals", renewal)).toBe("NewCo");
        expect(await companies()).toEqual(["NewCo"]);
      });

      it("adds a company typed for a person only once they're added, and uses one Motion has by that name", async () => {
        await addCompany({ name: "Acme Inc" });
        await asA(() =>
          createRecord("people", { name: "Jane Doe", identities: [] }),
        );
        // Add person asks about the Jane Doe Motion has, and adds nothing
        // yet: not Beacon Labs either.
        const jane = {
          name: "Jane Doe",
          identities: [],
          company: { name: "Beacon Labs" },
        };
        expect(
          await asA(() =>
            createRecord("people", { ...jane, same_name: "ask" }),
          ),
        ).toMatchObject({ status: "same_name" });
        expect(await companies()).toEqual(["Acme Inc"]);
        // Added as someone new, she comes with it.
        const added = await asA(() =>
          createRecord("people", { ...jane, same_name: "new" }),
        );
        if (!("id" in added)) throw new Error("person expected");
        expect(await companyOf("crm_people", added.id)).toBe("Beacon Labs");
        // In Edit person, "Acme, Inc." is the Acme Inc Motion has.
        await asA(() =>
          editRecord("people", added.id, { company: { name: "Acme, Inc." } }),
        );
        expect(await companyOf("crm_people", added.id)).toBe("Acme Inc");
        expect(await companies()).toEqual(["Acme Inc", "Beacon Labs"]);
        expect(await locks("crm_people", added.id)).toContain("company_id");
      });

      it("adds a company typed in Edit deal only if the edit saves, and keeps a deal's rules for its company", async () => {
        const deal = await newDeal({
          name: "Acme coaching",
          company_id: await acme(),
          pricing: "ongoing",
        });
        // An ongoing deal takes no Value, so the edit is refused, and the
        // company typed with it isn't added.
        await expect(
          asA(() =>
            editRecord("deals", deal, {
              company: { name: "Stonefield" },
              value_cents: 450000,
            }),
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect(await companies()).toEqual(["Acme"]);
        await asA(() =>
          editRecord("deals", deal, { company: { name: "Stonefield" } }),
        );
        expect(await companyOf("crm_deals", deal)).toBe("Stonefield");
        expect(await locks("crm_deals", deal)).toEqual([
          "company_id",
          "value_cents",
        ]);
        // A company picked that has since been deleted isn't used.
        const gone = await addCompany({ name: "Northwind" });
        await asA(() => deleteRecords("companies", { ids: [gone] }));
        await expect(
          asA(() => editRecord("deals", deal, { company: { id: gone } })),
        ).rejects.toMatchObject({
          status: 404,
          message: "That company isn't in Motion anymore.",
        });
        // No company, and nobody on the deal: it keeps its company.
        await expect(
          asA(() => editRecord("deals", deal, { company: null })),
        ).rejects.toMatchObject({
          message: "Add someone to this deal before removing its company.",
        });
        expect(await companyOf("crm_deals", deal)).toBe("Stonefield");
      });

      it("asks which company is meant when Motion has two by the name typed, and saves nothing", async () => {
        // Two copies, as Add anyway can make.
        await addCompany({ name: "Acme Inc" });
        await addCompany({ name: "ACME, Inc." });
        const which = {
          status: 409,
          message:
            "Motion has more than one company called Acme Inc. Which one is it? Pick it from the list in Company.",
        };
        await expect(
          asA(() =>
            createRecord("deals", {
              name: "Acme pilot",
              company: { name: "Acme Inc" },
            }),
          ),
        ).rejects.toMatchObject(which);
        await expect(
          asA(() =>
            createRecord("people", {
              name: "Bo Chen",
              identities: [email("bo@acme.org")],
              company: { name: "Acme Inc" },
              same_name: "ask",
            }),
          ),
        ).rejects.toMatchObject(which);
        // The email's card asks too, rather than take one of them.
        await expect(
          fromEmail([{ email: "bo@acme.org", name: "Bo Chen" }], {
            name: "Acme Inc",
          }),
        ).rejects.toMatchObject(which);
        expect(await live()).toEqual([]);
        expect(
          (await pool.query("SELECT count(*)::int AS n FROM crm_deals")).rows[0]
            .n,
        ).toBe(0);
        expect(await companies()).toEqual(["ACME, Inc.", "Acme Inc"]);
      });

      it("the email's card uses a company Motion has by the name typed, however it's spaced", async () => {
        await addCompany({ name: "Beacon Labs" });
        const saved = await fromEmail(
          [{ email: "jane@beaconlabs.org", name: "Jane Doe" }],
          { name: "BeaconLabs" },
        );
        expect(await companies()).toEqual(["Beacon Labs"]);
        expect(await companyOf("crm_deals", saved.deal_id)).toBe("Beacon Labs");
      });

      it("Add company answers with a company Motion has by that name and writes nothing, and Add anyway adds it", async () => {
        const acmeInc = await addCompany({ name: "Acme Inc" });
        // Typed with two spaces, it's Acme Inc.
        const typed = {
          name: "Acme  Inc",
          notes: "Met at the fair",
          description: "Workforce training",
        };
        expect(
          await asA(() =>
            createRecord("companies", { ...typed, same_name: "ask" }),
          ),
        ).toEqual({
          status: "same_name",
          company: { id: acmeInc, name: "Acme Inc" },
        });
        expect(await companies()).toEqual(["Acme Inc"]);
        // A name Motion doesn't have is added at once.
        await addCompany({ name: "Acme Labs", same_name: "ask" });
        // Add anyway adds a second one, with everything typed.
        const copy = await addCompany({ ...typed, same_name: "new" });
        expect(
          (
            await pool.query(
              "SELECT name,notes,description FROM crm_companies WHERE id=$1",
              [copy],
            )
          ).rows[0],
        ).toEqual(typed);
        expect(await companies()).toEqual(["Acme  Inc", "Acme Inc", "Acme Labs"]);
        // With no letters or digits left as Postgres counts them (under the
        // test database's C locale, Greek has none), a name is matched as
        // typed, so it isn't taken for every other such name.
        await addCompany({ name: "Άλφα", same_name: "ask" });
        await addCompany({ name: "Βήτα", same_name: "ask" });
        expect(
          await asA(() =>
            createRecord("companies", { name: " Άλφα ", same_name: "ask" }),
          ),
        ).toMatchObject({ status: "same_name", company: { name: "Άλφα" } });
      });

      it("Add to CRM leaves a name that only stands in for the address open, so a later email names them", async () => {
        // A name typed is the user's, as before.
        const bo = await asA(() =>
          createRecord("people", {
            name: "Bo Chen",
            identities: [email("bo@stonefield.org")],
          }),
        );
        expect(await locks("crm_people", bo.id)).toEqual(["name"]);
        // An address link opens its contact card under the part of the
        // address before @, and Add to CRM adds them by it.
        const jdoe = await asA(() =>
          createRecord("people", {
            name: "jdoe",
            identities: [email("jdoe@northwind.org")],
          }),
        );
        expect(await locks("crm_people", jdoe.id)).toEqual([]);
        // Opening their next email names them.
        expect(
          await asA(() =>
            adoptEmailName({ email: "jdoe@northwind.org", name: "Jane Doe" }),
          ),
        ).toEqual({ renamed: true });
        // The address itself stands in for a name too, and the next email
        // the sync reads from them names them.
        const lee = await asA(() =>
          createRecord("people", {
            name: "lee@acme.org",
            identities: [email("lee@acme.org")],
          }),
        );
        expect(await locks("crm_people", lee.id)).toEqual([]);
        await asA(() =>
          resolvePerson({
            name: "Lee Park",
            identities: [email("lee@acme.org")],
            source: "sync",
          }),
        );
        expect(await live()).toEqual(["Bo Chen", "Jane Doe", "Lee Park"]);
      });

      it("the email's card marks someone deleted from Motion, and once they're brought back, adds them", async () => {
        const jane = await synced("Jane Doe", "jane@northwind.org");
        await asA(() => deleteRecords("people", { ids: [jane.id] }));
        const preview = () =>
          asA(() =>
            emailPipelinePreview({
              thread: "t-review",
              emails: ["jane@northwind.org", "bo@northwind.org"],
            }),
          );
        // Marked with the name Motion had for her, to offer Bring back. She
        // isn't someone it knows: she isn't in Motion.
        expect((await preview()).people).toEqual([
          {
            email: "jane@northwind.org",
            person_id: null,
            name: null,
            deleted: { id: jane.id, name: "Jane Doe" },
          },
          { email: "bo@northwind.org", person_id: null, name: null },
        ]);
        const onDeal = async (deal: string) =>
          (
            await pool.query(
              "SELECT p.name FROM crm_deal_people dp JOIN crm_people p ON p.id=dp.person_id WHERE dp.deal_id=$1 ORDER BY p.name",
              [deal],
            )
          ).rows.map((p) => p.name);
        // Left unticked, she stays deleted, and the rest of the card saves.
        const saved = await fromEmail(
          [{ email: "bo@northwind.org", name: "Bo Chen" }],
          { name: "Northwind" },
        );
        expect(await onDeal(saved.deal_id)).toEqual(["Bo Chen"]);
        expect(await live()).toEqual(["Bo Chen"]);
        // Brought back, she's someone Motion knows, and the card adds her.
        await asA(() => restoreRecords("people", { ids: [jane.id] }));
        expect((await preview()).people[0]).toEqual({
          email: "jane@northwind.org",
          person_id: jane.id,
          name: "Jane Doe",
        });
        await asA(() =>
          addEmailToPipeline(
            {
              action_key: crypto.randomUUID(),
              thread_id: "t-review",
              people: [{ email: "jane@northwind.org", name: "Jane Doe" }],
              company: { name: "Northwind" },
              deal: { id: saved.deal_id },
            },
            { thread: async () => [] },
          ),
        );
        expect(await onDeal(saved.deal_id)).toEqual(["Bo Chen", "Jane Doe"]);
      });
    });

    describe("people and email on deals: the owner's rulings", () => {
      // Ruling 3: someone put on a deal by hand shows in People with a
      // relationship, wherever it's done, as the email's card already did.
      // Only the card files them under a company: its Company box shows.
      const company = async (name: string) => {
        const row = await asA(() => createRecord("companies", { name }));
        if (!("id" in row)) throw new Error("company expected");
        return row.id as string;
      };
      type Someone = { id: string; name: string; email: string };
      /** Someone in Motion, at a personal address, so no company is named
       * after its domain: hidden for `hidden_reason`, or shown. */
      const someone = async (
        name: string,
        fields: {
          hidden_reason?: "unclassified" | "personal" | "user" | "never_track";
          relationship?: string;
          locked_fields?: string[];
          company_id?: string;
        } = {},
      ): Promise<Someone> => {
        const address = `${name.split(" ")[0].toLowerCase()}@gmail.com`;
        const id = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_people(user_id,name,normalized_name,source,hidden,hidden_reason,relationship,locked_fields,company_id) VALUES($1,$2,lower($2),'sync',$3,$4,$5,$6,$7) RETURNING id",
            [
              A,
              name,
              !!fields.hidden_reason,
              fields.hidden_reason ?? null,
              fields.relationship ?? null,
              fields.locked_fields ?? [],
              fields.company_id ?? null,
            ],
          )
        ).rows[0].id;
        await pool.query(
          "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,'email',$3,'sync')",
          [A, id, address],
        );
        return { id, name, email: address };
      };
      /** Each person by name: hidden or shown in People, their relationship
       * and their company. */
      const shown = async () =>
        Object.fromEntries(
          (
            await pool.query(
              "SELECT p.name,p.hidden,p.hidden_reason,p.relationship,c.name AS company FROM crm_people p LEFT JOIN crm_companies c ON c.id=p.company_id WHERE p.user_id=$1",
              [A],
            )
          ).rows.map(({ name, ...rest }) => [name, rest]),
        );
      const onDeal = async (deal: string) =>
        (
          await pool.query(
            "SELECT p.name FROM crm_deal_people dp JOIN crm_people p ON p.id=dp.person_id WHERE dp.deal_id=$1 ORDER BY p.name",
            [deal],
          )
        ).rows.map((p) => p.name);
      const revision = async (deal: string) =>
        (await pool.query("SELECT revision FROM crm_deals WHERE id=$1", [deal]))
          .rows[0].revision as number;
      /** Pilot, a new deal at `acme`, with `person_ids` on it if given. */
      const pilot = async (
        acme: string,
        fields: object = {},
        person_ids?: string[],
      ) => {
        const deal = await asA(() =>
          createRecord("deals", {
            name: "Pilot",
            company_id: acme,
            ...fields,
            ...(person_ids ? { person_ids } : {}),
          }),
        );
        if (!("revision" in deal)) throw new Error("deal expected");
        return deal;
      };
      /** Today → Needs a look asks "Which deal is this about?" of an email
       * with `people` on it, and the answer is `deal`. */
      const whichDeal = async (people: Someone[], deal: string) => {
        const conversation = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_conversations(user_id,channel,external_id,is_business) VALUES($1,'email','t-which',true) RETURNING id",
            [A],
          )
        ).rows[0].id;
        await pool.query(
          "INSERT INTO crm_conversation_people(user_id,conversation_id,person_id) SELECT $1,$2,id FROM unnest($3::uuid[]) id",
          [A, conversation, people.map((p) => p.id)],
        );
        const item = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES($1,'deal_choice',$2,$3) RETURNING id",
            [
              A,
              conversation,
              { conversation_id: conversation, candidate_ids: [deal] },
            ],
          )
        ).rows[0].id;
        await asA(() =>
          resolveReview(item, { action: "link_deal", deal_id: deal }),
        );
      };
      /** Each place someone is put on a deal by hand, putting `people` on
       * Pilot, made at `acme` with `fields`. Returns Pilot's id. */
      const byHand: Array<
        [
          string,
          (people: Someone[], acme: string, fields?: object) => Promise<string>,
        ]
      > = [
        [
          "Add deal",
          async (people, acme, fields) => {
            const deal = await pilot(
              acme,
              fields,
              people.map((p) => p.id),
            );
            // It answers with Pilot as saved, so a move made with it isn't
            // refused as made on an older Pilot.
            expect(deal.revision).toBe(await revision(deal.id));
            return deal.id;
          },
        ],
        [
          "Link person",
          async (people, acme, fields) => {
            const { id } = await pilot(acme, fields);
            for (const p of people) await asA(() => linkDealPerson(id, p.id));
            return id;
          },
        ],
        [
          "the Which deal answer",
          async (people, acme, fields) => {
            const { id } = await pilot(acme, fields);
            await whichDeal(people, id);
            return id;
          },
        ],
        [
          "the email's card",
          async (people, acme, fields) => {
            const { id } = await pilot(acme, fields);
            await asA(() =>
              addEmailToPipeline(
                {
                  action_key: crypto.randomUUID(),
                  thread_id: "t-card",
                  same_name: "ask",
                  people: people.map(({ email, name }) => ({ email, name })),
                  company: { id: acme },
                  deal: { id },
                },
                { thread: async () => [] },
              ),
            );
            return id;
          },
        ],
      ];

      it.each(byHand)(
        "%s shows them in People as prospects, but not anyone on Never track, and only the card files them under its company",
        async (way, put) => {
          const acme = await company("Acme");
          const northwind = await company("Northwind");
          const people = [
            // Hidden until the AI sorts their email, as personal mail, and
            // by you, with the relationship you left empty.
            await someone("Jane Doe", { hidden_reason: "unclassified" }),
            await someone("Bo Chen", { hidden_reason: "personal" }),
            await someone("Cy Ward", {
              hidden_reason: "user",
              locked_fields: ["hidden", "relationship"],
            }),
            // Shown already: a partner, at Northwind.
            await someone("Dee Park", {
              relationship: "partner",
              company_id: northwind,
            }),
            await someone("Eve Stone", { hidden_reason: "never_track" }),
          ];
          await pool.query(
            "INSERT INTO crm_never_track(user_id,kind,value) VALUES($1,'email','eve@gmail.com')",
            [A],
          );
          const deal = await put(people, acme);
          const card = way === "the email's card";
          const filed = card ? "Acme" : null;
          expect(await shown()).toEqual({
            "Jane Doe": {
              hidden: false,
              hidden_reason: null,
              relationship: "prospect",
              company: filed,
            },
            "Bo Chen": {
              hidden: false,
              hidden_reason: null,
              relationship: "prospect",
              company: filed,
            },
            "Cy Ward": {
              hidden: false,
              hidden_reason: null,
              relationship: null,
              company: filed,
            },
            "Dee Park": {
              hidden: false,
              hidden_reason: null,
              relationship: "partner",
              company: "Northwind",
            },
            // Motion doesn't track her: she stays as she was.
            "Eve Stone": {
              hidden: true,
              hidden_reason: "never_track",
              relationship: null,
              company: null,
            },
          });
          // The card leaves her out. Picked elsewhere, she's on the deal,
          // still hidden.
          expect(await onDeal(deal)).toEqual([
            "Bo Chen",
            "Cy Ward",
            "Dee Park",
            ...(card ? [] : ["Eve Stone"]),
            "Jane Doe",
          ]);
          // The deal changed, as the card's save changes it.
          expect(await revision(deal)).toBeGreaterThan(0);
        },
      );

      it.each(byHand)(
        "%s makes them customers on a deal already won",
        async (_, put) => {
          const acme = await company("Acme");
          const jane = await someone("Jane Doe", {
            hidden_reason: "unclassified",
          });
          // An ongoing engagement already under way.
          await put([jane], acme, { pricing: "ongoing", stage: "customer" });
          expect((await shown())["Jane Doe"]).toMatchObject({
            hidden: false,
            relationship: "customer",
          });
        },
      );

      it("the Which deal answer leaves someone taken off the deal by hand as they were, until Link person puts them back", async () => {
        const acme = await company("Acme");
        const jane = await someone("Jane Doe", {
          hidden_reason: "unclassified",
        });
        const bo = await someone("Bo Chen", { hidden_reason: "personal" });
        const { id: deal } = await pilot(acme);
        await pool.query(
          "INSERT INTO crm_deal_removed_people(user_id,deal_id,person_id) VALUES($1,$2,$3)",
          [A, deal, bo.id],
        );
        await whichDeal([jane, bo], deal);
        // The answer chose the deal for the email, not Bo.
        expect(await onDeal(deal)).toEqual(["Jane Doe"]);
        expect(await shown()).toMatchObject({
          "Jane Doe": { hidden: false, relationship: "prospect" },
          "Bo Chen": {
            hidden: true,
            hidden_reason: "personal",
            relationship: null,
          },
        });
        await asA(() => linkDealPerson(deal, bo.id));
        expect(await onDeal(deal)).toEqual(["Bo Chen", "Jane Doe"]);
        expect((await shown())["Bo Chen"]).toMatchObject({
          hidden: false,
          relationship: "prospect",
        });
        expect(
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM crm_deal_removed_people",
            )
          ).rows[0].n,
        ).toBe(0);
      });

      // Ruling 4: on the email's card everyone starts ticked, and someone
      // left unticked is kept off the deal, as Remove keeps someone off it
      // (D31), whatever later puts the email on it. Ada writes to Arturo
      // about a pilot, copying in Bo.
      type Who = { email: string; name: string };
      const ada: Who = { email: "ada@acme.org", name: "Ada Lovelace" };
      const boAtAcme: Who = { email: "bo@acme.org", name: "Bo Chen" };
      const who = ({ email, name }: Who) => ({ email, name });
      /** One email to Arturo from `from`, copying in `cc`, on thread
       * `thread`, sent on day `day` of October. */
      const mail = (
        id: string,
        from: Who,
        cc: Who[] = [],
        { thread = id, day = 1 } = {},
      ): SourceMessage => ({
        ...message(id, thread),
        sentAt: `2026-10-0${day}T14:00:00.000Z`,
        headers: {
          ...message(id).headers,
          from: `${from.name} <${from.email}>`,
          cc: cc.map((p) => `${p.name} <${p.email}>`).join(", "),
        },
      });
      /** The sync reads a thread, as when an email on it arrives. */
      const arrives = async (messages: SourceMessage[]) => {
        const lease = (await asA(claimSyncLease))!;
        await asA(() =>
          ingestGmailThread(lease.owner, null, messages, [
            "arturo@goamaru.com",
          ]),
        );
        await asA(() => releaseSyncLease(lease.owner));
      };
      /** Add to pipeline on thread "pilot", Ada ticked unless `people` says
       * otherwise, with Gmail's read of the thread answered by `read`. */
      const fromCard = (
        body: {
          thread_id?: string;
          people?: Who[];
          unticked?: Who[];
          company?: object;
          deal: object;
        },
        read: () => Promise<SourceMessage[]>,
      ) =>
        asA(() =>
          addEmailToPipeline(
            {
              action_key: crypto.randomUUID(),
              thread_id: "pilot",
              same_name: "ask",
              people: [ada],
              company: { name: "Acme" },
              ...body,
            },
            { thread: read },
          ),
        ) as Promise<EmailPipelineResult>;
      const linkOf = async (thread: string) =>
        (
          await pool.query(
            "SELECT deal_id,deal_link_source FROM crm_conversations WHERE user_id=$1 AND external_id=$2",
            [A, thread],
          )
        ).rows[0];
      /** Who is kept off which deal, by name. */
      const keptOff = async () =>
        (
          await pool.query(
            "SELECT d.name AS deal,p.name AS person FROM crm_deal_removed_people r JOIN crm_deals d ON d.id=r.deal_id JOIN crm_people p ON p.id=r.person_id WHERE r.user_id=$1 ORDER BY p.name",
            [A],
          )
        ).rows;

      it("the card keeps someone new left unticked off the deal: added as the sync adds them, and still off it when they write, until Link person", async () => {
        await enabled();
        const pilotMail = mail("pilot", ada, [boAtAcme]);
        const { deal_id: deal } = await fromCard(
          { unticked: [boAtAcme], deal: { name: "Pilot" } },
          async () => [pilotMail],
        );
        const acme = (
          await pool.query(
            "SELECT id FROM crm_companies WHERE user_id=$1 AND name='Acme'",
            [A],
          )
        ).rows[0].id;
        // In Motion as the sync adds anyone on an email: hidden until the AI
        // sorts it, in the company that has his work domain.
        expect(await person(boAtAcme.email)).toMatchObject({
          name: "Bo Chen",
          source: "sync",
          hidden: true,
          hidden_reason: "unclassified",
          relationship: null,
          company_id: acme,
        });
        expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
        expect(await keptOff()).toEqual([{ deal: "Pilot", person: "Bo Chen" }]);
        // Bo answers on the thread: it stays on Pilot, and he stays off it.
        await arrives([
          pilotMail,
          mail("pilot-2", boAtAcme, [ada], { thread: "pilot", day: 2 }),
        ]);
        expect(await linkOf("pilot")).toEqual({
          deal_id: deal,
          deal_link_source: "user",
        });
        expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
        // Link person puts him on it, and nothing keeps him off any more.
        const bo = await person(boAtAcme.email);
        await asA(() => linkDealPerson(deal, bo.id));
        expect(await onDeal(deal)).toEqual(["Ada Lovelace", "Bo Chen"]);
        expect(await keptOff()).toEqual([]);
      });

      it("the card names someone new left unticked as the sync would: as the first email names them", async () => {
        await enabled();
        // The latest email calls him Bobby, and so does the card, which
        // lists people from the latest email back.
        const bobby = { email: boAtAcme.email, name: "Bobby" };
        await fromCard(
          { unticked: [bobby], deal: { name: "Pilot" } },
          async () => [
            mail("pilot", ada, [boAtAcme]),
            mail("pilot-2", ada, [bobby], { thread: "pilot", day: 2 }),
          ],
        );
        expect((await person(boAtAcme.email)).name).toBe("Bo Chen");
      });

      it("the card adds no one the sync never would, left unticked: your own address, or a no-reply one", async () => {
        await enabled();
        const mine = { email: "arturo.home@gmail.com", name: "Arturo" };
        const noReply = { email: "no-reply@acme.org", name: "Acme" };
        await fromCard(
          { unticked: [mine, noReply], deal: { name: "Pilot" } },
          async () => [
            mail("pilot", ada, [noReply]),
            {
              ...mail("pilot-2", mine, [ada], { thread: "pilot", day: 2 }),
              labels: ["SENT"],
            },
          ],
        );
        expect(await person(mine.email)).toBeUndefined();
        expect(await person(noReply.email)).toBeUndefined();
        expect(await keptOff()).toEqual([]);
      });

      it("the card keeps them off when Gmail can't be read as it saves, through the sync's later read", async () => {
        await enabled();
        const pilotMail = mail("pilot", ada, [boAtAcme]);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const saved = await fromCard(
          { unticked: [boAtAcme], deal: { name: "Pilot" } },
          async () => {
            throw new Error("Gmail is down");
          },
        );
        warn.mockRestore();
        expect(saved).toMatchObject({ attached: false, next_sync: true });
        // Added now, as the sync would add him, so Motion can keep him off.
        expect(await person(boAtAcme.email)).toMatchObject({
          name: "Bo Chen",
          source: "sync",
          hidden: true,
          hidden_reason: "unclassified",
        });
        // The sync reads the email: Pilot's, through Ada, without Bo.
        await asA(() => runCrmSync({ client: inbox([pilotMail]) }));
        expect(await linkOf("pilot")).toEqual({
          deal_id: saved.deal_id,
          deal_link_source: "rule",
        });
        expect(await onDeal(saved.deal_id)).toEqual(["Ada Lovelace"]);
      });

      it("the card, on a deal Motion has, keeps off someone it knows left unticked, leaves someone already on it, and a tick puts them back", async () => {
        await enabled();
        const acme = await company("Acme");
        // Bo is in Motion, and Cy is on Pilot already.
        const bo = await someone("Bo Chen");
        const cy = await someone("Cy Ward");
        // Ada wrote before too, copying in Bo.
        await asA(() =>
          runCrmSync({ client: inbox([mail("kickoff", ada, [bo])]) }),
        );
        const { id: deal } = await pilot(acme, {}, [cy.id]);
        const pilotMail = mail("pilot", ada, [bo, cy], { day: 2 });
        const before = (await shown())["Bo Chen"];
        const { earlier } = await fromCard(
          {
            unticked: [bo, cy].map(who),
            company: { id: acme },
            deal: { id: deal },
          },
          async () => [pilotMail],
        );
        expect(await onDeal(deal)).toEqual(["Ada Lovelace", "Cy Ward"]);
        expect(await keptOff()).toEqual([{ deal: "Pilot", person: "Bo Chen" }]);
        // Ada's earlier email came along, without Bo.
        expect(earlier).toBe(1);
        expect(await linkOf("kickoff")).toEqual({
          deal_id: deal,
          deal_link_source: "rule",
        });
        // Kept off, and otherwise left as he was.
        expect((await shown())["Bo Chen"]).toEqual(before);
        await arrives([
          pilotMail,
          mail("pilot-2", bo, [ada, cy], { thread: "pilot", day: 3 }),
        ]);
        expect(await onDeal(deal)).toEqual(["Ada Lovelace", "Cy Ward"]);
        // Ticked on the card, he joins it, and nothing keeps him off.
        await fromCard(
          {
            people: [ada, who(bo)],
            unticked: [who(cy)],
            company: { id: acme },
            deal: { id: deal },
          },
          async () => [pilotMail],
        );
        expect(await onDeal(deal)).toEqual([
          "Ada Lovelace",
          "Bo Chen",
          "Cy Ward",
        ]);
        expect(await keptOff()).toEqual([]);
      });

      it("the card keeps off someone deleted from Motion left unticked, once they're brought back", async () => {
        await enabled();
        const bo = await someone("Bo Chen", { hidden_reason: "unclassified" });
        await asA(() => deleteRecords("people", { ids: [bo.id] }));
        const pilotMail = mail("pilot", ada, [bo]);
        const { deal_id: deal } = await fromCard(
          { unticked: [who(bo)], deal: { name: "Pilot" } },
          async () => [pilotMail],
        );
        expect(await keptOff()).toEqual([{ deal: "Pilot", person: "Bo Chen" }]);
        await asA(() => restoreRecords("people", { ids: [bo.id] }));
        await arrives([
          pilotMail,
          mail("pilot-2", bo, [ada], { thread: "pilot", day: 2 }),
        ]);
        expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
      });

      it("the card keeps off someone left unticked whom Motion asks about, once Needs a look says who they are", async () => {
        await enabled();
        // Motion has a Bo Chen at another address, so it asks who
        // bo@acme.org is.
        const bo = await someone("Bo Chen");
        const pilotMail = mail("pilot", ada, [boAtAcme]);
        const { deal_id: deal } = await fromCard(
          { unticked: [boAtAcme], deal: { name: "Pilot" } },
          async () => [pilotMail],
        );
        const asked = (
          await pool.query<{ id: string }>(
            "SELECT id FROM crm_review_items WHERE user_id=$1 AND kind='identity_match' AND status='open'",
            [A],
          )
        ).rows;
        expect(asked).toHaveLength(1);
        // It's him: bo@acme.org joins his record, and he stays off Pilot.
        await asA(() =>
          resolveReview(asked[0].id, { action: "attach", person_id: bo.id }),
        );
        expect(await keptOff()).toEqual([{ deal: "Pilot", person: "Bo Chen" }]);
        await arrives([
          pilotMail,
          mail("pilot-2", boAtAcme, [ada], { thread: "pilot", day: 2 }),
        ]);
        expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
      });

      it("the card keeps off someone left unticked whom Motion asks about, though their reply in the thread gives another name", async () => {
        await enabled();
        // Motion asks who bo@acme.org is by the name Ada's email gives him,
        // Bo Chen. His reply signs only "Bo", which nobody in Motion has, so
        // reading the thread as it saves adds him under that name.
        await someone("Bo Chen");
        const bo = { email: boAtAcme.email, name: "Bo" };
        const thread = [
          mail("pilot", ada, [boAtAcme]),
          mail("pilot-2", bo, [ada], { thread: "pilot", day: 2 }),
        ];
        const { deal_id: deal } = await fromCard(
          { unticked: [bo], deal: { name: "Pilot" } },
          async () => thread,
        );
        expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
        expect(await keptOff()).toEqual([{ deal: "Pilot", person: "Bo" }]);
        await arrives([
          ...thread,
          mail("pilot-3", bo, [ada], { thread: "pilot", day: 3 }),
        ]);
        expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
      });

      it("the card keeps off someone left unticked whom Motion asks about when Gmail can't be read as it saves, though the sync's read names them otherwise", async () => {
        await enabled();
        await someone("Bo Chen");
        // Ada's email copies in his bare address; he replies as Bo Chen.
        const first = mail("pilot", ada);
        const thread = [
          { ...first, headers: { ...first.headers, cc: boAtAcme.email } },
          mail("pilot-2", boAtAcme, [ada], { thread: "pilot", day: 2 }),
        ];
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { deal_id: deal } = await fromCard(
          { unticked: [boAtAcme], deal: { name: "Pilot" } },
          async () => {
            throw new Error("Gmail is down");
          },
        );
        warn.mockRestore();
        await asA(() => runCrmSync({ client: inbox(thread) }));
        expect(await linkOf("pilot")).toEqual({
          deal_id: deal,
          deal_link_source: "rule",
        });
        expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
        expect(await keptOff()).toEqual([{ deal: "Pilot", person: "Bo Chen" }]);
      });

      it.each([
        ["the sync adds them under a name nobody in Motion has", false],
        [
          "Needs a look asks again under a name someone in Motion has, and its answer",
          true,
        ],
      ])(
        "the card keeps off someone left unticked after an Ignore of who they are, once %s",
        async (_, asksAgain) => {
          await enabled();
          await someone("Bo Chen");
          // Bobby, at Northwind, has the name Bo's reply signs with.
          if (asksAgain)
            await asA(() =>
              resolvePerson({
                name: "Bobby",
                identities: [email("bobby@northwind.org")],
                source: "manual",
              }),
            );
          // Motion asked who bo@acme.org is, and that was set to Ignore.
          await asA(() =>
            runCrmSync({ client: inbox([mail("hello", boAtAcme)]) }),
          );
          const ignored = (
            await pool.query<{ id: string }>(
              "SELECT id FROM crm_review_items WHERE user_id=$1 AND kind='identity_match'",
              [A],
            )
          ).rows;
          expect(ignored).toHaveLength(1);
          await asA(() => resolveReview(ignored[0].id, { action: "dismiss" }));
          const pilotMail = mail("pilot", ada, [boAtAcme], { day: 2 });
          const { deal_id: deal } = await fromCard(
            { unticked: [boAtAcme], deal: { name: "Pilot" } },
            async () => [pilotMail],
          );
          expect(await keptOff()).toEqual([]);
          const bobby = { email: boAtAcme.email, name: "Bobby" };
          const reply = mail("pilot-2", bobby, [ada], {
            thread: "pilot",
            day: 3,
          });
          await arrives([pilotMail, reply]);
          if (asksAgain) {
            const asked = (
              await pool.query<{ id: string }>(
                "SELECT id FROM crm_review_items WHERE user_id=$1 AND kind='identity_match' AND status='open'",
                [A],
              )
            ).rows;
            expect(asked).toHaveLength(1);
            // Someone new: bo@acme.org is Bo's, and he stays off Pilot.
            await asA(() =>
              resolveReview(asked[0].id, { action: "create", name: "Bobby" }),
            );
            await arrives([pilotMail, reply]);
          }
          expect(await keptOff()).toEqual([{ deal: "Pilot", person: "Bobby" }]);
          expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
        },
      );

      it.each([
        ["someone new", "new"],
        ["the Bo Chen Motion has", "same"],
      ])(
        "the card keeps off someone left unticked whom Motion asks about, once Add person answers on the spot that they're %s",
        async (_, answer) => {
          await enabled();
          const bo = await someone("Bo Chen");
          const pilotMail = mail("pilot", ada, [boAtAcme]);
          const { deal_id: deal } = await fromCard(
            { unticked: [boAtAcme], deal: { name: "Pilot" } },
            async () => [pilotMail],
          );
          await asA(() =>
            createRecord("people", {
              name: "Bo Chen",
              identities: [email(boAtAcme.email)],
              same_name: answer === "new" ? "new" : bo.id,
            }),
          );
          // The question in Needs a look is answered too.
          expect(
            (
              await pool.query(
                "SELECT status FROM crm_review_items WHERE kind='identity_match'",
              )
            ).rows,
          ).toEqual([{ status: "resolved" }]);
          const kept = (await person(boAtAcme.email)).id;
          expect(kept === bo.id).toBe(answer === "same");
          expect(
            (
              await pool.query(
                "SELECT person_id FROM crm_deal_removed_people WHERE deal_id=$1",
                [deal],
              )
            ).rows,
          ).toEqual([{ person_id: kept }]);
          await arrives([
            pilotMail,
            mail("pilot-2", boAtAcme, [ada], { thread: "pilot", day: 2 }),
          ]);
          expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
        },
      );

      it("the email's check says which deals each person on it is kept off, for the card to leave them unticked there", async () => {
        await enabled();
        const acme = await company("Acme");
        const adaInMotion = await someone("Ada Lovelace");
        const bo = await someone("Bo Chen");
        await someone("Cy Ward");
        const { id: deal } = await pilot(acme, {}, [adaInMotion.id, bo.id]);
        // Bo is on another deal too, and nobody is kept off that one.
        await pilot(acme, {}, [bo.id]);
        // Bo was taken off Pilot with Remove. Cy at Acme was left unticked
        // on a card for Pilot while Motion asks who he is, as it has another
        // Cy Ward.
        await asA(() => removeDealPerson(deal, bo.id, { keepEmails: true }));
        await fromCard(
          {
            thread_id: "cy",
            people: [who(adaInMotion)],
            unticked: [cyAtAcme],
            company: { id: acme },
            deal: { id: deal },
          },
          async () => [mail("cy", adaInMotion, [cyAtAcme])],
        );
        const check = await asA(() =>
          emailPipelinePreview({
            thread: "next",
            emails: [adaInMotion.email, bo.email, cyAtAcme.email, dee.email],
          }),
        );
        expect(check.people.map((p) => [p.email, p.kept_off])).toEqual([
          [adaInMotion.email, undefined],
          [bo.email, [deal]],
          [cyAtAcme.email, [deal]],
          [dee.email, undefined],
        ]);
      });

      // Ruling 5, as D39 changed it on December 9: a new deal made by hand
      // picks up the earlier email its people are on, but not its company's,
      // nor a thread with someone on another deal. An import picks up none.
      const cyAtAcme: Who = { email: "cy@acme.org", name: "Cy Ward" };
      const dee: Who = { email: "dee@northwind.org", name: "Dee Park" };
      /** Before any deal at Acme, which has the domain acme.org: Ada wrote
       * alone, Cy (at Acme too) wrote alone, and Ada wrote with Dee, who is
       * on Northwind's Renewal. Returns Acme's id. */
      const earlierMail = async () => {
        const acme = await company("Acme");
        await pool.query(
          "INSERT INTO crm_company_domains(user_id,domain,company_id) VALUES($1,'acme.org',$2)",
          [A, acme],
        );
        await asA(() =>
          runCrmSync({
            client: inbox([
              mail("ada-alone", ada),
              mail("cy-alone", cyAtAcme),
              mail("with-dee", ada, [dee]),
            ]),
          }),
        );
        // Straight into the tables, so Renewal links nothing by itself.
        const deePark = await person(dee.email);
        const renewal = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_deals(user_id,name,company_id,stage) VALUES($1,'Renewal',$2,'exploring') RETURNING id",
            [A, deePark.company_id],
          )
        ).rows[0].id;
        await pool.query(
          "INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) VALUES($1,$2,$3,'involved')",
          [A, renewal, deePark.id],
        );
        return acme;
      };
      /** Each way a new deal, Pilot at Acme with Ada, is made by hand.
       * Returns its id. */
      const newDeals: Array<[string, (acme: string) => Promise<string>]> = [
        [
          "Add deal",
          async (acme) =>
            (await pilot(acme, {}, [(await person(ada.email)).id])).id,
        ],
        [
          "the card's New deal",
          async (acme) =>
            (
              await fromCard(
                {
                  thread_id: "now",
                  company: { id: acme },
                  deal: { name: "Pilot" },
                },
                async () => [mail("now", ada, [], { day: 5 })],
              )
            ).deal_id,
        ],
      ];

      it.each(newDeals)(
        "%s picks up its people's earlier email only: not a colleague's at the company, nor a thread with someone on another deal",
        async (_, make) => {
          await enabled();
          const deal = await make(await earlierMail());
          expect(await linkOf("ada-alone")).toEqual({
            deal_id: deal,
            deal_link_source: "rule",
          });
          for (const thread of ["cy-alone", "with-dee"])
            expect(await linkOf(thread), thread).toEqual({
              deal_id: null,
              deal_link_source: null,
            });
          // Nothing asks which deal old mail is about.
          expect(
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM crm_review_items WHERE kind='deal_choice'",
              )
            ).rows[0].n,
          ).toBe(0);
        },
      );
      it("an import picks up no earlier email", async () => {
        await enabled();
        await earlierMail();
        const { results } = await asA(() =>
          importRows({
            source: "attio_deals",
            rows: [{ key: "pilot", name: "Pilot", company: "Acme" }],
          }),
        );
        expect(results).toMatchObject([{ status: "imported" }]);
        for (const thread of ["ada-alone", "cy-alone", "with-dee"])
          expect(await linkOf(thread), thread).toEqual({
            deal_id: null,
            deal_link_source: null,
          });
      });

      it("the card, on a deal Motion has, still brings only its people's earlier email, as Link person does", async () => {
        await enabled();
        const acme = await earlierMail();
        // Straight into the table, so Pilot links nothing by itself.
        const deal = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_deals(user_id,name,company_id,stage) VALUES($1,'Pilot',$2,'exploring') RETURNING id",
            [A, acme],
          )
        ).rows[0].id;
        await fromCard(
          { thread_id: "now", company: { id: acme }, deal: { id: deal } },
          async () => [mail("now", ada, [], { day: 5 })],
        );
        expect(await linkOf("ada-alone")).toEqual({
          deal_id: deal,
          deal_link_source: "rule",
        });
        expect(await linkOf("cy-alone")).toEqual({
          deal_id: null,
          deal_link_source: null,
        });
      });

      describe("a new deal's older email and people (D39)", () => {
        const unlinked = { deal_id: null, deal_link_source: null };
        const byRule = (deal: string) => ({
          deal_id: deal,
          deal_link_source: "rule",
        });
        /** A deal's id, by its name. */
        const dealNamed = async (name: string) =>
          (
            await pool.query<{ id: string }>(
              "SELECT id FROM crm_deals WHERE user_id=$1 AND name=$2",
              [A, name],
            )
          ).rows[0].id;
        /** Pilot at `acme`, made with Ada, with `fields`. Returns its id. */
        const pilotWithAda = async (acme: string, fields: object = {}) =>
          (await pilot(acme, fields, [(await person(ada.email)).id]))
            .id as string;

        it.each([
          ["won", "customer"],
          ["Not a fit", "not_a_fit"],
          ["Parked", "parked"],
        ])(
          "someone on a %s deal keeps a thread off a new deal",
          async (_, stage) => {
            await enabled();
            const acme = await earlierMail();
            await pool.query(
              "UPDATE crm_deals SET stage=$2 WHERE user_id=$1 AND name='Renewal'",
              [A, stage],
            );
            const deal = await pilotWithAda(acme);
            expect(await linkOf("ada-alone")).toEqual(byRule(deal));
            // Renewal takes no new email at this stage, but it is still Dee's.
            expect(await linkOf("with-dee")).toEqual(unlinked);
          },
        );
        it("someone on a deleted deal doesn't keep a thread off a new deal", async () => {
          await enabled();
          const acme = await earlierMail();
          await pool.query(
            "UPDATE crm_deals SET archived_at=now() WHERE user_id=$1 AND name='Renewal'",
            [A],
          );
          const deal = await pilotWithAda(acme);
          expect(await linkOf("with-dee")).toEqual(byRule(deal));
          expect(await onDeal(deal)).toEqual(["Ada Lovelace", "Dee Park"]);
        });
        it("someone taken off a deal by hand doesn't keep a thread off a new deal", async () => {
          await enabled();
          const acme = await earlierMail();
          const renewal = await dealNamed("Renewal");
          const deePark = (await person(dee.email)).id;
          await asA(() =>
            removeDealPerson(renewal, deePark, { keepEmails: true }),
          );
          const deal = await pilotWithAda(acme);
          expect(await linkOf("with-dee")).toEqual(byRule(deal));
        });
        it.each(["customer", "parked"])(
          "a deal made at %s takes no earlier email",
          async (stage) => {
            await enabled();
            const acme = await earlierMail();
            await pilotWithAda(acme, { stage });
            expect(await linkOf("ada-alone")).toEqual(unlinked);
          },
        );
        it("a foundation deal made with its program officer takes her threads, not a colleague's (Dec 9, Community Equity Fund)", async () => {
          await enabled();
          const tbf = await company("The Boston Foundation");
          await pool.query(
            "INSERT INTO crm_company_domains(user_id,domain,company_id) VALUES($1,'tbf.org',$2)",
            [A, tbf],
          );
          const ana: Who = { email: "ana@tbf.org", name: "Ana Ruiz" };
          const ben: Who = { email: "ben@tbf.org", name: "Ben Ortiz" };
          await asA(() =>
            runCrmSync({
              client: inbox([mail("ana-grant", ana), mail("ben-search", ben)]),
            }),
          );
          const deal = (
            await pilot(tbf, { name: "Community Equity Fund" }, [
              (await person(ana.email)).id,
            ])
          ).id as string;
          expect(await linkOf("ana-grant")).toEqual(byRule(deal));
          expect(await linkOf("ben-search")).toEqual(unlinked);
        });
        it("someone with a closed earlier deal keeps those threads where they are (Dec 9, Nerea Castro)", async () => {
          await enabled();
          const nerea: Who = { email: "nerea@gmail.com", name: "Nerea Castro" };
          await asA(() =>
            runCrmSync({
              client: inbox([
                mail("stage-one-a", nerea),
                mail("stage-one-b", nerea, [], { day: 2 }),
              ]),
            }),
          );
          const her = (await person(nerea.email)).id as string;
          // Stage One, won at one amount: straight into the tables, so it
          // links nothing by itself.
          const stageOne = (
            await pool.query<{ id: string }>(
              "INSERT INTO crm_deals(user_id,name,stage) VALUES($1,'Stage One','customer') RETURNING id",
              [A],
            )
          ).rows[0].id;
          await pool.query(
            "INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) VALUES($1,$2,$3,'involved')",
            [A, stageOne, her],
          );
          const stageTwo = await asA(() =>
            createRecord("deals", { name: "Stage Two", person_ids: [her] }),
          );
          if (!("id" in stageTwo)) throw new Error("deal expected");
          for (const thread of ["stage-one-a", "stage-one-b"])
            expect(await linkOf(thread), thread).toEqual(unlinked);
          // Link person, asked again, brings none either.
          expect(
            await asA(() => linkDealPerson(stageTwo.id as string, her)),
          ).toMatchObject({ linked: 0 });
        });

        // Group emails: one with more than 10 people on it brings none of
        // them to a deal, wherever it goes on one by itself.
        /** `n` people at a city, `<tag>-<i>@city.gov`, as an email copies
         * them in. */
        const crowd = (n: number, tag: string): Who[] =>
          Array.from({ length: n }, (_, i) => ({
            email: `${tag}-${i}@city.gov`,
            name: `Holder ${tag} ${i}`,
          }));
        const names = (people: Who[]) => people.map((p) => p.name);

        it("the look-back links a group email, but none of its people join; one with 10 brings them all", async () => {
          await enabled();
          const acme = await company("Acme");
          const ten = crowd(9, "t");
          await asA(() =>
            runCrmSync({
              client: inbox([
                mail("group", ada, crowd(10, "g")),
                mail("ten", ada, ten),
              ]),
            }),
          );
          const deal = await pilotWithAda(acme);
          expect(await linkOf("group")).toEqual(byRule(deal));
          expect(await linkOf("ten")).toEqual(byRule(deal));
          expect(await onDeal(deal)).toEqual(["Ada Lovelace", ...names(ten)]);
        });
        it("the email's check says how many people Motion keeps for its thread, as a group is counted", async () => {
          await enabled();
          await asA(() =>
            runCrmSync({
              client: inbox([
                mail("group", ada, crowd(10, "g")),
                mail("ten", ada, crowd(9, "t")),
              ]),
            }),
          );
          const kept = async (thread: string) =>
            (
              await asA(() =>
                emailPipelinePreview({ thread, emails: [ada.email] }),
              )
            ).people_count;
          expect(await kept("group")).toBe(11);
          expect(await kept("ten")).toBe(10);
          // A thread Motion doesn't have: the card counts it itself.
          expect(await kept("unseen")).toBeNull();
        });
        it("new email adds nobody to a deal once its thread has more than 10 people", async () => {
          await enabled();
          const acme = await company("Acme");
          await asA(() => runCrmSync({ client: inbox([mail("kept", ada)]) }));
          const deal = await pilotWithAda(acme);
          // On Pilot by hand, so the link is kept at each new email.
          await pool.query(
            "UPDATE crm_conversations SET deal_link_source='user' WHERE user_id=$1 AND external_id='kept'",
            [A],
          );
          await arrives([
            mail("kept", ada),
            mail("kept-2", ada, crowd(10, "k"), { thread: "kept", day: 2 }),
          ]);
          expect(await linkOf("kept")).toEqual({
            deal_id: deal,
            deal_link_source: "user",
          });
          expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
          // A new thread goes on Pilot by rule, with nobody from it.
          await arrives([mail("fresh", ada, crowd(10, "f"), { day: 3 })]);
          expect(await linkOf("fresh")).toEqual(byRule(deal));
          expect(await onDeal(deal)).toEqual(["Ada Lovelace"]);
          // With 10 on it, its people join as before.
          const small = crowd(9, "s");
          await arrives([mail("small", ada, small, { day: 4 })]);
          expect(await linkOf("small")).toEqual(byRule(deal));
          expect(await onDeal(deal)).toEqual(["Ada Lovelace", ...names(small)]);
        });
        it.each([
          [10, "none of"],
          [9, "all of"],
        ])(
          "Remove → Take them off moves an email to its other deal with %s copied in, bringing %s them",
          async (copied) => {
            await enabled();
            const acme = await company("Acme");
            const copiedIn = crowd(copied, "r");
            // Synced while no deal is in Motion, so it's on none.
            await asA(() =>
              runCrmSync({ client: inbox([mail("bid", ada, copiedIn)]) }),
            );
            const adaId = (await person(ada.email)).id;
            const first = (await person(copiedIn[0].email)).id;
            // Straight into the tables, so neither links anything by itself.
            const insertDeal = async (name: string, companyId: string | null) =>
              (
                await pool.query<{ id: string }>(
                  "INSERT INTO crm_deals(user_id,name,company_id,stage) VALUES($1,$2,$3,'exploring') RETURNING id",
                  [A, name, companyId],
                )
              ).rows[0].id;
            const deal = await insertDeal("Pilot", acme);
            const renewal = await insertDeal("Renewal", null);
            await pool.query(
              "INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) VALUES($1,$2,$3,'involved'),($1,$4,$5,'involved')",
              [A, deal, adaId, renewal, first],
            );
            await pool.query(
              "UPDATE crm_conversations SET deal_id=$2,deal_link_source='rule' WHERE user_id=$1 AND external_id='bid'",
              [A, deal],
            );
            await asA(() => removeDealPerson(deal, adaId, { keepEmails: false }));
            expect(await linkOf("bid")).toEqual(byRule(renewal));
            expect(await onDeal(renewal)).toEqual(
              copied === 10
                ? [copiedIn[0].name]
                : ["Ada Lovelace", ...names(copiedIn)],
            );
          },
        );
        it.each([
          [11, "none of"],
          [10, "all of"],
        ])(
          'answering "Which deal is this about?" on an email with %s people puts it on the deal and %s them',
          async (n) => {
            await enabled();
            const acme = await company("Acme");
            const people: Someone[] = [];
            for (const first of [
              "Ann", "Bea", "Cal", "Dov", "Eve", "Fay", "Gus", "Hal", "Ivy", "Jon", "Kai",
            ].slice(0, n))
              people.push(await someone(`${first} Asker`));
            const { id } = await pilot(acme);
            await whichDeal(people, id);
            expect(await linkOf("t-which")).toEqual({
              deal_id: id,
              deal_link_source: "user",
            });
            expect(await onDeal(id)).toEqual(
              n === 11 ? [] : people.map((p) => p.name),
            );
          },
        );
        it("a city's addendum to its plan holders joins the RFP deal, but none of the plan holders do (Dec 9, Revere RFP)", async () => {
          await enabled();
          const revere = await company("City of Revere");
          await pool.query(
            "INSERT INTO crm_company_domains(user_id,domain,company_id) VALUES($1,'revere.org',$2)",
            [A, revere],
          );
          const pat: Who = { email: "pat@revere.org", name: "Pat Keane" };
          await asA(() =>
            runCrmSync({
              client: inbox([mail("addendum-1", pat, crowd(26, "bidder"))]),
            }),
          );
          const deal = (
            await pilot(revere, { name: "Revere RFP" }, [
              (await person(pat.email)).id,
            ])
          ).id as string;
          expect(await linkOf("addendum-1")).toEqual(byRule(deal));
          expect(await onDeal(deal)).toEqual(["Pat Keane"]);
        });

        // Meetings: one from before a deal was made is the deal's only by the
        // rules for its older email, and a group meeting adds nobody.
        /** An accepted meeting Arturo set up, `days` from now (ago when
         * negative), with `attendees`. */
        const meeting = (
          id: string,
          attendees: Who[],
          days: number,
          version = "v1",
        ): SourceEvent => {
          const start = Date.now() + days * 86400000;
          return {
            id,
            version,
            title: id,
            startsAt: new Date(start).toISOString(),
            endsAt: new Date(start + 3600000).toISOString(),
            status: "confirmed",
            organizer: "arturo@goamaru.com",
            organizerSelf: true,
            selfResponse: "accepted",
            attendees: attendees.map(({ email, name }) => ({
              email,
              name,
              self: false,
              resource: false,
              response: "accepted" as const,
            })),
          };
        };
        /** The calendar pass files `event`. */
        const file = (event: SourceEvent) =>
          asA(() =>
            runCrmSync({
              client: source({
                listMessages: async () => ({ ids: [], pageToken: null }),
                calendarPage: async () => ({
                  events: [event],
                  pageToken: null,
                  cursor: `${event.id}-${event.version}`,
                }),
                event: async () => event,
              }),
            }),
          );
        /** The deal meeting `id` is on. It must have been filed. */
        const meetingDeal = async (id: string) =>
          (
            await pool.query(
              "SELECT deal_id FROM crm_meetings WHERE user_id=$1 AND google_event_id=$2",
              [A, id],
            )
          ).rows[0].deal_id as string | null;
        /** Made 30 days ago, so a meeting 60 days ago is from before it. */
        const madeAMonthAgo = (deal: string) =>
          pool.query(
            "UPDATE crm_deals SET created_at=now()-interval '30 days' WHERE id=$1",
            [deal],
          );

        it("a deal made with only a company skips a past meeting with someone there, but takes a later one", async () => {
          await enabled();
          const acme = await company("Acme");
          const cy = await someone("Cy Ward", { company_id: acme });
          const { id: deal } = await pilot(acme);
          await madeAMonthAgo(deal);
          await file(meeting("before", [cy], -60));
          expect(await meetingDeal("before")).toBeNull();
          expect(await onDeal(deal)).toEqual([]);
          await file(meeting("after", [cy], -10));
          expect(await meetingDeal("after")).toBe(deal);
          expect(await onDeal(deal)).toEqual(["Cy Ward"]);
        });
        it("a past meeting with one of the deal's people joins the deal", async () => {
          await enabled();
          const acme = await company("Acme");
          const ida = await someone("Ida Lane", { company_id: acme });
          const bo = await someone("Bo Chen");
          const { id: deal } = await pilot(acme, {}, [ida.id]);
          await madeAMonthAgo(deal);
          await file(meeting("kickoff", [ida, bo], -60));
          expect(await meetingDeal("kickoff")).toBe(deal);
          expect(await onDeal(deal)).toEqual(["Bo Chen", "Ida Lane"]);
        });
        it("a past meeting stays off a deal when someone at it is on another deal, even a won one", async () => {
          await enabled();
          const acme = await company("Acme");
          const ida = await someone("Ida Lane", { company_id: acme });
          const deePark = await someone("Dee Park");
          // Renewal, won at one amount: straight into the tables.
          const renewal = (
            await pool.query<{ id: string }>(
              "INSERT INTO crm_deals(user_id,name,stage) VALUES($1,'Renewal','customer') RETURNING id",
              [A],
            )
          ).rows[0].id;
          await pool.query(
            "INSERT INTO crm_deal_people(user_id,deal_id,person_id,role) VALUES($1,$2,$3,'involved')",
            [A, renewal, deePark.id],
          );
          const { id: deal } = await pilot(acme, {}, [ida.id]);
          await madeAMonthAgo(deal);
          await file(meeting("catch-up", [ida, deePark], -60));
          expect(await meetingDeal("catch-up")).toBeNull();
          expect(await onDeal(deal)).toEqual(["Ida Lane"]);
        });
        it("a meeting already on a deal stays there", async () => {
          await enabled();
          const acme = await company("Acme");
          const ida = await someone("Ida Lane", { company_id: acme });
          const renewal = (
            await pool.query<{ id: string }>(
              "INSERT INTO crm_deals(user_id,name,company_id,stage) VALUES($1,'Renewal',$2,'exploring') RETURNING id",
              [A, acme],
            )
          ).rows[0].id;
          const { id: deal } = await pilot(acme, {}, [ida.id]);
          await madeAMonthAgo(deal);
          // Filed on Renewal before; it changed since, so it's filed again.
          const event = meeting("review", [ida], -60, "v2");
          await pool.query(
            "INSERT INTO crm_meetings(user_id,google_event_id,title,starts_at,ends_at,status,source_version,deal_id) VALUES($1,'review','review',$2,$3,'confirmed','v1',$4)",
            [A, event.startsAt, event.endsAt, renewal],
          );
          await file(event);
          expect(await meetingDeal("review")).toBe(renewal);
        });
        it("a meeting with more than 10 people adds none of them to a deal; one with 10 adds them all", async () => {
          await enabled();
          const acme = await company("Acme");
          const ida = await someone("Ida Lane", { company_id: acme });
          const { id: deal } = await pilot(acme, {}, [ida.id]);
          await file(meeting("webinar", [ida, ...crowd(10, "w")], 2));
          expect(await meetingDeal("webinar")).toBe(deal);
          expect(await onDeal(deal)).toEqual(["Ida Lane"]);
          const ten = crowd(9, "n");
          await file(meeting("workshop", [ida, ...ten], 3));
          expect(await meetingDeal("workshop")).toBe(deal);
          expect(await onDeal(deal)).toEqual([...names(ten), "Ida Lane"]);
        });
      });

      // Ruling 6: someone added by hand with a company and a work email
      // brings the domain to that company, so their colleagues land in it
      // too, unless a company in Motion has it, other than an empty one
      // Motion named after it. No company is named after the domain then,
      // and a deleted company's domain is free. The sync, which adds people
      // without a company, files them as before.
      const jane: Who = { email: "jane@acme.org", name: "Jane Doe" };
      const adaAtHome: Who = { email: "ada@gmail.com", name: "Ada Lovelace" };
      /** Each domain in Motion, and the name of the company that has it. */
      const domains = async () =>
        Object.fromEntries(
          (
            await pool.query<{ domain: string; name: string }>(
              "SELECT d.domain,c.name FROM crm_company_domains d JOIN crm_companies c ON c.id=d.company_id WHERE d.user_id=$1",
              [A],
            )
          ).rows.map((d) => [d.domain, d.name]),
        );
      /** Every company, deleted ones too, by name. */
      const companies = async () =>
        (
          await pool.query<{ name: string }>(
            "SELECT name FROM crm_companies WHERE user_id=$1 ORDER BY name",
            [A],
          )
        ).rows.map((c) => c.name);
      /** The name of the company someone is in, by address. */
      const companyOf = async (address: string) =>
        (
          await pool.query(
            "SELECT c.name FROM crm_people p JOIN crm_person_identities i ON i.person_id=p.id LEFT JOIN crm_companies c ON c.id=p.company_id WHERE i.value=$1",
            [address],
          )
        ).rows[0].name as string | null;
      /** A company with a website, which has its domain. */
      const withSite = async (name: string, website: string) => {
        const row = await asA(() =>
          createRecord("companies", { name, website }),
        );
        if (!("id" in row)) throw new Error("company expected");
        return row.id as string;
      };
      /** A company Motion named after `domain` for someone it found there,
       * as the sync makes one, which has the domain. */
      const motionMade = async (domain: string) => {
        const id = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_companies(user_id,name,source) VALUES($1,$2,'sync') RETURNING id",
            [A, domain],
          )
        ).rows[0].id;
        await pool.query(
          "INSERT INTO crm_company_domains(user_id,domain,company_id) VALUES($1,$2,$3)",
          [A, domain, id],
        );
        return id;
      };
      /** Bo writes from acme.org too, and the sync adds him. */
      const boWrites = async () => {
        await enabled();
        await asA(() =>
          runCrmSync({ client: inbox([mail("bo-writes", boAtAcme)]) }),
        );
      };
      /** Add person, for Jane at jane@acme.org, with `fields`. */
      const addJane = (fields: object) =>
        asA(() =>
          createRecord("people", {
            name: jane.name,
            identities: [email(jane.email)],
            same_name: "ask",
            ...fields,
          }),
        );
      /** KITT adds someone with `fields`, and it's approved. */
      const kittAdds = async (fields: object) => {
        const proposed = await asA(() =>
          proposeAction(
            {
              action: "create",
              record_type: "people",
              record_id: null,
              fields,
              reason: "Asked for it",
            },
            "kitt",
            crypto.randomUUID(),
          ),
        );
        return asA(() => approveAction(proposed.id, true));
      };
      /** Each way someone is added by hand with a company: Jane, with Acme
       * Corp. */
      const withCompany: Array<[string, () => Promise<unknown>]> = [
        [
          "Add person, with Acme Corp picked",
          async () => addJane({ company_id: await company("Acme Corp") }),
        ],
        [
          "Add person, with Acme Corp typed",
          () => addJane({ company: { name: "Acme Corp" } }),
        ],
        [
          "KITT",
          async () =>
            kittAdds({
              name: jane.name,
              identities: [email(jane.email)],
              company_id: await company("Acme Corp"),
            }),
        ],
        [
          "an import",
          () =>
            asA(() =>
              importRows({
                source: "tracker",
                rows: [
                  {
                    key: "jane",
                    name: jane.name,
                    email: jane.email,
                    company: "Acme Corp",
                  },
                ],
              }),
            ),
        ],
        [
          "the email's card, for the sender",
          () =>
            fromCard(
              {
                people: [jane],
                company: { name: "Acme Corp" },
                deal: { name: "Pilot" },
              },
              async () => [mail("pilot", jane)],
            ),
        ],
        [
          "the email's card, for someone else ticked at the sender's domain",
          () =>
            fromCard(
              {
                people: [ada, jane],
                company: { name: "Acme Corp" },
                deal: { name: "Pilot" },
              },
              async () => [mail("pilot", ada, [jane])],
            ),
        ],
      ];

      it.each(withCompany)(
        "%s gives their work domain to that company and names none after it, so a colleague the sync adds joins it",
        async (_, add) => {
          await add();
          expect(await companies()).toEqual(["Acme Corp"]);
          expect(await domains()).toEqual({ "acme.org": "Acme Corp" });
          expect(await companyOf(jane.email)).toBe("Acme Corp");
          await boWrites();
          expect(await companyOf(boAtAcme.email)).toBe("Acme Corp");
        },
      );

      // The owner's call on October 28: on the card, only people at the
      // sender's work domain or at one the company has, and those with a
      // personal address, go in the company. Someone copied in from another
      // firm joins the deal, filed by their own firm, domain and all.
      it("the card files someone copied in from another firm by their own firm, and puts people at the sender's or the company's domain, or a personal address, in the company", async () => {
        /** Each person's company by address, and whether it's kept as
         * filed by hand. */
        const filed = async (people: Who[]) =>
          Promise.all(
            people.map(async ({ email }) => {
              const row = (
                await pool.query(
                  "SELECT c.name,'company_id'=ANY(p.locked_fields) AS kept FROM crm_people p JOIN crm_person_identities i ON i.person_id=p.id LEFT JOIN crm_companies c ON c.id=p.company_id WHERE i.value=$1",
                  [email],
                )
              ).rows[0];
              return [row.name, row.kept];
            }),
          );
        const cy: Who = { email: "cy@gmail.com", name: "Cy Ward" };
        const dee: Who = { email: "dee@lawfirm.example", name: "Dee Park" };
        // Ivy is in Motion already, in no company: hers was deleted.
        const oldFirm = await withSite("Old Firm", "https://oldfirm.example");
        await asA(() => deleteRecords("companies", { ids: [oldFirm] }));
        const ivy: Who = { email: "ivy@oldfirm.example", name: "Ivy Moss" };
        const ivyId = (
          await pool.query<{ id: string }>(
            "INSERT INTO crm_people(user_id,name,normalized_name,source,hidden) VALUES($1,$2,lower($2),'sync',false) RETURNING id",
            [A, ivy.name],
          )
        ).rows[0].id;
        await pool.query(
          "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,'email',$3,'sync')",
          [A, ivyId, ivy.email],
        );
        const pilot = await fromCard(
          {
            people: [ada, boAtAcme, cy, dee, ivy],
            company: { name: "Acme Corp" },
            deal: { name: "Pilot" },
          },
          async () => [mail("pilot", ada, [boAtAcme, cy, dee, ivy])],
        );
        expect(await onDeal(pilot.deal_id)).toEqual([
          "Ada Lovelace",
          "Bo Chen",
          "Cy Ward",
          "Dee Park",
          "Ivy Moss",
        ]);
        expect(await domains()).toEqual({
          "acme.org": "Acme Corp",
          "lawfirm.example": "lawfirm.example",
          "oldfirm.example": "Old Firm",
        });
        expect(await filed([ada, boAtAcme, cy, dee, ivy])).toEqual([
          ["Acme Corp", true],
          ["Acme Corp", true],
          ["Acme Corp", true],
          ["lawfirm.example", false],
          [null, false],
        ]);
        // At a domain the company has, though the sender's address is
        // personal.
        const northwind = await withSite("Northwind", "https://northwind.org");
        const dana: Who = { email: "dana@gmail.com", name: "Dana Lee" };
        const eli: Who = { email: "eli@northwind.org", name: "Eli Stone" };
        await fromCard(
          {
            thread_id: "renewal",
            people: [dana, eli],
            company: { id: northwind },
            deal: { name: "Renewal" },
          },
          async () => [mail("renewal", dana, [eli])],
        );
        expect(await filed([dana, eli])).toEqual([
          ["Northwind", true],
          ["Northwind", true],
        ]);
        // With a personal address first and a company with no domain yet,
        // no address says who's at it: someone at a work address is filed
        // by their own domain, until their page's Company box says otherwise.
        const fay: Who = { email: "fay@gmail.com", name: "Fay Ross" };
        const gus: Who = { email: "gus@stonefield.example", name: "Gus Hale" };
        await fromCard(
          {
            thread_id: "studio",
            people: [fay, gus],
            company: { name: "Stonefield Studio" },
            deal: { name: "Studio" },
          },
          async () => [mail("studio", fay, [gus])],
        );
        expect(await filed([fay, gus])).toEqual([
          ["Stonefield Studio", true],
          ["stonefield.example", false],
        ]);
      });

      it("Add person adds a company typed there with their domain once they're added, and none while it asks who they are or refuses", async () => {
        // Motion has a Jane Doe, at home.
        const janeAtHome = await someone("Jane Doe");
        const typed = { company: { name: "Acme Corp" } };
        expect(await addJane(typed)).toMatchObject({
          status: "same_name",
          person: { id: janeAtHome.id },
        });
        await expect(
          asA(() =>
            createRecord("people", {
              name: jane.name,
              identities: [email("jane@goamaru.com")],
              same_name: "new",
              ...typed,
            }),
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect(await companies()).toEqual([]);
        // Someone else: added, with Acme Corp, which has her domain.
        await addJane({ ...typed, same_name: "new" });
        expect(await companies()).toEqual(["Acme Corp"]);
        expect(await domains()).toEqual({ "acme.org": "Acme Corp" });
        expect(await companyOf(jane.email)).toBe("Acme Corp");
      });

      /** What a company Motion named after acme.org has, and whether it then
       * gives the domain to the company picked for someone added by hand. */
      const holders: Array<
        [string, (holder: string) => Promise<unknown>, boolean]
      > = [
        ["nothing, as Motion made it", async () => {}, true],
        [
          "only someone deleted",
          async (holder) => {
            const bo = await someone("Bo Chen", { company_id: holder });
            await asA(() => deleteRecords("people", { ids: [bo.id] }));
          },
          true,
        ],
        [
          "someone in it, though hidden",
          (holder) =>
            someone("Bo Chen", {
              hidden_reason: "unclassified",
              company_id: holder,
            }),
          false,
        ],
        ["a deal", (holder) => pilot(holder), false],
        [
          "notes you typed",
          (holder) =>
            asA(() =>
              editRecord("companies", holder, { notes: "Met at the summit" }),
            ),
          false,
        ],
        [
          "a name you gave it",
          (holder) =>
            asA(() => editRecord("companies", holder, { name: "Acme" })),
          false,
        ],
        [
          "another name, though none of it is yours",
          (holder) =>
            pool.query("UPDATE crm_companies SET name='Acme' WHERE id=$1", [
              holder,
            ]),
          false,
        ],
      ];

      it.each(holders)(
        "Add person takes the domain from a company Motion named after it only while it's empty, not one with %s",
        async (_, fill, takes) => {
          const holder = await motionMade("acme.org");
          await fill(holder);
          const acmeCorp = await company("Acme Corp");
          await addJane({ company_id: acmeCorp });
          expect(
            (
              await pool.query(
                "SELECT company_id FROM crm_company_domains WHERE domain='acme.org'",
              )
            ).rows,
          ).toEqual([{ company_id: takes ? acmeCorp : holder }]);
          // Jane is in Acme Corp either way, and the other company stays as
          // it is, for a tidy-up to offer.
          expect(await companyOf(jane.email)).toBe("Acme Corp");
          expect(
            (
              await pool.query(
                "SELECT archived_at FROM crm_companies WHERE id=$1",
                [holder],
              )
            ).rows,
          ).toEqual([{ archived_at: null }]);
        },
      );

      it("a deleted company's domain is free: for someone added with a company, and for a website", async () => {
        // Each had its domain through its website, and was deleted.
        const old = [
          await withSite("Old Acme", "https://acme.org"),
          await withSite("Old Beacon", "https://beaconlabs.org"),
          await withSite("Old Stonefield", "https://stonefield.org"),
        ];
        await asA(() => deleteRecords("companies", { ids: old }));
        await addJane({ company: { name: "Acme Corp" } });
        await withSite("Beacon Labs", "https://www.beaconlabs.org");
        const stonefield = await company("Stonefield");
        await asA(() =>
          editRecord("companies", stonefield, {
            website: "https://stonefield.org",
          }),
        );
        // A domain a company in Motion has stays with it, whatever another
        // one's website says.
        await withSite("Acme Holdings", "https://acme.org");
        expect(await domains()).toEqual({
          "acme.org": "Acme Corp",
          "beaconlabs.org": "Beacon Labs",
          "stonefield.org": "Stonefield",
        });
        await boWrites();
        expect(await companyOf(boAtAcme.email)).toBe("Acme Corp");
      });

      it("the sync, adding people without a company, files them as before", async () => {
        await enabled();
        // Northwind, which had northwind.org, was deleted. Motion named a
        // company after stonefield.org, with nobody in it yet.
        const northwind = await withSite("Northwind", "https://northwind.org");
        await asA(() => deleteRecords("companies", { ids: [northwind] }));
        await motionMade("stonefield.org");
        const sam: Who = { email: "sam@stonefield.org", name: "Sam Lee" };
        await asA(() =>
          runCrmSync({
            client: inbox([
              mail("bo-writes", boAtAcme),
              mail("dee-writes", dee),
              mail("sam-writes", sam),
            ]),
          }),
        );
        // Bo is in a company named after acme.org, made for him; Dee in
        // none, as northwind.org's company was deleted; Sam in the one named
        // after stonefield.org.
        expect(await companyOf(boAtAcme.email)).toBe("acme.org");
        expect(await companyOf(dee.email)).toBeNull();
        expect(await companyOf(sam.email)).toBe("stonefield.org");
        expect(await domains()).toEqual({
          "acme.org": "acme.org",
          "northwind.org": "Northwind",
          "stonefield.org": "stonefield.org",
        });
        expect(await companies()).toEqual([
          "Northwind",
          "acme.org",
          "stonefield.org",
        ]);
      });

      it("the card gives the sender's domain to the company picked when only a deleted company, or an empty one Motion named after it, has it, though Motion knows the sender", async () => {
        // Motion named acme.org after Jane, then she moved to a company of
        // her own; Dee's company, which had northwind.org, was deleted.
        await asA(() =>
          resolvePerson({
            name: jane.name,
            identities: [email(jane.email)],
            source: "sync",
          }),
        );
        const studio = await company("Jane's Studio");
        const { id: janeId } = await person(jane.email);
        await asA(() => editRecord("people", janeId, { company_id: studio }));
        const northwind = await withSite("Northwind", "https://northwind.org");
        const deePark = await someone("Dee Park");
        await pool.query(
          "INSERT INTO crm_person_identities(user_id,person_id,kind,value,source) VALUES($1,$2,'email',$3,'sync')",
          [A, deePark.id, dee.email],
        );
        await asA(() => deleteRecords("companies", { ids: [northwind] }));
        const card = (from: Who, name: string) =>
          fromCard(
            {
              thread_id: from.email,
              people: [from],
              company: { name },
              deal: { name },
            },
            async () => [],
          );
        await card(jane, "Acme Corp");
        await card(dee, "Northwind Labs");
        expect(await domains()).toEqual({
          "acme.org": "Acme Corp",
          "northwind.org": "Northwind Labs",
        });
        // Jane, filed already, stays where she is; Dee, filed nowhere, joins
        // the company picked.
        expect(await companyOf(jane.email)).toBe("Jane's Studio");
        expect(await companyOf(dee.email)).toBe("Northwind Labs");
      });

      // Ruling 8: on the email's card, someone ticked and new to Motion with
      // the name of someone in it is asked about there, as Add person asks:
      // the save answers with the question and saves nothing, then saves
      // with the answer. Add to CRM asks too. KITT and the sync still ask in
      // Needs a look.
      /** Add to pipeline on thread "pilot", for a new deal at Acme, with
       * Gmail not read. Each of `people` can carry its answer. */
      const ask = (people: object[]) =>
        asA(() =>
          addEmailToPipeline(
            {
              action_key: crypto.randomUUID(),
              thread_id: "pilot",
              same_name: "ask",
              people,
              company: { name: "Acme" },
              deal: { name: "Pilot" },
            },
            { thread: async () => [] },
          ),
        );
      /** How many deals, companies, people, questions, emails and saves. */
      const counts = async () =>
        (
          await pool.query(
            "SELECT (SELECT count(*)::int FROM crm_deals) AS deals,(SELECT count(*)::int FROM crm_companies) AS companies,(SELECT count(*)::int FROM crm_people) AS people,(SELECT count(*)::int FROM crm_review_items) AS questions,(SELECT count(*)::int FROM crm_conversations) AS emails,(SELECT count(*)::int FROM crm_action_receipts) AS saves",
          )
        ).rows[0];
      /** The Bo Chen in Motion, at Northwind, as the question names him. */
      const boAtNorthwind = async () => {
        const bo = await someone("Bo Chen", {
          company_id: await company("Northwind"),
        });
        return {
          bo,
          asked: {
            id: bo.id,
            name: "Bo Chen",
            hidden: false,
            company_name: "Northwind",
            email: "bo@gmail.com",
          },
        };
      };

      it.each([
        ["someone new", "new"],
        ["the Bo Chen Motion has", "same"],
      ])(
        "the card asks about someone new with the name of someone in Motion, saves nothing, then saves them as %s",
        async (_, answer) => {
          const { bo, asked } = await boAtNorthwind();
          const before = await counts();
          expect(await ask([ada, boAtAcme])).toEqual({
            status: "same_name",
            people: [{ email: boAtAcme.email, person: asked }],
          });
          // Nothing saved, and nothing waits in Needs a look.
          expect(await counts()).toEqual(before);
          const saved = await ask([
            ada,
            { ...boAtAcme, same_name: answer === "new" ? "new" : bo.id },
          ]);
          if ("status" in saved) throw new Error("saved expected");
          expect(await onDeal(saved.deal_id)).toEqual([
            "Ada Lovelace",
            "Bo Chen",
          ]);
          // Someone new is a second Bo Chen, at Acme; the same person has
          // bo@acme.org on his record now.
          const onIt = await person(boAtAcme.email);
          expect(onIt.id === bo.id).toBe(answer === "same");
          expect(await companyOf(boAtAcme.email)).toBe(
            answer === "new" ? "Acme" : "Northwind",
          );
          expect(
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM crm_people WHERE name='Bo Chen'",
              )
            ).rows[0].n,
          ).toBe(answer === "new" ? 2 : 1);
          expect((await counts()).questions).toBe(0);
        },
      );

      it("the card asks about each of them on their own, and again only about those not answered", async () => {
        const { asked: aboutBo } = await boAtNorthwind();
        const cy = await someone("Cy Ward");
        const aboutCy = {
          id: cy.id,
          name: "Cy Ward",
          hidden: false,
          company_name: null,
          email: "cy@gmail.com",
        };
        expect(await ask([ada, boAtAcme, cyAtAcme])).toEqual({
          status: "same_name",
          people: [
            { email: boAtAcme.email, person: aboutBo },
            { email: cyAtAcme.email, person: aboutCy },
          ],
        });
        const newBo = { ...boAtAcme, same_name: "new" };
        expect(await ask([ada, newBo, cyAtAcme])).toEqual({
          status: "same_name",
          people: [{ email: cyAtAcme.email, person: aboutCy }],
        });
        const saved = await ask([
          ada,
          newBo,
          { ...cyAtAcme, same_name: cy.id },
        ]);
        if ("status" in saved) throw new Error("saved expected");
        expect(await onDeal(saved.deal_id)).toEqual([
          "Ada Lovelace",
          "Bo Chen",
          "Cy Ward",
        ]);
        expect((await person(cyAtAcme.email)).id).toBe(cy.id);
      });

      it("the card's answers also answer the same questions waiting in Needs a look, and it asks nothing about someone added in the same save", async () => {
        await enabled();
        const { bo } = await boAtNorthwind();
        await someone("Cy Ward");
        // The sync read Bo's and Cy's emails first, and asked who they are.
        await asA(() =>
          runCrmSync({
            client: inbox([
              mail("bo-writes", boAtAcme),
              mail("cy-writes", cyAtAcme),
            ]),
          }),
        );
        const waiting =
          "SELECT payload->'identities'->0->>'value' AS email,status,payload->>'resolved_person_id' AS person FROM crm_review_items WHERE kind='identity_match' ORDER BY email";
        expect((await pool.query(waiting)).rows).toEqual([
          { email: boAtAcme.email, status: "open", person: null },
          { email: cyAtAcme.email, status: "open", person: null },
        ]);
        // On the card: the same Bo, and someone new for Cy. Jane Doe, new,
        // writes from two addresses.
        const janeAtHome: Who = {
          email: "jane.doe@gmail.com",
          name: "Jane Doe",
        };
        const saved = await ask([
          ada,
          { ...boAtAcme, same_name: bo.id },
          { ...cyAtAcme, same_name: "new" },
          jane,
          janeAtHome,
        ]);
        if ("status" in saved) throw new Error("saved expected");
        expect((await pool.query(waiting)).rows).toEqual([
          { email: boAtAcme.email, status: "resolved", person: bo.id },
          {
            email: cyAtAcme.email,
            status: "resolved",
            person: (await person(cyAtAcme.email)).id,
          },
        ]);
        // Two people new to Motion with one name are two people.
        expect(await onDeal(saved.deal_id)).toEqual([
          "Ada Lovelace",
          "Bo Chen",
          "Cy Ward",
          "Jane Doe",
          "Jane Doe",
        ]);
      });

      it("the card asks again when the person answered with was deleted since", async () => {
        const { bo, asked } = await boAtNorthwind();
        expect(await ask([ada, boAtAcme])).toEqual({
          status: "same_name",
          people: [{ email: boAtAcme.email, person: asked }],
        });
        // Meanwhile Bo was deleted, and another Bo Chen added.
        await asA(() => deleteRecords("people", { ids: [bo.id] }));
        const other = await asA(() =>
          createRecord("people", {
            name: "Bo Chen",
            identities: [email("bo.chen@outlook.com")],
            same_name: "ask",
          }),
        );
        expect(await ask([ada, { ...boAtAcme, same_name: bo.id }])).toEqual({
          status: "same_name",
          people: [
            {
              email: boAtAcme.email,
              person: {
                id: other.id,
                name: "Bo Chen",
                hidden: false,
                company_name: null,
                email: "bo.chen@outlook.com",
              },
            },
          ],
        });
      });

      it("the card still sends an address on someone deleted to Needs a look, answered or not", async () => {
        // A card opened before Bo was deleted ticks him, and may have an
        // answer about him.
        const bo = await someone("Bo Chen");
        await asA(() => deleteRecords("people", { ids: [bo.id] }));
        for (const answer of [{}, { same_name: "new" }])
          await expect(
            ask([ada, { email: bo.email, name: "Bo Chen", ...answer }]),
          ).rejects.toMatchObject({
            status: 409,
            message:
              "Motion isn't sure who Bo Chen (bo@gmail.com) is yet. Sort it out in Today → Needs a look, then add them again.",
          });
        expect(
          (
            await pool.query(
              "SELECT status,payload->>'reason' AS reason FROM crm_review_items",
            )
          ).rows,
        ).toEqual([
          { status: "open", reason: "conflicting_or_archived_identity" },
        ]);
        expect((await counts()).deals).toBe(0);
      });

      it("Add to CRM asks there about someone with the name of someone in Motion, and still answers why it adds nobody", async () => {
        const { asked } = await boAtNorthwind();
        await asA(() =>
          setNeverTrack({ kind: "domain", value: "stonefield.org" }),
        );
        const add = (address: string, same_name = "ask") =>
          asA(() =>
            createRecord("people", {
              name: "Bo Chen",
              identities: [email(address)],
              same_name,
              says_why: true,
            }),
          );
        expect(await add(boAtAcme.email)).toEqual({
          status: "same_name",
          person: asked,
        });
        expect((await counts()).questions).toBe(0);
        // Why nobody is added comes back for the card to say, as before.
        expect(await add("bo@stonefield.org")).toEqual({
          status: "excluded",
          reason: "never_track",
          email: "bo@stonefield.org",
          domain: "stonefield.org",
        });
        expect(await add("bo@mail.goamaru.com")).toEqual({
          status: "excluded",
          reason: "internal",
          email: "bo@mail.goamaru.com",
        });
        // Someone else: added.
        expect(await add(boAtAcme.email, "new")).toMatchObject({
          name: "Bo Chen",
          matched: false,
        });
        expect(await companyOf(boAtAcme.email)).toBe("acme.org");
      });

      it("Add to CRM, answered Same person for someone deleted since, says to press Add to CRM again, where Add person says Save", async () => {
        const { bo } = await boAtNorthwind();
        await asA(() => deleteRecords("people", { ids: [bo.id] }));
        for (const [form, press] of [
          [{ says_why: true }, "Add to CRM"],
          [{}, "Save"],
        ] as const)
          await expect(
            asA(() =>
              createRecord("people", {
                name: "Bo Chen",
                identities: [email(boAtAcme.email)],
                same_name: bo.id,
                ...form,
              }),
            ),
          ).rejects.toMatchObject({
            status: 409,
            message: `That person isn't in your CRM anymore. Press ${press} to check again.`,
          });
      });

      it("KITT and the sync still ask in Needs a look about someone with the name of someone in Motion", async () => {
        await boAtNorthwind();
        expect(
          await kittAdds({
            name: "Bo Chen",
            identities: [email(boAtAcme.email)],
          }),
        ).toMatchObject({ result: { status: "review" } });
        await enabled();
        await asA(() =>
          runCrmSync({
            client: inbox([
              mail("bo-writes", {
                email: "bo@beaconlabs.org",
                name: "Bo Chen",
              }),
            ]),
          }),
        );
        expect(
          (
            await pool.query(
              "SELECT payload->'identities'->0->>'value' AS email,status FROM crm_review_items WHERE kind='identity_match' ORDER BY email",
            )
          ).rows,
        ).toEqual([
          { email: "bo@acme.org", status: "open" },
          { email: "bo@beaconlabs.org", status: "open" },
        ]);
      });

      it("a card opened before it could ask still sends someone with the name of someone in Motion to Needs a look, and saves nothing", async () => {
        // It sends no same_name: "ask", and would take the question for a
        // save. It's answered as before.
        await boAtNorthwind();
        const before = await counts();
        await expect(
          asA(() =>
            addEmailToPipeline(
              {
                action_key: crypto.randomUUID(),
                thread_id: "pilot",
                people: [ada, boAtAcme],
                company: { name: "Acme" },
                deal: { name: "Pilot" },
              },
              { thread: async () => [] },
            ),
          ),
        ).rejects.toMatchObject({
          status: 409,
          message:
            "Motion isn't sure who Bo Chen (bo@acme.org) is yet. Sort it out in Today → Needs a look, then add them again.",
        });
        expect(await counts()).toEqual({ ...before, questions: 1 });
        expect(
          (
            await pool.query(
              "SELECT status,payload->>'reason' AS reason FROM crm_review_items",
            )
          ).rows,
        ).toEqual([{ status: "open", reason: "name_only" }]);
      });
    });

    describe("tidy up and company names", () => {
      /** A company the sync makes for someone's work address, shown in
       * Companies once their email is sorted as business. */
      async function syncCompany(address: string, name: string) {
        const made = await asA(() =>
          resolvePerson({ name, identities: [email(address)], source: "sync" }),
        );
        if (made.status !== "created") throw new Error("Expected someone new");
        await pool.query(
          "UPDATE crm_people SET hidden=false,hidden_reason=NULL WHERE id=$1",
          [made.person.id],
        );
        return made.person.company_id!;
      }
      /** Reads these pages and fails for any other address: tests never
       * read a real website. */
      const site = (pages: Record<string, string>) =>
        vi.fn(async (url: URL) => {
          if (url.href in pages) return pages[url.href];
          throw new Error("The website did not return a public HTML page.");
        });
      const homepage = (name: string) =>
        `<html><head><meta property="og:site_name" content="${name}"></head><body></body></html>`;
      /** A city's homepage: its name only on the seal in its header. */
      const cityPage = `<html><head><title>Homepage | Northwind.gov</title><meta property="og:site_name" content="Northwind.gov"></head>
<body><header><a href="/"><img src="/img/seal.svg" alt="City of Northwind"></a></header></body></html>`;
      const run = (
        read: (url: URL, signal: AbortSignal) => Promise<string>,
        more: { deadline?: number; limit?: number; readMs?: number } = {},
      ) =>
        asA(() =>
          nameCompaniesFromWebsites(read, {
            deadline: Date.now() + 60000,
            ...more,
          }),
        );
      const urls = (read: { mock: { calls: unknown[][] } }) =>
        read.mock.calls.map(([url]) => String(url));
      const company = async (id: string) =>
        (
          await pool.query(
            "SELECT name,website,locked_fields FROM crm_companies WHERE id=$1",
            [id],
          )
        ).rows[0];
      const check = async (id: string) =>
        (
          await pool.query(
            "SELECT existed,outcome,proposed_name,tries FROM crm_company_names WHERE company_id=$1",
            [id],
          )
        ).rows[0];
      /** Days pass since each company was checked. */
      const later = (days: number) =>
        pool.query(
          "UPDATE crm_company_names SET checked_at=checked_at-make_interval(days=>$1)",
          [days],
        );
      const none = { checked: 0, named: 0, proposed: 0 };

      it("runs the exact checked-in migration at startup", () => {
        expect(CRM_COMPANY_NAMES_SQL).toBe(
          readFileSync(
            "supabase/migrations/20261028150000_crm_company_names.sql",
            "utf8",
          ),
        );
      });

      it("names a company the sync makes after its website, and gives it that website", async () => {
        const id = await syncCompany("jane@goacme.example", "Jane Doe");
        const read = site({ "https://goacme.example/": homepage("Acme") });
        expect(await run(read)).toEqual({ checked: 1, named: 1, proposed: 0 });
        expect(urls(read)).toEqual(["https://goacme.example/"]);
        // Motion's guess: the name stays open, and nothing else is filled.
        expect(await company(id)).toEqual({
          name: "Acme",
          website: "https://goacme.example",
          locked_fields: [],
        });
        expect(await check(id)).toEqual({
          existed: false,
          outcome: "named",
          proposed_name: "Acme",
          tries: 1,
        });
        // Its domain shows under its name, in Companies and on its page.
        expect(
          (await asA(() => listRecords("companies", {}))).items.map((r) => [
            r.name,
            (r as { domains?: string[] }).domains,
          ]),
        ).toEqual([["Acme", ["goacme.example"]]]);
        expect(
          (
            (await asA(() => getRecord("companies", id))) as {
              domains?: string[];
            }
          ).domains,
        ).toEqual(["goacme.example"]);
        // Checked once: a later run doesn't read it again.
        expect(await run(read)).toEqual(none);
        expect(read).toHaveBeenCalledTimes(1);
      });

      it("keeps a website the company has, and one an earlier Edit made the user's", async () => {
        const kept = await syncCompany("jane@goacme.example", "Jane Doe");
        await pool.query(
          "UPDATE crm_companies SET website='https://www.goacme.example/careers' WHERE id=$1",
          [kept],
        );
        // Saved in Edit before Edit locked only what changed.
        const locked = await syncCompany("bo@beaconlabs.example", "Bo Chen");
        await pool.query(
          "UPDATE crm_companies SET locked_fields='{website,category}' WHERE id=$1",
          [locked],
        );
        await run(
          site({
            "https://goacme.example/": homepage("Acme"),
            "https://beaconlabs.example/": homepage("Beacon Labs"),
          }),
        );
        expect(await company(kept)).toEqual({
          name: "Acme",
          website: "https://www.goacme.example/careers",
          locked_fields: [],
        });
        expect(await company(locked)).toEqual({
          name: "Beacon Labs",
          website: null,
          locked_fields: ["website", "category"],
        });
      });

      it("only proposes a name for a company made before this, until Tidy up confirms it", async () => {
        const id = await syncCompany("jane@northwind.gov", "Jane Doe");
        // As the migration finds it: named after its domain.
        await pool.query(CRM_COMPANY_NAMES_SQL);
        expect(await check(id)).toEqual({
          existed: true,
          outcome: null,
          proposed_name: null,
          tries: 0,
        });
        expect(await asA(() => companyNameProposals())).toEqual({
          proposals: [],
          checking: 1,
          retrying: 0,
          paused: true,
        });
        const read = site({ "https://northwind.gov/": cityPage });
        expect(await run(read)).toEqual({ checked: 1, named: 0, proposed: 1 });
        expect(await company(id)).toEqual({
          name: "northwind.gov",
          website: null,
          locked_fields: [],
        });
        const shown = await asA(() => companyNameProposals());
        expect(shown).toEqual({
          proposals: [
            {
              id,
              name: "northwind.gov",
              proposed_name: "City of Northwind",
              version: expect.any(String),
              namesake: null,
              asked: false,
            },
          ],
          checking: 0,
          retrying: 0,
          paused: true,
        });
        // Confirmed as shown, it's named as a new company is.
        const [proposal] = shown.proposals;
        const confirmed = await asA(() =>
          confirmCompanyName(id, proposal.version),
        );
        expect(confirmed).toEqual({
          name: "northwind.gov",
          website: null,
          version: expect.any(String),
        });
        expect(confirmed!.version).not.toBe(proposal.version);
        expect(await company(id)).toEqual({
          name: "City of Northwind",
          website: "https://northwind.gov",
          locked_fields: [],
        });
        expect(await check(id)).toMatchObject({ outcome: "named" });
        expect(await asA(() => companyNameProposals())).toEqual({
          proposals: [],
          checking: 0,
          retrying: 0,
          paused: true,
        });
        // Read again, it isn't checked twice.
        await run(read);
        expect(read).toHaveBeenCalledTimes(1);
      });

      it("confirms nothing on a company changed since the list was shown, or anyone else's", async () => {
        const id = await syncCompany("jane@northwind.gov", "Jane Doe");
        await pool.query(CRM_COMPANY_NAMES_SQL);
        await run(site({ "https://northwind.gov/": cityPage }));
        const [shown] = (await asA(() => companyNameProposals())).proposals;
        expect(await asB(() => confirmCompanyName(id, shown.version))).toBeNull();
        await asA(() =>
          editRecord("companies", id, { category: "Government" }),
        );
        expect(await asA(() => confirmCompanyName(id, shown.version))).toBeNull();
        expect((await company(id)).name).toBe("northwind.gov");
        // Shown again, it can be confirmed.
        const [again] = (await asA(() => companyNameProposals())).proposals;
        expect(again.version).not.toBe(shown.version);
        expect(
          await asA(() => confirmCompanyName(id, again.version)),
        ).not.toBeNull();
        expect((await company(id)).name).toBe("City of Northwind");
      });

      it("leaves alone a typed name, a name that isn't a domain, and companies Companies doesn't show", async () => {
        // Typed in Add company, the name is the user's.
        await asA(() =>
          createRecord("companies", {
            name: "acme.example",
            website: "https://acme.example",
          }),
        );
        // Renamed, it isn't named after its domain.
        const renamed = await syncCompany("bo@beaconlabs.example", "Bo Chen");
        await pool.query(
          "UPDATE crm_companies SET name='Beacon Labs' WHERE id=$1",
          [renamed],
        );
        const deleted = await syncCompany("jane@goacme.example", "Jane Doe");
        await pool.query(
          "UPDATE crm_companies SET archived_at=now() WHERE id=$1",
          [deleted],
        );
        // Its only person is hidden.
        await asA(() =>
          resolvePerson({
            name: "Sam Example",
            identities: [email("sam@northwind.gov")],
            source: "sync",
          }),
        );
        // Another owner's.
        await asB(() =>
          resolvePerson({
            name: "Jane Doe",
            identities: [email("jane@northwind.example")],
            source: "manual",
          }),
        );
        const read = site({});
        expect(await run(read)).toEqual(none);
        expect(read).not.toHaveBeenCalled();
        expect(
          (await pool.query("SELECT 1 FROM crm_company_names")).rowCount,
        ).toBe(0);
      });

      it("reads a site that couldn't be read again only days later, three times at most", async () => {
        const id = await syncCompany("jane@goacme.example", "Jane Doe");
        const read = site({});
        expect(await run(read)).toEqual({ checked: 1, named: 0, proposed: 0 });
        // The domain, then www.
        expect(urls(read)).toEqual([
          "https://goacme.example/",
          "https://www.goacme.example/",
        ]);
        expect(await check(id)).toEqual({
          existed: false,
          outcome: "unreadable",
          proposed_name: null,
          tries: 1,
        });
        // Not on every run.
        await run(read);
        await later(2);
        await run(read);
        expect(read).toHaveBeenCalledTimes(2);
        await later(1);
        await run(read);
        expect(read).toHaveBeenCalledTimes(4);
        await later(3);
        await run(read);
        expect(await check(id)).toMatchObject({
          outcome: "unreadable",
          tries: 3,
        });
        // Then Motion stops trying, and the domain stays.
        await later(30);
        expect(await run(read)).toEqual(none);
        expect(read).toHaveBeenCalledTimes(6);
        expect(await company(id)).toMatchObject({
          name: "goacme.example",
          website: null,
        });
      });

      it("names it from www. when the domain can't be read, on a later try", async () => {
        const id = await syncCompany("jane@goacme.example", "Jane Doe");
        await run(site({}));
        await later(3);
        const read = site({ "https://www.goacme.example/": homepage("Acme") });
        expect(await run(read)).toEqual({ checked: 1, named: 1, proposed: 0 });
        expect(urls(read)).toEqual([
          "https://goacme.example/",
          "https://www.goacme.example/",
        ]);
        expect(await company(id)).toMatchObject({
          name: "Acme",
          website: "https://goacme.example",
        });
        expect(await check(id)).toMatchObject({ outcome: "named", tries: 2 });
      });

      it("keeps the domain when the site gives no name, and doesn't read it again", async () => {
        const id = await syncCompany("jane@goacme.example", "Jane Doe");
        const read = site({
          "https://goacme.example/":
            "<html><head><title>Home</title></head><body><p>This domain is for sale.</p></body></html>",
        });
        expect(await run(read)).toEqual({ checked: 1, named: 0, proposed: 0 });
        // www. gives none either: it can't be read.
        expect(urls(read)).toEqual([
          "https://goacme.example/",
          "https://www.goacme.example/",
        ]);
        expect(await check(id)).toEqual({
          existed: false,
          outcome: "no_name",
          proposed_name: null,
          tries: 1,
        });
        await later(30);
        await run(read);
        expect(read).toHaveBeenCalledTimes(2);
        expect((await company(id)).name).toBe("goacme.example");
      });

      it("takes a few a run: companies just made first, each kind oldest first", async () => {
        const before = await syncCompany("jane@northwind.gov", "Jane Doe");
        await pool.query(CRM_COMPANY_NAMES_SQL);
        const newer = await syncCompany("bo@beaconlabs.example", "Bo Chen");
        const older = await syncCompany("sam@goacme.example", "Sam Example");
        for (const [id, age] of [
          [before, "3 days"],
          [older, "2 days"],
          [newer, "1 day"],
        ])
          await pool.query(
            "UPDATE crm_companies SET created_at=now()-$2::interval WHERE id=$1",
            [id, age],
          );
        const read = site({});
        const order: string[] = [];
        for (let n = 0; n < 3; n++) {
          expect(await run(read, { limit: 1 })).toMatchObject({ checked: 1 });
          order.push(urls(read).at(-1)!);
        }
        expect(order).toEqual([
          "https://www.goacme.example/",
          "https://www.beaconlabs.example/",
          "https://www.northwind.gov/",
        ]);
        expect(await run(read, { limit: 1 })).toEqual(none);
      });

      it("stops at its deadline, and gives up on a site that doesn't answer", async () => {
        const id = await syncCompany("jane@goacme.example", "Jane Doe");
        const read = site({});
        expect(await run(read, { deadline: Date.now() })).toEqual(none);
        expect(read).not.toHaveBeenCalled();
        expect(await check(id)).toBeUndefined();
        const silent = vi.fn(() => new Promise<string>(() => {}));
        expect(await run(silent, { readMs: 50 })).toEqual({
          checked: 1,
          named: 0,
          proposed: 0,
        });
        expect(silent).toHaveBeenCalledTimes(2);
        expect(await check(id)).toMatchObject({
          outcome: "unreadable",
          tries: 1,
        });
      });

      it("never renames a company the user renames while its site is read", async () => {
        const id = await syncCompany("jane@goacme.example", "Jane Doe");
        const read = vi.fn(async () => {
          await asA(() =>
            editRecord("companies", id, { name: "Acme Robotics" }),
          );
          return homepage("Acme");
        });
        await run(read);
        expect(await company(id)).toMatchObject({
          name: "Acme Robotics",
          locked_fields: ["name"],
        });
        expect((await asA(() => companyNameProposals())).proposals).toEqual(
          [],
        );
      });

      it("proposes rather than give a company the name another has", async () => {
        await asA(() => createRecord("companies", { name: "ACME" }));
        const id = await syncCompany("jane@goacme.example", "Jane Doe");
        expect(
          await run(site({ "https://goacme.example/": homepage("Acme") })),
        ).toEqual({ checked: 1, named: 0, proposed: 1 });
        expect((await company(id)).name).toBe("goacme.example");
        expect(
          (await asA(() => companyNameProposals())).proposals,
        ).toMatchObject([
          {
            id,
            name: "goacme.example",
            proposed_name: "Acme",
            namesake: "ACME",
          },
        ]);
      });

      /** Someone in Motion, as the sync or Add person brought them in. */
      const person = async (
        name: string,
        address: string,
        source: "sync" | "manual" = "sync",
      ) => {
        const result = await asA(() =>
          resolvePerson({ name, identities: [email(address)], source }),
        );
        if (result.status !== "created")
          throw new Error(`Expected ${name} created`);
        return result.person.id;
      };
      const made = async (kind: "companies" | "deals", fields: object) =>
        ((await asA(() => createRecord(kind, fields))) as { id: string }).id;
      type Locked = "crm_people" | "crm_companies" | "crm_deals";
      const lockedOn = async (table: Locked, id: string) =>
        (
          await pool.query<{ locked_fields: string[] }>(
            `SELECT locked_fields FROM ${table} WHERE id=$1`,
            [id],
          )
        ).rows[0].locked_fields;
      /** As Save in Edit left a record before it locked only what changed:
       * every box the user's, the empty ones too. */
      const froze = (table: Locked, id: string, locks: string[]) =>
        pool.query(`UPDATE ${table} SET locked_fields=$2 WHERE id=$1`, [
          id,
          locks,
        ]);
      /** This change ships: its migration notes the empty boxes past Edits
       * froze, as they are now. */
      const ships = async () => {
        await pool.query("DROP TABLE crm_frozen_boxes");
        await pool.query(CRM_FROZEN_BOXES_SQL);
      };
      /** What Tidy up showed, sent back as ticked: every empty box, the
       * stand-in names only when ticked, and every name proposed. */
      const ticked = (
        shown: Awaited<ReturnType<typeof tidyUp>>,
        { names = false } = {},
      ) => ({
        boxes: (["people", "companies", "deals"] as const).flatMap((kind) =>
          shown.boxes[kind].map(({ id, version, boxes }) => ({
            kind,
            id,
            version,
            boxes,
          })),
        ),
        names: names
          ? shown.names.map(({ id, version }) => ({ id, version }))
          : [],
        companies: shown.companies.map(({ id, version }) => ({ id, version })),
      });
      const nothing = {
        undo_id: null,
        boxes: 0,
        records: 0,
        names: 0,
        renamed: 0,
        kept: 0,
        skipped: 0,
      };

      it("Tidy up lists the empty boxes past Edits froze, by kind, and opens only those", async () => {
        const jane = await person("Jane Doe", "jane@northwind.example");
        await pool.query(
          "UPDATE crm_people SET hidden=false,hidden_reason=NULL,category='' WHERE id=$1",
          [jane],
        );
        // Her company is filled in. Showing her was the user's choice, and so
        // was taking off a LinkedIn profile: only a change locks LinkedIn.
        await froze("crm_people", jane, [
          "name",
          "title",
          "company_id",
          "relationship",
          "category",
          "priority",
          "notes",
          "hidden",
          "linkedin",
        ]);
        const museum = await made("companies", {
          name: "Northwind Museum",
          category: "Arts",
          notes: "  ",
        });
        await froze("crm_companies", museum, [
          "name",
          "website",
          "description",
          "category",
          "priority",
          "notes",
        ]);
        const pilot = await made("deals", {
          name: "Training pilot",
          company_id: museum,
          notes: "Kickoff in May",
        });
        await froze("crm_deals", pilot, [
          "company_id",
          "pricing",
          "name",
          "value_cents",
          "currency",
          "next_step",
          "notes",
        ]);
        // The switch to Ongoing made its Value the user's, on purpose.
        const retainer = await made("deals", {
          name: "Coaching retainer",
          company_id: museum,
          pricing: "ongoing",
        });
        await froze("crm_deals", retainer, ["value_cents", "next_step"]);
        // Someone deleted, and another owner's company, aren't listed.
        const dana = await person("Dana Gone", "dana@northwind.example");
        await froze("crm_people", dana, ["title"]);
        await pool.query(
          "UPDATE crm_people SET archived_at=now() WHERE id=$1",
          [dana],
        );
        const labs = (
          (await asB(() =>
            createRecord("companies", { name: "Beacon Labs" }),
          )) as { id: string }
        ).id;
        await froze("crm_companies", labs, ["website"]);
        await ships();

        const shown = await asA(() => tidyUp());
        const version = expect.any(String);
        expect(shown).toEqual({
          boxes: {
            people: [
              {
                id: jane,
                name: "Jane Doe",
                boxes: [
                  "title",
                  "relationship",
                  "category",
                  "priority",
                  "notes",
                ],
                version,
              },
            ],
            companies: [
              {
                id: museum,
                name: "Northwind Museum",
                boxes: ["website", "description", "priority", "notes"],
                version,
              },
            ],
            deals: [
              {
                id: retainer,
                name: "Coaching retainer",
                boxes: ["next_step"],
                version,
              },
              {
                id: pilot,
                name: "Training pilot",
                boxes: ["value_cents", "next_step"],
                version,
              },
            ],
          },
          names: [],
          companies: [],
          checking: 0,
          retrying: 0,
          paused: true,
        });
        // Nothing changes until it's confirmed.
        expect(await lockedOn("crm_deals", retainer)).toEqual([
          "value_cents",
          "next_step",
        ]);
        expect(await asA(() => applyTidyUp(ticked(shown)))).toEqual({
          undo_id: expect.any(String),
          boxes: 12,
          records: 4,
          names: 0,
          renamed: 0,
          kept: 0,
          skipped: 0,
        });
        expect(await lockedOn("crm_people", jane)).toEqual([
          "name",
          "company_id",
          "hidden",
          "linkedin",
        ]);
        expect(await lockedOn("crm_companies", museum)).toEqual([
          "name",
          "category",
        ]);
        expect(await lockedOn("crm_deals", pilot)).toEqual([
          "company_id",
          "pricing",
          "name",
          "currency",
          "notes",
        ]);
        expect(await lockedOn("crm_deals", retainer)).toEqual(["value_cents"]);
        expect(await lockedOn("crm_people", dana)).toEqual(["title"]);
        expect(await lockedOn("crm_companies", labs)).toEqual(["website"]);
        // Shown again, there's nothing left to open.
        expect((await asA(() => tidyUp())).boxes).toEqual({
          people: [],
          companies: [],
          deals: [],
        });
        // Her next email's signature gives her a title.
        await asA(() =>
          resolvePerson({
            name: "Jane Doe",
            identities: [email("jane@northwind.example")],
            source: "sync",
            title: "CEO",
          }),
        );
        expect(
          (await pool.query("SELECT title FROM crm_people WHERE id=$1", [jane]))
            .rows[0].title,
        ).toBe("CEO");
      });

      it("Tidy up never opens Hidden, LinkedIn or a box with something in it, whatever it's sent", async () => {
        const jane = await person("Jane Doe", "jane@northwind.example");
        await froze("crm_people", jane, [
          "name",
          "company_id",
          "hidden",
          "linkedin",
          "title",
        ]);
        await ships();
        const [shown] = (await asA(() => tidyUp())).boxes.people;
        expect(shown.boxes).toEqual(["title"]);
        for (const boxes of [
          ["hidden"],
          ["linkedin"],
          ["company_id"],
          ["name"],
          ["title", "hidden"],
        ])
          expect(
            await asA(() =>
              applyTidyUp({
                boxes: [
                  { kind: "people", id: jane, version: shown.version, boxes },
                ],
                names: [],
                companies: [],
              }),
            ),
          ).toEqual({ ...nothing, skipped: 1 });
        expect(await lockedOn("crm_people", jane)).toEqual([
          "name",
          "company_id",
          "hidden",
          "linkedin",
          "title",
        ]);
      });

      it("Tidy up lets a name that only stands in for an address go only when ticked, so the next email names them", async () => {
        // Added by hand from just their address, before such names stayed open.
        const jdoe = await person("jdoe", "jdoe@acme.example", "manual");
        const jane = await person(
          "jane@northwind.example",
          "jane@northwind.example",
          "manual",
        );
        await froze("crm_people", jdoe, ["name"]);
        await froze("crm_people", jane, ["name"]);
        // A real name typed stays the user's.
        const bo = await person("Bo Chen", "bo@beaconlabs.example", "manual");
        expect(await lockedOn("crm_people", bo)).toEqual(["name"]);
        const shown = await asA(() => tidyUp());
        expect(shown.names).toEqual([
          {
            id: jane,
            name: "jane@northwind.example",
            email: "jane@northwind.example",
            version: expect.any(String),
          },
          {
            id: jdoe,
            name: "jdoe",
            email: "jdoe@acme.example",
            version: expect.any(String),
          },
        ]);
        // Left unticked, they stay as they are.
        expect(await asA(() => applyTidyUp(ticked(shown)))).toEqual(nothing);
        expect(await lockedOn("crm_people", jdoe)).toEqual(["name"]);
        // A real name is never let go, even when it's sent.
        const boVersion = (
          await pool.query(
            "SELECT updated_at::text AS version FROM crm_people WHERE id=$1",
            [bo],
          )
        ).rows[0].version;
        expect(
          await asA(() =>
            applyTidyUp({
              ...ticked(shown, { names: true }),
              names: [
                ...ticked(shown, { names: true }).names,
                { id: bo, version: boVersion },
              ],
            }),
          ),
        ).toEqual({
          undo_id: expect.any(String),
          boxes: 0,
          records: 0,
          names: 2,
          renamed: 0,
          kept: 0,
          skipped: 1,
        });
        expect(await lockedOn("crm_people", jdoe)).toEqual([]);
        expect(await lockedOn("crm_people", jane)).toEqual([]);
        expect(await lockedOn("crm_people", bo)).toEqual(["name"]);
        expect((await asA(() => tidyUp())).names).toEqual([]);
        await asA(() =>
          resolvePerson({
            name: "Jane Doe",
            identities: [email("jdoe@acme.example")],
            source: "sync",
          }),
        );
        expect(
          (await pool.query("SELECT name FROM crm_people WHERE id=$1", [jdoe]))
            .rows[0].name,
        ).toBe("Jane Doe");
      });

      it("Tidy up renames the companies ticked, and counts those still being checked", async () => {
        const city = await syncCompany("jane@northwind.gov", "Jane Doe");
        const acme = await syncCompany("bo@goacme.example", "Bo Chen");
        await syncCompany("sam@beaconlabs.example", "Sam Example");
        // As the migration finds them: named after their domains.
        await pool.query(CRM_COMPANY_NAMES_SQL);
        expect(await asA(() => tidyUp())).toMatchObject({
          companies: [],
          checking: 3,
        });
        await run(
          site({
            "https://northwind.gov/": cityPage,
            "https://goacme.example/": homepage("Acme"),
          }),
          { limit: 2 },
        );
        const shown = await asA(() => tidyUp());
        expect(shown).toMatchObject({
          companies: [
            { id: acme, name: "goacme.example", proposed_name: "Acme" },
            {
              id: city,
              name: "northwind.gov",
              proposed_name: "City of Northwind",
            },
          ],
          checking: 1,
        });
        // Acme unticked.
        const sent = ticked(shown);
        sent.companies = sent.companies.filter((c) => c.id !== acme);
        expect(await asA(() => applyTidyUp(sent))).toEqual({
          undo_id: expect.any(String),
          boxes: 0,
          records: 0,
          names: 0,
          renamed: 1,
          kept: 0,
          skipped: 0,
        });
        expect(await company(city)).toEqual({
          name: "City of Northwind",
          website: "https://northwind.gov",
          locked_fields: [],
        });
        expect((await company(acme)).name).toBe("goacme.example");
        // What's left.
        expect(await asA(() => tidyUp())).toMatchObject({
          companies: [{ id: acme, proposed_name: "Acme" }],
          checking: 1,
        });
      });

      it("Tidy up leaves alone a record changed since the list was shown, and counts it", async () => {
        const jane = await person("Jane Doe", "jane@northwind.example");
        const bo = await person("Bo Chen", "bo@beaconlabs.example");
        const sam = await person("Sam Example", "sam@goacme.example");
        for (const id of [jane, bo, sam])
          await froze("crm_people", id, ["name", "title", "notes"]);
        await ships();
        const city = await syncCompany("dana@northwind.gov", "Dana Example");
        await pool.query(CRM_COMPANY_NAMES_SQL);
        await run(site({ "https://northwind.gov/": cityPage }));
        const shown = await asA(() => tidyUp());
        expect(shown.boxes.people.map((p) => p.id).sort()).toEqual(
          [jane, bo, sam].sort(),
        );
        expect(shown.companies.map((c) => c.id)).toEqual([city]);
        // Since then: Jane's category was set, leaving her empty boxes as
        // they were, Bo's title filled in by a write that doesn't mark the
        // record changed, and the company renamed.
        await asA(() =>
          editRecord("people", jane, { category: "Workforce board" }),
        );
        await pool.query("UPDATE crm_people SET title='CTO' WHERE id=$1", [bo]);
        await asA(() => editRecord("companies", city, { name: "Northwind" }));
        expect(await asA(() => applyTidyUp(ticked(shown)))).toEqual({
          undo_id: expect.any(String),
          boxes: 2,
          records: 1,
          names: 0,
          renamed: 0,
          kept: 0,
          skipped: 3,
        });
        expect(await lockedOn("crm_people", sam)).toEqual(["name"]);
        // Edit keeps them as a set.
        expect((await lockedOn("crm_people", jane)).sort()).toEqual([
          "category",
          "name",
          "notes",
          "title",
        ]);
        expect(await lockedOn("crm_people", bo)).toEqual([
          "name",
          "title",
          "notes",
        ]);
        expect((await company(city)).name).toBe("Northwind");
        // Shown again, what's still empty is there to open.
        expect((await asA(() => tidyUp())).boxes.people).toEqual([
          {
            id: bo,
            name: "Bo Chen",
            boxes: ["notes"],
            version: expect.any(String),
          },
          {
            id: jane,
            name: "Jane Doe",
            boxes: ["title", "notes"],
            version: expect.any(String),
          },
        ]);
      });

      it("Undo puts back the locks, the names and the websites", async () => {
        const city = await syncCompany("jane@northwind.gov", "Jane Doe");
        await pool.query(CRM_COMPANY_NAMES_SQL);
        await run(site({ "https://northwind.gov/": cityPage }));
        // Merged before: Merge makes Notes the user's, empty or not.
        await froze("crm_companies", city, ["notes"]);
        const jdoe = await person("jdoe", "jdoe@acme.example", "manual");
        await froze("crm_people", jdoe, ["name", "title", "notes"]);
        const deal = await made("deals", {
          name: "Training pilot",
          company_id: city,
        });
        await froze("crm_deals", deal, ["notes", "name", "next_step"]);
        await ships();
        const shown = await asA(() => tidyUp());
        const done = await asA(() =>
          applyTidyUp(ticked(shown, { names: true })),
        );
        expect(done).toEqual({
          undo_id: expect.any(String),
          boxes: 5,
          records: 3,
          names: 1,
          renamed: 1,
          kept: 0,
          skipped: 0,
        });
        expect(await company(city)).toEqual({
          name: "City of Northwind",
          website: "https://northwind.gov",
          locked_fields: [],
        });
        expect(await lockedOn("crm_people", jdoe)).toEqual([]);
        expect(await lockedOn("crm_deals", deal)).toEqual(["name"]);

        expect(await asA(() => undoTidyUp(done.undo_id!))).toEqual({
          ok: true,
          skipped: 0,
        });
        expect(await company(city)).toEqual({
          name: "northwind.gov",
          website: null,
          locked_fields: ["notes"],
        });
        expect(await check(city)).toMatchObject({
          outcome: "proposed",
          proposed_name: "City of Northwind",
        });
        expect(await lockedOn("crm_people", jdoe)).toEqual([
          "name",
          "title",
          "notes",
        ]);
        expect(await lockedOn("crm_deals", deal)).toEqual([
          "notes",
          "name",
          "next_step",
        ]);
        // Listed again as before, to confirm another time.
        const unversioned = (value: unknown) =>
          JSON.parse(
            JSON.stringify(value, (key, v) =>
              key === "version" ? undefined : v,
            ),
          );
        expect(unversioned(await asA(() => tidyUp()))).toEqual(
          unversioned(shown),
        );
        // Pressed twice, it changes nothing more, and it's no one else's.
        expect(await asA(() => undoTidyUp(done.undo_id!))).toEqual({
          ok: true,
          replayed: true,
        });
        await expect(asB(() => undoTidyUp(done.undo_id!))).rejects.toThrow(
          "Undo not found.",
        );
      });

      it("Undo leaves as it is a record changed since Tidy up", async () => {
        const jane = await person("Jane Doe", "jane@northwind.example");
        const bo = await person("Bo Chen", "bo@beaconlabs.example");
        for (const id of [jane, bo])
          await froze("crm_people", id, ["name", "title", "notes"]);
        await ships();
        const done = await asA(async () => applyTidyUp(ticked(await tidyUp())));
        expect(done).toMatchObject({ boxes: 4, records: 2, skipped: 0 });
        await asA(() =>
          editRecord("people", jane, { notes: "Met at the fair" }),
        );
        expect(await asA(() => undoTidyUp(done.undo_id!))).toEqual({
          ok: true,
          skipped: 1,
        });
        expect((await lockedOn("crm_people", jane)).sort()).toEqual([
          "name",
          "notes",
        ]);
        expect(await lockedOn("crm_people", bo)).toEqual([
          "name",
          "title",
          "notes",
        ]);
      });

      it("Tidy up changes only the signed-in owner's records", async () => {
        const jane = await person("Jane Doe", "jane@northwind.example");
        await froze("crm_people", jane, ["name", "title"]);
        await ships();
        const shown = await asA(() => tidyUp());
        expect(await asB(() => tidyUp())).toEqual({
          boxes: { people: [], companies: [], deals: [] },
          names: [],
          companies: [],
          checking: 0,
          retrying: 0,
          paused: true,
        });
        expect(await asB(() => applyTidyUp(ticked(shown)))).toEqual({
          ...nothing,
          skipped: 1,
        });
        expect(await lockedOn("crm_people", jane)).toEqual(["name", "title"]);
      });

      it("runs the exact checked-in Tidy up migration at startup", () => {
        expect(CRM_FROZEN_BOXES_SQL).toBe(
          readFileSync(
            "supabase/migrations/20261028160000_crm_frozen_boxes.sql",
            "utf8",
          ),
        );
      });

      it("Tidy up offers each box once: never one emptied on purpose since this shipped, nor one it opened", async () => {
        const jane = await person("Jane Doe", "jane@northwind.example");
        const sam = await person("Sam Example", "sam@goacme.example");
        await froze("crm_people", jane, ["name", "title", "notes"]);
        const pilot = await made("deals", {
          name: "Training pilot",
          person_ids: [jane],
        });
        await froze("crm_deals", pilot, ["name", "value_cents"]);
        await ships();
        // Since then: Sam's title, from his signature, emptied on purpose in
        // Edit, and the deal turned ongoing, its Value the user's on purpose.
        await asA(() =>
          resolvePerson({
            name: "Sam Example",
            identities: [email("sam@goacme.example")],
            source: "sync",
            title: "CTO",
          }),
        );
        await asA(() => editRecord("people", sam, { title: null }));
        expect(await lockedOn("crm_people", sam)).toEqual(["title"]);
        await asA(() => editRecord("deals", pilot, { pricing: "ongoing" }));
        const shown = await asA(() => tidyUp());
        expect(shown.boxes).toEqual({
          people: [
            {
              id: jane,
              name: "Jane Doe",
              boxes: ["title", "notes"],
              version: expect.any(String),
            },
          ],
          companies: [],
          deals: [],
        });
        // Opened, Jane's title takes the one her signature gives. Emptied on
        // purpose in Edit, it's the user's, and isn't offered again.
        await asA(() => applyTidyUp(ticked(shown)));
        await asA(() =>
          resolvePerson({
            name: "Jane Doe",
            identities: [email("jane@northwind.example")],
            source: "sync",
            title: "CEO",
          }),
        );
        await asA(() => editRecord("people", jane, { title: null }));
        // Run again, the migration notes nothing new.
        await pool.query(CRM_FROZEN_BOXES_SQL);
        expect((await asA(() => tidyUp())).boxes).toEqual({
          people: [],
          companies: [],
          deals: [],
        });
        // Sent anyway, it isn't opened.
        const { version } = (
          await pool.query(
            "SELECT updated_at::text AS version FROM crm_people WHERE id=$1",
            [jane],
          )
        ).rows[0];
        expect(
          await asA(() =>
            applyTidyUp({
              boxes: [{ kind: "people", id: jane, version, boxes: ["title"] }],
              names: [],
              companies: [],
            }),
          ),
        ).toEqual({ ...nothing, skipped: 1 });
        expect((await lockedOn("crm_people", jane)).sort()).toEqual([
          "name",
          "title",
        ]);
      });

      it("reads www. when the domain's own page gives no name, as a server's default page doesn't", async () => {
        const id = await syncCompany("jane@goacme.example", "Jane Doe");
        const read = site({
          "https://goacme.example/":
            "<html><head><title>Welcome to nginx!</title></head><body><h1>Welcome to nginx!</h1></body></html>",
          "https://www.goacme.example/": homepage("Acme"),
        });
        expect(await run(read)).toEqual({ checked: 1, named: 1, proposed: 0 });
        expect(urls(read)).toEqual([
          "https://goacme.example/",
          "https://www.goacme.example/",
        ]);
        expect(await company(id)).toMatchObject({
          name: "Acme",
          website: "https://goacme.example",
        });
        expect(await check(id)).toMatchObject({ outcome: "named", tries: 1 });
      });

      it("counts the sites it couldn't read apart from those still to be read", async () => {
        const city = await syncCompany("jane@northwind.gov", "Jane Doe");
        await syncCompany("bo@goacme.example", "Bo Chen");
        await pool.query(CRM_COMPANY_NAMES_SQL);
        await run(site({}), { limit: 1 });
        expect(await check(city)).toMatchObject({
          outcome: "unreadable",
          tries: 1,
        });
        expect(await asA(() => companyNameProposals())).toMatchObject({
          proposals: [],
          checking: 1,
          retrying: 1,
        });
      });

      it("says Motion can't read websites while sync and proactive work are both off", async () => {
        await syncCompany("jane@northwind.gov", "Jane Doe");
        await pool.query(CRM_COMPANY_NAMES_SQL);
        expect(await asA(() => tidyUp())).toMatchObject({
          checking: 1,
          paused: true,
        });
        await pool.query(
          "INSERT INTO crm_settings(user_id,proactive_enabled) VALUES($1,true)",
          [A],
        );
        expect(await asA(() => tidyUp())).toMatchObject({ paused: false });
        await pool.query(
          "UPDATE crm_settings SET proactive_enabled=false,sync_enabled=true,test_drive_done_at=now() WHERE user_id=$1",
          [A],
        );
        expect(await asA(() => tidyUp())).toMatchObject({ paused: false });
      });

      it("only proposes a name for a company there before this that took a domain since", async () => {
        // Added by hand, with no website, before Add company kept a typed
        // name as the user's.
        const id = await made("companies", { name: "goacme.example" });
        await pool.query(
          "UPDATE crm_companies SET locked_fields='{}' WHERE id=$1",
          [id],
        );
        await pool.query(CRM_COMPANY_NAMES_SQL);
        // Its website set in Edit since: its domain comes with it.
        await asA(() =>
          editRecord("companies", id, { website: "https://goacme.example" }),
        );
        expect(
          await run(site({ "https://goacme.example/": homepage("Acme") })),
        ).toEqual({ checked: 1, named: 0, proposed: 1 });
        expect((await company(id)).name).toBe("goacme.example");
      });

      it("never reads the website of a domain on Never track, nor lists it", async () => {
        const id = await syncCompany("jane@goacme.example", "Jane Doe");
        // A deal keeps it in Companies.
        await made("deals", { name: "Training pilot", company_id: id });
        await asA(() =>
          setNeverTrack({ kind: "domain", value: "goacme.example" }),
        );
        const read = site({ "https://goacme.example/": homepage("Acme") });
        expect(await run(read)).toEqual(none);
        expect(read).not.toHaveBeenCalled();
        // Nor is it listed, being read or with a name proposed.
        await pool.query(CRM_COMPANY_NAMES_SQL);
        expect(await asA(() => tidyUp())).toMatchObject({
          companies: [],
          checking: 0,
        });
        await pool.query(
          "UPDATE crm_company_names SET outcome='proposed',proposed_name='Acme' WHERE company_id=$1",
          [id],
        );
        expect((await asA(() => tidyUp())).companies).toEqual([]);
      });

      it("Tidy up leaves alone a record deleted since the list was shown", async () => {
        const jane = await person("Jane Doe", "jane@northwind.example");
        await froze("crm_people", jane, ["name", "title"]);
        await ships();
        const shown = await asA(() => tidyUp());
        await asA(() => deleteRecords("people", { ids: [jane] }));
        expect(await asA(() => applyTidyUp(ticked(shown)))).toEqual({
          ...nothing,
          skipped: 1,
        });
        expect(await lockedOn("crm_people", jane)).toEqual(["name", "title"]);
      });

      it("Tidy up renames nothing on a company whose box was filled since by a write that doesn't mark it changed", async () => {
        const city = await syncCompany("jane@northwind.gov", "Jane Doe");
        await pool.query(CRM_COMPANY_NAMES_SQL);
        await run(site({ "https://northwind.gov/": cityPage }));
        await froze("crm_companies", city, ["website", "notes"]);
        await ships();
        const shown = await asA(() => tidyUp());
        expect(shown).toMatchObject({
          boxes: { companies: [{ id: city, boxes: ["website", "notes"] }] },
          companies: [{ id: city }],
        });
        await pool.query(
          "UPDATE crm_companies SET website='https://northwind.gov/contact' WHERE id=$1",
          [city],
        );
        expect(await asA(() => applyTidyUp(ticked(shown)))).toEqual({
          ...nothing,
          skipped: 1,
        });
        expect(await company(city)).toEqual({
          name: "northwind.gov",
          website: "https://northwind.gov/contact",
          locked_fields: ["website", "notes"],
        });
      });

      it("Tidy up leaves a company whole when its name can no longer be confirmed: its boxes stay as they are too", async () => {
        const city = await syncCompany("jane@northwind.gov", "Jane Doe");
        await pool.query(CRM_COMPANY_NAMES_SQL);
        await run(site({ "https://northwind.gov/": cityPage }));
        await froze("crm_companies", city, ["category", "notes"]);
        await ships();
        const shown = await asA(() => tidyUp());
        // Since then its only person was hidden, so Companies no longer
        // shows it, though the company itself is unchanged.
        await pool.query(
          "UPDATE crm_people SET hidden=true,hidden_reason='user' WHERE company_id=$1",
          [city],
        );
        expect(await asA(() => applyTidyUp(ticked(shown)))).toEqual({
          ...nothing,
          skipped: 1,
        });
        expect(await company(city)).toEqual({
          name: "northwind.gov",
          website: null,
          locked_fields: ["category", "notes"],
        });
      });

      it("Undo locks again only the boxes still empty: one the AI filled since stays open", async () => {
        const jane = await person("Jane Doe", "jane@northwind.example");
        await froze("crm_people", jane, ["name", "title", "relationship", "notes"]);
        await ships();
        const done = await asA(async () => applyTidyUp(ticked(await tidyUp())));
        expect(await lockedOn("crm_people", jane)).toEqual(["name"]);
        // Then the AI sorts one of her conversations, as it does: her title,
        // without marking her changed.
        await pool.query(
          "UPDATE crm_people SET title=CASE WHEN 'title'=ANY(locked_fields) THEN title ELSE COALESCE($2,title) END WHERE id=$1",
          [jane, "VP Sales"],
        );
        expect(await asA(() => undoTidyUp(done.undo_id!))).toEqual({
          ok: true,
          skipped: 0,
        });
        expect(await lockedOn("crm_people", jane)).toEqual([
          "name",
          "relationship",
          "notes",
        ]);
        expect((await asA(() => tidyUp())).boxes.people).toMatchObject([
          { id: jane, boxes: ["relationship", "notes"] },
        ]);
        // And Tidy up's note of her boxes holds only those.
        expect(
          (
            await pool.query(
              "SELECT boxes FROM crm_frozen_boxes WHERE record_id=$1",
              [jane],
            )
          ).rows[0].boxes.sort(),
        ).toEqual(["notes", "relationship"]);
      });

      it("Tidy up keeps a stand-in name when only that person's boxes are opened", async () => {
        const jdoe = await person("jdoe", "jdoe@acme.example", "manual");
        await froze("crm_people", jdoe, ["name", "title", "notes"]);
        await ships();
        const shown = await asA(() => tidyUp());
        expect(shown.names.map((p) => p.id)).toEqual([jdoe]);
        expect(await asA(() => applyTidyUp(ticked(shown)))).toMatchObject({
          boxes: 2,
          records: 1,
          names: 0,
        });
        expect(await lockedOn("crm_people", jdoe)).toEqual(["name"]);
      });

      it("Tidy up keeps as it is what's left unticked, and doesn't offer it again until Undo", async () => {
        const jdoe = await person("jdoe", "jdoe@acme.example", "manual");
        await froze("crm_people", jdoe, ["name"]);
        const jane = await person("Jane Doe", "jane@northwind.example");
        await froze("crm_people", jane, ["name", "title"]);
        await ships();
        const city = await syncCompany("dana@northwind.gov", "Dana Example");
        const acme = await syncCompany("bo@goacme.example", "Bo Chen");
        await pool.query(CRM_COMPANY_NAMES_SQL);
        const read = site({
          "https://northwind.gov/": cityPage,
          "https://goacme.example/": homepage("Acme"),
        });
        await run(read);
        const shown = await asA(() => tidyUp());
        const as = ({ id, version }: { id: string; version: string }) => ({
          id,
          version,
        });
        // Only Acme's name ticked: Jane's boxes, jdoe's name and the city's
        // name left unticked.
        const done = await asA(() =>
          applyTidyUp({
            boxes: [],
            names: [],
            companies: shown.companies.filter((c) => c.id === acme).map(as),
            keep: {
              boxes: shown.boxes.people.map(({ id, version, boxes }) => ({
                kind: "people" as const,
                id,
                version,
                boxes,
              })),
              names: shown.names.map(as),
              companies: shown.companies.filter((c) => c.id === city).map(as),
            },
          }),
        );
        expect(done).toEqual({
          undo_id: expect.any(String),
          boxes: 0,
          records: 0,
          names: 0,
          renamed: 1,
          kept: 3,
          skipped: 0,
        });
        // Theirs stay as they were, and none is offered again, nor read.
        expect(await lockedOn("crm_people", jane)).toEqual(["name", "title"]);
        expect(await lockedOn("crm_people", jdoe)).toEqual(["name"]);
        expect((await company(city)).name).toBe("northwind.gov");
        expect(await asA(() => tidyUp())).toMatchObject({
          boxes: { people: [], companies: [], deals: [] },
          names: [],
          companies: [],
          checking: 0,
        });
        const reads = read.mock.calls.length;
        await later(30);
        await run(read);
        expect(urls(read).slice(reads)).not.toContain("https://northwind.gov/");
        // Undo offers them again.
        expect(await asA(() => undoTidyUp(done.undo_id!))).toEqual({
          ok: true,
          skipped: 0,
        });
        const again = await asA(() => tidyUp());
        expect(again.boxes.people.map((p) => p.id)).toEqual([jane]);
        expect(again.names.map((p) => p.id)).toEqual([jdoe]);
        expect(again.companies.map((c) => c.id).sort()).toEqual(
          [acme, city].sort(),
        );
      });

      it("Tidy up keeps nothing of a record changed since the list was shown, and counts it", async () => {
        const jdoe = await person("jdoe", "jdoe@acme.example", "manual");
        await froze("crm_people", jdoe, ["name"]);
        const shown = await asA(() => tidyUp());
        await asA(() => editRecord("people", jdoe, { notes: "Met at the fair" }));
        expect(
          await asA(() =>
            applyTidyUp({
              boxes: [],
              names: [],
              companies: [],
              keep: {
                boxes: [],
                names: shown.names.map(({ id, version }) => ({ id, version })),
                companies: [],
              },
            }),
          ),
        ).toEqual({ ...nothing, skipped: 1 });
        expect((await asA(() => tidyUp())).names.map((p) => p.id)).toEqual([
          jdoe,
        ]);
      });

      it("a company named from its website, left empty, gives its domain to the company picked for someone added by hand, as one named after the domain does", async () => {
        // Each renamed from its website, then left with nobody in it. The
        // second has been given another name since, though not by the user.
        const renamed = await syncCompany("jane@goacme.example", "Jane Doe");
        const other = await syncCompany("dee@northwind.example", "Dee Park");
        await run(
          site({
            "https://goacme.example/": homepage("Acme"),
            "https://northwind.example/": homepage("Northwind"),
          }),
        );
        await pool.query(
          "UPDATE crm_companies SET name='Northwind Group' WHERE id=$1",
          [other],
        );
        const gone = (
          await pool.query<{ id: string }>(
            "SELECT person_id AS id FROM crm_person_identities WHERE value=ANY($1::text[])",
            [["jane@goacme.example", "dee@northwind.example"]],
          )
        ).rows.map((r) => r.id);
        await asA(() => deleteRecords("people", { ids: gone }));
        for (const [address, name] of [
          ["bo@goacme.example", "Bo Chen"],
          ["cy@northwind.example", "Cy Ward"],
        ])
          await asA(() =>
            createRecord("people", {
              name,
              identities: [email(address)],
              company: { name: "Beacon Labs" },
            }),
          );
        expect(
          (
            await pool.query(
              "SELECT d.domain,c.name FROM crm_company_domains d JOIN crm_companies c ON c.id=d.company_id ORDER BY d.domain",
            )
          ).rows,
        ).toEqual([
          { domain: "goacme.example", name: "Beacon Labs" },
          { domain: "northwind.example", name: "Northwind Group" },
        ]);
        // Both stay as they are.
        expect(await company(renamed)).toMatchObject({ name: "Acme" });
        expect(await company(other)).toMatchObject({ name: "Northwind Group" });
      });
      describe("the AI's name, where the website gave none", () => {
        /** A homepage that opens and names no one. */
        const nameless = "<html><head><title>Home</title></head><body></body></html>";
        type Answer = { name: string | null; known: boolean } | "later" | Error;
        /** What the AI answers for each domain; tests never call a real one. */
        const asker = (answers: Record<string, Answer>) =>
          vi.fn(async (domain: string) => {
            const answer = answers[domain];
            if (!answer) throw new Error(`Not asked about ${domain} in this test.`);
            if (answer instanceof Error) throw answer;
            return answer;
          });
        const ask = (
          by: (domain: string, signal: AbortSignal) => Promise<Exclude<Answer, Error>>,
          more: { deadline?: number; limit?: number; askMs?: number; signal?: AbortSignal } = {},
        ) =>
          asA(() =>
            nameCompaniesByAsking(by, { deadline: Date.now() + 60000, ...more }),
          );
        const asked = async (id: string) =>
          (
            await pool.query(
              "SELECT outcome,proposed_name,asked_at IS NOT NULL AS asked,ask_tried_at IS NOT NULL AS tried FROM crm_company_names WHERE company_id=$1",
              [id],
            )
          ).rows[0];
        /** A company the sync makes, whose site was read and gave no name. */
        async function unnamed(address: string, name: string) {
          const id = await syncCompany(address, name);
          const domain = address.split("@")[1];
          await run(site({ [`https://${domain}/`]: nameless, [`https://www.${domain}/`]: nameless }));
          expect(await check(id)).toMatchObject({ outcome: "no_name" });
          return id;
        }
        /** Days pass since each question was put. */
        const askedDaysAgo = (days: number) =>
          pool.query(
            "UPDATE crm_company_names SET ask_tried_at=ask_tried_at-make_interval(days=>$1) WHERE ask_tried_at IS NOT NULL",
            [days],
          );
        const nvb = { name: "Northwind Valley Bank", known: true };
        const nothing = { asked: 0, named: 0, proposed: 0 };

        it("runs the exact checked-in migration at startup", () => {
          expect(CRM_COMPANY_NAME_GUESS_SQL).toBe(
            readFileSync(
              "supabase/migrations/20261118150000_crm_company_name_guess.sql",
              "utf8",
            ),
          );
        });

        it("names a company the sync makes after the AI's answer, and gives it its website", async () => {
          const id = await unnamed("ben@nvb.example", "Ben Lee");
          const by = asker({ "nvb.example": nvb });

          expect(await ask(by)).toEqual({ asked: 1, named: 1, proposed: 0 });

          // The domain is all the AI is given.
          expect(by.mock.calls.map(([domain]) => domain)).toEqual(["nvb.example"]);
          expect(await company(id)).toEqual({
            name: "Northwind Valley Bank",
            website: "https://nvb.example",
            locked_fields: [],
          });
          expect(await asked(id)).toEqual({
            outcome: "named",
            proposed_name: "Northwind Valley Bank",
            asked: true,
            tried: true,
          });
          // Asked once: a later run doesn't ask again, however long after.
          await askedDaysAgo(30);
          expect(await ask(by)).toEqual(nothing);
          expect(by).toHaveBeenCalledTimes(1);
        });

        it("only proposes the AI's name for a company made before this, for Tidy up to confirm", async () => {
          const id = await syncCompany("ben@nvb.example", "Ben Lee");
          await pool.query(CRM_COMPANY_NAMES_SQL);
          await run(site({ "https://nvb.example/": nameless, "https://www.nvb.example/": nameless }));

          expect(await ask(asker({ "nvb.example": nvb }))).toEqual({ asked: 1, named: 0, proposed: 1 });

          expect(await company(id)).toMatchObject({ name: "nvb.example", website: null });
          expect(await asked(id)).toMatchObject({
            outcome: "proposed",
            proposed_name: "Northwind Valley Bank",
          });
          expect((await asA(() => companyNameProposals())).proposals).toMatchObject([
            { id, name: "nvb.example", proposed_name: "Northwind Valley Bank", asked: true },
          ]);
        });

        it("Tidy up confirms the AI's name, Undo takes it back, and one left unticked isn't asked about again", async () => {
          const id = await syncCompany("ben@nvb.example", "Ben Lee");
          await pool.query(CRM_COMPANY_NAMES_SQL);
          await run(site({ "https://nvb.example/": nameless, "https://www.nvb.example/": nameless }));
          const by = asker({ "nvb.example": nvb });
          await ask(by);
          const shown = await asA(() => tidyUp());
          expect(shown.companies).toMatchObject([{ id, proposed_name: "Northwind Valley Bank", asked: true }]);

          const done = await asA(() => applyTidyUp(ticked(shown)));

          expect(done).toMatchObject({ renamed: 1, kept: 0, skipped: 0 });
          expect(await company(id)).toMatchObject({
            name: "Northwind Valley Bank",
            website: "https://nvb.example",
          });
          // Undo: the domain again, and the AI's name listed as before.
          await asA(() => undoTidyUp(done.undo_id!));
          expect(await company(id)).toMatchObject({ name: "nvb.example", website: null });
          const again = await asA(() => tidyUp());
          expect(again.companies).toMatchObject([{ id, proposed_name: "Northwind Valley Bank", asked: true }]);
          // Left unticked, it keeps its domain and is neither listed nor asked about again.
          const sent = ticked(again);
          expect(
            await asA(() =>
              applyTidyUp({ ...sent, companies: [], keep: { boxes: [], names: [], companies: sent.companies } }),
            ),
          ).toMatchObject({ renamed: 0, kept: 1 });
          expect(await company(id)).toMatchObject({ name: "nvb.example" });
          expect((await asA(() => tidyUp())).companies).toEqual([]);
          await askedDaysAgo(30);
          expect(await ask(by)).toEqual(nothing);
          expect(by).toHaveBeenCalledTimes(1);
        });

        it("keeps the domain when the AI's answer doesn't fit it, and doesn't ask again", async () => {
          const id = await unnamed("ben@nvb.example", "Ben Lee");
          // What its new owner's page says: not this domain's name.
          const by = asker({ "nvb.example": { name: "Contoso Innovation Banking", known: true } });

          expect(await ask(by)).toEqual({ asked: 1, named: 0, proposed: 0 });

          expect(await company(id)).toMatchObject({ name: "nvb.example" });
          expect(await asked(id)).toEqual({
            outcome: "no_name",
            proposed_name: null,
            asked: true,
            tried: true,
          });
          await askedDaysAgo(30);
          expect(await ask(by)).toEqual(nothing);
          expect(by).toHaveBeenCalledTimes(1);
        });

        it("spells out initials only on the AI's word that it knows the organization", async () => {
          const guessed = await unnamed("ben@nvb.example", "Ben Lee");
          const read = await unnamed("lou@beaconlabs.example", "Lou Park");

          expect(
            await ask(
              asker({
                "nvb.example": { name: "Northwind Valley Bank", known: false },
                // The domain's own words need no one's word for them.
                "beaconlabs.example": { name: "Beacon Labs", known: false },
              }),
            ),
          ).toEqual({ asked: 2, named: 1, proposed: 0 });

          expect(await company(guessed)).toMatchObject({ name: "nvb.example" });
          expect(await company(read)).toMatchObject({ name: "Beacon Labs" });
        });

        it("keeps the domain when the AI has no name for it", async () => {
          const id = await unnamed("ben@nvb.example", "Ben Lee");

          expect(await ask(asker({ "nvb.example": { name: null, known: false } }))).toEqual({
            asked: 1,
            named: 0,
            proposed: 0,
          });

          expect(await company(id)).toMatchObject({ name: "nvb.example" });
          expect(await asked(id)).toMatchObject({ outcome: "no_name", asked: true });
        });

        it("asks about a company whose website can't be opened only once its three tries are used", async () => {
          const id = await syncCompany("ben@nvb.example", "Ben Lee");
          const read = site({});
          const by = asker({ "nvb.example": nvb });
          // The website may yet name it: twice more, days apart.
          for (const tries of [1, 2]) {
            await run(read);
            expect(await check(id)).toMatchObject({ outcome: "unreadable", tries });
            expect(await ask(by)).toEqual(nothing);
            await later(4);
          }
          await run(read);
          expect(await check(id)).toMatchObject({ outcome: "unreadable", tries: 3 });

          expect(await ask(by)).toEqual({ asked: 1, named: 1, proposed: 0 });

          expect(await company(id)).toMatchObject({ name: "Northwind Valley Bank" });
          expect(by).toHaveBeenCalledTimes(1);
        });

        it("says a name is the website's when the website gives it, whatever was asked before", async () => {
          const id = await syncCompany("ben@nvb.example", "Ben Lee");
          await pool.query(CRM_COMPANY_NAMES_SQL);
          // As a company is that was asked about once and is to be read again.
          await pool.query(
            "UPDATE crm_company_names SET asked_at=now(),ask_tried_at=now() WHERE company_id=$1",
            [id],
          );

          expect(
            await run(site({ "https://nvb.example/": homepage("Northwind Valley Bank") })),
          ).toEqual({ checked: 1, named: 0, proposed: 1 });

          expect((await asA(() => companyNameProposals())).proposals).toMatchObject([
            { id, proposed_name: "Northwind Valley Bank", asked: false },
          ]);
        });

        it("asks nothing about a company still to be read, one with a name, one the user kept or one on Never track", async () => {
          // Named from its website.
          await syncCompany("jane@goacme.example", "Jane Doe");
          await run(site({ "https://goacme.example/": homepage("Acme") }));
          // Left unticked in Tidy up.
          const kept = await unnamed("lou@beaconlabs.example", "Lou Park");
          await pool.query("UPDATE crm_company_names SET outcome='kept' WHERE company_id=$1", [kept]);
          // On Never track, though a deal keeps it in Companies.
          const never = await unnamed("ben@nvb.example", "Ben Lee");
          await made("deals", { name: "Training pilot", company_id: never });
          await asA(() => setNeverTrack({ kind: "domain", value: "nvb.example" }));
          // Not read yet.
          await syncCompany("ann@northwind.example", "Ann Poe");
          const by = asker({});

          expect(await ask(by)).toEqual(nothing);

          expect(by).not.toHaveBeenCalled();
        });

        it("asks about a company the sync just made before an older one", async () => {
          const older = await syncCompany("ben@nvb.example", "Ben Lee");
          await pool.query(CRM_COMPANY_NAMES_SQL);
          await run(site({ "https://nvb.example/": nameless, "https://www.nvb.example/": nameless }));
          expect(await check(older)).toMatchObject({ existed: true, outcome: "no_name" });
          await unnamed("lou@beaconlabs.example", "Lou Park");
          const by = asker({
            "nvb.example": nvb,
            "beaconlabs.example": { name: "Beacon Labs", known: false },
          });

          await ask(by, { limit: 1 });
          await ask(by, { limit: 1 });

          expect(by.mock.calls.map(([domain]) => domain)).toEqual(["beaconlabs.example", "nvb.example"]);
        });

        it("waits when the AI can't be asked for now, and asks about the same company next time", async () => {
          const id = await unnamed("ben@nvb.example", "Ben Lee");
          const second = await unnamed("lou@beaconlabs.example", "Lou Park");
          const off = asker({ "nvb.example": "later" });

          expect(await ask(off)).toEqual(nothing);

          // One question, then no more this run; nothing is held against the company.
          expect(off).toHaveBeenCalledTimes(1);
          expect(await asked(id)).toMatchObject({ asked: false, tried: false });
          expect(await asked(second)).toMatchObject({ asked: false, tried: false });
          expect(
            await ask(
              asker({
                "nvb.example": nvb,
                "beaconlabs.example": { name: "Beacon Labs", known: false },
              }),
            ),
          ).toEqual({ asked: 2, named: 2, proposed: 0 });
        });

        it("asks again days after a question failed, lets the others go first, and never gives up", async () => {
          const failing = await unnamed("ben@nvb.example", "Ben Lee");
          const fine = await unnamed("lou@beaconlabs.example", "Lou Park");
          const down = asker({
            "nvb.example": new Error("OpenAI request failed (503)."),
            "beaconlabs.example": { name: "Beacon Labs", known: false },
          });

          // The older company is asked about first, and the run stops there.
          await expect(ask(down)).rejects.toThrow("503");
          expect(await asked(failing)).toMatchObject({ asked: false, tried: true });
          expect(await company(fine)).toMatchObject({ name: "beaconlabs.example" });
          // The next run doesn't try it again: the other goes.
          expect(await ask(down)).toEqual({ asked: 1, named: 1, proposed: 0 });
          expect(down.mock.calls.map(([domain]) => domain)).toEqual(["nvb.example", "beaconlabs.example"]);
          // Two days on it still waits; after three it is asked again.
          await askedDaysAgo(2);
          expect(await ask(down)).toEqual(nothing);
          await askedDaysAgo(1);
          await expect(ask(down)).rejects.toThrow("503");
          // However often it fails, it is asked again once the AI is back.
          for (let i = 0; i < 4; i++) {
            await askedDaysAgo(3);
            await expect(ask(down)).rejects.toThrow("503");
          }
          await askedDaysAgo(3);
          expect(await ask(asker({ "nvb.example": nvb }))).toEqual({ asked: 1, named: 1, proposed: 0 });
          expect(await company(failing)).toMatchObject({ name: "Northwind Valley Bank" });
        });

        it("asks about a company not yet tried before one whose question failed days ago", async () => {
          await unnamed("ben@nvb.example", "Ben Lee");
          await expect(ask(asker({ "nvb.example": new Error("OpenAI request failed (503).") }))).rejects.toThrow("503");
          await askedDaysAgo(3);
          await unnamed("lou@beaconlabs.example", "Lou Park");
          const by = asker({
            "nvb.example": nvb,
            "beaconlabs.example": { name: "Beacon Labs", known: false },
          });

          await ask(by, { limit: 1 });
          await ask(by, { limit: 1 });

          expect(by.mock.calls.map(([domain]) => domain)).toEqual(["beaconlabs.example", "nvb.example"]);
        });

        it("asks about no more than its limit a run", async () => {
          await unnamed("ben@nvb.example", "Ben Lee");
          await unnamed("lou@beaconlabs.example", "Lou Park");
          await unnamed("ann@northwind.example", "Ann Poe");
          const by = asker({
            "nvb.example": { name: null, known: false },
            "beaconlabs.example": { name: null, known: false },
            "northwind.example": { name: null, known: false },
          });

          expect(await ask(by, { limit: 2 })).toEqual({ asked: 2, named: 0, proposed: 0 });
          expect(await ask(by, { limit: 2 })).toEqual({ asked: 1, named: 0, proposed: 0 });
        });

        it("puts no more questions in a day than a tenth of the day's AI allowance, failed ones counted", async () => {
          await unnamed("ben@nvb.example", "Ben Lee");
          await unnamed("lou@beaconlabs.example", "Lou Park");
          const last = await unnamed("ann@northwind.example", "Ann Poe");
          await pool.query(
            "INSERT INTO crm_settings(user_id,ai_daily_limit) VALUES($1,20) ON CONFLICT(user_id) DO UPDATE SET ai_daily_limit=20",
            [A],
          );
          const by = asker({
            "nvb.example": new Error("OpenAI request failed (503)."),
            "beaconlabs.example": { name: null, known: false },
            "northwind.example": { name: null, known: false },
          });

          // Two questions are the day's tenth: one failed, one answered.
          await expect(ask(by)).rejects.toThrow("503");
          expect(await ask(by)).toEqual({ asked: 1, named: 0, proposed: 0 });
          expect(await ask(by)).toEqual(nothing);
          expect(await asked(last)).toMatchObject({ asked: false, tried: false });
          // A new day has its own tenth.
          await askedDaysAgo(1);
          expect(await ask(by)).toEqual({ asked: 1, named: 0, proposed: 0 });
        });

        it("puts no more than a hundred questions in a day, however large the allowance", async () => {
          const id = await unnamed("ben@nvb.example", "Ben Lee");
          // A hundred other companies asked about today.
          await pool.query(
            `WITH made AS (INSERT INTO crm_companies(user_id,name,source) SELECT $1,'Asked today '||g,'manual' FROM generate_series(1,100) g RETURNING id)
             INSERT INTO crm_company_names(user_id,company_id,outcome,tries,checked_at,asked_at,ask_tried_at) SELECT $1,id,'no_name',1,now(),now(),now() FROM made`,
            [A],
          );
          const by = asker({ "nvb.example": nvb });

          expect(await ask(by)).toEqual(nothing);

          expect(by).not.toHaveBeenCalled();
          // One fewer, and there is room.
          await pool.query(
            "UPDATE crm_company_names SET ask_tried_at=ask_tried_at-interval '2 days' WHERE company_id=(SELECT company_id FROM crm_company_names WHERE company_id<>$1 LIMIT 1)",
            [id],
          );
          expect(await ask(by)).toEqual({ asked: 1, named: 1, proposed: 0 });
        });

        it("starts no question it can't finish by its deadline", async () => {
          await unnamed("ben@nvb.example", "Ben Lee");
          const by = asker({ "nvb.example": nvb });

          expect(await ask(by, { deadline: Date.now() + 1000, askMs: 5000 })).toEqual(nothing);

          expect(by).not.toHaveBeenCalled();
        });

        it("gives up on a question that isn't answered in time, to ask again another day", async () => {
          const id = await unnamed("ben@nvb.example", "Ben Lee");
          const never = vi.fn(() => new Promise<never>(() => {}));

          await expect(ask(never, { askMs: 30 })).rejects.toThrow();

          expect(await asked(id)).toMatchObject({ asked: false, tried: true });
        });

        it("holds nothing against a company when the run is cut off mid-question", async () => {
          const id = await unnamed("ben@nvb.example", "Ben Lee");
          const cut = new AbortController();
          const by = vi.fn(async () => {
            cut.abort(new Error("The run was stopped."));
            return new Promise<never>(() => {});
          });

          await expect(ask(by, { signal: cut.signal })).rejects.toThrow("The run was stopped.");

          // As it was: first in line next time.
          expect(await asked(id)).toMatchObject({ asked: false, tried: false });
          expect(await ask(asker({ "nvb.example": nvb }))).toEqual({ asked: 1, named: 1, proposed: 0 });
        });

        it("doesn't ask about a company another run is asking about", async () => {
          const id = await unnamed("ben@nvb.example", "Ben Lee");
          let other: Promise<unknown> | undefined;
          const second = asker({ "nvb.example": nvb });
          const first = vi.fn(async () => {
            // A second delivery of the same run, while this question is out.
            other = ask(second);
            await other;
            return nvb;
          });

          expect(await ask(first)).toEqual({ asked: 1, named: 1, proposed: 0 });

          expect(await other).toEqual(nothing);
          expect(second).not.toHaveBeenCalled();
          expect(await asked(id)).toMatchObject({ outcome: "named" });
        });

        it("never renames a company the user renames while the AI is asked", async () => {
          const id = await unnamed("ben@nvb.example", "Ben Lee");
          const by = vi.fn(async () => {
            await pool.query("UPDATE crm_companies SET name='NVB Group',locked_fields='{name}' WHERE id=$1", [id]);
            return nvb;
          });

          expect(await ask(by)).toEqual({ asked: 1, named: 0, proposed: 1 });

          expect(await company(id)).toMatchObject({ name: "NVB Group" });
        });

        it("only proposes a name another company already has", async () => {
          await made("companies", { name: "Northwind Valley Bank" });
          const id = await unnamed("ben@nvb.example", "Ben Lee");

          expect(await ask(asker({ "nvb.example": nvb }))).toEqual({ asked: 1, named: 0, proposed: 1 });

          expect(await company(id)).toMatchObject({ name: "nvb.example" });
        });
      });
    });

    describe("people an email search means", () => {
      const add = async (name: string, address: string, lastContact?: string) => {
        const result = await asA(() =>
          resolvePerson({ name, identities: [email(address)], source: "sync" }),
        );
        if (result.status !== "created") throw new Error(`Expected ${name} created`);
        if (lastContact)
          await pool.query("UPDATE crm_people SET last_contact_at=$2 WHERE id=$1", [
            result.person.id,
            lastContact,
          ]);
        return result.person;
      };
      const names = async (words: string[]) =>
        (await asA(() => findSearchCandidates(words))).map((c) => c.name);

      it("matches the start of any word in a name, whatever its case, accents or apostrophes", async () => {
        await add("Robert O'Hale", "rob@rkf.com");
        await add("Siobhán O’Brien", "sio@example.org");
        await add("Émile Zola", "ez@example.org");
        await add("Marianne Linden-Allen", "mla@example.org");
        expect(await asA(() => findSearchCandidates(["ohal"]))).toEqual([
          { name: "Robert O'Hale", emails: ["rob@rkf.com"], matched: ["ohal"], lastOutboundAt: null, lastContactAt: null },
        ]);
        expect(await names(["hale"])).toEqual(["Robert O'Hale"]);
        expect(await names(["obrien"])).toEqual(["Siobhán O’Brien"]);
        expect(await names(["siobhan"])).toEqual(["Siobhán O’Brien"]);
        expect(await names(["emile"])).toEqual(["Émile Zola"]);
        expect(await names(["allen"])).toEqual(["Marianne Linden-Allen"]);
        expect(await names(["lindenallen"])).toEqual(["Marianne Linden-Allen"]);
        expect(await names(["eefe"])).toEqual([]);
      });

      it("matches the start of an address before the @, not its domain", async () => {
        await add("Pat Morales", "pmorales@acme.org");
        expect(await names(["pmor"])).toEqual(["Pat Morales"]);
        expect(await names(["acme"])).toEqual([]);
      });

      it("puts whoever accounts for more words first, then whoever was in touch last", async () => {
        await add("Robert O'Hale", "rob@rkf.com", "2026-10-01T12:00:00Z");
        await add("Rob Jones", "rjones@acme.org", "2026-10-15T12:00:00Z");
        expect(await asA(() => findSearchCandidates(["rob", "ohale"]))).toMatchObject([
          { name: "Robert O'Hale", emails: ["rob@rkf.com"], matched: ["rob", "ohale"] },
          { name: "Rob Jones", emails: ["rjones@acme.org"], matched: ["rob"] },
        ]);
        expect(await names(["rob"])).toEqual(["Rob Jones", "Robert O'Hale"]);
      });

      it("says when you last wrote to someone and last heard either way", async () => {
        const person = await add("Robert O'Hale", "rob@rkf.com", "2026-10-09T16:13:11Z");
        await pool.query("UPDATE crm_people SET last_outbound_at=$2 WHERE id=$1", [
          person.id,
          "2026-06-30T12:00:00Z",
        ]);
        expect(await asA(() => findSearchCandidates(["ohal"]))).toEqual([
          {
            name: "Robert O'Hale",
            emails: ["rob@rkf.com"],
            matched: ["ohal"],
            lastOutboundAt: "2026-06-30T12:00:00.000Z",
            lastContactAt: "2026-10-09T16:13:11.000Z",
          },
        ]);
      });

      it("leaves out people only a one- or two-letter word matched", async () => {
        await add("Robert O'Hale", "rob@rkf.com", "2026-10-01T12:00:00Z");
        await add("Acme HR", "hr@acme.org", "2026-10-15T12:00:00Z");
        expect(await asA(() => findSearchCandidates(["ohal", "hr"]))).toMatchObject([
          { name: "Robert O'Hale", emails: ["rob@rkf.com"], matched: ["ohal"] },
        ]);
      });

      it("leaves out deleted people, people with no address and anyone else's people", async () => {
        await add("Rob Kept", "kept@example.org");
        const deleted = await add("Rob Deleted", "gone@example.org");
        await asA(() => archivePerson(deleted.id));
        await pool.query(
          "INSERT INTO crm_people(user_id,name,normalized_name,source,hidden) VALUES($1,'Rob Nomail','rob nomail','manual',false)",
          [A],
        );
        await asB(() =>
          resolvePerson({ name: "Rob Other", identities: [email("rob@other.org")], source: "sync" }),
        );
        expect(await names(["rob"])).toEqual(["Rob Kept"]);
      });
    });

    describe("saves that check nothing changed meanwhile", () => {
      // Read public website and the AI summaries save only if the record's
      // updated_at is still the one they read first, to the microsecond.
      async function aiOn() {
        await asA(() => settings());
        await pool.query(
          "UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1",
          [A],
        );
      }
      const page =
        '<html><head><meta name="description" content="Acme builds lab robots."><link rel="icon" href="/icon.png"></head></html>';

      it("saves the AI summary of a company and of a deal, and doesn't ask the AI again while nothing changed", async () => {
        await aiOn();
        const acme = await asA(() =>
          createRecord("companies", { name: "Acme" }),
        );
        const pilot = await asA(() =>
          createRecord("deals", { name: "Acme pilot", company_id: acme.id }),
        );
        model.complete.mockResolvedValue({
          value: { summary: "Weighing a pilot." },
        });
        for (const [kind, table, id] of [
          ["companies", "crm_companies", acme.id],
          ["deals", "crm_deals", pilot.id],
        ] as const) {
          expect(await asA(() => refreshSummary(kind, id))).toEqual({
            summary: "Weighing a pilot.",
          });
          expect(
            (
              await pool.query(`SELECT ai_summary FROM ${table} WHERE id=$1`, [
                id,
              ])
            ).rows,
          ).toEqual([{ ai_summary: "Weighing a pilot." }]);
        }
        expect(model.complete).toHaveBeenCalledTimes(2);
        expect(await asA(() => refreshSummary("companies", acme.id))).toEqual({
          summary: "Weighing a pilot.",
          cached: true,
        });
        expect(model.complete).toHaveBeenCalledTimes(2);
      });

      it("leaves a summary unsaved when the record changed while the AI wrote it", async () => {
        await aiOn();
        const acme = await asA(() =>
          createRecord("companies", { name: "Acme" }),
        );
        model.complete.mockImplementation(async () => {
          // A change the summary's facts don't show.
          await pool.query(
            "UPDATE crm_companies SET website='https://acme.example',updated_at=now() WHERE id=$1",
            [acme.id],
          );
          return { value: { summary: "Weighing a pilot." } };
        });
        expect(await asA(() => refreshSummary("companies", acme.id))).toEqual({
          stale: true,
        });
        expect(
          (
            await pool.query(
              "SELECT ai_summary FROM crm_companies WHERE id=$1",
              [acme.id],
            )
          ).rows,
        ).toEqual([{ ai_summary: null }]);
      });

      it("Read public website saves what the company's site says", async () => {
        const acme = await asA(() =>
          createRecord("companies", {
            name: "Acme",
            website: "https://acme.example",
          }),
        );
        const read = vi.fn<(url: URL, signal: AbortSignal) => Promise<string>>(
          async () => page,
        );
        expect(
          await asA(() => enrichCompany(acme.id, undefined, read)),
        ).toEqual({
          description: "Acme builds lab robots.",
          logo_url: "https://acme.example/icon.png",
        });
        expect(read.mock.calls.map(([url]) => String(url))).toEqual([
          "https://acme.example/",
        ]);
        expect(
          (
            await pool.query(
              "SELECT description,logo_url FROM crm_companies WHERE id=$1",
              [acme.id],
            )
          ).rows,
        ).toEqual([
          {
            description: "Acme builds lab robots.",
            logo_url: "https://acme.example/icon.png",
          },
        ]);
      });

      it("Read public website saves nothing when the company changed while its site was read", async () => {
        const acme = await asA(() =>
          createRecord("companies", {
            name: "Acme",
            website: "https://acme.example",
          }),
        );
        const read = vi.fn(async () => {
          await pool.query(
            "UPDATE crm_companies SET notes='Met at the fair',updated_at=now() WHERE id=$1",
            [acme.id],
          );
          return page;
        });
        await expect(
          asA(() => enrichCompany(acme.id, undefined, read)),
        ).rejects.toMatchObject({
          message: "Company changed; refresh before trying again.",
          status: 409,
        });
        expect(
          (
            await pool.query(
              "SELECT description,logo_url FROM crm_companies WHERE id=$1",
              [acme.id],
            )
          ).rows,
        ).toEqual([{ description: null, logo_url: null }]);
      });
    });

    describe("upcoming meetings", () => {
      // Home's Prepare finds the CRM's row for a calendar event by Google's id.
      it("upcomingMeetings returns the Google event id", async () => {
        const meeting = (key: string, startsIn: string) =>
          pool.query(
            "INSERT INTO crm_meetings(user_id,google_event_id,title,starts_at,ends_at,status,eligible,source_version) VALUES($1,$2,'Planning meeting',now()+$3::interval,now()+$3::interval+interval '30 minutes','confirmed',true,'v1')",
            [A, key, startsIn],
          );
        await meeting("ev-2", "2 days");
        await meeting("ev-1", "1 day");
        const rows = await asA(() => upcomingMeetings());
        expect(rows.map((row) => row.google_event_id)).toEqual([
          "ev-1",
          "ev-2",
        ]);
        // The Meeting preparation list in the CRM reads the same rows.
        expect(rows[0]).toMatchObject({
          title: "Planning meeting",
          prep_summary: null,
        });
      });
    });

    describe("auto-replies and time away", () => {
      type Given = { direction: string; kind: string; text: string };
      /** Who wrote each message the sorter was given, and what kind, per ask. */
      const given = () =>
        model.complete.mock.calls
          .filter(([, name]) => name === "crm_classification")
          .map(([messages]) =>
            (JSON.parse(messages[1].content).messages as Given[]).map(
              (m) => `${m.direction} ${m.kind}`,
            ),
          );
      /** Stands in for the sorter, reading dates the way it does: a return
       * date off the newest message when that is an auto-reply, and a date
       * they asked for off their own words. */
      function sorter() {
        model.complete.mockImplementation(
          async (messages: Array<{ content: string }>, name: string) => {
            if (name !== "crm_classification")
              return { value: { summary: "Planning a workshop." } };
            const all = JSON.parse(messages[1].content).messages as Given[];
            const latest = all.at(-1)!,
              auto = latest.kind !== "human",
              back = auto && /until March 9/.test(latest.text),
              asked = !auto && /after March 20/.test(latest.text);
            const value: Classification = {
              is_business: true,
              latest_message_kind:
                latest.kind as Classification["latest_message_kind"],
              relationship: "prospect",
              summary: "Planning a workshop.",
              label: "Workshop",
              needs_reply:
                latest.direction === "in" && !auto && latest.text.includes("?"),
              followup_needed: true,
              cold_pitch: false,
              has_introduction: false,
              wait_until: back ? "2026-03-09" : asked ? "2026-03-20" : null,
              wait_reason:
                latest.kind === "out_of_office"
                  ? "out_of_office"
                  : asked
                    ? "asked_to_wait"
                    : null,
              date_needs_review: false,
              not_interested: false,
              people: [],
              deal: { deal_id: null, confidence: "low" },
              stage_change: { to_stage: null, reason: null, confidence: "low" },
            };
            return { value };
          },
        );
      }
      async function start() {
        await enabled();
        await pool.query(
          "UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1",
          [A],
        );
        sorter();
      }
      const jane = "Jane Doe <jane@acme.example>",
        bo = "Bo Chen <bo@acme.example>";
      /** An email in a thread; ids read "<thread>-<n>". */
      type Mail = { at: string; subject: string; text: string };
      const theirs = (
        sender: string,
        id: string,
        { at, subject, text }: Mail,
        auto = false,
      ): SourceMessage => ({
        ...message(id, id.split("-")[0]),
        sentAt: at,
        text,
        headers: {
          from: sender,
          to: "arturo@goamaru.com",
          cc: "",
          subject,
          ...(auto ? { autoSubmitted: "auto-replied" } : {}),
        },
      });
      const yours = (
        to: string,
        id: string,
        { at, subject, text }: Mail,
        auto = false,
      ): SourceMessage => {
        const sent = message(id, id.split("-")[0], true);
        return {
          ...sent,
          sentAt: at,
          text,
          headers: {
            ...sent.headers,
            to,
            subject,
            ...(auto ? { autoSubmitted: "auto-replied" } : {}),
          },
        };
      };
      /** Your out-of-office, five seconds after the email it answers. */
      const yourAway = (id: string, answering: SourceMessage, to: string) =>
        yours(
          to,
          id,
          {
            at: new Date(Date.parse(answering.sentAt) + 5000).toISOString(),
            subject: `Out of Office Re: ${answering.headers.subject}`,
            text: "Thank you for your email. I am currently out of the office and will not be able to respond to emails until March 9.",
          },
          true,
        );
      /** Emails arriving later, read from Gmail's history on the next sync. */
      const arrives = (all: SourceMessage[], ...newest: SourceMessage[]) =>
        asA(() =>
          runCrmSync({
            client: source({
              history: async () => ({
                items: newest.map((m) => ({ id: m.id, version: "h2" })),
                pageToken: null,
                cursor: `after-${newest[0].id}`,
              }),
              message: async (id) => all.find((m) => m.id === id)!,
              thread: async () => all,
            }),
          }),
        );
      const conversationOf = async (thread: string) =>
        (
          await pool.query(
            "SELECT id,ai_status,wait_until::text,wait_reason,wait_based_on,last_outbound_at FROM crm_conversations WHERE user_id=$1 AND external_id=$2",
            [A, thread],
          )
        ).rows[0];
      const reachOuts = async (id: string) =>
        (
          await pool.query(
            "SELECT status,due_on::text FROM crm_followup_actions WHERE user_id=$1 AND conversation_id=$2 AND kind='resume_contact' ORDER BY created_at",
            [A, id],
          )
        ).rows;
      /** Where Today puts a conversation on a day, and its card's note. */
      const cardOn = async (id: string, day: string) => {
        const now = new Date(`${day}T16:00:00Z`);
        const row = (await asA(() => todayRows(now))).find((r) => r.id === id);
        if (!row) return null;
        const { followupNote } = await import("@/components/crm/today-card");
        return {
          bucket: row.bucket,
          reason: row.reason,
          due_on: row.due_on,
          note: followupNote(row),
        };
      };
      /** Saved as sorts saved it before auto-replies were left out: a wait
       * read off your out-of-office, and a reach-out filed for that day. */
      async function savedAsBefore(id: string) {
        const x = (
          await pool.query(
            "UPDATE crm_conversations SET wait_until='2026-03-09',wait_reason='out_of_office',wait_based_on=last_message_at WHERE id=$1 RETURNING source_version",
            [id],
          )
        ).rows[0];
        await pool.query(
          "INSERT INTO crm_followup_actions(user_id,kind,conversation_id,source_key,due_on) VALUES($1,'resume_contact',$2,$3,'2026-03-09') ON CONFLICT DO NOTHING",
          [A, id, `${id}:${x.source_version}`],
        );
      }
      // Jane booked a call on Monday, Mar 2, and asked a question.
      const booked = theirs(jane, "own-1", {
        at: "2026-03-02T15:00:00.000Z",
        subject: "30 Minute Meeting",
        text: "Booked: 30 Minute Meeting next week.",
      });
      const asks = theirs(jane, "ask-1", {
        at: "2026-03-02T15:10:00.000Z",
        subject: "Workshop",
        text: "Could we meet next week?",
      });
      // You sent Jane a proposal on Thursday, Feb 26, and she thanked you on
      // the 27th.
      const proposal = yours(jane, "carry-1", {
        at: "2026-02-26T15:00:00.000Z",
        subject: "Proposal",
        text: "Here is the proposal.",
      });
      const thanks = theirs(jane, "carry-2", {
        at: "2026-02-27T15:00:00.000Z",
        subject: "Re: Proposal",
        text: "Thanks, I will read it.",
      });

      it("never gives the sorter your own auto-reply, so it saves no wait and files no reach-out", async () => {
        await start();
        // Your out-of-office answered both.
        await asA(() =>
          runCrmSync({
            client: threads({
              own: [booked, yourAway("own-2", booked, jane)],
              ask: [asks, yourAway("ask-2", asks, jane)],
            }),
          }),
        );
        expect(given()).toEqual([["in human"], ["in human"]]);
        const own = await conversationOf("own"),
          ask = await conversationOf("ask");
        for (const x of [own, ask]) {
          expect(x).toMatchObject({
            ai_status: "done",
            wait_until: null,
            wait_reason: null,
            last_outbound_at: null,
          });
          expect(await reachOuts(x.id)).toEqual([]);
        }
        // No card for the call; the question is yours to answer at once.
        for (const day of ["2026-03-05", "2026-03-09", "2026-10-28"])
          expect(await cardOn(own.id, day)).toBeNull();
        expect(await cardOn(ask.id, "2026-03-03")).toMatchObject({
          bucket: "your_move",
          due_on: "2026-03-03",
        });
        const page = await asA(() =>
          todayPage({}, new Date("2026-03-09T16:00:00Z")),
        );
        expect(page.items.map((row) => row.id)).toEqual([ask.id]);
      });

      it("still saves a contact's time away, and reminds you three working days after they're back", async () => {
        await start();
        // You sent Bo the dates on Monday, Mar 2; Bo's out-of-office answered.
        const dates = yours(bo, "away-1", {
          at: "2026-03-02T14:00:00.000Z",
          subject: "Workshop dates",
          text: "Here are the workshop dates.",
        });
        const boAway = theirs(
          bo,
          "away-2",
          {
            at: "2026-03-02T14:00:05.000Z",
            subject: "Automatic reply: Workshop dates",
            text: "I am out of the office until March 9 with limited access to email.",
          },
          true,
        );
        await asA(() =>
          runCrmSync({ client: threads({ away: [dates, boAway] }) }),
        );
        expect(given()).toEqual([["out human", "in out_of_office"]]);
        const x = await conversationOf("away");
        expect(x).toMatchObject({
          wait_until: "2026-03-09",
          wait_reason: "out_of_office",
          wait_based_on: new Date(boAway.sentAt),
        });
        expect(await reachOuts(x.id)).toEqual([
          { status: "open", due_on: "2026-03-09" },
        ]);
        // Away, with no nudge on Friday, Mar 6, when the first would fall.
        for (const day of ["2026-03-05", "2026-03-06"])
          expect(await cardOn(x.id, day)).toEqual({
            bucket: "coming_up",
            reason: "Away until this date",
            due_on: "2026-03-09",
            note: "Away until Mon, Mar 9.",
          });
        // Back on Monday: nothing until Thursday.
        for (const day of ["2026-03-09", "2026-03-10", "2026-03-11"])
          expect(await cardOn(x.id, day)).toBeNull();
        expect(await cardOn(x.id, "2026-03-12")).toEqual({
          bucket: "follow_up",
          reason: "Back from time away",
          due_on: "2026-03-12",
          note: "Back since Mar 9. No reply yet.",
        });
        const page = await asA(() =>
          todayPage({ bucket: "follow_up" }, new Date("2026-03-16T16:00:00Z")),
        );
        expect(page.items).toMatchObject([
          { id: x.id, back_on: "2026-03-09", due_reason: "nudge" },
        ]);
        // Bo writes back on Friday, Mar 13: a reply like any other.
        const boBack = theirs(bo, "away-3", {
          at: "2026-03-13T15:00:00.000Z",
          subject: "Re: Workshop dates",
          text: "Back now. Could we talk on Tuesday?",
        });
        await arrives([dates, boAway, boBack], boBack);
        expect(await cardOn(x.id, "2026-03-13")).toMatchObject({
          bucket: "your_move",
        });
      });

      it("drops cards your own out-of-office made, without changing what's stored", async () => {
        await start();
        // Your out-of-office answered Jane's booking, and her thanks for your
        // proposal.
        await asA(() =>
          runCrmSync({
            client: threads({
              own: [booked, yourAway("own-2", booked, jane)],
              carry: [proposal, thanks, yourAway("carry-3", thanks, jane)],
            }),
          }),
        );
        for (const thread of ["own", "carry"]) {
          const x = await conversationOf(thread);
          // As on Oct 28: "Due Mar 9 · The date you planned to reconnect."
          await savedAsBefore(x.id);
          for (const day of ["2026-03-05", "2026-03-09", "2026-10-28"])
            expect(await cardOn(x.id, day)).toBeNull();
          expect(await conversationOf(thread)).toMatchObject({
            wait_until: "2026-03-09",
            wait_reason: "out_of_office",
          });
          expect(await reachOuts(x.id)).toEqual([
            { status: "open", due_on: "2026-03-09" },
          ]);
        }
      });

      it("never carries your own time away into a later sort", async () => {
        await start();
        // Your out-of-office answered Jane's thanks for your proposal.
        const away = yourAway("carry-3", thanks, jane);
        await asA(() =>
          runCrmSync({ client: threads({ carry: [proposal, thanks, away] }) }),
        );
        const x = await conversationOf("carry");
        await savedAsBefore(x.id);
        // Her mail system answers your out-of-office on Mar 3, with no date.
        const receipt = theirs(
          jane,
          "carry-4",
          {
            at: "2026-03-03T15:00:00.000Z",
            subject: "Automatic reply: Out of Office Re: Proposal",
            text: "Thanks for your message.",
          },
          true,
        );
        await arrives([proposal, thanks, away, receipt], receipt);
        expect(given().at(-1)).toEqual([
          "out human",
          "in human",
          "in out_of_office",
        ]);
        expect(await conversationOf("carry")).toMatchObject({
          ai_status: "done",
          wait_until: null,
        });
        expect(await reachOuts(x.id)).toEqual([
          { status: "cancelled", due_on: "2026-03-09" },
        ]);
        for (const day of ["2026-03-05", "2026-03-09", "2026-03-12"])
          expect(await cardOn(x.id, day)).toBeNull();
      });

      it("keeps a date they asked for when their auto-reply gives none", async () => {
        await start();
        // Bo asked to talk after Mar 20. You agreed, and Bo's out-of-office,
        // which gives no date, answered that.
        const plan = yours(bo, "agreed-1", {
          at: "2026-03-02T14:00:00.000Z",
          subject: "Workshop",
          text: "Shall we plan the workshop?",
        });
        const later = theirs(bo, "agreed-2", {
          at: "2026-03-02T16:00:00.000Z",
          subject: "Re: Workshop",
          text: "Busy until then. Let's talk after March 20.",
        });
        await asA(() =>
          runCrmSync({ client: threads({ agreed: [plan, later] }) }),
        );
        const okay = yours(bo, "agreed-3", {
          at: "2026-03-03T14:00:00.000Z",
          subject: "Re: Workshop",
          text: "Sounds good, talk then.",
        });
        const boAway = theirs(
          bo,
          "agreed-4",
          {
            at: "2026-03-03T14:00:05.000Z",
            subject: "Automatic reply: Re: Workshop",
            text: "I am out of the office with limited access to email.",
          },
          true,
        );
        await arrives([plan, later, okay, boAway], okay, boAway);
        const x = await conversationOf("agreed");
        expect(x).toMatchObject({
          wait_until: "2026-03-20",
          wait_reason: "asked_to_wait",
        });
        expect(await cardOn(x.id, "2026-03-10")).toMatchObject({
          bucket: "coming_up",
          reason: "Agreed follow-up date",
          due_on: "2026-03-20",
        });
        expect(await cardOn(x.id, "2026-03-20")).toMatchObject({
          bucket: "follow_up",
          reason: "Time to resume contact",
          due_on: "2026-03-20",
        });
      });

      it("doesn't ask the AI again when your own auto-reply is all that's new", async () => {
        await start();
        await asA(() => runCrmSync({ client: threads({ ask: [asks] }) }));
        const x = await conversationOf("ask");
        const away = yourAway("ask-2", asks, jane);
        await arrives([asks, away], away);
        expect(given()).toEqual([["in human"]]);
        expect(await conversationOf("ask")).toMatchObject({
          ai_status: "done",
          wait_until: null,
        });
        expect(await cardOn(x.id, "2026-03-03")).toMatchObject({
          bucket: "your_move",
        });
      });

      it("keeps cards your own out-of-office made away when the same emails are sorted again", async () => {
        await start();
        // Your out-of-office answered Jane's booking, and her thanks for your
        // proposal. Both were sorted before, from input that had it.
        const own = [booked, yourAway("own-2", booked, jane)],
          carry = [proposal, thanks, yourAway("carry-3", thanks, jane)];
        await asA(() => runCrmSync({ client: threads({ own, carry }) }));
        const first = await conversationOf("own"),
          second = await conversationOf("carry");
        for (const x of [first, second]) {
          await savedAsBefore(x.id);
          await pool.query(
            "UPDATE crm_conversations SET ai_input_hash='before' WHERE id=$1",
            [x.id],
          );
        }
        const versions = async () =>
          (
            await pool.query(
              "SELECT source_version FROM crm_conversations WHERE id=ANY($1::uuid[]) ORDER BY id",
              [[first.id, second.id]],
            )
          ).rows;
        const before = await versions();
        // A new sorter version sends the booking back to be sorted. Your
        // proposal, deleted in Gmail, sends the other one.
        await pool.query(
          "UPDATE crm_conversations SET ai_version='older' WHERE id=$1",
          [first.id],
        );
        const work = (
          await pool.query(
            "INSERT INTO crm_sync_work(user_id,source,external_id,source_version) VALUES($1,'gmail','carry-1','gone') RETURNING *",
            [A],
          )
        ).rows[0];
        const lease = (await asA(claimSyncLease))!;
        await asA(() => markSourceUnavailable(lease.owner, work));
        await asA(() => releaseSyncLease(lease.owner));
        const asked = given().length;
        await asA(() =>
          runCrmSync({ client: threads({ own, carry: carry.slice(1) }) }),
        );
        expect(given().length - asked).toBe(2);
        // The same emails, so each answer files under the same key as before.
        expect(await versions()).toEqual(before);
        for (const [thread, x] of [
          ["own", first],
          ["carry", second],
        ] as const) {
          expect(await conversationOf(thread)).toMatchObject({
            ai_status: "done",
            wait_until: null,
          });
          expect(await reachOuts(x.id)).toEqual([
            { status: "cancelled", due_on: "2026-03-09" },
          ]);
          for (const day of ["2026-03-09", "2026-10-28"])
            expect(await cardOn(x.id, day)).toBeNull();
        }
      });

      it("keeps their time away when your out-of-office answers theirs", async () => {
        await start();
        // You sent Bo the dates on Monday, Mar 2. Bo's out-of-office
        // answered, and yours answered that.
        const dates = yours(bo, "loop-1", {
          at: "2026-03-02T14:00:00.000Z",
          subject: "Workshop dates",
          text: "Here are the workshop dates.",
        });
        const boAway = theirs(
          bo,
          "loop-2",
          {
            at: "2026-03-02T14:00:05.000Z",
            subject: "Automatic reply: Workshop dates",
            text: "I am out of the office until March 9 with limited access to email.",
          },
          true,
        );
        await asA(() =>
          runCrmSync({
            client: threads({
              loop: [dates, boAway, yourAway("loop-3", boAway, bo)],
            }),
          }),
        );
        expect(given()).toEqual([["out human", "in out_of_office"]]);
        // Based on Bo's, the last email the sorter read, not on yours.
        const x = await conversationOf("loop");
        expect(x).toMatchObject({
          wait_until: "2026-03-09",
          wait_reason: "out_of_office",
          wait_based_on: new Date(boAway.sentAt),
        });
        expect(await cardOn(x.id, "2026-03-05")).toMatchObject({
          bucket: "coming_up",
          reason: "Away until this date",
        });
        expect(await cardOn(x.id, "2026-03-12")).toMatchObject({
          bucket: "follow_up",
          note: "Back since Mar 9. No reply yet.",
        });
      });

      it("never gives the sorter your own automatic reply that only its headers mark", async () => {
        await start();
        // Your mail system answered Jane's question by itself, under her
        // subject.
        const auto = yours(
          jane,
          "ask-2",
          {
            at: "2026-03-02T15:10:05.000Z",
            subject: "Re: Workshop",
            text: "Thanks for your email. I am away until March 9.",
          },
          true,
        );
        await asA(() => runCrmSync({ client: threads({ ask: [asks, auto] }) }));
        expect(
          (
            await pool.query(
              "SELECT message_kind FROM crm_messages WHERE user_id=$1 AND external_id='ask-2'",
              [A],
            )
          ).rows,
        ).toEqual([{ message_kind: "automated" }]);
        expect(given()).toEqual([["in human"]]);
        const x = await conversationOf("ask");
        expect(x).toMatchObject({ wait_until: null, last_outbound_at: null });
        expect(await reachOuts(x.id)).toEqual([]);
        expect(await cardOn(x.id, "2026-03-03")).toMatchObject({
          bucket: "your_move",
        });
      });

      it("keeps a date they asked for that was saved while your out-of-office was the newest email", async () => {
        await start();
        // Bo asked to talk after Mar 20, and your out-of-office answered.
        const plan = yours(bo, "later-1", {
          at: "2026-03-02T14:00:00.000Z",
          subject: "Workshop",
          text: "Shall we plan the workshop?",
        });
        const later = theirs(bo, "later-2", {
          at: "2026-03-02T16:00:00.000Z",
          subject: "Re: Workshop",
          text: "Busy until then. Let's talk after March 20.",
        });
        const mine = yourAway("later-3", later, bo);
        await asA(() =>
          runCrmSync({ client: threads({ later: [plan, later, mine] }) }),
        );
        const x = await conversationOf("later");
        // Saved as sorts saved it before, and as a date picked in review
        // still is: based on the newest email, your out-of-office.
        await pool.query(
          "UPDATE crm_conversations SET wait_based_on=last_message_at WHERE id=$1",
          [x.id],
        );
        expect(await conversationOf("later")).toMatchObject({
          wait_until: "2026-03-20",
          wait_reason: "asked_to_wait",
          wait_based_on: new Date(mine.sentAt),
        });
        // Bo's mail system answers your out-of-office on Mar 3, with no date.
        const receipt = theirs(
          bo,
          "later-4",
          {
            at: "2026-03-03T15:00:00.000Z",
            subject: "Automatic reply: Out of Office Re: Re: Workshop",
            text: "Thanks for your message.",
          },
          true,
        );
        await arrives([plan, later, mine, receipt], receipt);
        expect(given().at(-1)).toEqual([
          "out human",
          "in human",
          "in out_of_office",
        ]);
        expect(await conversationOf("later")).toMatchObject({
          wait_until: "2026-03-20",
          wait_reason: "asked_to_wait",
        });
        expect(await cardOn(x.id, "2026-03-10")).toMatchObject({
          bucket: "coming_up",
          reason: "Agreed follow-up date",
          due_on: "2026-03-20",
        });
        expect(await cardOn(x.id, "2026-03-20")).toMatchObject({
          bucket: "follow_up",
          reason: "Time to resume contact",
          due_on: "2026-03-20",
        });
      });
    });

    describe("cold pitches", () => {
      // The pasted PR-firm email: a stranger at a work domain selling a
      // media feature. The sync gives Pat a company named after the domain.
      const pat = "Pat Pitch <pat@pressfirm.example>";
      const pitchAnswer: Classification = {
        is_business: true,
        latest_message_kind: "human",
        relationship: "vendor",
        summary: "Offers to place Amaru in a paid media feature.",
        label: "Media feature",
        needs_reply: true,
        followup_needed: true,
        cold_pitch: true,
        has_introduction: false,
        wait_until: "2026-10-20",
        wait_reason: "asked_to_wait",
        date_needs_review: true,
        not_interested: false,
        people: [
          {
            email: "pat@pressfirm.example",
            name: "Pat Pitch",
            title: "Media director",
            phone: null,
            linkedin_url: null,
            company_name: null,
          },
        ],
        deal: { deal_id: null, confidence: "low" },
        stage_change: { to_stage: null, reason: null, confidence: "low" },
      };
      let owner = "";
      beforeEach(() => {
        owner = "";
      });
      /** An email from `from` to the user, or one the user sent to `to`. */
      const mail = (
        id: string,
        from: string,
        {
          thread = id,
          cc = "",
          at = "2026-10-01T14:00:00.000Z",
          sentTo,
        }: { thread?: string; cc?: string; at?: string; sentTo?: string } = {},
      ): SourceMessage => ({
        ...message(id, thread, !!sentTo),
        sentAt: at,
        headers: {
          from: sentTo ? "Arturo <arturo@goamaru.com>" : from,
          to: sentTo ?? "arturo@goamaru.com",
          cc,
          subject: "Media feature about Amaru?",
        },
      });
      /** One Gmail thread read by the sync. */
      const arrive = async (...messages: SourceMessage[]) => {
        if (!owner) {
          await enabled();
          owner = (await asA(claimSyncLease))!.owner;
        }
        await asA(() =>
          ingestGmailThread(owner, null, messages, ["arturo@goamaru.com"]),
        );
      };
      const conversationOf = async (thread: string) =>
        (
          await pool.query(
            "SELECT * FROM crm_conversations WHERE user_id=$1 AND external_id=$2",
            [A, thread],
          )
        ).rows[0];
      const personNamed = async (name: string) =>
        (
          await pool.query(
            "SELECT * FROM crm_people WHERE user_id=$1 AND name=$2",
            [A, name],
          )
        ).rows[0];
      /** The AI's answer about a thread, a pitch unless `change` says not. */
      const answer = async (
        thread: string,
        change: Partial<Classification> = {},
      ) => {
        const x = await conversationOf(thread);
        return asA(() =>
          applyClassification(
            owner,
            x.id,
            x.revision,
            { ...pitchAnswer, ...change },
            "pitch",
            1,
          ),
        );
      };
      /** Everything an answer can change, by names rather than ids, so two
       * runs of the same story can be compared. */
      async function snapshot() {
        const conversations = (
          await pool.query(
            "SELECT id,external_id,channel,is_business,hidden,pitch,needs_reply,wait_until::text,relationship_hint,ai_status,deal_link_source,deal_id IS NOT NULL AS on_deal FROM crm_conversations WHERE user_id=$1 ORDER BY external_id",
            [A],
          )
        ).rows;
        const thread = new Map(conversations.map((x) => [x.id, x.external_id]));
        return {
          conversations: conversations.map((x) =>
            Object.fromEntries(Object.entries(x).filter(([k]) => k !== "id")),
          ),
          people: (
            await pool.query(
              "SELECT name,hidden,hidden_reason,relationship,title FROM crm_people WHERE user_id=$1 ORDER BY name",
              [A],
            )
          ).rows,
          companies: (
            await asA(() => listRecords("companies", {}))
          ).items.map((r) => r.name),
          followups: (
            await pool.query(
              "SELECT x.external_id,a.kind,a.status,a.due_on::text FROM crm_followup_actions a JOIN crm_conversations x ON x.user_id=a.user_id AND x.id=a.conversation_id WHERE a.user_id=$1 ORDER BY 1,2,3,4",
              [A],
            )
          ).rows,
          reviews: (
            await pool.query(
              "SELECT kind,status FROM crm_review_items WHERE user_id=$1 ORDER BY 1,2",
              [A],
            )
          ).rows,
          dealPeople: (
            await pool.query(
              "SELECT d.name AS deal,p.name AS person FROM crm_deal_people dp JOIN crm_deals d ON d.user_id=dp.user_id AND d.id=dp.deal_id JOIN crm_people p ON p.user_id=dp.user_id AND p.id=dp.person_id WHERE dp.user_id=$1 ORDER BY 1,2",
              [A],
            )
          ).rows,
          today: (await asA(() => todayRows(nextDay)))
            .map((r) => `${thread.get(r.id) ?? r.kind}:${r.bucket}`)
            .sort(),
        };
      }
      /** Empties the CRM again, as before each test. */
      async function fresh() {
        const tables = (
          await pool.query<{ tablename: string }>(
            "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'crm_%'",
          )
        ).rows;
        await pool.query(
          `TRUNCATE ${tables.map((t) => `public.${t.tablename}`).join(",")} CASCADE`,
        );
        owner = "";
      }
      /** The story told by `setup` ends exactly as a business email does
       * today, when its pitch flag is set: the same story answered with
       * `cold_pitch: false`, from an empty CRM, is the yardstick. */
      async function tracked(
        setup: () => Promise<void>,
        change: Partial<Classification> = {},
        thread = "p1",
      ) {
        await setup();
        expect(await answer(thread, { ...change, cold_pitch: false })).toBe(
          true,
        );
        const business = await snapshot();
        await fresh();
        await setup();
        expect(await answer(thread, { ...change, cold_pitch: true })).toBe(
          true,
        );
        const after = await snapshot();
        expect(after).toEqual(business);
        expect(
          after.conversations.find((x) => x.external_id === thread)?.pitch,
        ).not.toBe("filtered");
      }

      it("a pitch from a new sender is filtered", async () => {
        await arrive(mail("p1", pat));
        expect(await answer("p1")).toBe(true);
        expect(await conversationOf("p1")).toMatchObject({
          is_business: false,
          hidden: true,
          pitch: "filtered",
          ai_status: "done",
        });
        expect(await personNamed("Pat Pitch")).toMatchObject({
          hidden: true,
          hidden_reason: "unclassified",
        });
      });

      it("a filtered pitch makes no Today card", async () => {
        // Quinn, a stranger asking about Amaru's programs, gets the same
        // answer without the flag: the read paths below do show that one.
        await arrive(mail("p1", pat));
        await arrive(
          mail("q1", "Quinn Asks <quinn@workforce.example>", {
            at: "2026-10-01T14:05:00.000Z",
          }),
        );
        expect(await answer("p1")).toBe(true);
        expect(
          await answer("q1", {
            cold_pitch: false,
            has_introduction: false,
            relationship: "prospect",
            people: [],
          }),
        ).toBe(true);
        const pitch = await conversationOf("p1"),
          quinn = await conversationOf("q1");
        const rows = await asA(() => todayRows(nextDay));
        expect(rows.map((r) => r.id)).toContain(quinn.id);
        expect(rows.map((r) => r.id)).not.toContain(pitch.id);
        // Past the wait date the AI gave, still nothing; Quinn's is due.
        const later = await asA(() =>
          todayRows(new Date("2026-10-21T16:00:00Z")),
        );
        expect(later.map((r) => r.id)).toContain(quinn.id);
        expect(later.map((r) => r.id)).not.toContain(pitch.id);
        const home = selectHomeFollowUps(later, "2026-10-21");
        expect(home.current.map((r) => r.id)).toContain(quinn.id);
        expect(home.current.map((r) => r.id)).not.toContain(pitch.id);
        // The menu's counts hold Quinn alone.
        const counted = Object.values(
          await asA(() => todayCounts(new Date("2026-10-21T16:00:00Z"))),
        );
        expect(counted.reduce((a, b) => a + Number(b), 0)).toBe(1);
        const patId = (await personNamed("Pat Pitch")).id,
          quinnId = (await personNamed("Quinn Asks")).id;
        expect(
          (await asA(() => timeline({ kind: "people", id: quinnId }))).total,
        ).toBe(1);
        expect(
          (await asA(() => timeline({ kind: "people", id: patId }))).items,
        ).toEqual([]);
        expect(
          (await asA(() => timeline({}))).items.map((i) => i.conversation_id),
        ).not.toContain(pitch.id);
        // Its wait date and its date question were never filed.
        expect(
          (
            await pool.query(
              "SELECT status FROM crm_followup_actions WHERE conversation_id=$1",
              [pitch.id],
            )
          ).rows,
        ).toEqual([]);
        expect(
          (
            await pool.query(
              "SELECT kind FROM crm_review_items WHERE status='open' AND payload->>'conversation_id'=$1",
              [pitch.id],
            )
          ).rows,
        ).toEqual([]);
      });

      it("a pitch filtered later cancels its reach-out and closes its questions", async () => {
        await arrive(mail("p1", pat));
        // First answered as business: a wait date and a date question.
        expect(await answer("p1", { cold_pitch: false })).toBe(true);
        const x = await conversationOf("p1");
        await pool.query(
          "INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES($1,'deal_choice',$2,$3::jsonb)",
          [A, x.id, JSON.stringify({ conversation_id: x.id, candidate_ids: [] })],
        );
        expect(
          (
            await pool.query(
              "SELECT status FROM crm_followup_actions WHERE conversation_id=$1",
              [x.id],
            )
          ).rows,
        ).toEqual([{ status: "open" }]);
        // Asked again, the AI calls it a pitch.
        expect(await answer("p1")).toBe(true);
        expect(await conversationOf("p1")).toMatchObject({
          hidden: true,
          pitch: "filtered",
        });
        expect(await personNamed("Pat Pitch")).toMatchObject({
          hidden: true,
          hidden_reason: "unclassified",
        });
        expect(
          (
            await pool.query(
              "SELECT status FROM crm_followup_actions WHERE conversation_id=$1",
              [x.id],
            )
          ).rows,
        ).toEqual([{ status: "cancelled" }]);
        expect(
          (
            await pool.query(
              "SELECT kind,status FROM crm_review_items WHERE payload->>'conversation_id'=$1 ORDER BY kind",
              [x.id],
            )
          ).rows,
        ).toEqual([
          { kind: "date_choice", status: "resolved" },
          { kind: "deal_choice", status: "resolved" },
        ]);
      });

      it("a filtered pitch's sender and company are not listed", async () => {
        await arrive(mail("p1", pat));
        await arrive(mail("q1", "Quinn Asks <quinn@workforce.example>"));
        expect(await answer("p1")).toBe(true);
        expect(
          await answer("q1", { cold_pitch: false, people: [] }),
        ).toBe(true);
        const people = (await asA(() => listRecords("people", {}))).items.map(
          (p) => p.name,
        );
        expect(people).toContain("Quinn Asks");
        expect(people).not.toContain("Pat Pitch");
        const companies = (
          await asA(() => listRecords("companies", {}))
        ).items.map((c) => c.name);
        expect(companies).toContain("workforce.example");
        expect(companies).not.toContain("pressfirm.example");
        // The company the sync made for Pat is still there, just not shown.
        expect(
          (
            await pool.query(
              "SELECT source FROM crm_companies WHERE name='pressfirm.example'",
            )
          ).rows,
        ).toEqual([{ source: "sync" }]);
      });

      it("a filtered pitch is never put on a deal", async () => {
        await arrive(mail("p1", pat));
        expect(await answer("p1")).toBe(true);
        const patRow = await personNamed("Pat Pitch");
        // Later the user starts a deal with the company the sync made.
        await asA(() =>
          createRecord("deals", {
            name: "Press Firm pilot",
            company_id: patRow.company_id,
          }),
        );
        const x = await conversationOf("p1");
        expect(
          await asA(() =>
            withCrmTransaction((c, u) => linkConversationDeal(c, u, x.id)),
          ),
        ).toBeNull();
        // The same thread read again links nothing either.
        await arrive(mail("p1", pat));
        expect(await conversationOf("p1")).toMatchObject({
          deal_id: null,
          deal_link_source: null,
          pitch: "filtered",
        });
        expect(
          (await pool.query("SELECT person_id FROM crm_deal_people")).rows,
        ).toEqual([]);
      });

      it("a later answer that isn't a pitch shows everyone and clears the mark", async () => {
        await arrive(mail("p1", pat));
        expect(await answer("p1")).toBe(true);
        expect(await conversationOf("p1")).toMatchObject({ pitch: "filtered" });
        expect(
          await answer("p1", { cold_pitch: false, is_business: true }),
        ).toBe(true);
        expect(await conversationOf("p1")).toMatchObject({
          is_business: true,
          hidden: false,
          pitch: null,
        });
        expect(await personNamed("Pat Pitch")).toMatchObject({
          hidden: false,
          hidden_reason: null,
          relationship: "vendor",
        });
      });

      it("a second pitch doesn't vouch for the first", async () => {
        for (const order of [
          ["p1", "p2"],
          ["p2", "p1"],
        ]) {
          await fresh();
          await arrive(mail("p1", pat));
          await arrive(
            mail("p2", pat, { at: "2026-10-01T15:00:00.000Z" }),
          );
          for (const thread of order) expect(await answer(thread)).toBe(true);
          for (const thread of order)
            expect(await conversationOf(thread)).toMatchObject({
              is_business: false,
              hidden: true,
              pitch: "filtered",
            });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: true,
            hidden_reason: "unclassified",
          });
        }
      });

      it("cold_pitch on an auto-reply changes nothing", async () => {
        await tracked(() => arrive(mail("p1", pat)), {
          latest_message_kind: "out_of_office",
        });
      });

      it("cold_pitch on a LinkedIn conversation changes nothing", async () => {
        await tracked(async () => {
          await arrive(mail("p1", pat));
          await pool.query(
            "UPDATE crm_conversations SET channel='linkedin' WHERE external_id='p1'",
          );
        });
      });

      // Final fix A1: the flag counts only when the same answer calls the
      // sender a vendor or other. Someone it calls a prospect, a customer, a
      // partner, a funder or personal is tracked as without the flag.
      for (const relationship of [
        "prospect",
        "customer",
        "partner",
        "funder",
        "personal",
      ] as const)
        it(`cold_pitch with the sender called ${relationship} changes nothing`, async () => {
          await tracked(() => arrive(mail("p1", pat)), { relationship });
        });
      it("cold_pitch with the sender called other is filtered", async () => {
        await arrive(mail("p1", pat));
        expect(await answer("p1", { relationship: "other" })).toBe(true);
        expect(await conversationOf("p1")).toMatchObject({
          hidden: true,
          pitch: "filtered",
        });
      });

      describe("each check alone keeps it tracked", () => {
        const pitchArrives = () => arrive(mail("p1", pat));
        const patId = async () => (await personNamed("Pat Pitch")).id;
        const otherDeal = async () =>
          (
            await pool.query<{ id: string }>(
              "INSERT INTO crm_deals(user_id,name) VALUES($1,'Other deal') RETURNING id",
              [A],
            )
          ).rows[0].id;

        it("the user wrote in the thread", async () => {
          await tracked(() =>
            arrive(
              mail("p1", pat),
              mail("p1-reply", pat, {
                thread: "p1",
                at: "2026-10-01T15:00:00.000Z",
                sentTo: "pat@pressfirm.example",
              }),
            ),
          );
        });
        it("a reply is confirmed", async () => {
          await tracked(async () => {
            await pitchArrives();
            await pool.query(
              "UPDATE crm_conversations SET reply_confirmed_at=now() WHERE external_id='p1'",
            );
          });
        });
        it("the user wrote in the thread (the thread's own record)", async () => {
          await tracked(async () => {
            await pitchArrives();
            await pool.query(
              "UPDATE crm_conversations SET last_outbound_at='2026-10-01T15:00:00Z' WHERE external_id='p1'",
            );
          });
        });
        it("the user put it on a deal (the link's source alone)", async () => {
          await tracked(async () => {
            await pitchArrives();
            await pool.query(
              "UPDATE crm_conversations SET deal_link_source='user' WHERE external_id='p1'",
            );
          });
        });
        it("it is on a deal (the deal alone)", async () => {
          await tracked(async () => {
            await pitchArrives();
            await pool.query(
              "UPDATE crm_conversations SET deal_id=$1 WHERE external_id='p1'",
              [await otherDeal()],
            );
          });
        });
        it("the user kept it", async () => {
          await tracked(async () => {
            await pitchArrives();
            await pool.query(
              "UPDATE crm_conversations SET pitch='kept' WHERE external_id='p1'",
            );
          });
          expect((await conversationOf("p1")).pitch).toBe("kept");
        });
        it("a known person is copied in", async () => {
          await tracked(async () => {
            await enabled();
            await asA(() =>
              resolvePerson({
                name: "Kim Known",
                identities: [email("kim@partner.example")],
                source: "manual",
              }),
            );
            await arrive(
              mail("p1", pat, { cc: "Kim Known <kim@partner.example>" }),
            );
          });
        });
        it("the user wrote to the sender in another thread", async () => {
          await tracked(async () => {
            await arrive(
              mail("o1", pat, {
                at: "2026-09-01T14:00:00.000Z",
                sentTo: "pat@pressfirm.example",
              }),
            );
            await pitchArrives();
          });
          expect((await personNamed("Pat Pitch")).last_outbound_at).not.toBeNull();
        });
        it("the sender has a field the user set", async () => {
          await tracked(async () => {
            await pitchArrives();
            const id = await patId();
            await asA(() => editRecord("people", id, { title: "Partner" }));
          });
        });
        for (const [what, sql] of [
          ["notes", "notes='Met at the expo'"],
          ["a category", "category='press'"],
          ["a priority", "priority='high'"],
        ])
          it(`the sender has ${what}`, async () => {
            await tracked(async () => {
              await pitchArrives();
              await pool.query(
                `UPDATE crm_people SET ${sql} WHERE name='Pat Pitch'`,
              );
            });
          });
        it("the sender came from an import", async () => {
          await tracked(async () => {
            await pitchArrives();
            await pool.query(
              "INSERT INTO crm_external_refs(user_id,source,external_key,record_type,record_id) VALUES($1,'hubspot','contact-1','person',$2)",
              [A, await patId()],
            );
          });
        });
        it("the sender was at a meeting", async () => {
          await tracked(async () => {
            await pitchArrives();
            const meeting = (
              await pool.query<{ id: string }>(
                "INSERT INTO crm_meetings(user_id,google_event_id,title,starts_at,ends_at,status,source_version) VALUES($1,'ev-1','Intro','2026-09-10T14:00:00Z','2026-09-10T14:30:00Z','confirmed','1') RETURNING id",
                [A],
              )
            ).rows[0];
            await pool.query(
              "INSERT INTO crm_meeting_people(user_id,meeting_id,person_id) VALUES($1,$2,$3)",
              [A, meeting.id, await patId()],
            );
          });
        });
        it("the sender is on a deal", async () => {
          await tracked(async () => {
            await pitchArrives();
            await pool.query(
              "INSERT INTO crm_deal_people(user_id,deal_id,person_id) VALUES($1,$2,$3)",
              [A, await otherDeal(), await patId()],
            );
          });
        });
        it("the sender has an activity", async () => {
          await tracked(async () => {
            await pitchArrives();
            const note = (
              await pool.query<{ id: string }>(
                "INSERT INTO crm_activities(user_id,kind,body) VALUES($1,'call','Spoke about a feature') RETURNING id",
                [A],
              )
            ).rows[0];
            await pool.query(
              "INSERT INTO crm_activity_people(user_id,activity_id,person_id) VALUES($1,$2,$3)",
              [A, note.id, await patId()],
            );
          });
        });
        it("the sender's company was added by hand", async () => {
          await tracked(async () => {
            await enabled();
            await asA(() =>
              createRecord("companies", {
                name: "Press Firm",
                website: "https://pressfirm.example",
              }),
            );
            await pitchArrives();
          });
          expect(
            (await personNamed("Pat Pitch")).company_id,
          ).not.toBeNull();
        });
        it("the sender's company has a field the user set", async () => {
          await tracked(async () => {
            await pitchArrives();
            await pool.query(
              "UPDATE crm_companies SET locked_fields='{name}' WHERE name='pressfirm.example'",
            );
          });
        });
        it("the sender's company has a deal", async () => {
          await tracked(async () => {
            await pitchArrives();
            await pool.query(
              "INSERT INTO crm_deals(user_id,name,company_id) SELECT $1,'Press Firm pilot',id FROM crm_companies WHERE name='pressfirm.example'",
              [A],
            );
          });
        });
        it("a colleague he has written to at the sender's company makes it not a pitch", async () => {
          await tracked(async () => {
            // The user once wrote to Lee, at the same firm; Lee stays hidden.
            await arrive(
              mail("o1", "", {
                at: "2026-09-01T14:00:00.000Z",
                sentTo: "Lee Known <lee@pressfirm.example>",
              }),
            );
            await pitchArrives();
          });
          const lee = await personNamed("Lee Known");
          expect(lee.last_outbound_at).not.toBeNull();
          expect(lee.company_id).toBe((await personNamed("Pat Pitch")).company_id);
        });
        it("a colleague he has touched (a locked field) at the sender's company makes it not a pitch", async () => {
          await tracked(async () => {
            await enabled();
            const lee = await asA(() =>
              resolvePerson({
                name: "Lee Known",
                identities: [email("lee@pressfirm.example")],
                source: "sync",
              }),
            );
            if (lee.status !== "created") throw new Error("Expected Lee");
            await asA(() =>
              editRecord("people", lee.person.id, { title: "Editor" }),
            );
            await pitchArrives();
          });
          const lee = await personNamed("Lee Known");
          expect(lee).toMatchObject({ hidden: true, locked_fields: ["title"] });
          expect(lee.company_id).toBe((await personNamed("Pat Pitch")).company_id);
        });
        // Beyond the spec's list, each a sign the user has handled them.
        for (const [what, sql] of [
          // Kim (Add person) and Press Firm (added by hand) above also carry
          // locks; these change only where the record came from.
          ["the sender came from the calendar", "UPDATE crm_people SET source='calendar' WHERE name='Pat Pitch'"],
          ["the sender's company came from the calendar", "UPDATE crm_companies SET source='calendar' WHERE name='pressfirm.example'"],
          ["the sender was deleted", "UPDATE crm_people SET archived_at=now() WHERE name='Pat Pitch'"],
          ["the sender was merged", "UPDATE crm_people SET merged_into=gen_random_uuid() WHERE name='Pat Pitch'"],
          ["the user hid the sender", "UPDATE crm_people SET hidden_reason='user' WHERE name='Pat Pitch'"],
          ["the sender was taken off a deal", "INSERT INTO crm_deal_removed_people(user_id,deal_id,person_id) SELECT p.user_id,d.id,p.id FROM crm_people p,crm_deals d WHERE p.name='Pat Pitch'"],
          ["the sender's company has notes", "UPDATE crm_companies SET notes='A PR firm' WHERE name='pressfirm.example'"],
          ["the sender's company has a category", "UPDATE crm_companies SET category='press' WHERE name='pressfirm.example'"],
          ["the sender's company has a priority", "UPDATE crm_companies SET priority='high' WHERE name='pressfirm.example'"],
          ["the sender's company was deleted", "UPDATE crm_companies SET archived_at=now() WHERE name='pressfirm.example'"],
          ["the sender's company has an activity", "INSERT INTO crm_activities(user_id,kind,body,company_id) SELECT user_id,'note','Pitched us',id FROM crm_companies WHERE name='pressfirm.example'"],
          ["the sender's company came from an import", "INSERT INTO crm_external_refs(user_id,source,external_key,record_type,record_id) SELECT user_id,'hubspot','company-1','company',id FROM crm_companies WHERE name='pressfirm.example'"],
        ])
          it(what, async () => {
            await tracked(async () => {
              await pitchArrives();
              await otherDeal();
              await pool.query(sql);
            });
          });
        // Ruling 7: more that the user did by hand.
        it("the user picked its follow-up date himself", async () => {
          await tracked(async () => {
            await pitchArrives();
            // Choosing a date in Needs a look files this reach-out
            // (review.ts); done since, it still counts.
            await pool.query(
              "INSERT INTO crm_followup_actions(user_id,kind,conversation_id,source_key,due_on,status) SELECT user_id,'resume_contact',id,'review:'||gen_random_uuid(),'2026-10-15','done' FROM crm_conversations WHERE external_id='p1'",
            );
          });
        });
        it("the user has a draft to someone on it", async () => {
          await tracked(async () => {
            await pitchArrives();
            // The draft sync files a draft under each person it's to.
            await pool.query(
              "UPDATE crm_people SET draft_ids='{draft-1}' WHERE name='Pat Pitch'",
            );
          });
        });
        it("the user kept the sender's name in Tidy up", async () => {
          await tracked(async () => {
            await pitchArrives();
            await pool.query(
              "INSERT INTO crm_kept_names(user_id,person_id) SELECT user_id,id FROM crm_people WHERE name='Pat Pitch'",
            );
          });
        });
        // Final fix C: a snooze or reminder he set makes the email his.
        const inAWeek = () =>
          new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
        it("the user snoozed it or changed its reminder", async () => {
          await tracked(async () => {
            await pitchArrives();
            await asA(async () =>
              followupAction({
                kind: "conversation",
                id: (await conversationOf("p1")).id,
                action: "snooze",
                until: inAWeek(),
              }),
            );
          });
        });
        it("the user snoozed it, then brought it back", async () => {
          await tracked(async () => {
            await pitchArrives();
            const id = (await conversationOf("p1")).id;
            await asA(() =>
              followupAction({
                kind: "conversation",
                id,
                action: "snooze",
                until: inAWeek(),
              }),
            );
            await asA(() =>
              followupAction({ kind: "conversation", id, action: "reopen" }),
            );
          });
          expect(await conversationOf("p1")).toMatchObject({
            snoozed_until: null,
          });
        });
        // D36's S19: No action needed means "keep tracking that person".
        const noAction = async (thread: string) => {
          const id = (await conversationOf(thread)).id;
          return asA(() =>
            followupAction({ kind: "conversation", id, action: "no_action" }),
          );
        };
        it("the user said no action is needed", async () => {
          await tracked(async () => {
            await pitchArrives();
            await noAction("p1");
          });
          expect(await conversationOf("p1")).toMatchObject({
            closed_reason: "no_action",
          });
        });
        it("the user said no action is needed, then asked to be reminded again", async () => {
          await tracked(async () => {
            await pitchArrives();
            await noAction("p1");
            const id = (await conversationOf("p1")).id;
            await asA(() =>
              followupAction({ kind: "conversation", id, action: "reopen" }),
            );
          });
          expect(await conversationOf("p1")).toMatchObject({
            closed_at: null,
            closed_reason: null,
          });
        });
        it("a new pitch from someone whose email he said needs no action", async () => {
          await tracked(
            async () => {
              await pitchArrives();
              await noAction("p1");
              await arrive(
                mail("p2", pat, { at: "2026-10-02T14:00:00.000Z" }),
              );
            },
            {},
            "p2",
          );
        });
        it("No action needed taken back with Undo counts for nothing", async () => {
          await pitchArrives();
          const { undo_id } = await noAction("p1");
          await asA(() => undoFollowup(undo_id));
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            closed_reason: null,
            hidden: true,
            pitch: "filtered",
          });
        });
        // Final fix B2: showing someone by hand makes them known for good,
        // as Show in CRM does.
        /** Pat, kept hidden by Motion from before, with no pitch of theirs. */
        const hiddenPat = async () => {
          await enabled();
          const r = await asA(() =>
            resolvePerson({
              name: "Pat Pitch",
              identities: [email("pat@pressfirm.example")],
              source: "sync",
            }),
          );
          if (r.status !== "created") throw new Error("Expected Pat");
          expect(r.person).toMatchObject({ hidden: true, locked_fields: [] });
          return r.person.id;
        };
        it("the user showed the sender with Add person", async () => {
          await tracked(async () => {
            await hiddenPat();
            expect(
              await asA(() =>
                createRecord("people", {
                  name: "Pat Pitch",
                  identities: [email("pat@pressfirm.example")],
                }),
              ),
            ).toMatchObject({ matched: true, was_hidden: true });
            await pitchArrives();
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: false,
            locked_fields: ["hidden"],
          });
        });
        it("the user answered a \"Who is…?\" question with the sender", async () => {
          await tracked(async () => {
            const patId = await hiddenPat();
            const item = (
              await pool.query<{ id: string }>(
                "INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES($1,'identity_match','who-pat',$2::jsonb) RETURNING id",
                [
                  A,
                  JSON.stringify({
                    name: "Pat P",
                    identities: [email("pat.pitch@gmail.com")],
                  }),
                ],
              )
            ).rows[0];
            await asA(() =>
              resolveReview(item.id, { action: "attach", person_id: patId }),
            );
            await pitchArrives();
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: false,
            locked_fields: ["hidden"],
          });
        });
      });

      describe("a colleague the user removed doesn't vouch for the sender", () => {
        /** Lee, at Pat's firm, is known (a title the user set), then the
         * user removes Lee as `remove` does. Pat's pitch is still filtered. */
        async function removedColleague(remove: (lee: string) => Promise<void>) {
          await enabled();
          const lee = await asA(() =>
            resolvePerson({
              name: "Lee Known",
              identities: [email("lee@pressfirm.example")],
              source: "sync",
            }),
          );
          if (lee.status !== "created") throw new Error("Expected Lee");
          await asA(() =>
            editRecord("people", lee.person.id, { title: "Editor" }),
          );
          await remove(lee.person.id);
          await arrive(mail("p1", pat));
          expect((await personNamed("Pat Pitch")).company_id).toBe(
            lee.person.company_id,
          );
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            hidden: true,
            pitch: "filtered",
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: true,
            hidden_reason: "unclassified",
          });
        }
        it("a deleted colleague doesn't vouch for the sender", async () => {
          await removedColleague(async (lee) => {
            await asA(() => deleteRecords("people", { ids: [lee] }));
            expect(
              (await personNamed("Lee Known")).archived_at,
            ).not.toBeNull();
          });
        });
        it("a colleague merged into someone else doesn't vouch", async () => {
          await removedColleague(async (lee) => {
            // Lee was merged into Max, a stranger with no company.
            const max = await asA(() =>
              resolvePerson({
                name: "Max Survivor",
                identities: [email("max@gmail.com")],
                source: "sync",
              }),
            );
            if (max.status !== "created") throw new Error("Expected Max");
            // A merge also archives; only the merge is set here, so this
            // test isn't the deleted one again.
            await pool.query(
              "UPDATE crm_people SET merged_into=$1 WHERE id=$2",
              [max.person.id, lee],
            );
          });
        });
        it("the person a colleague was merged into still vouches when known and at the company", async () => {
          await tracked(async () => {
            await enabled();
            const people: string[] = [];
            for (const [name, address] of [
              ["Lee Known", "lee@pressfirm.example"],
              ["Max Survivor", "max@pressfirm.example"],
            ]) {
              const r = await asA(() =>
                resolvePerson({
                  name,
                  identities: [email(address)],
                  source: "sync",
                }),
              );
              if (r.status !== "created") throw new Error("Expected person");
              people.push(r.person.id);
            }
            const [lee, max] = people;
            await asA(() => editRecord("people", max, { title: "Editor" }));
            await pool.query(
              "UPDATE crm_people SET merged_into=$1,archived_at=now() WHERE id=$2",
              [max, lee],
            );
            await arrive(mail("p1", pat));
          });
        });
        it("a colleague on Never track doesn't vouch", async () => {
          await removedColleague(async (lee) => {
            await pool.query(
              "UPDATE crm_people SET hidden=true,hidden_reason='never_track' WHERE id=$1",
              [lee],
            );
          });
        });
        it("a colleague the user hid from the CRM doesn't vouch", async () => {
          await removedColleague(async (lee) => {
            // Hide from CRM, as the person page does it.
            await asA(() => editRecord("people", lee, { hidden: true }));
            expect(await personNamed("Lee Known")).toMatchObject({
              hidden: true,
              hidden_reason: "user",
            });
          });
        });
      });

      it("a colleague the user hid and then showed again still vouches", async () => {
        await tracked(async () => {
          await enabled();
          const lee = await asA(() =>
            resolvePerson({
              name: "Lee Known",
              identities: [email("lee@pressfirm.example")],
              source: "sync",
            }),
          );
          if (lee.status !== "created") throw new Error("Expected Lee");
          await asA(() =>
            editRecord("people", lee.person.id, { title: "Editor" }),
          );
          await asA(() =>
            editRecord("people", lee.person.id, { hidden: true }),
          );
          await asA(() =>
            editRecord("people", lee.person.id, { hidden: false }),
          );
          await arrive(mail("p1", pat));
        });
        // Showing Lee again leaves "hidden" among the boxes the user set.
        expect(await personNamed("Lee Known")).toMatchObject({
          hidden: false,
          hidden_reason: null,
        });
        expect((await personNamed("Lee Known")).locked_fields).toContain(
          "hidden",
        );
      });

      // Final fix F: only a hide of the user's that is still in force counts.
      it("a colleague hidden again when a Never track entry went still vouches", async () => {
        await tracked(async () => {
          await enabled();
          const lee = await asA(() =>
            resolvePerson({
              name: "Lee Known",
              identities: [email("lee@pressfirm.example")],
              source: "sync",
            }),
          );
          if (lee.status !== "created") throw new Error("Expected Lee");
          await asA(() =>
            editRecord("people", lee.person.id, { title: "Editor" }),
          );
          await asA(() =>
            editRecord("people", lee.person.id, { hidden: true }),
          );
          // On Never track, then off it: hidden for Motion's own reason now,
          // with the old lock from his hide.
          for (const remove of [false, true])
            await asA(() =>
              setNeverTrack({
                kind: "email",
                value: "lee@pressfirm.example",
                remove,
              }),
            );
          await arrive(mail("p1", pat));
        });
        const lee = await personNamed("Lee Known");
        expect(lee).toMatchObject({
          hidden: true,
          hidden_reason: "unclassified",
        });
        expect(lee.locked_fields).toContain("hidden");
      });

      // Final fix D (ruling 13): a colleague he wrote to vouches even once
      // deleted or merged away; on Never track or hidden by him, not.
      describe("a colleague he wrote to", () => {
        /** He once wrote to Lee, at Pat's firm; then `change` happens to Lee;
         * then Pat's pitch arrives. */
        async function wroteToLee(change: (lee: string) => Promise<unknown>) {
          await arrive(
            mail("o1", "", {
              at: "2026-09-01T14:00:00.000Z",
              sentTo: "Lee Known <lee@pressfirm.example>",
            }),
          );
          const lee = await personNamed("Lee Known");
          expect(lee.last_outbound_at).not.toBeNull();
          await change(lee.id);
          await arrive(mail("p1", pat));
          expect((await personNamed("Pat Pitch")).company_id).toBe(
            lee.company_id,
          );
        }
        /** Pat's pitch is filtered all the same. */
        async function stillFiltered() {
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            hidden: true,
            pitch: "filtered",
          });
        }
        it("still vouches once deleted", async () => {
          await tracked(() =>
            wroteToLee(async (lee) => {
              await asA(() => deleteRecords("people", { ids: [lee] }));
              expect(
                (await personNamed("Lee Known")).archived_at,
              ).not.toBeNull();
            }),
          );
        });
        it("still vouches once merged into someone else", async () => {
          await tracked(() =>
            wroteToLee(async (lee) => {
              const max = await asA(() =>
                resolvePerson({
                  name: "Max Survivor",
                  identities: [email("max@gmail.com")],
                  source: "sync",
                }),
              );
              if (max.status !== "created") throw new Error("Expected Max");
              await pool.query(
                "UPDATE crm_people SET merged_into=$1 WHERE id=$2",
                [max.person.id, lee],
              );
            }),
          );
        });
        it("doesn't vouch once on Never track", async () => {
          await wroteToLee(() =>
            asA(() =>
              setNeverTrack({ kind: "email", value: "lee@pressfirm.example" }),
            ),
          );
          await stillFiltered();
        });
        it("doesn't vouch once he hid them", async () => {
          await wroteToLee((lee) =>
            asA(() => editRecord("people", lee, { hidden: true })),
          );
          await stillFiltered();
        });
      });

      describe("summaries take nothing from a filtered pitch", () => {
        const pressfirm = async () =>
          (
            await pool.query<{ id: string }>(
              "SELECT id FROM crm_companies WHERE name='pressfirm.example'",
            )
          ).rows[0].id;
        it("its company's summary leaves out the pitch and its sender", async () => {
          // Lee, a colleague shown from an earlier business email, keeps the
          // company in the summaries job; Pat's pitch is filtered.
          await arrive(
            mail("l1", "Lee Rep <lee@pressfirm.example>", {
              at: "2026-09-20T14:00:00.000Z",
            }),
          );
          expect(
            await answer("l1", { cold_pitch: false, people: [] }),
          ).toBe(true);
          await arrive(mail("p1", pat));
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            pitch: "filtered",
          });
          const { facts } = await asA(async () =>
            summaryFacts("companies", await pressfirm()),
          );
          expect(facts.people.map((p: { name: string }) => p.name)).toEqual([
            "Lee Rep",
          ]);
          expect(
            facts.conversations.map((x: { id: string }) => x.id),
          ).toEqual([(await conversationOf("l1")).id]);
        });
        it("a company only pitches brought in gets no summary", async () => {
          await arrive(mail("p1", pat));
          expect(await answer("p1")).toBe(true);
          await pool.query(
            "UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1",
            [A],
          );
          model.complete.mockResolvedValue({ value: { summary: "A PR firm." } });
          await asA(() =>
            automaticSummaries(owner, new AbortController().signal, () => true),
          );
          expect(
            (
              await pool.query(
                "SELECT summary_checked_at,ai_summary FROM crm_companies WHERE name='pressfirm.example'",
              )
            ).rows,
          ).toEqual([{ summary_checked_at: null, ai_summary: null }]);
          expect(model.complete).not.toHaveBeenCalled();
        });
        it("a deal started later with its company takes nothing from it", async () => {
          await arrive(mail("p1", pat));
          expect(await answer("p1")).toBe(true);
          const deal = await asA(async () =>
            createRecord("deals", {
              name: "Press Firm pilot",
              company_id: await pressfirm(),
            }),
          );
          // The thread read again runs the deal link once more.
          await arrive(mail("p1", pat));
          const { facts } = await asA(() => summaryFacts("deals", deal.id));
          expect(facts.people).toEqual([]);
          expect(facts.conversations).toEqual([]);
        });
      });

      it("a colleague who is only a stranger, even shown, doesn't keep a pitch", async () => {
        await enabled();
        await asA(() =>
          resolvePerson({
            name: "Lee Shown",
            identities: [email("lee@pressfirm.example")],
            source: "sync",
          }),
        );
        await pool.query(
          "UPDATE crm_people SET hidden=false,hidden_reason=NULL WHERE name='Lee Shown'",
        );
        await arrive(mail("p1", pat));
        expect((await personNamed("Pat Pitch")).company_id).toBe(
          (await personNamed("Lee Shown")).company_id,
        );
        expect(await answer("p1")).toBe(true);
        expect(await conversationOf("p1")).toMatchObject({
          hidden: true,
          pitch: "filtered",
        });
        expect(await personNamed("Pat Pitch")).toMatchObject({ hidden: true });
      });

      it("two strangers at one sync-made company, both shown: a pitch from either is filtered", async () => {
        const lee = "Lee Rep <lee@pressfirm.example>";
        for (const order of [
          ["p1", "l1"],
          ["l1", "p1"],
        ]) {
          await fresh();
          // Both reps wrote before the filter, and both were shown as business.
          await arrive(mail("p1", pat));
          await arrive(mail("l1", lee, { at: "2026-10-01T14:30:00.000Z" }));
          for (const thread of ["p1", "l1"])
            expect(await answer(thread, { cold_pitch: false, people: [] })).toBe(
              true,
            );
          expect(await personNamed("Pat Pitch")).toMatchObject({ hidden: false });
          expect(await personNamed("Lee Rep")).toMatchObject({ hidden: false });
          for (const thread of order)
            expect(await answer(thread, { people: [] })).toBe(true);
          for (const thread of order)
            expect(await conversationOf(thread)).toMatchObject({
              is_business: false,
              hidden: true,
              pitch: "filtered",
            });
          for (const name of ["Pat Pitch", "Lee Rep"])
            expect(await personNamed(name)).toMatchObject({
              hidden: true,
              hidden_reason: "unclassified",
            });
        }
      });

      it("a sender another business email holds stays in People", async () => {
        // Pat also wrote about hiring Amaru: business, not a pitch.
        await arrive(mail("p2", pat, { at: "2026-09-20T14:00:00.000Z" }));
        expect(await answer("p2", { cold_pitch: false })).toBe(true);
        await arrive(mail("p1", pat));
        expect(await answer("p1")).toBe(true);
        expect(await conversationOf("p1")).toMatchObject({
          hidden: true,
          pitch: "filtered",
        });
        expect(await conversationOf("p2")).toMatchObject({
          is_business: true,
          hidden: false,
          pitch: null,
        });
        expect(await personNamed("Pat Pitch")).toMatchObject({
          hidden: false,
          hidden_reason: null,
        });
      });

      describe("staying filtered, and coming back", () => {
        const quinn = "Quinn Asks <quinn@workforce.example>";
        const later = "2026-10-02T14:00:00.000Z";
        /** Pat's pitch, thread p1, sorted and filtered. */
        async function filtered() {
          await arrive(mail("p1", pat));
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            hidden: true,
            pitch: "filtered",
          });
          return conversationOf("p1");
        }
        const onToday = async (thread: string, now = nextDay) =>
          (await asA(() => todayRows(now)))
            .map((r) => r.id)
            .includes((await conversationOf(thread)).id);
        /** The user's reply to Pat in thread p1. */
        const reply = () =>
          mail("p1-reply", pat, {
            thread: "p1",
            at: later,
            sentTo: "pat@pressfirm.example",
          });

        it("a new inbound email in a filtered thread stays hidden while it waits", async () => {
          await filtered();
          // "Just bumping this."
          await arrive(
            mail("p1", pat),
            mail("p1-2", pat, { thread: "p1", at: later }),
          );
          expect(await conversationOf("p1")).toMatchObject({
            message_count: 2,
            ai_status: "pending",
            is_business: false,
            hidden: true,
            pitch: "filtered",
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: true,
            hidden_reason: "unclassified",
          });
          expect(await onToday("p1", new Date("2026-10-03T16:00:00Z"))).toBe(
            false,
          );
          // Sorted again, it is a pitch again.
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            hidden: true,
            pitch: "filtered",
          });
        });

        it("the user's reply shows a filtered thread at once", async () => {
          await filtered();
          await arrive(mail("p1", pat), reply());
          expect(await conversationOf("p1")).toMatchObject({
            ai_status: "pending",
            hidden: false,
            pitch: null,
          });
          expect(await onToday("p1", new Date("2026-10-03T16:00:00Z"))).toBe(
            true,
          );
          // The AI calls it a pitch again; he answered it, so it's business.
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            is_business: true,
            hidden: false,
            pitch: null,
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: false,
            hidden_reason: null,
          });
        });

        it("a reply sent from Motion shows a filtered thread at once", async () => {
          await filtered();
          expect(
            await asA(() =>
              recordSentEmail(
                { threadId: "p1", messageId: "p1-reply", mode: "reply" },
                { thread: async () => [mail("p1", pat), reply()] },
              ),
            ),
          ).toMatchObject({ status: "saved", confirmed: true });
          expect(await conversationOf("p1")).toMatchObject({
            ai_status: "pending",
            hidden: false,
            pitch: null,
          });
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            is_business: true,
            hidden: false,
            pitch: null,
          });
        });

        it("a reply sent from Motion shows it even before Gmail can be read", async () => {
          await filtered();
          await asA(() => recordGmailCooldown(120));
          const request = vi.fn(async () => [mail("p1", pat), reply()]);
          expect(
            await asA(() =>
              recordSentEmail(
                { threadId: "p1", messageId: "p1-reply", mode: "reply" },
                { thread: (_id, signal) => runCrmGmailRead(signal, request) },
              ),
            ),
          ).toMatchObject({ status: "deferred", confirmed: true });
          expect(request).not.toHaveBeenCalled();
          // Sorted again from what Motion has, as any unsorted email is.
          expect(await conversationOf("p1")).toMatchObject({
            ai_status: "pending",
            is_business: null,
            hidden: false,
            pitch: null,
          });
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            is_business: true,
            hidden: false,
            pitch: null,
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: false,
          });
        });

        it("the user's own automatic reply doesn't show a filtered thread", async () => {
          await filtered();
          const away = reply();
          away.headers = {
            ...away.headers,
            subject: "Automatic reply: Media feature about Amaru?",
          };
          await arrive(mail("p1", pat), away);
          expect(await conversationOf("p1")).toMatchObject({
            message_count: 2,
            ai_status: "pending",
            hidden: true,
            pitch: "filtered",
          });
        });

        it("a failed re-sort keeps a filtered pitch filtered", async () => {
          await filtered();
          await arrive(
            mail("p1", pat),
            mail("p1-2", pat, { thread: "p1", at: later }),
          );
          // Quinn's first email fails to sort too, and shows as it always has.
          await arrive(mail("q1", quinn));
          for (let i = 0; i < 5; i++)
            for (const thread of ["p1", "q1"]) {
              const x = await conversationOf(thread);
              await asA(() =>
                classificationFailed(owner, x.id, x.revision, 1, "model_error"),
              );
            }
          expect(await conversationOf("p1")).toMatchObject({
            ai_status: "failed",
            ai_attempts: 5,
            is_business: false,
            hidden: true,
            pitch: "filtered",
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: true,
            hidden_reason: "unclassified",
          });
          expect(await conversationOf("q1")).toMatchObject({
            ai_status: "failed",
            is_business: true,
            hidden: false,
          });
          expect(await personNamed("Quinn Asks")).toMatchObject({
            hidden: false,
            hidden_reason: null,
          });
          expect(await onToday("p1", new Date("2026-10-03T16:00:00Z"))).toBe(
            false,
          );
        });

        it("turning the AI off doesn't reveal filtered pitches", async () => {
          // enabled() leaves the AI off.
          await filtered();
          await arrive(mail("q1", quinn));
          await asA(() => rulesOnlyFallback(owner));
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: true,
            hidden_reason: "unclassified",
          });
          // New mail in it, waiting for a sort that won't come.
          await arrive(
            mail("p1", pat),
            mail("p1-2", pat, { thread: "p1", at: later }),
          );
          await asA(() => rulesOnlyFallback(owner));
          expect(await conversationOf("p1")).toMatchObject({
            ai_status: "pending",
            is_business: false,
            hidden: true,
            pitch: "filtered",
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: true,
            hidden_reason: "unclassified",
          });
          // Quinn's email is shown by the rules alone, as it always was.
          expect(await conversationOf("q1")).toMatchObject({
            ai_status: "skipped",
            is_business: true,
            hidden: false,
          });
          expect(await personNamed("Quinn Asks")).toMatchObject({
            hidden: false,
          });
        });

        // Ruling 8: it stays filtered only while the checks that need no AI
        // (he hasn't written in it, it isn't his by hand, everyone on it is
        // a stranger) still hold.
        it("new mail from someone known in a filtered thread shows it at once", async () => {
          await enabled();
          await asA(() =>
            resolvePerson({
              name: "Kim Known",
              identities: [email("kim@partner.example")],
              source: "manual",
            }),
          );
          await filtered();
          await arrive(
            mail("p1", pat),
            mail("p1-2", "Kim Known <kim@partner.example>", {
              thread: "p1",
              at: later,
            }),
          );
          // As any conversation with new content: shown, waiting to be sorted.
          expect(await conversationOf("p1")).toMatchObject({
            ai_status: "pending",
            is_business: null,
            hidden: false,
            pitch: null,
          });
          expect(await onToday("p1", new Date("2026-10-03T16:00:00Z"))).toBe(
            true,
          );
          // Pat waits for the answer, as anyone new on an email does, and the
          // answer can't filter it: Kim is known.
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: true,
            hidden_reason: "unclassified",
          });
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            is_business: true,
            hidden: false,
            pitch: null,
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: false,
            hidden_reason: null,
            relationship: "vendor",
          });
        });

        /** Pat's filtered pitch gets new mail copying in Sam, a stranger then,
         * so it stays filtered while it waits; then the user writes to Sam in
         * another thread, so Sam is known. */
        async function knownPersonJoins() {
          await filtered();
          await arrive(
            mail("p1", pat),
            mail("p1-2", pat, {
              thread: "p1",
              at: later,
              cc: "Sam Agent <sam@agency.example>",
            }),
          );
          expect(await conversationOf("p1")).toMatchObject({
            hidden: true,
            pitch: "filtered",
            ai_status: "pending",
          });
          await arrive(
            mail("o1", "", {
              at: "2026-10-02T15:00:00.000Z",
              sentTo: "Sam Agent <sam@agency.example>",
            }),
          );
          expect((await personNamed("Sam Agent")).last_outbound_at).not.toBeNull();
          expect(await conversationOf("p1")).toMatchObject({
            hidden: true,
            pitch: "filtered",
          });
        }

        it("a failed re-sort reveals a filtered thread that a known person has joined", async () => {
          await knownPersonJoins();
          const x = await conversationOf("p1");
          await asA(() =>
            classificationFailed(owner, x.id, x.revision, 1, "model_error"),
          );
          expect(await conversationOf("p1")).toMatchObject({
            ai_status: "failed",
            is_business: true,
            hidden: false,
            pitch: null,
          });
          for (const name of ["Pat Pitch", "Sam Agent"])
            expect(await personNamed(name)).toMatchObject({
              hidden: false,
              hidden_reason: null,
            });
        });

        it("turning the AI off reveals a filtered thread that a known person has joined", async () => {
          await knownPersonJoins();
          await asA(() => rulesOnlyFallback(owner));
          expect(await conversationOf("p1")).toMatchObject({
            ai_status: "skipped",
            is_business: true,
            hidden: false,
            pitch: null,
          });
          for (const name of ["Pat Pitch", "Sam Agent"])
            expect(await personNamed(name)).toMatchObject({
              hidden: false,
              hidden_reason: null,
            });
        });

        it("keepPitches keeps the filtered pitches it's pointed at, and says how many", async () => {
          await filtered();
          await arrive(mail("p2", pat, { at: later }));
          await arrive(mail("r1", "Rae Rep <rae@leadlists.example>"));
          for (const thread of ["p2", "r1"])
            expect(await answer(thread)).toBe(true);
          const keep = (by: Parameters<typeof keepPitches>[2]) =>
            asA(() => withCrmTransaction((c, u) => keepPitches(c, u, by)));
          const patId = (await personNamed("Pat Pitch")).id;
          expect(await keep({})).toBe(0);
          expect(await keep({ personIds: [patId] })).toBe(2);
          for (const thread of ["p1", "p2"])
            expect(await conversationOf(thread)).toMatchObject({
              pitch: "kept",
              is_business: true,
              hidden: false,
            });
          expect(await conversationOf("r1")).toMatchObject({
            pitch: "filtered",
            hidden: true,
          });
          const r1 = (await conversationOf("r1")).id;
          expect(await keep({ conversationId: r1 })).toBe(1);
          expect(await conversationOf("r1")).toMatchObject({
            pitch: "kept",
            hidden: false,
          });
          // Kept already: nothing more to keep.
          expect(await keep({ conversationId: r1, personIds: [patId] })).toBe(
            0,
          );
        });

        it("a kept pitch stays hidden while its people are on Never track", async () => {
          await filtered();
          await asA(() =>
            setNeverTrack({ kind: "email", value: "pat@pressfirm.example" }),
          );
          const x = (await conversationOf("p1")).id;
          expect(
            await asA(() =>
              withCrmTransaction((c, u) =>
                keepPitches(c, u, { conversationId: x }),
              ),
            ),
          ).toBe(1);
          expect(await conversationOf("p1")).toMatchObject({
            pitch: "kept",
            hidden: true,
          });
        });

        it("removing a Never track entry leaves a filtered pitch filtered", async () => {
          // Removal puts people back as they arrived; it brings nothing in.
          await filtered();
          for (const remove of [false, true])
            await asA(() =>
              setNeverTrack({
                kind: "email",
                value: "pat@pressfirm.example",
                remove,
              }),
            );
          expect(await conversationOf("p1")).toMatchObject({
            hidden: true,
            pitch: "filtered",
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: true,
            hidden_reason: "unclassified",
          });
        });

        describe("anything the user does by hand keeps it", () => {
          /** Pat's pitch is filtered, then `act` does something by hand.
           * Afterwards it's kept, and no later answer filters or hides it. */
          async function broughtIn(
            act: (patId: string, conversationId: string) => Promise<unknown>,
            { patShown = true }: { patShown?: boolean } = {},
          ) {
            const x = await filtered();
            await act((await personNamed("Pat Pitch")).id, x.id);
            expect(await conversationOf("p1")).toMatchObject({
              pitch: "kept",
              is_business: true,
              hidden: false,
            });
            if (patShown)
              expect(await personNamed("Pat Pitch")).toMatchObject({
                hidden: false,
              });
            // The AI calls it a pitch again, even a personal one.
            for (const is_business of [true, false]) {
              expect(await answer("p1", { is_business })).toBe(true);
              expect(await conversationOf("p1")).toMatchObject({
                pitch: "kept",
                is_business: true,
                hidden: false,
              });
              expect(await personNamed("Pat Pitch")).toMatchObject({
                hidden: false,
              });
            }
          }
          const pipeline = (people: { email: string; name: string }[]) =>
            asA(() =>
              addEmailToPipeline(
                {
                  action_key: crypto.randomUUID(),
                  thread_id: "p1",
                  people,
                  unticked: people.some((p) => p.name === "Pat Pitch")
                    ? []
                    : [{ email: "pat@pressfirm.example", name: "Pat Pitch" }],
                  company: null,
                  deal: { name: "Press feature" },
                },
                { thread: async () => [mail("p1", pat)] },
              ),
            );

          it("Add to pipeline", async () => {
            await broughtIn(() =>
              pipeline([{ email: "pat@pressfirm.example", name: "Pat Pitch" }]),
            );
          });
          it("Add to pipeline with only someone new ticked", async () => {
            await broughtIn(
              () =>
                pipeline([
                  { email: "sam@pressfirm.example", name: "Sam Booker" },
                ]),
              { patShown: false },
            );
          });
          it("Link person", async () => {
            await broughtIn(async (patId) => {
              const acme = await asA(() =>
                createRecord("companies", { name: "Acme" }),
              );
              const deal = await asA(() =>
                createRecord("deals", { name: "Acme pilot", company_id: acme.id }),
              );
              await asA(() => linkDealPerson(deal.id, patId));
            });
          });
          it("Add deal with them among its People", async () => {
            await broughtIn((patId) =>
              asA(() =>
                createRecord("deals", {
                  name: "Press pilot",
                  person_ids: [patId],
                }),
              ),
            );
          });
          it("answering a \"Who is…?\" question with them", async () => {
            await broughtIn(async (patId) => {
              const item = (
                await pool.query<{ id: string }>(
                  "INSERT INTO crm_review_items(user_id,kind,source_key,payload) VALUES($1,'identity_match','who-pat',$2::jsonb) RETURNING id",
                  [
                    A,
                    JSON.stringify({
                      name: "Pat P",
                      identities: [email("pat.pitch@gmail.com")],
                    }),
                  ],
                )
              ).rows[0];
              await asA(() =>
                resolveReview(item.id, { action: "attach", person_id: patId }),
              );
            });
          });
          it("Add person", async () => {
            await broughtIn(async () => {
              expect(
                await asA(() =>
                  createRecord("people", {
                    name: "Pat Pitch",
                    identities: [email("pat@pressfirm.example")],
                  }),
                ),
              ).toMatchObject({ matched: true, was_hidden: true });
            });
          });
          it("showing them in the CRM", async () => {
            await broughtIn((patId) =>
              asA(() => editRecord("people", patId, { hidden: false })),
            );
          });
        });

        // Ruling 9: a filtered thread whose checks stop holding comes back on
        // the next sync run, without waiting for new mail in it.
        describe("released when the checks stop holding", () => {
          const release = () => asA(() => releaseStalePitches(owner));
          /** Pat's pitch is filtered, then `change` happens outside its
           * thread. The next run releases it: shown, waiting to be sorted, and
           * the next answer can't filter it. */
          async function released(change: () => Promise<unknown>) {
            const x = await filtered();
            await change();
            // Nothing in the thread changed, so nothing has shown it yet.
            expect(await conversationOf("p1")).toMatchObject({
              hidden: true,
              pitch: "filtered",
            });
            expect(await release()).toBe(1);
            expect(await conversationOf("p1")).toMatchObject({
              pitch: null,
              ai_status: "pending",
              ai_attempts: 0,
              ai_next_attempt_at: null,
              ai_input_hash: null,
              is_business: null,
              hidden: false,
              revision: x.revision + 1,
            });
            expect(
              (await asA(() => pendingClassifications(10))).map((r) => r.id),
            ).toContain(x.id);
            expect(await onToday("p1", new Date("2026-10-03T16:00:00Z"))).toBe(
              true,
            );
            // Released once: the next run has nothing to release.
            expect(await release()).toBe(0);
            // The AI calls it a pitch again; the checks refuse, so it's tracked.
            expect(await answer("p1")).toBe(true);
            expect(await conversationOf("p1")).toMatchObject({
              is_business: true,
              hidden: false,
              pitch: null,
            });
            expect(await personNamed("Pat Pitch")).toMatchObject({
              hidden: false,
              hidden_reason: null,
            });
          }
          it("a filtered thread is released when the user writes to its sender in another thread", async () => {
            await released(() =>
              arrive(
                mail("o1", pat, { at: later, sentTo: "pat@pressfirm.example" }),
              ),
            );
          });
          it("a filtered thread is released when the sender's company gains a deal", async () => {
            await released(() =>
              pool.query(
                "INSERT INTO crm_deals(user_id,name,company_id) SELECT $1,'Press Firm pilot',id FROM crm_companies WHERE name='pressfirm.example'",
                [A],
              ),
            );
          });
          it("a filtered thread is released when the user starts a draft to the sender", async () => {
            await released(() =>
              pool.query(
                "UPDATE crm_people SET draft_ids='{draft-1}' WHERE name='Pat Pitch'",
              ),
            );
          });
          const all = async () =>
            (
              await pool.query(
                "SELECT * FROM crm_conversations WHERE user_id=$1 ORDER BY external_id",
                [A],
              )
            ).rows;
          it("a filtered thread whose checks still hold is left alone", async () => {
            await filtered();
            // A bump waiting to be sorted, still from a stranger.
            await arrive(mail("r1", "Rae Rep <rae@leadlists.example>"));
            expect(await answer("r1")).toBe(true);
            await arrive(
              mail("r1", "Rae Rep <rae@leadlists.example>"),
              mail("r1-2", "Rae Rep <rae@leadlists.example>", {
                thread: "r1",
                at: later,
              }),
            );
            const before = await all();
            expect(await release()).toBe(0);
            expect(await all()).toEqual(before);
          });
          // Final fix E: someone on it is on Never track now. Release would
          // show it: it stays as it is, and asks the AI nothing.
          it("a filtered thread with someone on Never track stays filtered and hidden", async () => {
            const x = await filtered();
            await asA(() =>
              setNeverTrack({ kind: "email", value: "pat@pressfirm.example" }),
            );
            const before = await all();
            expect(await release()).toBe(0);
            expect(await all()).toEqual(before);
            expect(await conversationOf("p1")).toMatchObject({
              pitch: "filtered",
              hidden: true,
              ai_status: "done",
            });
            expect(
              (await asA(() => pendingClassifications(10))).map((r) => r.id),
            ).not.toContain(x.id);
          });
          it("a kept or unmarked conversation is never touched", async () => {
            const x = await filtered();
            expect(
              await asA(() =>
                withCrmTransaction((c, u) =>
                  keepPitches(c, u, { conversationId: x.id }),
                ),
              ),
            ).toBe(1);
            // Quinn's email, never a pitch, from a stranger never answered.
            await arrive(mail("q1", quinn));
            expect(await answer("q1", { cold_pitch: false })).toBe(true);
            // Rae's, which the user answered: its checks fail, but it has no mark.
            await arrive(
              mail("r1", "Rae Rep <rae@leadlists.example>"),
              mail("r1-reply", "", {
                thread: "r1",
                at: later,
                sentTo: "rae@leadlists.example",
              }),
            );
            expect(await answer("r1", { cold_pitch: false })).toBe(true);
            const before = await all();
            expect(before.map((r) => r.pitch)).toEqual(["kept", null, null]);
            expect(await release()).toBe(0);
            expect(await all()).toEqual(before);
          });
        });
      });

      describe("one pass over what's already there", () => {
        const recheck = () => asA(() => queuePitchRecheck(owner));
        const key = `pitch_recheck:${createHash("sha256").update(PITCH_RULE).digest("hex").slice(0, 16)}`;
        const receipts = async () =>
          (
            await pool.query(
              "SELECT action_key,action,result FROM crm_action_receipts WHERE user_id=$1 AND action='pitch_recheck'",
              [A],
            )
          ).rows;
        const all = async () =>
          (
            await pool.query(
              "SELECT * FROM crm_conversations WHERE user_id=$1 ORDER BY external_id",
              [A],
            )
          ).rows;
        /** Sorted before the AI was asked about pitches: business, done. */
        const sortedBefore = async (
          thread = "p1",
          change: Partial<Classification> = {},
        ) => {
          expect(await answer(thread, { cold_pitch: false, ...change })).toBe(
            true,
          );
          return conversationOf(thread);
        };
        /** The pass queues nothing and changes nothing, and says so. */
        async function nothingQueued() {
          const before = await all();
          await recheck();
          expect(await all()).toEqual(before);
          expect(await receipts()).toEqual([
            { action_key: key, action: "pitch_recheck", result: { queued: 0 } },
          ]);
        }

        it("queues a never-answered stranger's email", async () => {
          await arrive(mail("p1", pat));
          const x = await sortedBefore();
          expect(x.ai_input_hash).toBe("pitch");
          // It says in the run's log how many it queued (final fix G).
          const log = vi.spyOn(console, "log").mockImplementation(() => {});
          try {
            await recheck();
            expect(log.mock.calls).toEqual([
              ["[crm-sync] pitch recheck", { queued: 1 }],
            ]);
            // Done once, so nothing more to say.
            await recheck();
            expect(log).toHaveBeenCalledTimes(1);
          } finally {
            log.mockRestore();
          }
          expect(await conversationOf("p1")).toMatchObject({
            ai_status: "pending",
            ai_attempts: 0,
            ai_next_attempt_at: null,
            ai_input_hash: null,
            revision: x.revision + 1,
            // It hides nothing itself.
            is_business: true,
            hidden: false,
            pitch: null,
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: false,
          });
          expect(
            (await asA(() => pendingClassifications(10))).map((r) => r.id),
          ).toContain(x.id);
          expect(await receipts()).toEqual([
            { action_key: key, action: "pitch_recheck", result: { queued: 1 } },
          ]);
          // The new answer decides: a pitch now, so filtered.
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            hidden: true,
            pitch: "filtered",
          });
        });
        it("leaves alone a thread the user answered", async () => {
          await arrive(
            mail("p1", pat),
            mail("p1-reply", pat, {
              thread: "p1",
              at: "2026-10-01T15:00:00.000Z",
              sentTo: "pat@pressfirm.example",
            }),
          );
          await sortedBefore();
          await nothingQueued();
        });
        it("leaves alone a thread on a deal", async () => {
          await arrive(mail("p1", pat));
          await sortedBefore();
          const deal = (
            await pool.query<{ id: string }>(
              "INSERT INTO crm_deals(user_id,name) VALUES($1,'Other deal') RETURNING id",
              [A],
            )
          ).rows[0].id;
          await pool.query(
            "UPDATE crm_conversations SET deal_id=$1 WHERE external_id='p1'",
            [deal],
          );
          await nothingQueued();
        });
        it("leaves alone a thread with a known person on it", async () => {
          await enabled();
          await asA(() =>
            resolvePerson({
              name: "Kim Known",
              identities: [email("kim@partner.example")],
              source: "manual",
            }),
          );
          await arrive(
            mail("p1", pat, { cc: "Kim Known <kim@partner.example>" }),
          );
          await sortedBefore();
          await nothingQueued();
        });
        it("leaves alone a kept thread", async () => {
          await arrive(mail("p1", pat));
          await sortedBefore();
          await pool.query(
            "UPDATE crm_conversations SET pitch='kept' WHERE external_id='p1'",
          );
          await nothingQueued();
        });
        it("leaves alone a personal (not business) thread", async () => {
          await arrive(mail("p1", pat));
          expect(
            (await sortedBefore("p1", { is_business: false })).is_business,
          ).toBe(false);
          await nothingQueued();
        });
        // Ruling 10: each of the pick's own clauses, one at a time.
        it("leaves alone a thread whose last sort didn't finish, attempts and all", async () => {
          await arrive(mail("p1", pat));
          await sortedBefore();
          await pool.query(
            "UPDATE crm_conversations SET ai_status='failed',ai_attempts=5 WHERE external_id='p1'",
          );
          await nothingQueued();
          expect(await conversationOf("p1")).toMatchObject({
            ai_status: "failed",
            ai_attempts: 5,
          });
        });
        it("leaves alone a thread the user snoozed", async () => {
          await arrive(mail("p1", pat));
          const x = await sortedBefore();
          await asA(() =>
            followupAction({
              kind: "conversation",
              id: x.id,
              action: "snooze",
              until: new Date(Date.now() + 7 * 86_400_000)
                .toISOString()
                .slice(0, 10),
            }),
          );
          await nothingQueued();
        });
        it("leaves alone a thread the user hid", async () => {
          await arrive(mail("p1", pat));
          await sortedBefore();
          await pool.query(
            "UPDATE crm_conversations SET hidden_by_user=true,hidden=true WHERE external_id='p1'",
          );
          await nothingQueued();
        });
        it("leaves alone an archived thread", async () => {
          await arrive(mail("p1", pat));
          await sortedBefore();
          await pool.query(
            "UPDATE crm_conversations SET archived_at=now() WHERE external_id='p1'",
          );
          await nothingQueued();
        });
        it("leaves alone a thread whose emails are all gone from Gmail", async () => {
          await arrive(mail("p1", pat));
          await sortedBefore();
          await pool.query(
            "UPDATE crm_messages SET source_available=false WHERE user_id=$1",
            [A],
          );
          await pool.query(
            "UPDATE crm_conversations SET message_count=0 WHERE external_id='p1'",
          );
          await nothingQueued();
        });
        it("runs once", async () => {
          await arrive(mail("p1", pat));
          await sortedBefore();
          await recheck();
          // Sorted again, and another stranger's email sorted since.
          await sortedBefore();
          await arrive(mail("r1", "Rae Rep <rae@leadlists.example>"));
          await sortedBefore("r1");
          const before = await all();
          await recheck();
          expect(await all()).toEqual(before);
          expect(await receipts()).toEqual([
            { action_key: key, action: "pitch_recheck", result: { queued: 1 } },
          ]);
        });
        it("a queued conversation keeps its card until the new answer is in", async () => {
          await arrive(mail("p1", pat));
          const x = await sortedBefore("p1", {
            wait_until: null,
            wait_reason: null,
            date_needs_review: false,
          });
          const card = async () =>
            (await asA(() => todayRows(nextDay))).find((r) => r.id === x.id);
          const before = await card();
          expect(before).toMatchObject({
            bucket: "your_move",
            not_sorted: false,
          });
          await recheck();
          expect((await conversationOf("p1")).ai_status).toBe("pending");
          expect(await card()).toEqual(before);
          // The new answer is a pitch: the card goes.
          expect(
            await answer("p1", {
              wait_until: null,
              wait_reason: null,
              date_needs_review: false,
            }),
          ).toBe(true);
          expect(await card()).toBeUndefined();
        });
        it("a sync run releases stale pitches, then asks again about old emails, once", async () => {
          // Pat's pitch was filtered; Quinn's email was sorted before pitches
          // were asked about. Then Pat's company gains a deal.
          await arrive(mail("p1", pat));
          expect(await answer("p1")).toBe(true);
          await arrive(mail("q1", "Quinn Asks <quinn@workforce.example>"));
          await sortedBefore("q1");
          await pool.query(
            "INSERT INTO crm_deals(user_id,name,company_id) SELECT $1,'Press Firm pilot',id FROM crm_companies WHERE name='pressfirm.example'",
            [A],
          );
          expect(await asA(() => releaseSyncLease(owner))).toBe(true);
          await asA(() => runCrmSync({ client: threads({}) }));
          expect(await conversationOf("p1")).toMatchObject({
            pitch: null,
            hidden: false,
          });
          expect(await receipts()).toEqual([
            { action_key: key, action: "pitch_recheck", result: { queued: 1 } },
          ]);
        });

        // Fix round 1: each pitch step fails on its own; neither stops the run.
        describe("a pitch step that fails doesn't stop the run", () => {
          afterEach(async () => {
            await pool.query(
              "DROP TRIGGER IF EXISTS test_pitch_fault ON crm_conversations; DROP TRIGGER IF EXISTS test_pitch_fault ON crm_action_receipts; DROP FUNCTION IF EXISTS test_pitch_fault()",
            );
          });
          /** Makes `table` run `body` on each row a statement writes. */
          const fault = (table: string, timing: string, body: string) =>
            pool.query(
              `CREATE FUNCTION test_pitch_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} RETURN NEW; END $$; CREATE TRIGGER test_pitch_fault ${timing} ON ${table} FOR EACH ROW EXECUTE FUNCTION test_pitch_fault()`,
            );
          /** What a statement timeout raises. */
          const timeout =
            "RAISE EXCEPTION 'canceling statement due to statement timeout' USING ERRCODE='57014';";
          /** Pat's pitch is filtered and his company gains a deal, so the
           * release has work. Then the AI is on, and the run brings in m1. */
          async function run() {
            await arrive(mail("p1", pat));
            expect(await answer("p1")).toBe(true);
            await pool.query(
              "INSERT INTO crm_deals(user_id,name,company_id) SELECT $1,'Press Firm pilot',id FROM crm_companies WHERE name='pressfirm.example'",
              [A],
            );
            expect(await asA(() => releaseSyncLease(owner))).toBe(true);
            return async () => {
              await pool.query(
                "UPDATE crm_settings SET ai_enabled=true WHERE user_id=$1",
                [A],
              );
              model.complete.mockResolvedValue({
                value: {
                  ...pitchAnswer,
                  cold_pitch: false,
                  has_introduction: false,
                  wait_until: null,
                  wait_reason: null,
                  date_needs_review: false,
                  people: [],
                },
              });
              return asA(() => runCrmSync({ client: source() }));
            };
          }
          const m1 = async () =>
            (
              await pool.query(
                "SELECT ai_status,message_count FROM crm_conversations WHERE user_id=$1 AND external_id='m1'",
                [A],
              )
            ).rows[0];

          it("a release that throws leaves the one-time pass and the rest of the run to go on", async () => {
            const go = await run();
            await fault(
              "crm_conversations",
              "BEFORE UPDATE",
              `IF OLD.pitch='filtered' AND NEW.pitch IS NULL THEN ${timeout} END IF;`,
            );
            const result = await go();
            expect(result.run).toMatchObject({
              chores: { pitch_release: "57014" },
            });
            expect(result.run?.fatal).toBeUndefined();
            expect(result.classified).toBe(1);
            expect(await m1()).toEqual({ ai_status: "done", message_count: 1 });
            // Nothing of the release stayed, and the pass still ran.
            expect((await conversationOf("p1")).pitch).toBe("filtered");
            expect(await receipts()).toEqual([
              { action_key: key, action: "pitch_recheck", result: { queued: 0 } },
            ]);
          });
          it("a one-time pass that throws leaves the rest of the run to go on", async () => {
            const go = await run();
            await fault(
              "crm_action_receipts",
              "BEFORE INSERT",
              `IF NEW.action='pitch_recheck' THEN ${timeout} END IF;`,
            );
            const result = await go();
            expect(result.run).toMatchObject({
              chores: { pitch_recheck: "57014" },
            });
            expect(result.run?.fatal).toBeUndefined();
            // m1, and Pat's thread, which the release brought back.
            expect(result.classified).toBe(2);
            expect(await m1()).toEqual({ ai_status: "done", message_count: 1 });
            // The release before it went through; the pass left no receipt,
            // so the next run tries again.
            expect((await conversationOf("p1")).pitch).toBeNull();
            expect(await receipts()).toEqual([]);
          });
          it("a lease lost during a pitch step still stops the run", async () => {
            const go = await run();
            // Another run takes the lease while the release works.
            await fault(
              "crm_conversations",
              "BEFORE UPDATE",
              "IF OLD.pitch='filtered' AND NEW.pitch IS NULL THEN UPDATE crm_sync_state SET lock_owner=gen_random_uuid() WHERE user_id=NEW.user_id; END IF;",
            );
            const result = await go();
            expect(result.run?.fatal).toBeDefined();
            expect(result.run?.chores).toBeUndefined();
            expect(result.errors).toBe(1);
            expect(result.classified).toBe(0);
            expect(await m1()).toBeUndefined();
            expect(await receipts()).toEqual([]);
          });
        });
      });

      describe("the Settings list, and Track", () => {
        /** A pitch from `from` in its own thread, sorted and filtered. */
        async function pitched(
          thread: string,
          from: string,
          at: string,
          subject = "Media feature about Amaru?",
        ) {
          const m = mail(thread, from, { at });
          await arrive({ ...m, headers: { ...m.headers, subject } });
          expect(await answer(thread)).toBe(true);
          expect((await conversationOf(thread)).pitch).toBe("filtered");
          return (await conversationOf(thread)).id as string;
        }
        const minute = (n: number) =>
          new Date(Date.parse("2026-10-01T14:00:00.000Z") + n * 60_000)
            .toISOString();
        const when = (at: string) => new Date(at).toISOString();
        const page = (offset?: number) =>
          asA(() => filteredPitches(offset));
        const track = (id: string) =>
          asA(() => trackPitch({ conversation_id: id }));

        it("lists filtered pitches newest first, 20 a page", async () => {
          // Pat's 21 pitches, a minute apart.
          for (let n = 0; n < 21; n++) await pitched(`l${n}`, pat, minute(n));
          // The newest, from someone whose email gave no name: the address
          // stands in for one.
          await pitched(
            "nameless",
            "quiet@nameless.example",
            minute(30),
            "Quick question",
          );
          // Not listed: an email that isn't a pitch, one the user tracked, and
          // one whose emails are all gone from Gmail.
          await arrive(mail("q1", "Quinn Asks <quinn@workforce.example>"));
          expect(await answer("q1", { cold_pitch: false })).toBe(true);
          await track(await pitched("kept", "Rae Rep <rae@leadlists.example>", minute(40)));
          const gone = await pitched("gone", "Gil Gone <gil@goneaway.example>", minute(50));
          await pool.query(
            "UPDATE crm_messages SET source_available=false WHERE user_id=$1 AND conversation_id=$2",
            [A, gone],
          );
          const first = await page();
          expect(first.total).toBe(22);
          expect(first.items).toHaveLength(20);
          expect({ ...first.items[0], at: when(first.items[0].at) }).toEqual({
            conversation_id: (await conversationOf("nameless")).id,
            name: "",
            email: "quiet@nameless.example",
            subject: "Quick question",
            at: minute(30),
          });
          expect({ ...first.items[1], at: when(first.items[1].at) }).toEqual({
            conversation_id: (await conversationOf("l20")).id,
            name: "Pat Pitch",
            email: "pat@pressfirm.example",
            subject: "Media feature about Amaru?",
            at: minute(20),
          });
          expect(first.items.map((i) => when(i.at))).toEqual([
            minute(30),
            ...Array.from({ length: 19 }, (_, n) => minute(20 - n)),
          ]);
          const second = await page(20);
          expect(second.total).toBe(22);
          expect(second.items.map((i) => when(i.at))).toEqual([
            minute(1),
            minute(0),
          ]);
          // Past the end: no rows, the same count.
          expect(await page(40)).toEqual({ items: [], total: 22 });
          // Someone else's CRM lists none of them.
          expect(await asB(() => filteredPitches())).toEqual({
            items: [],
            total: 0,
          });
        });

        it("Settings' read carries no pitches and runs no pitch query", async () => {
          // Today, record forms and the records list read Settings too: the
          // list is the Settings screen's own read (filteredPitches).
          await pitched("p1", pat, minute(0));
          // The list reads emails; Settings' read must not.
          await pool.query("ALTER TABLE crm_messages RENAME TO crm_messages_away");
          try {
            expect(Object.keys(await asA(crmStatus)).sort()).toEqual([
              "config",
              "excluded",
              "sync",
              "testDrive",
              "usage",
            ]);
          } finally {
            await pool.query("ALTER TABLE crm_messages_away RENAME TO crm_messages");
          }
          expect((await page()).total).toBe(1);
        });

        it("Track shows the conversation and its people and removes it from the list", async () => {
          const p1 = await pitched("p1", pat, minute(0));
          const r1 = await pitched("r1", "Rae Rep <rae@leadlists.example>", minute(1));
          // Pat's company gains a deal after the pitch was filtered, and the
          // relationship Rae was given is the user's own.
          const patPerson = await personNamed("Pat Pitch");
          const deal = (
            await pool.query<{ id: string }>(
              "INSERT INTO crm_deals(user_id,name,company_id) VALUES($1,'Press feature',$2) RETURNING id",
              [A, patPerson.company_id],
            )
          ).rows[0].id;
          await pool.query(
            "UPDATE crm_people SET relationship='partner',locked_fields='{relationship}' WHERE user_id=$1 AND name='Rae Rep'",
            [A],
          );
          // Someone else can't track it, nor see it go.
          expect(await asB(() => trackPitch({ conversation_id: p1 }))).toEqual({
            tracked: false,
          });
          expect((await conversationOf("p1")).pitch).toBe("filtered");

          expect(await track(p1)).toEqual({ tracked: true });
          expect(await conversationOf("p1")).toMatchObject({
            pitch: "kept",
            is_business: true,
            hidden: false,
            // Filtering closed the deal question; Track asks it again.
            deal_id: deal,
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: false,
            hidden_reason: null,
            relationship: "vendor",
          });
          expect(
            (
              await pool.query(
                "SELECT 1 FROM crm_deal_people WHERE user_id=$1 AND deal_id=$2 AND person_id=$3",
                [A, deal, patPerson.id],
              )
            ).rowCount,
          ).toBe(1);
          expect(await page()).toMatchObject({
            total: 1,
            items: [{ conversation_id: r1 }],
          });
          // Tracked already: nothing more to do.
          expect(await track(p1)).toEqual({ tracked: false });

          expect(await track(r1)).toEqual({ tracked: true });
          expect(await personNamed("Rae Rep")).toMatchObject({
            hidden: false,
            relationship: "partner",
          });
          expect(await page()).toEqual({ items: [], total: 0 });
          await expect(
            asA(() => trackPitch({ conversation_id: "not-an-id" })),
          ).rejects.toThrow();
        });

        it("Track leaves someone on Never track hidden", async () => {
          const p1 = await pitched("p1", pat, minute(0));
          await asA(() =>
            setNeverTrack({ kind: "email", value: "pat@pressfirm.example" }),
          );
          expect(await track(p1)).toEqual({ tracked: true });
          expect(await conversationOf("p1")).toMatchObject({
            pitch: "kept",
            hidden: true,
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: true,
            hidden_reason: "never_track",
          });
        });

        // Final fix B1: someone on a conversation he tracked is known.
        it("after Track, a new pitch from the same sender is tracked", async () => {
          await tracked(
            async () => {
              expect(await track(await pitched("p1", pat, minute(0)))).toEqual({
                tracked: true,
              });
              await arrive(mail("p2", pat, { at: minute(60) }));
            },
            {},
            "p2",
          );
        });
        it("a tracked pitch survives a later cold_pitch answer", async () => {
          const p1 = await pitched("p1", pat, minute(0));
          expect(await track(p1)).toEqual({ tracked: true });
          // Pat writes again, and the AI calls it a pitch again.
          await arrive(
            mail("p1", pat),
            mail("p1-2", pat, { thread: "p1", at: minute(60) }),
          );
          expect(await answer("p1")).toBe(true);
          expect(await conversationOf("p1")).toMatchObject({
            pitch: "kept",
            is_business: true,
            hidden: false,
          });
          expect(await personNamed("Pat Pitch")).toMatchObject({
            hidden: false,
          });
          expect(await page()).toEqual({ items: [], total: 0 });
        });
      });
    });
  },
);
