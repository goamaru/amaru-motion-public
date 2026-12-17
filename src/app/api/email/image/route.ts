import { lookup } from "node:dns/promises";
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { isBlockedImageAddress, parseRemoteImageUrl } from "@/lib/remote-image-url";

export const dynamic = "force-dynamic";

/** Enough for a newsletter header; well short of letting mail stream anything. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

/**
 * Every hop is checked, not just the first. A sender only has to publish an
 * innocuous URL that redirects to somewhere internal, and the address that
 * matters is the one at the end of the chain.
 */
async function assertReachable(url: URL): Promise<void> {
  const addresses = await lookup(url.hostname, { all: true });
  if (addresses.length === 0) {
    throw new Error("Image host does not resolve.");
  }
  if (addresses.some((entry) => isBlockedImageAddress(entry.address))) {
    throw new Error("Image host resolves to a private address.");
  }
}

async function fetchImage(start: URL): Promise<Response> {
  let target = start;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    await assertReachable(target);

    const response = await fetch(target, {
      /* Handled by hand so each hop can be checked before it is followed. */
      redirect: "manual",
      /* Nothing of the reader's travels with this: no cookies, no session, and
         no Referer telling the sender which message was open. */
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: {
        accept: "image/*",
        "user-agent": "Motion-Mail-Image-Proxy",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (response.status < 300 || response.status >= 400) return response;

    const location = response.headers.get("location");
    if (!location) return response;

    const next = parseRemoteImageUrl(new URL(location, target).toString());
    if (!next) throw new Error("Image redirect leaves the web.");
    target = next;
  }

  throw new Error("Image redirected too many times.");
}

/**
 * GET /api/email/image?url=… — fetch a sender's image on the reader's behalf.
 *
 * Remote images used to load straight from the sender's server, which handed
 * them the reader's IP address and the moment the message was opened. That is
 * precisely what a tracking pixel exists to collect. Fetching from here means
 * the sender sees Motion instead.
 */
export async function GET(request: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  const raw = request.nextUrl.searchParams.get("url");
  const target = raw ? parseRemoteImageUrl(raw) : null;
  if (!target) {
    return NextResponse.json({ error: "Unsupported image URL" }, { status: 400 });
  }

  try {
    const response = await fetchImage(target);
    if (!response.ok || !response.body) {
      return NextResponse.json(
        { error: "Image could not be loaded" },
        { status: 502 }
      );
    }

    /* Senders control what they serve, so only actual images come back. A
       proxy that returns whatever it was handed is a way to serve arbitrary
       content from Motion's own origin. */
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("image/")) {
      return NextResponse.json(
        { error: "That URL is not an image" },
        { status: 415 }
      );
    }

    const declaredLength = Number(response.headers.get("content-length") ?? "0");
    if (declaredLength > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: "Image is too large" }, { status: 413 });
    }

    /* Buffered rather than streamed, because a missing or dishonest
       Content-Length would otherwise let a sender stream without limit. */
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: "Image is too large" }, { status: 413 });
    }

    return new NextResponse(bytes, {
      headers: {
        "content-type": contentType,
        "content-length": String(bytes.length),
        /* Private: this is one reader's mail, not a shared asset. Caching it
           also means a repeat view does not re-ping the sender. */
        "cache-control": "private, max-age=3600",
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    /* Deliberately vague to the caller: whether a host resolves internally is
       itself worth not confirming. The detail goes to the log. */
    console.warn(
      `[email-image] Refused or failed to proxy ${target.hostname}:`,
      error instanceof Error ? error.message : error
    );
    return NextResponse.json({ error: "Image could not be loaded" }, { status: 502 });
  }
}
