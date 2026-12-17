import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { query, getDatabaseErrorMessage, isDatabaseUnavailableError } from "@/lib/db";
import { createDraft, sendDraft } from "@/lib/google-gmail";
import { rememberEmailRecipients } from "@/lib/email-contacts";
import type { Client } from "@/lib/types";
import {
  DOCX_MIME_TYPE,
  generateAgreementDocument,
} from "@/lib/agreement-generator";
import { errorForLog } from "@/lib/log-error";

type RouteContext = { params: Promise<{ id: string }> };

function buildOnboardingEmailBody(client: Client): string {
  const firstName = client.name.split(" ")[0];

  const lines = [
    `Hi ${firstName},`,
    "",
    "Welcome to Amaru! I'm excited to begin working together.",
    "",
    "To get us started, here are a few things:",
    "",
  ];

  lines.push("**1. Coaching Agreement**");
  lines.push("I've attached our coaching agreement for your review. Please take a look and let me know if you have any questions. We can sign electronically or I can send a DocuSign.");
  lines.push("");

  if (client.invoice_link) {
    lines.push("**2. Invoice**");
    lines.push(`Here's the link to your invoice: ${client.invoice_link}`);
    lines.push("");
  }

  if (client.scheduling_link) {
    lines.push(`**${client.invoice_link ? "3" : "2"}. Schedule Our First Session**`);
    lines.push(`Use this link to book our first session at a time that works for you: ${client.scheduling_link}`);
    lines.push("");
  }

  lines.push("Looking forward to getting started!");
  lines.push("");
  lines.push("Best,");
  lines.push("Arturo Natella");
  lines.push("Amaru LLC");
  lines.push("arturo@goamaru.com");

  return lines.join("\n");
}

function buildOnboardingEmailHtml(client: Client): string {
  const firstName = client.name.split(" ")[0];

  let html = `<div style="font-family: system-ui, -apple-system, sans-serif; font-size: 14px; line-height: 1.6; color: #1a1a1a;">
<p>Hi ${firstName},</p>
<p>Welcome to Amaru! I'm excited to begin working together.</p>
<p>To get us started, here are a few things:</p>

<p><strong>1. Coaching Agreement</strong><br/>
I've attached our coaching agreement for your review. Please take a look and let me know if you have any questions. We can sign electronically or I can send a DocuSign.</p>`;

  if (client.invoice_link) {
    html += `
<p><strong>2. Invoice</strong><br/>
Here's the link to your invoice: <a href="${client.invoice_link}" style="color: #DC2626;">${client.invoice_link}</a></p>`;
  }

  if (client.scheduling_link) {
    const num = client.invoice_link ? "3" : "2";
    html += `
<p><strong>${num}. Schedule Our First Session</strong><br/>
Use this link to book our first session at a time that works for you: <a href="${client.scheduling_link}" style="color: #DC2626;">${client.scheduling_link}</a></p>`;
  }

  html += `
<p>Looking forward to getting started!</p>
<p>Best,<br/>
Arturo Natella<br/>
<span style="color: #666;">Amaru LLC</span><br/>
<span style="color: #666;">arturo@goamaru.com</span></p>
</div>`;

  return html;
}

/**
 * POST /api/clients/:id/onboarding-email — Draft or send an onboarding email.
 * Body: { action: "draft" | "send", custom_body?: string }
 * Drafts by default. If action is "send", creates and immediately sends.
 */
export async function POST(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    const [client] = await query<Client>(`SELECT * FROM clients WHERE id = $1`, [id]);
    if (!client) {
      return NextResponse.json({ error: "Client not found" }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));
    const action = body.action || "draft";

    const emailBody = body.custom_body || buildOnboardingEmailBody(client);
    const emailHtmlBody = body.custom_body ? undefined : buildOnboardingEmailHtml(client);
    const subject = `Welcome to Amaru — Getting Started, ${client.name.split(" ")[0]}`;
    const agreement = generateAgreementDocument({
      client,
      templateId: "coaching",
      scopeOfWork: body.scope_of_work,
      fees: body.fees,
      filename: body.agreement_filename,
    });

    // Create draft
    const { draftId } = await createDraft({
      to: client.email,
      subject,
      body: emailBody,
      htmlBody: emailHtmlBody,
      attachments: [
        {
          filename: agreement.filename,
          mimeType: DOCX_MIME_TYPE,
          content: agreement.buffer,
        },
      ],
    });

    if (action === "send") {
      const result = await sendDraft(draftId);
      try {
        await rememberEmailRecipients([`${client.name} <${client.email}>`]);
      } catch (contactError) {
        console.error("[clients/onboarding-email] Failed to save recipients:", contactError);
      }
      await query(
        `UPDATE clients SET onboarding_email_sent_at = NOW(), status = CASE WHEN status IN ('prospect', 'onboarding') THEN 'onboarding' ELSE status END WHERE id = $1`,
        [id]
      );
      return NextResponse.json({ sent: true, messageId: result.id, threadId: result.threadId });
    }

    // Just draft
    await query(
      `UPDATE clients SET status = CASE WHEN status = 'prospect' THEN 'onboarding' ELSE status END WHERE id = $1`,
      [id]
    );
    return NextResponse.json({
      drafted: true,
      draftId,
      subject,
      preview: buildOnboardingEmailBody(client),
    });
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[onboarding-email] Error:", errorForLog(error));
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}
