/**
 * HubSpot CRM integration — Sales Extension features.
 *
 * Provides: contact lookup, contact details, deal associations,
 * activity timeline, email logging, and contact creation.
 *
 * Requires: hubspot_access_token in DB settings or HUBSPOT_ACCESS_TOKEN in env
 *           (Private App token)
 * Scopes: crm.objects.contacts.read, crm.objects.contacts.write,
 *         crm.objects.deals.read, crm.objects.deals.write,
 *         crm.objects.emails.write, sales-email-read, timeline, files
 */

/* ─── Types ──────────────────────────────────────────── */

export interface HubSpotContact {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  company: string;
  jobTitle: string;
  phone: string;
  lifecycleStage: string;
  lastContactedAt: string | null;
  createDate: string;
  hubspotUrl: string;
}

export interface HubSpotDeal {
  id: string;
  name: string;
  stage: string;
  amount: number | null;
  closeDate: string | null;
  pipeline: string;
  hubspotUrl: string;
}

export interface HubSpotActivity {
  id: string;
  type: "email" | "note" | "call" | "meeting" | "task";
  subject: string;
  body: string;
  timestamp: string;
}

export interface HubSpotContactProfile {
  contact: HubSpotContact | null;
  company: HubSpotCompanyRef | null;
  deals: HubSpotDeal[];
  recentActivity: HubSpotActivity[];
  found: boolean;
}

import { createHash } from "node:crypto";
import { getSetting } from "./settings";
import type { EmailAttachment } from "./email-attachments";
import { ensureHtmlEmailBody, htmlToPlainText } from "./email-format";
import {
  type HubSpotContactRef,
  type HubSpotCompanyRef,
  type HubSpotDealRef,
  type HubSpotAssociationInput,
  OBJECT_TYPE_PLURAL,
  buildContactSearchBody,
  buildContactEmailMatchBody,
  buildRecordSearchBody,
  parseContactSearchResults,
  parseCompanySearchResults,
  parseDealSearchResults,
  buildCompanyCreateProperties,
  buildAssociationSpec,
} from "./hubspot-associations";

const HUBSPOT_API = "https://api.hubapi.com";
const HUBSPOT_EMAIL_TEXT_LIMIT = 65_535;
const HUBSPOT_EMAIL_ATTACHMENT_FOLDER = "/Amaru Motion/Email Attachments";
const HUBSPOT_FILE_UPLOAD_OPTIONS = {
  access: "PRIVATE",
  duplicateValidationScope: "EXACT_FOLDER",
  duplicateValidationStrategy: "RETURN_EXISTING",
} as const;

/**
 * Get the access token from DB settings, falling back to env var.
 */
async function getAccessToken(): Promise<string | null> {
  const token = await getSetting("hubspot_access_token", "");
  return token || process.env.HUBSPOT_ACCESS_TOKEN || null;
}

async function hubspotAuthHeaders(): Promise<Record<string, string>> {
  const token = await getAccessToken();
  if (!token) throw new Error("HUBSPOT_ACCESS_TOKEN is not configured");
  return { Authorization: `Bearer ${token}` };
}

async function hubspotHeaders(): Promise<Record<string, string>> {
  return {
    ...(await hubspotAuthHeaders()),
    "Content-Type": "application/json",
  };
}

const HUBSPOT_RATE_LIMIT_ATTEMPTS = 3;
const HUBSPOT_RATE_LIMIT_BACKOFF_MS = [1_000, 2_000];
const HUBSPOT_RETRY_AFTER_CAP_MS = 10_000;

/**
 * `fetch` for the email-logging path. A 429 waits and retries — honouring
 * HubSpot's Retry-After (capped), else a short backoff — because a thread log
 * makes many calls in a row and HubSpot's search allows five a second. Any
 * other response, and the final 429, comes back unchanged.
 */
