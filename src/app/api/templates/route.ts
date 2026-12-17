import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  listTemplates,
  createTemplate,
  TemplateValidationError,
  TemplateNameConflictError,
} from "@/lib/email-templates";

/**
 * GET /api/templates — List all templates, newest-updated first.
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const templates = await listTemplates();
    return NextResponse.json(templates);
  } catch (error) {
    console.error("Failed to list templates:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to list templates",
      },
      { status: 500 }
    );
  }
}

/**
 * POST /api/templates — Create a template.
 * Body: { name, subject, body }
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;
  try {
    const body = await req.json();
    const template = await createTemplate({
      name: typeof body.name === "string" ? body.name : "",
      subject: typeof body.subject === "string" ? body.subject : "",
      body: typeof body.body === "string" ? body.body : "",
    });
    return NextResponse.json(template, { status: 201 });
  } catch (error) {
    if (error instanceof TemplateValidationError) {
      return NextResponse.json(
        { error: error.message, field: error.field },
        { status: 400 }
      );
    }
    if (error instanceof TemplateNameConflictError) {
      return NextResponse.json(
        { error: error.message, field: "name" },
        { status: 409 }
      );
    }
    console.error("Failed to create template:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to create template",
      },
      { status: 500 }
    );
  }
}
