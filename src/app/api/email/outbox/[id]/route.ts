import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  cancelEmailOutboxItem,
  retryEmailOutboxItem,
  sendEmailOutboxItemNow,
} from "@/lib/email-outbox";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await params;
    const { action } = await req.json();

    if (!id?.trim()) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }

    if (action === "cancel") {
      // Cancelled now or before: the same answer, so a lost one can be asked again.
      const item = await cancelEmailOutboxItem(id);
      if (item?.status !== "cancelled") {
        return NextResponse.json(
          { error: "Email can no longer be cancelled", status: item?.status ?? null },
          { status: 409 }
        );
      }
      return NextResponse.json(item);
    }

    if (action === "send_now") {
      const item = await sendEmailOutboxItemNow(id);
      if (!item) {
        return NextResponse.json(
          { error: "Email can no longer be sent immediately" },
          { status: 409 }
        );
      }
      return NextResponse.json(item);
    }

    if (action === "retry") {
      const item = await retryEmailOutboxItem(id);
      if (!item) {
        return NextResponse.json(
          { error: "Email cannot be retried" },
          { status: 409 }
        );
      }
      return NextResponse.json(item);
    }

    return NextResponse.json(
      { error: "Unsupported action" },
      { status: 400 }
    );
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to update scheduled email",
      },
      { status: 500 }
    );
  }
}