async function hubspotFetch(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch(url, init);
    if (res.status !== 429 || attempt === HUBSPOT_RATE_LIMIT_ATTEMPTS) return res;
    await res.body?.cancel();
    const retryAfterSeconds = Number(res.headers.get("Retry-After"));
    const waitMs =
      retryAfterSeconds > 0
        ? Math.min(retryAfterSeconds * 1_000, HUBSPOT_RETRY_AFTER_CAP_MS)
        : HUBSPOT_RATE_LIMIT_BACKOFF_MS[attempt - 1];
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

function safeHubSpotFilename(filename: string): string {
  const cleaned = filename.replace(/[\r\n\x00]/g, " ").trim();
  return (cleaned || "attachment").slice(0, 255);
}

function safeHubSpotMimeType(mimeType: string): string {
  const cleaned = mimeType.replace(/[\r\n]/g, "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(cleaned)
    ? cleaned
    : "application/octet-stream";
}

function hubSpotAttachmentFolder(content: Buffer): string {
  const contentHash = createHash("sha256").update(content).digest("hex");
  return `${HUBSPOT_EMAIL_ATTACHMENT_FOLDER}/${contentHash}`;
}

async function uploadHubSpotEmailAttachment(
  attachment: EmailAttachment
): Promise<string> {
  const filename = safeHubSpotFilename(attachment.filename);
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(attachment.content)], {
      type: safeHubSpotMimeType(attachment.mimeType),
    }),
    filename
  );
  form.append("fileName", filename);
  // HubSpot's RETURN_EXISTING strategy deduplicates by filename inside the
  // chosen folder. Isolating by content preserves retry idempotency without
  // collapsing unrelated files that happen to share names like invite.ics.
  form.append("folderPath", hubSpotAttachmentFolder(attachment.content));
  form.append("options", JSON.stringify(HUBSPOT_FILE_UPLOAD_OPTIONS));

  const res = await hubspotFetch(`${HUBSPOT_API}/files/v3/files`, {
    method: "POST",
    headers: await hubspotAuthHeaders(),
    body: form,
  });

  if (!res.ok) {
    const detail = (await res.text()).substring(0, 300);
    throw new Error(
      `HubSpot attachment upload failed for "${filename}": ${res.status}${
        detail ? ` ${detail}` : ""
      }`
    );
  }

  const data = await res.json();
  if (!data?.id) {
    throw new Error(`HubSpot attachment upload returned no file id for "${filename}"`);
  }
  return String(data.id);
}

/**
 * Check if HubSpot integration is configured.
 */
export async function isHubSpotConfigured(): Promise<boolean> {
  const token = await getAccessToken();
  return !!token;
}

/** Match exact email addresses while spending one request per five people. */
export async function findContactsByEmails(emails: string[]): Promise<HubSpotContactRef[]> {
  const normalized = Array.from(
    new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean))
  );
  const contacts: HubSpotContactRef[] = [];
  for (let index = 0; index < normalized.length; index += 5) {
    const chunk = normalized.slice(index, index + 5);
    const res = await hubspotFetch(`${HUBSPOT_API}/crm/v3/objects/contacts/search`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify(buildContactEmailMatchBody(chunk)),
    });
    if (!res.ok) {
      throw new Error(
        `HubSpot participant lookup failed: ${res.status} ${await res.text()}`.substring(0, 240)
      );
    }
    contacts.push(...parseContactSearchResults(await res.json()));
  }
  return Array.from(new Map(contacts.map((contact) => [contact.id, contact])).values());
}

/**
 * Search for a HubSpot contact by email address.
 * Returns the contact ID if found, null otherwise.
 */
export async function findContactByEmail(email: string): Promise<string | null> {
  try {
    return (await findContactsByEmails([email]))[0]?.id ?? null;
  } catch (err) {
    console.error("HubSpot contact search error:", err);
    return null;
  }
}

/**
 * Extract a clean email address from a "Name <email>" string.
 */
function extractEmail(fromOrTo: string): string {
  const match = fromOrTo.match(/<([^>]+)>/);
  return (match ? match[1] : fromOrTo).trim().toLowerCase();
}

/**
 * Log a sent email to HubSpot as an email engagement.
 */
