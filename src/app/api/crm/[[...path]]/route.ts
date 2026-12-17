import { linkDealPerson, removeDealPerson } from "@/lib/crm/store/deals";
import { z } from "zod";
import { withAuthenticatedUser } from "@/lib/auth-guard";
import { CrmError } from "@/lib/crm/types";
import {
  DEAL_FIELDS,
  RECORD_FIELDS,
  UNSEEN_DEAL_DATES,
  checkSentence,
  refusedField,
} from "@/lib/crm/fields";
import {
  recordKind,
  listRecords,
  getRecord,
  createRecord,
  editRecord,
  deleteRecords,
  restoreRecords,
  addIdentity,
  changeIdentity,
  snoozeRecord,
} from "@/lib/crm/store/records";
import {
  todayPage,
  todayOverview,
  todayCounts,
  followupAction,
  undoFollowup,
} from "@/lib/crm/store/today";
import { timeline, logActivity, identifyEmail } from "@/lib/crm/store/activity";
import {
  updateCrmSettings,
  setNeverTrack,
  neverTrackChoices,
  neverTrackConversation,
  undoNeverTrack,
} from "@/lib/crm/store/settings";
import { crmStatus } from "@/lib/crm/status";
import { filteredPitches, trackPitch } from "@/lib/crm/store/pitches";
import { applyTidyUp, tidyUp, undoTidyUp } from "@/lib/crm/store/tidy-up";
import { runCrmSync } from "@/lib/crm/sync/engine";
import {
  startTestDrive,
  runTestDrive,
  reviewTestDrive,
} from "@/lib/crm/test-drive";
import { reviews, resolveReview } from "@/lib/crm/store/review";
import { board, moveDeal, undoStage } from "@/lib/crm/store/deals";
import {
  addLink,
  editLink,
  mapData,
  removeLinks,
  undoRemoveLinks,
} from "@/lib/crm/store/links";
import {
  introSample,
  startIntroReading,
  stopIntroReading,
} from "@/lib/crm/store/intro-reads";
import { mergeRecords, duplicateCandidates } from "@/lib/crm/store/merge";
import {
  templates,
  saveTemplate,
  removeTemplate,
  renderTemplate,
} from "@/lib/crm/store/templates";
import {
  upcomingMeetings,
  meetingPrep,
  refreshSummary,
} from "@/lib/crm/summaries";
import { importRows } from "@/lib/crm/imports/store";
import { enrichCompany } from "@/lib/crm/enrichment";
import { agentRuns, approveAction, processProactiveJobs } from "@/lib/crm/jobs";
import { normalizeEmail } from "@/lib/crm/identity";
import { adoptEmailName } from "@/lib/crm/store/people";
import {
  addEmailToPipeline,
  emailPipelinePreview,
} from "@/lib/crm/store/email-pipeline";
import { listRecentFirefliesMeetings } from "@/lib/fireflies";
import {
  dealBilling,
  saveRate,
  removeRate,
  addWork,
  editWork,
  removeWork,
  markCopied,
  setWaveCustomers,
  matchWork,
  setLeftOut,
} from "@/lib/crm/store/billing";
import { refreshWaveInvoices } from "@/lib/crm/billing/refresh";
import { waveStatus } from "@/lib/crm/billing/status";
import { waveErrorMessage } from "@/lib/crm/billing/wave-copy";
import { WaveError, listCustomers, resolveBusinessId } from "@/lib/wave/client";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
type Context = { params: Promise<{ path?: string[] }> };
async function input(req: Request) {
  const declared = Number(req.headers.get("content-length"));
  if (declared > 4_000_000)
    throw new CrmError("Send imports in batches smaller than 4 MB.", 413);
  const text = await req.text();
  if (Buffer.byteLength(text) > 4_000_000)
    throw new CrmError("Request exceeds 4 MB.", 413);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new CrmError("Send valid JSON.");
  }
}
async function route(req: Request, context: Context) {
  // One session lookup per request; each store call used to repeat it.
  return withAuthenticatedUser(() => handle(req, context));
}
/**
 * What a refused request is told: the first box a form shows that was
 * refused, as the field list says to fix it ("Check Currency: use three
 * letters, like USD."), else the general line. `fields` lists where each
 * refusal was in what was sent, for the form to outline its box. Only the
 * field list's words go back, never zod's or the sender's.
 */
