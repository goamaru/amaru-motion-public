import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  deleteEmailContact,
  searchEmailContacts,
  updateEmailContact,
} from "@/lib/email-contacts";
import { errorForLog } from "@/lib/log-error";

function isLikelyEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const query = req.nextUrl.searchParams.get("q") ?? "";
    const limitParam = Number(req.nextUrl.searchParams.get("limit") ?? "8");
    const limit = Number.isFinite(limitParam)
      ? Math.min(Math.max(limitParam, 1), 20)
      : 8;

    const suggestions = await searchEmailContacts(query, limit);
    return NextResponse.json(suggestions);
  } catch (error) {
    console.error("[api/email/contacts] GET error:", errorForLog(error));
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to search contacts" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = (await req.json()) as {
      email?: string;
      nextEmail?: string;
      displayName?: string | null;
    };

    const email = body.email?.trim() ?? "";
    const nextEmail = body.nextEmail?.trim() ?? "";
    const displayName = body.displayName ?? null;

    if (!email || !nextEmail) {
      return NextResponse.json({ error: "Current and new email are required" }, { status: 400 });
    }

    if (!isLikelyEmail(nextEmail)) {
      return NextResponse.json({ error: "Enter a valid email address" }, { status: 400 });
    }

    const updated = await updateEmailContact(email, nextEmail, displayName);
    if (!updated) {
      return NextResponse.json({ error: "Saved contact not found" }, { status: 404 });
    }

    return NextResponse.json(updated);
  } catch (error) {
    console.error("[api/email/contacts] PATCH error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to update contact" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = (await req.json()) as { email?: string };
    const email = body.email?.trim() ?? "";

    if (!email) {
      return NextResponse.json({ error: "Email is required" }, { status: 400 });
    }

    const deleted = await deleteEmailContact(email);
    if (!deleted) {
      return NextResponse.json({ error: "Saved contact not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[api/email/contacts] DELETE error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to delete contact" },
      { status: 500 }
    );
  }
}