export async function logEmailToHubSpot({
  to,
  from,
  subject,
  body,
  direction = "EMAIL",
  contactEmail,
  contactEmails,
  toEmails,
  ccEmails,
  associations,
  timestamp,
  attachments,
}: {
  to: string;
  from: string;
  subject: string;
  body: string;
  direction?: "EMAIL" | "INCOMING_EMAIL";
  /** The contact to auto-associate with. Defaults to the `to` address (the
   * outgoing case). For received mail, `to` is the owner, so the caller passes
   * the counterparty here explicitly so the link still lands on the other party. */
  contactEmail?: string;
  /** Every non-owner address on the email. Existing HubSpot contacts are all
   * associated automatically; missing contacts are left untouched. */
  contactEmails?: string[];
  /** Original Gmail recipient headers for the HubSpot engagement. */
  toEmails?: string[];
  ccEmails?: string[];
  associations?: HubSpotAssociationInput[];
  /** When the email was sent (ISO). Decides where it sits on the HubSpot timeline. */
  timestamp?: string;
  attachments?: EmailAttachment[];
}): Promise<{
  success: boolean;
  emailId?: string;
  contactId?: string;
  error?: string;
  associationErrors?: string[];
}> {
  try {
    if (!(await isHubSpotConfigured())) {
      return { success: false, error: "HubSpot not configured" };
    }

    const toEmail = extractEmail(to);
    const fromEmail = extractEmail(from);
    const primaryContactEmail = extractEmail(contactEmail || toEmail);
    const participantEmails = Array.from(
      new Set(
        [primaryContactEmail, ...(contactEmails ?? [])]
          .map((email) => extractEmail(email))
          .filter(Boolean)
      )
    );

    // Resolve every participant before creating the engagement. A temporary
    // HubSpot lookup failure must not leave behind an unassociated email that
    // looks successfully logged.
    const matchedContacts = await findContactsByEmails(participantEmails);
    const primaryContactId = matchedContacts.find(
      (contact) => contact.email?.trim().toLowerCase() === primaryContactEmail
    )?.id;
    const contactId = primaryContactId ?? matchedContacts[0]?.id ?? null;

    // Keep the source HTML complete. HubSpot's live hs_email_html definition
    // exposes no length limit, and clipping here can cut through a closing tag.
    const htmlBody = ensureHtmlEmailBody(body);
    const textBody = htmlToPlainText(body).substring(0, HUBSPOT_EMAIL_TEXT_LIMIT);
    const attachmentIds: string[] = [];
    for (const attachment of attachments ?? []) {
      attachmentIds.push(await uploadHubSpotEmailAttachment(attachment));
    }
    const properties: Record<string, string> = {
      hs_timestamp: timestamp ?? new Date().toISOString(),
      hs_email_direction: direction,
      hs_email_subject: subject,
      hs_email_html: htmlBody,
      hs_email_text: textBody,
      hs_email_headers: JSON.stringify({
        from: { email: fromEmail, firstName: "", lastName: "" },
        to: Array.from(new Set((toEmails?.length ? toEmails : [toEmail]).map(extractEmail).filter(Boolean)))
          .map((email) => ({ email, firstName: "", lastName: "" })),
        cc: Array.from(new Set((ccEmails ?? []).map(extractEmail).filter(Boolean)))
          .map((email) => ({ email, firstName: "", lastName: "" })),
        bcc: [],
      }),
    };
    if (direction === "EMAIL") properties.hs_email_status = "SENT";
    if (attachmentIds.length > 0) {
      properties.hs_attachment_ids = attachmentIds.join(";");
    }

    // Create the email engagement.
    //
    // hs_email_to_email / hs_email_from_email are READ-ONLY — HubSpot derives
    // them from hs_email_headers and rejects the whole request (400
    // VALIDATION_ERROR) if you try to set them directly. Verified against the
    // live API: the direct-field payload 400s; this hs_email_headers payload
    // returns 201. The headers value is itself a JSON *string*, not a nested
    // object.
    const emailRes = await hubspotFetch(`${HUBSPOT_API}/crm/v3/objects/emails`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify({
        properties,
      }),
    });

    if (!emailRes.ok) {
      const errText = await emailRes.text();
      console.error("HubSpot email creation failed:", emailRes.status, errText);
      // Surface HubSpot's own message, not just the status code. A 403 here is
      // almost always a missing scope (crm.objects.emails.write), and HubSpot
      // names the required scope in the body — swallowing it leaves the user
      // staring at a bare "403" with nothing to act on.
      let detail = "";
      try {
        const parsed = JSON.parse(errText);
        detail = parsed.message ?? "";
        const scopes = parsed.requiredGranularScopes ?? parsed.requiredScopes;
        if (Array.isArray(scopes) && scopes.length > 0) {
          detail += ` (required scope: ${scopes.join(", ")})`;
        }
      } catch {
        detail = errText.substring(0, 200);
      }
      return {
        success: false,
        error: detail
          ? `HubSpot ${emailRes.status}: ${detail}`
          : `HubSpot API error: ${emailRes.status}`,
      };
    }

    const emailData = await emailRes.json();
    const emailId = emailData.id;

    // Association failures are collected here (never swallowed) — the email is
    // already logged, so a failed link surfaces as a warning, not a thrown error.
    const associationErrors: string[] = [];

    // Associate every From/To/CC participant that already exists in HubSpot.
    const associatedContactIds = new Set<string>();
    for (const contact of matchedContacts) {
      try {
        const res = await hubspotFetch(
          `${HUBSPOT_API}/crm/v4/objects/emails/${emailId}/associations/contacts/${contact.id}`,
          {
            method: "PUT",
            headers: await hubspotHeaders(),
            body: JSON.stringify(buildAssociationSpec("contact")),
          }
        );
        if (!res.ok) {
          associationErrors.push(`contact ${contact.id}: ${res.status} ${await res.text()}`.substring(0, 200));
        } else {
          associatedContactIds.add(contact.id);
        }
      } catch (assocErr) {
        associationErrors.push(
          `contact ${contact.id}: ${assocErr instanceof Error ? assocErr.message : "failed"}`.substring(0, 200)
        );
      }
    }

    // Write any additional selected associations (companies, deals, or a
    // different contact than the auto-matched one).
    for (const assoc of associations ?? []) {
      if (assoc.objectType === "contact" && associatedContactIds.has(assoc.objectId)) continue;
      try {
        const res = await hubspotFetch(
          `${HUBSPOT_API}/crm/v4/objects/emails/${emailId}/associations/${OBJECT_TYPE_PLURAL[assoc.objectType]}/${assoc.objectId}`,
          { method: "PUT", headers: await hubspotHeaders(), body: JSON.stringify(buildAssociationSpec(assoc.objectType)) }
        );
        if (!res.ok) {
          associationErrors.push(`${assoc.objectType} ${assoc.objectId}: ${res.status} ${await res.text()}`.substring(0, 200));
        }
      } catch (assocErr) {
        associationErrors.push(`${assoc.objectType} ${assoc.objectId}: ${assocErr instanceof Error ? assocErr.message : "failed"}`.substring(0, 200));
      }
    }

    console.log(
      `[HubSpot] Email logged: ${emailId}` +
        (matchedContacts.length
          ? ` → associated with ${matchedContacts.length} contact${matchedContacts.length === 1 ? "" : "s"}`
          : " (no matching contact)")
    );

    return {
      success: true,
      emailId,
      contactId: contactId ?? undefined,
      associationErrors: associationErrors.length ? associationErrors : undefined,
    };
  } catch (err) {
    console.error("HubSpot logging error:", err);
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/* ─── Sales Extension: Contact Profile ─────────────── */

async function getPortalId(): Promise<string> {
  const id = await getSetting("hubspot_portal_id", "");
  return id || process.env.HUBSPOT_PORTAL_ID || "";
}

async function hubspotContactUrl(contactId: string): Promise<string> {
  const portalId = await getPortalId();
  return portalId
    ? `https://app.hubspot.com/contacts/${portalId}/contact/${contactId}`
    : `https://app.hubspot.com/contacts`;
}

async function hubspotDealUrl(dealId: string): Promise<string> {
  const portalId = await getPortalId();
  return portalId
    ? `https://app.hubspot.com/contacts/${portalId}/deal/${dealId}`
    : `https://app.hubspot.com/contacts`;
}

/**
 * Get full contact details by email — the "Sales Extension" view.
 */
export async function getContactDetails(email: string): Promise<HubSpotContact | null> {
  try {
    const res = await fetch(`${HUBSPOT_API}/crm/v3/objects/contacts/search`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify({
        filterGroups: [
          {
            filters: [
              { propertyName: "email", operator: "EQ", value: email.trim().toLowerCase() },
            ],
          },
        ],
        properties: [
          "email", "firstname", "lastname", "company", "jobtitle",
          "phone", "lifecyclestage", "notes_last_contacted", "createdate",
          "hs_object_id",
        ],
        limit: 1,
      }),
    });

    if (!res.ok) return null;

    const data = await res.json();
    const c = data.results?.[0];
    if (!c) return null;

    const p = c.properties;
    return {
      id: c.id,
      email: p.email ?? email,
      firstName: p.firstname ?? "",
      lastName: p.lastname ?? "",
      company: p.company ?? "",
      jobTitle: p.jobtitle ?? "",
      phone: p.phone ?? "",
      lifecycleStage: p.lifecyclestage ?? "subscriber",
      lastContactedAt: p.notes_last_contacted ?? null,
      createDate: p.createdate ?? "",
      hubspotUrl: await hubspotContactUrl(c.id),
    };
  } catch (err) {
    console.error("HubSpot getContactDetails error:", err);
    return null;
  }
}

