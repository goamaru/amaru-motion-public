import { NextResponse } from "next/server";
import { createPwaIconResponse } from "@/lib/pwa-icon";

export const runtime = "edge";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ size: string }> }
) {
  const { size } = await params;
  const numericSize = Number(size);

  if (![192, 512].includes(numericSize)) {
    return NextResponse.json({ error: "Unsupported icon size" }, { status: 404 });
  }

  return createPwaIconResponse(numericSize);
}
