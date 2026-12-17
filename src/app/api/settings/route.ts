import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { getAllSettings, updateSettings } from "@/lib/settings";
import { hostedSettings, isLocalMlxUpdate } from "@/lib/hosted-assistant-settings";

/**
 * GET /api/settings — Get all settings grouped by category.
 * Secret values are masked (last 4 chars visible).
 */
export async function GET() {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const settings = await getAllSettings(false);
    return NextResponse.json(hostedSettings(settings));
  } catch (error) {
    console.error("Failed to load settings:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load settings" },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/settings — Batch update settings.
 * Body: { updates: [{ key, value }] }
 */
export async function PUT(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { updates } = await req.json();

    if (!Array.isArray(updates)) {
      return NextResponse.json(
        { error: "updates must be an array of { key, value }" },
        { status: 400 }
      );
    }

    for (const u of updates) {
      if (!u.key || typeof u.key !== "string") {
        return NextResponse.json(
          { error: "Each update must have a string key" },
          { status: 400 }
        );
      }
      if (isLocalMlxUpdate(u.key, u.value)) {
        return NextResponse.json({ error: "MLX belongs to local Motion. Use openai for hosted KITT." }, { status: 400 });
      }
    }

    await updateSettings(updates);
    const settings = await getAllSettings(false);
    return NextResponse.json(hostedSettings(settings));
  } catch (error) {
    console.error("Failed to update settings:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to update settings" },
      { status: 500 }
    );
  }
}