/**
 * Get deals associated with a contact.
 */
export async function getContactDeals(contactId: string): Promise<HubSpotDeal[]> {
  try {
    // Get associated deal IDs
    const assocRes = await fetch(
      `${HUBSPOT_API}/crm/v4/objects/contacts/${contactId}/associations/deals`,
      { headers: await hubspotHeaders() }
    );

    if (!assocRes.ok) return [];

    const assocData = await assocRes.json();
    const dealIds: string[] = (assocData.results ?? []).map((r: { toObjectId: number }) => String(r.toObjectId));

    if (dealIds.length === 0) return [];

    // Batch-read deal details
    const dealRes = await fetch(`${HUBSPOT_API}/crm/v3/objects/deals/batch/read`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify({
        inputs: dealIds.map((id) => ({ id })),
        properties: ["dealname", "dealstage", "amount", "closedate", "pipeline"],
      }),
    });

    if (!dealRes.ok) return [];

    const dealData = await dealRes.json();
    return Promise.all(
      (dealData.results ?? []).map(async (d: { id: string; properties: Record<string, string | null> }) => ({
        id: d.id,
        name: d.properties.dealname ?? "Untitled deal",
        stage: d.properties.dealstage ?? "",
        amount: d.properties.amount ? Number(d.properties.amount) : null,
        closeDate: d.properties.closedate ?? null,
        pipeline: d.properties.pipeline ?? "default",
        hubspotUrl: await hubspotDealUrl(d.id),
      }))
    );
  } catch (err) {
    console.error("HubSpot getContactDeals error:", err);
    return [];
  }
}

