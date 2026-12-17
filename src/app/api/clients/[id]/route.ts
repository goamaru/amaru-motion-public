import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { query, getDatabaseErrorMessage, isDatabaseUnavailableError } from "@/lib/db";
import type { Client } from "@/lib/types";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/clients/:id — Get a single client.
 */
export async function GET(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    const [client] = await query<Client>(`SELECT * FROM clients WHERE id = $1`, [id]);
    if (!client) {
      return NextResponse.json({ error: "Client not found" }, { status: 404 });
    }
    return NextResponse.json(client);
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}

/**
 * PATCH /api/clients/:id — Update a client.
 */
export async function PATCH(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    const body = await req.json();

    // Build dynamic SET clause from provided fields
    const allowedFields = [
      "name", "email", "address", "package", "invoice_link",
      "scheduling_link", "notes", "status",
    ];
    const updates: string[] = [];
    const values: unknown[] = [];
    let paramIdx = 1;

    for (const field of allowedFields) {
      if (field in body) {
        updates.push(`${field} = $${paramIdx}`);
        values.push(body[field]);
        paramIdx++;
      }
    }

    if (updates.length === 0) {
      return NextResponse.json({ error: "No fields to update" }, { status: 400 });
    }

    values.push(id);
    const [updated] = await query<Client>(
      `UPDATE clients SET ${updates.join(", ")}, updated_at = NOW() WHERE id = $${paramIdx} RETURNING *`,
      values
    );

    if (!updated) {
      return NextResponse.json({ error: "Client not found" }, { status: 404 });
    }

    return NextResponse.json(updated);
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[clients] PATCH error:", error);
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}

/**
 * DELETE /api/clients/:id — Delete a client.
 */
export async function DELETE(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    const [client] = await query<Client>(`DELETE FROM clients WHERE id = $1 RETURNING id`, [id]);
    if (!client) {
      return NextResponse.json({ error: "Client not found" }, { status: 404 });
    }
    return NextResponse.json({ deleted: true });
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}
