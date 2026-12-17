import { readFileSync } from "node:fs";
import { join } from "node:path";
import PizZip from "pizzip";

export const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const TEMPLATES_DIR = join(process.cwd(), "templates");
const TEMPLATE_FILES: Record<string, string> = {
  coaching: "coaching-agreement-template.docx",
  recruiting: "recruiting-agreement.docx",
  aifsg: "aifsg-agreement.docx",
};

interface AgreementClient {
  name: string;
  email: string;
  package?: string | null;
}

interface GenerateAgreementOptions {
  client: AgreementClient;
  templateId?: string;
  scopeOfWork?: string;
  fees?: string;
  endDate?: string;
  filename?: string;
}

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function calculateEndDate(startDate: Date, packageType?: string | null): Date {
  const end = new Date(startDate);
  end.setMonth(end.getMonth() + (packageType?.toLowerCase().includes("6") ? 6 : 3));
  return end;
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function safeFilename(value: string): string {
  return value.replace(/[\r\n/"\\]/g, " ").trim() || "Client Agreement.docx";
}

export function generateAgreementDocument({
  client,
  templateId = "coaching",
  scopeOfWork = "Career coaching sessions as outlined in the proposal.",
  fees = "As outlined in the invoice provided separately.",
  endDate,
  filename,
}: GenerateAgreementOptions): { buffer: Buffer; filename: string } {
  const templateFile = TEMPLATE_FILES[templateId] ?? TEMPLATE_FILES.coaching;
  const templatePath = join(TEMPLATES_DIR, templateFile);

  let templateBuffer: Buffer;
  try {
    templateBuffer = readFileSync(templatePath);
  } catch {
    throw new Error(`Agreement template not found: ${templateFile}`);
  }

  const zip = new PizZip(templateBuffer);
  const documentXml = zip.file("word/document.xml")?.asText();
  if (!documentXml) throw new Error("Invalid agreement template format");

  const today = new Date();
  const resolvedEndDate = endDate
    ? new Date(endDate)
    : calculateEndDate(today, client.package);
  const clientName = escapeXmlText(client.name);
  const clientEmail = escapeXmlText(client.email);
  let filledXml = documentXml;

  if (templateId === "recruiting") {
    filledXml = filledXml.replace(/\(DATE\)/g, formatDate(today));
    filledXml = filledXml.replace(/\[Legal Name\]/g, clientName);
    filledXml = filledXml.replace(/\[INSERT DURATION\]/g, "ninety (90) days");
    const noticeIndex = filledXml.indexOf(">Email:<");
    if (noticeIndex > -1) {
      filledXml = filledXml.replace(/>Email:</, `>Email: ${clientEmail}<`);
    }
  } else {
    filledXml = filledXml.replace(/October 16, 2023/g, formatDate(today));
    filledXml = filledXml.replace(
      /Consultant\u201d\) and <\/w:t>/,
      `Consultant\u201d) and ${clientName}</w:t>`
    );
    filledXml = filledXml.replace(
      /until <\/w:t>/,
      `until ${formatDate(resolvedEndDate)}</w:t>`
    );

    const clientNoticeIndex = filledXml.indexOf("If to the Client:");
    if (clientNoticeIndex > -1) {
      const emailFieldIndex = filledXml.indexOf(">Email:<", clientNoticeIndex);
      if (emailFieldIndex > -1) {
        filledXml = filledXml.replace(/>Email:</, `>Email: ${clientEmail}<`);
      }
    }

    filledXml = filledXml.replace(/\[Name\]/g, clientName);
    filledXml = filledXml.replace(
      /\[Description of Services to be set forth\]/g,
      escapeXmlText(scopeOfWork)
    );
    filledXml = filledXml.replace(
      /\[Fees and billing to be set forth\.\]/g,
      escapeXmlText(fees)
    );
  }

  zip.file("word/document.xml", filledXml);

  return {
    buffer: zip.generate({ type: "nodebuffer" }),
    filename: safeFilename(filename ?? `Coaching Agreement - ${client.name}.docx`),
  };
}