// Search functions THROW on a non-OK response rather than swallowing it
// into []. A swallowed [] renders in the UI as "no results" and hides an outage
// or rate-limit — a silent failure. The search route (Task 6) has a try/catch
// that turns the throw into a 500, and the Task 8 search effect surfaces it as
// "Search failed". The empty-query short-circuit returns [] because that is not
// a failure — there is simply nothing to search for.
export async function searchContacts(query: string): Promise<HubSpotContactRef[]> {
  if (!query.trim()) return [];
  const res = await fetch(`${HUBSPOT_API}/crm/v3/objects/contacts/search`, {
    method: "POST",
    headers: await hubspotHeaders(),
    body: JSON.stringify(buildContactSearchBody(query)),
  });
  if (!res.ok) {
    throw new Error(`HubSpot contact search failed: ${res.status} ${await res.text()}`.substring(0, 200));
  }
  return parseContactSearchResults(await res.json());
}

export async function searchCompanies(query: string): Promise<HubSpotCompanyRef[]> {
  if (!query.trim()) return [];
  const res = await fetch(`${HUBSPOT_API}/crm/v3/objects/companies/search`, {
    method: "POST",
    headers: await hubspotHeaders(),
    body: JSON.stringify(buildRecordSearchBody(query, { searchProperty: "name", properties: ["name", "domain"] })),
  });
  if (!res.ok) {
    throw new Error(`HubSpot company search failed: ${res.status} ${await res.text()}`.substring(0, 200));
  }
  return parseCompanySearchResults(await res.json());
}