function refusal(error: z.ZodError, path: string[]) {
  const [section, id] = path,
    paths = error.issues.map((issue) => issue.path);
  // Add deal and Edit deal in a window opened before deals lost Next step
  // date and Target close date still send them. Only a reload helps.
  const unknown = error.issues.flatMap((issue) =>
    issue.code === "unrecognized_keys" ? issue.keys : [],
  );
  if (
    section === "records" &&
    id === "deals" &&
    unknown.length &&
    unknown.every((key) => UNSEEN_DEAL_DATES.includes(key))
  )
    return {
      error:
        "Motion was updated since this page opened. Reload the page, then save again.",
      fields: [],
    };
  const boxes =
    section === "records" && recordKind.safeParse(id).success
      ? // A record's form sends its boxes as they are.
        { list: RECORD_FIELDS[id as keyof typeof RECORD_FIELDS], paths }
      : section === "pipeline" && id === "email"
        ? // The email's card sends its new deal under `deal`, and its
          // company under `company`.
          {
            list: DEAL_FIELDS,
            paths: paths.map((p) =>
              p[0] === "deal"
                ? p.slice(1)
                : p[0] === "company"
                  ? ["company_id"]
                  : [],
            ),
          }
        : null;
  const field = boxes && refusedField(boxes.list, boxes.paths);
  return {
    error: field ? checkSentence(field) : "Check the fields and try again.",
    fields: paths.map((p) => p.join(".")),
  };
}
async function handle(req: Request, context: Context) {
  let path: string[] = [];
  try {
    path = (await context.params).path ?? [];
    const [section, id, action] = path,
      url = new URL(req.url),
      q = url.searchParams;
    let result: unknown;
    if (req.method === "GET") {
      if (section === "records") {
        const kind = recordKind.parse(id);
        result = action
          ? await getRecord(kind, action)
          : await listRecords(kind, {
              q: q.get("q") ?? undefined,
              cursor: q.get("cursor") ?? undefined,
              sort: q.get("sort") ?? undefined,
              status: q.get("status") ?? undefined,
              priority: q.get("priority") ?? undefined,
              relationship: q.get("relationship") ?? undefined,
              category: q.get("category") ?? undefined,
              stage: q.get("stage") ?? undefined,
              companyId: q.get("companyId") ?? undefined,
              dealId: q.get("dealId") ?? undefined,
              includeHidden: q.get("hidden") === "true",
              basic: q.get("fields") === "basic",
            });
      } else if (section === "today" && q.get("view") === "overview")
        result = await todayOverview();
      else if (section === "today" && q.get("view") === "counts")
        result = { counts: await todayCounts() };
      else if (section === "today")
        result = await todayPage({
          bucket: q.get("bucket") ?? undefined,
          later: q.get("later") === "true",
          offset: z.coerce
            .number()
            .int()
            .min(0)
            .parse(q.get("offset") ?? 0),
        });
      else if (section === "activity")
        result = await timeline({
          kind: q.has("kind") ? recordKind.parse(q.get("kind")) : undefined,
          id: q.get("id") ?? undefined,
          channel: q.get("channel") ?? undefined,
          period: q.get("period") ?? undefined,
          cursor: q.get("cursor") ?? undefined,
        });
      else if (section === "settings") result = await crmStatus();
      else if (section === "tidy-up") result = await tidyUp();
      else if (section === "never-track" && id === "conversation" && action)
        result = await neverTrackChoices(action);
      else if (section === "pitches")
        result = await filteredPitches(
          z.coerce
            .number()
            .int()
            .min(0)
            .parse(q.get("offset") ?? 0),
        );
      else if (section === "reviews")
        result = await reviews(
          z.coerce
            .number()
            .int()
            .min(0)
            .parse(q.get("offset") ?? 0),
        );
      else if (section === "board") result = await board();
      else if (section === "duplicates") result = await duplicateCandidates();
      else if (section === "templates") result = await templates();
      else if (section === "meetings") result = await upcomingMeetings();
      else if (section === "map") result = await mapData();
      else if (section === "jobs") result = await agentRuns();
      else if (section === "fireflies")
        result = await listRecentFirefliesMeetings(30);
      else if (section === "deals" && id && action === "billing")
        result = await dealBilling(id);
      else if (section === "pipeline" && id === "email")
        result = await emailPipelinePreview({
          thread: q.get("thread") ?? "",
          emails: (q.get("emails") ?? "").split(",").filter(Boolean),
          company: q.get("company"),
        });
      else if (section === "wave" && id === "status")
        result = await waveStatus();
      else if (section === "wave" && id === "customers")
        result = await listCustomers(await resolveBusinessId());
      else if (section === "identity") {
        const email = normalizeEmail(q.get("email") ?? "");
        if (!email) throw new CrmError("Enter a valid email.");
        result = await identifyEmail(email);
      } else throw new CrmError("CRM endpoint not found.", 404);
    } else {
      const body = await input(req);
      if (section === "records") {
        const kind = recordKind.parse(id);
        if (req.method === "POST" && action && path[3] === "snooze")
          result = await snoozeRecord(
            kind,
            action,
            z.strictObject({ until: z.iso.date() }).parse(body).until,
          );
        else if (req.method === "POST" && action === "delete" && !path[3])
          result = await deleteRecords(kind, body);
        else if (req.method === "POST" && action === "restore" && !path[3])
          result = await restoreRecords(kind, body);
        else if (req.method === "POST" && !action)
          result = await createRecord(kind, body);
        else if (req.method === "PATCH" && action)
          result = await editRecord(kind, action, body);
        else if (req.method === "DELETE" && action)
          result = await deleteRecords(kind, { ids: [action] });
        else throw new CrmError("Unsupported record action.", 405);
      } else if (section === "rates" && id && req.method === "DELETE")
        result = await removeRate(id);
      else if (section === "work" && id && req.method === "PATCH")
        result = await editWork(id, body);
      else if (section === "work" && id && req.method === "DELETE")
        result = await removeWork(id);
      else if (section === "identity" && id && req.method === "PATCH")
        result = await changeIdentity(id, body);
      else if (
        req.method !== "POST" &&
        !(req.method === "DELETE" && section === "templates")
      )
        throw new CrmError("Use POST for this action.", 405);
      else if (section === "settings") result = await updateCrmSettings(body);
      else if (section === "tidy-up" && id && action === "undo")
        result = await undoTidyUp(id);
      else if (section === "tidy-up") result = await applyTidyUp(body);
      else if (section === "pipeline" && id === "email")
        result = await addEmailToPipeline(body);
      else if (section === "never-track" && id === "conversation")
        result = await neverTrackConversation(body);
      else if (section === "never-track" && id && action === "undo")
        result = await undoNeverTrack(id);
      else if (section === "never-track") result = await setNeverTrack(body);
      else if (section === "links" && !id) result = await addLink(body);
      else if (section === "links" && id === "remove" && !action)
        result = await removeLinks(body);
      else if (section === "links" && id === "sample" && !action)
        result = await introSample(body);
      else if (section === "links" && id === "start" && !action)
        result = await startIntroReading();
      else if (section === "links" && id === "stop" && !action)
        result = await stopIntroReading();
      else if (section === "links" && id && action === "undo")
        result = await undoRemoveLinks(id);
      else if (section === "links" && id && action === "edit")
        result = await editLink(id, body);
      else if (section === "pitch-track")
        result = await trackPitch(
          z.strictObject({ conversation_id: z.uuid() }).parse(body),
        );
      else if (section === "identity" && id === "name")
        result = await adoptEmailName(body);
      else if (section === "identity" && id)
        result = await addIdentity(id, body);
      else if (section === "followups" && id && action === "undo")
        result = await undoFollowup(id);
      else if (section === "followups") result = await followupAction(body);
      else if (section === "deals" && id && action === "person") {
        const b = z
          .strictObject({
            person_id: z.uuid(),
            remove: z.boolean().optional(),
            // Remove asks whether their emails on the deal stay on it.
            keep_emails: z.boolean().optional(),
          })
          .parse(body);
        result = b.remove
          ? await removeDealPerson(id, b.person_id, {
              keepEmails: b.keep_emails ?? true,
            })
          : await linkDealPerson(id, b.person_id);
      } else if (section === "activity") result = await logActivity(body);
      else if (section === "sync" && id === "run") {
        result = await runCrmSync({ signal: req.signal });
      } else if (section === "test-drive") {
        const b = z
          .strictObject({
            action: z.enum(["start", "continue", "review", "repeat"]),
            id: z.uuid().optional(),
          })
          .parse(body);
        if (b.action === "review") {
          if (!b.id) throw new CrmError("Choose a run.");
          result = await reviewTestDrive(b.id);
        } else {
          const run =
            b.action === "continue"
              ? { id: b.id }
              : await startTestDrive(b.action === "repeat" ? b.id : undefined);
          if (!run.id) throw new CrmError("Choose a run.");
          result = await runTestDrive(run.id, { signal: req.signal });
        }
      } else if (section === "reviews" && id)
        result = await resolveReview(id, body);
      else if (section === "deals" && id && action === "stage")
        result = await moveDeal(id, body);
      else if (section === "deals" && id && action === "rates")
        result = await saveRate(id, body);
      else if (section === "deals" && id && action === "work")
        result = await addWork(id, body);
      else if (section === "deals" && id && action === "copied")
        result = await markCopied(
          id,
          z.strictObject({ work_ids: z.array(z.uuid()).max(500) }).parse(body)
            .work_ids,
        );
      else if (section === "deals" && id && action === "wave-customers")
        result = await setWaveCustomers(id, body);
      else if (section === "deals" && id && action === "wave-refresh") {
        // Without a deal this would refresh every customer that is due.
        const dealId = z.uuid().parse(id);
        const refreshed = await refreshWaveInvoices({
          dealId,
          deadline: Date.now() + 60_000,
          signal: req.signal,
        });
        // Wave isn't set up, so nothing was refreshed. Say so.
        if (refreshed.blocked) throw new WaveError(refreshed.blocked);
        result = await dealBilling(dealId);
      } else if (section === "invoices" && id && action === "match")
        result = await matchWork(id, body);
      else if (section === "invoices" && id && action === "left-out")
        result = await setLeftOut(id, body);
      else if (section === "stage-events" && id && action === "undo")
        result = await undoStage(id);
      else if (section === "merge") result = await mergeRecords(body);
      else if (section === "imports") result = await importRows(body);
      else if (section === "templates") {
        if (req.method === "DELETE" && id) result = await removeTemplate(id);
        else if (id && action === "render") {
          const b = z
            .strictObject({ person_id: z.uuid(), deal_id: z.uuid().optional() })
            .parse(body);
          result = await renderTemplate(id, b.person_id, b.deal_id);
        } else result = await saveTemplate(body, id);
      } else if (section === "summaries" && id && action) {
        result = await refreshSummary(
          z.enum(["companies", "deals"]).parse(id),
          z.uuid().parse(action),
          req.signal,
        );
      } else if (section === "meetings" && id && action === "prep")
        result = await meetingPrep(id, req.signal);
      else if (section === "companies" && id && action === "enrich")
        result = await enrichCompany(id, req.signal);
      else if (section === "jobs" && id === "run")
        result = await processProactiveJobs(Date.now() + 235000, req.signal);
      else if (section === "jobs" && id)
        result = await approveAction(
          id,
          z.strictObject({ approve: z.boolean() }).parse(body).approve,
        );
      else if (section === "fireflies") {
        const b = z
          .strictObject({
            id: z.string().max(300),
            person_ids: z.array(z.uuid()).min(1).max(100),
            deal_id: z.uuid().optional(),
          })
          .parse(body);
        const meeting = (await listRecentFirefliesMeetings(50)).find(
          (m) => m.id === b.id,
        );
        if (!meeting) throw new CrmError("Choose a recent Fireflies meeting.");
        result = await logActivity({
          kind: "fireflies",
          body_text: [
            meeting.title,
            meeting.summary,
            ...meeting.actionItems.map((a) => a.text),
          ]
            .filter(Boolean)
            .join("\n\n")
            .slice(0, 30000),
          occurred_at: meeting.date
            ? new Date(meeting.date).toISOString()
            : undefined,
          external_id: meeting.id,
          source: "fireflies",
          person_ids: b.person_ids,
          deal_id: b.deal_id,
        });
      } else throw new CrmError("CRM endpoint not found.", 404);
    }
    return Response.json(result ?? null, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof z.ZodError)
      return Response.json(refusal(error, path), { status: 400 });
    if (error instanceof CrmError)
      return Response.json({ error: error.message }, { status: error.status });
    // Built from the kind alone, so nothing Wave or a caller sent gets through.
    if (error instanceof WaveError)
      return Response.json(
        { error: waveErrorMessage(error.kind), kind: error.kind },
        { status: 502 },
      );
    const code = (error as { code?: string }).code;
    if (code === "23503" || code === "23505")
      return Response.json(
        { error: "Check the linked record or conflicting identity." },
        { status: 409 },
      );
    console.error("[crm] request failed", { code: code ?? "crm_error" });
    return Response.json(
      {
        error:
          "CRM could not complete this request. Try again; your saved records remain available.",
      },
      { status: 500 },
    );
  }
}
export const GET = route;
export const POST = route;
export const PATCH = route;
export const DELETE = route;
