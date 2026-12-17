import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { query, getDatabaseErrorMessage, isDatabaseUnavailableError } from "@/lib/db";
import type { Client, CreateClientInput } from "@/lib/types";

/**
 * GET /api/clients — List all clients, optionally filtered by status.
 */
export async function GET(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const status = req.nextUrl.searchParams.get("status");
    const clients = status
      ? await query<Client>(
          `SELECT * FROM clients WHERE status = $1 ORDER BY created_at DESC`,
          [status]
        )
      : await query<Client>(
          `SELECT * FROM clients ORDER BY created_at DESC`
        );

    return NextResponse.json(clients);
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}

/**
 * POST /api/clients — Create a new client.
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body: CreateClientInput = await req.json();

    if (!body.name?.trim()) {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }
    if (!body.email?.trim()) {
      return NextResponse.json({ error: "email is required" }, { status: 400 });
    }

    const [client] = await query<Client>(
      `INSERT INTO clients (name, email, address, package, invoice_link, scheduling_link, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        body.name.trim(),
        body.email.trim(),
        body.address?.trim() || null,
        body.package?.trim() || null,
        body.invoice_link?.trim() || null,
        body.scheduling_link?.trim() || null,
        body.notes?.trim() || null,
      ]
    );

    return NextResponse.json(client, { status: 201 });
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[clients] POST error:", error);
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}