export async function searchDeals(query: string): Promise<HubSpotDealRef[]> {
  if (!query.trim()) return [];
  const res = await fetch(`${HUBSPOT_API}/crm/v3/objects/deals/search`, {
    method: "POST",
    headers: await hubspotHeaders(),
    body: JSON.stringify(buildRecordSearchBody(query, { searchProperty: "dealname", properties: ["dealname", "dealstage"] })),
  });
  if (!res.ok) {
    throw new Error(`HubSpot deal search failed: ${res.status} ${await res.text()}`.substring(0, 200));
  }
  return parseDealSearchResults(await res.json());
}

export async function createHubSpotCompany(input: {
  name: string;
  domain?: string;
}): Promise<{ success: boolean; company?: HubSpotCompanyRef; error?: string }> {
  try {
    const res = await fetch(`${HUBSPOT_API}/crm/v3/objects/companies`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify({ properties: buildCompanyCreateProperties(input) }),
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, error: `HubSpot error: ${res.status} - ${errText.substring(0, 200)}` };
    }
    const data = await res.json();
    return {
      success: true,
      company: { id: data.id, name: data.properties?.name ?? input.name, domain: data.properties?.domain ?? null },
    };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Failed to create company" };
  }
}

export async function getContactCompany(contactId: string): Promise<HubSpotCompanyRef | null> {
  try {
    const assocRes = await fetch(
      `${HUBSPOT_API}/crm/v4/objects/contacts/${contactId}/associations/companies`,
      { headers: await hubspotHeaders() }
    );
    if (!assocRes.ok) return null;
    const assocData = await assocRes.json();
    const companyId = assocData.results?.[0]?.toObjectId;
    if (!companyId) return null;
    const readRes = await fetch(`${HUBSPOT_API}/crm/v3/objects/companies/${companyId}?properties=name,domain`, {
      headers: await hubspotHeaders(),
    });
    if (!readRes.ok) return null;
    const c = await readRes.json();
    return { id: String(c.id), name: c.properties?.name ?? "Unnamed company", domain: c.properties?.domain ?? null };
  } catch (err) {
    console.error("HubSpot getContactCompany error:", err);
    return null;
  }
}

/**
 * Get recent activity (emails, notes, calls) for a contact.
 */
export async function getRecentActivity(contactId: string): Promise<HubSpotActivity[]> {
  const activities: HubSpotActivity[] = [];

  // Fetch recent emails associated with this contact
  try {
    const assocRes = await fetch(
      `${HUBSPOT_API}/crm/v4/objects/contacts/${contactId}/associations/emails`,
      { headers: await hubspotHeaders() }
    );

    if (assocRes.ok) {
      const assocData = await assocRes.json();
      const emailIds: string[] = (assocData.results ?? [])
        .map((r: { toObjectId: number }) => String(r.toObjectId))
        .slice(0, 5);

      if (emailIds.length > 0) {
        const emailRes = await fetch(`${HUBSPOT_API}/crm/v3/objects/emails/batch/read`, {
          method: "POST",
          headers: await hubspotHeaders(),
          body: JSON.stringify({
            inputs: emailIds.map((id) => ({ id })),
            properties: ["hs_email_subject", "hs_email_text", "hs_timestamp", "hs_email_direction"],
          }),
        });

        if (emailRes.ok) {
          const emailData = await emailRes.json();
          for (const e of emailData.results ?? []) {
            activities.push({
              id: e.id,
              type: "email",
              subject: e.properties.hs_email_subject ?? "(no subject)",
              body: (e.properties.hs_email_text ?? "").substring(0, 200),
              timestamp: e.properties.hs_timestamp ?? "",
            });
          }
        }
      }
    }
  } catch (err) {
    console.error("HubSpot activity fetch error:", err);
  }

  // Sort by timestamp descending
  activities.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  return activities.slice(0, 10);
}

/**
 * Get the full Sales Extension profile for an email address.
 */
export async function getContactProfile(email: string): Promise<HubSpotContactProfile> {
  if (!(await isHubSpotConfigured())) {
    return { contact: null, company: null, deals: [], recentActivity: [], found: false };
  }

  const contact = await getContactDetails(email);

  if (!contact) {
    return { contact: null, company: null, deals: [], recentActivity: [], found: false };
  }

  // Fetch company, deals, and activity in parallel
  const [company, deals, recentActivity] = await Promise.all([
    getContactCompany(contact.id),
    getContactDeals(contact.id),
    getRecentActivity(contact.id),
  ]);

  return { contact, company, deals, recentActivity, found: true };
}

/**
 * Create a new contact in HubSpot.
 */
export async function createHubSpotContact({
  email,
  firstName,
  lastName,
  company,
}: {
  email: string;
  firstName?: string;
  lastName?: string;
  company?: string;
}): Promise<{
  success: boolean;
  contactId?: string;
  /** Set when HubSpot refused a duplicate: the record that already has this address. */
  existingContactId?: string;
  error?: string;
}> {
  try {
    const properties: Record<string, string> = {
      email: email.trim().toLowerCase(),
    };
    if (firstName) properties.firstname = firstName;
    if (lastName) properties.lastname = lastName;
    if (company) properties.company = company;

    const res = await hubspotFetch(`${HUBSPOT_API}/crm/v3/objects/contacts`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify({ properties }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return {
        success: false,
        // HubSpot's 409 names the duplicate only in prose: "Contact already exists. Existing ID: 123".
        existingContactId:
          res.status === 409 ? errText.match(/Existing ID:\s*(\d+)/)?.[1] : undefined,
        error: `HubSpot error: ${res.status} - ${errText.substring(0, 200)}`,
      };
    }

    const data = await res.json();
    return { success: true, contactId: data.id };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Failed to create contact" };
  }
}

/**
 * Make sure each person is a HubSpot contact: reuse whoever the lookup finds and
 * create the rest (a 409 names the record that already has the address).
 * Returns lowercased address → contact id. Throws naming everyone who couldn't
 * be added, after trying them all.
 */
export async function ensureHubSpotContacts(
  people: Array<{ email: string; firstName?: string; lastName?: string }>
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  if (people.length === 0) return ids;

  for (const contact of await findContactsByEmails(people.map((person) => person.email))) {
    if (contact.email) ids.set(contact.email.trim().toLowerCase(), contact.id);
  }

  const failures: string[] = [];
  for (const person of people) {
    const email = person.email.trim().toLowerCase();
    if (ids.has(email)) continue;
    const created = await createHubSpotContact({
      email,
      firstName: person.firstName,
      lastName: person.lastName,
    });
    const id = created.contactId ?? created.existingContactId;
    if (id) ids.set(email, id);
    else failures.push(`${email}: ${created.error ?? "no contact id returned"}`);
  }
  if (failures.length) {
    throw new Error(`Couldn't add to HubSpot: ${failures.join("; ")}`);
  }
  return ids;
}

const LOGGED_EMAIL_SEARCH_MAX_PAGES = 10;

/**
 * HubSpot emails whose subject is one of `subjects` (HubSpot compares
 * case-insensitively), logged at or after `since`. Five subjects per request,
 * HubSpot's filter-group limit.
 */
export async function searchLoggedEmails(
  subjects: string[],
  since: Date | null
): Promise<Array<{ id: string; text: string; html: string }>> {
  const emails: Array<{ id: string; text: string; html: string }> = [];
  for (let index = 0; index < subjects.length; index += 5) {
    const filterGroups = subjects.slice(index, index + 5).map((subject) => ({
      filters: [
        { propertyName: "hs_email_subject", operator: "EQ", value: subject },
        ...(since
          ? [{ propertyName: "hs_timestamp", operator: "GTE", value: String(since.getTime()) }]
          : []),
      ],
    }));
    let after: string | undefined;
    for (let page = 1; ; page += 1) {
      const res = await hubspotFetch(`${HUBSPOT_API}/crm/v3/objects/emails/search`, {
        method: "POST",
        headers: await hubspotHeaders(),
        body: JSON.stringify({
          filterGroups,
          properties: ["hs_email_subject", "hs_email_text", "hs_email_html"],
          limit: 100,
          ...(after ? { after } : {}),
        }),
      });
      if (!res.ok) {
        throw new Error(`HubSpot email search failed: ${res.status} ${await res.text()}`.substring(0, 240));
      }
      const data = await res.json();
      for (const result of data.results ?? []) {
        emails.push({
          id: String(result.id),
          text: result.properties?.hs_email_text ?? "",
          html: result.properties?.hs_email_html ?? "",
        });
      }
      after = data.paging?.next?.after;
      if (!after) break;
      if (page === LOGGED_EMAIL_SEARCH_MAX_PAGES) {
        throw new Error("too many HubSpot emails share this thread's subject to check");
      }
    }
  }
  return emails;
}

/* ─── Deal pipelines + creation ─────────────────── */

export interface HubSpotPipeline {
  id: string;
  label: string;
  stages: { id: string; label: string }[];
}

/**
 * Fetch deal pipelines with their ordered stages.
 */
export async function getDealPipelines(): Promise<{
  success: boolean;
  pipelines?: HubSpotPipeline[];
  error?: string;
}> {
  try {
    const res = await fetch(`${HUBSPOT_API}/crm/v3/pipelines/deals`, {
      headers: await hubspotHeaders(),
    });
    if (!res.ok) {
      const errText = await res.text();
      return {
        success: false,
        error: `HubSpot pipelines error: ${res.status} - ${errText.substring(0, 200)}`,
      };
    }
    const data = await res.json();
    type RawStage = { id: string; label: string; displayOrder?: number };
    type RawPipeline = { id: string; label: string; stages?: RawStage[] };
    const pipelines: HubSpotPipeline[] = (data.results ?? []).map((p: RawPipeline) => ({
      id: p.id,
      label: p.label,
      stages: (p.stages ?? [])
        .slice()
        .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
        .map((s) => ({ id: s.id, label: s.label })),
    }));
    return { success: true, pipelines };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to fetch pipelines",
    };
  }
}

/**
 * Create a new deal. Optionally associates it with a contact at creation time
 * (Deal → Contact, HubSpot-defined association type 3).
 */
export async function createHubSpotDeal({
  name,
  pipelineId,
  stageId,
  amount,
  contactId,
}: {
  name: string;
  pipelineId: string;
  stageId: string;
  amount?: number;
  contactId?: string;
}): Promise<{ success: boolean; dealId?: string; error?: string }> {
  try {
    const properties: Record<string, string> = {
      dealname: name,
      pipeline: pipelineId,
      dealstage: stageId,
    };
    if (typeof amount === "number" && Number.isFinite(amount)) {
      properties.amount = String(amount);
    }

    const body: {
      properties: Record<string, string>;
      associations?: Array<{
        to: { id: string };
        types: Array<{ associationCategory: string; associationTypeId: number }>;
      }>;
    } = { properties };

    if (contactId) {
      body.associations = [
        {
          to: { id: contactId },
          types: [
            { associationCategory: "HUBSPOT_DEFINED", associationTypeId: 3 }, // Deal → Contact
          ],
        },
      ];
    }

    const res = await fetch(`${HUBSPOT_API}/crm/v3/objects/deals`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = await res.text();
      return {
        success: false,
        error: `HubSpot deal creation error: ${res.status} - ${errText.substring(0, 200)}`,
      };
    }
    const data = await res.json();
    return { success: true, dealId: data.id };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to create deal",
    };
  }
}
