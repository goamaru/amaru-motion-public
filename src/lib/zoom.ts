import { getSetting } from "./settings";

const ZOOM_TOKEN_URL = "https://zoom.us/oauth/token";
const ZOOM_API_BASE = "https://api.zoom.us/v2";

export class ZoomConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZoomConfigurationError";
  }
}

async function getZoomCredentials() {
  const [accountId, clientId, clientSecret] = await Promise.all([
    getSetting("zoom_account_id"),
    getSetting("zoom_client_id"),
    getSetting("zoom_client_secret"),
  ]);

  if (!accountId || !clientId || !clientSecret) {
    throw new ZoomConfigurationError(
      "Zoom is not configured. Add the Zoom Account ID, Client ID, and Client Secret in Settings."
    );
  }

  return { accountId, clientId, clientSecret };
}

export async function isZoomConfigured(): Promise<boolean> {
  try {
    await getZoomCredentials();
    return true;
  } catch (error) {
    if (error instanceof ZoomConfigurationError) {
      return false;
    }
    throw error;
  }
}

async function getZoomAccessToken(): Promise<string> {
  const { accountId, clientId, clientSecret } = await getZoomCredentials();
  const body = new URLSearchParams({
    grant_type: "account_credentials",
    account_id: accountId,
  });

  const response = await fetch(ZOOM_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
    cache: "no-store",
  });

  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.access_token) {
    const message =
      data?.reason ?? data?.message ?? "Failed to authenticate with Zoom.";
    throw new Error(message);
  }

  return data.access_token as string;
}

async function zoomRequest<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const token = await getZoomAccessToken();
  const response = await fetch(`${ZOOM_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
    cache: "no-store",
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      data?.message ?? data?.reason ?? "Zoom API request failed.";
    throw new Error(message);
  }

  return data as T;
}

function getDurationMinutes(start: string, end: string): number {
  const durationMs = new Date(end).getTime() - new Date(start).getTime();
  return Math.max(15, Math.round(durationMs / 60000));
}

export async function createZoomMeeting(input: {
  topic: string;
  agenda?: string;
  start: string;
  end: string;
  timeZone?: string;
}) {
  const response = await zoomRequest<{
    id: number | string;
    join_url?: string;
    start_url?: string;
  }>("/users/me/meetings", {
    method: "POST",
    body: JSON.stringify({
      topic: input.topic,
      agenda: input.agenda,
      type: 2,
      start_time: new Date(input.start).toISOString(),
      duration: getDurationMinutes(input.start, input.end),
      timezone: input.timeZone,
    }),
  });

  return {
    meetingId: String(response.id),
    joinUrl: response.join_url ?? "",
    startUrl: response.start_url ?? "",
  };
}

export async function updateZoomMeeting(
  meetingId: string,
  input: {
    topic: string;
    agenda?: string;
    start: string;
    end: string;
    timeZone?: string;
  }
) {
  await zoomRequest<void>(`/meetings/${meetingId}`, {
    method: "PATCH",
    body: JSON.stringify({
      topic: input.topic,
      agenda: input.agenda,
      start_time: new Date(input.start).toISOString(),
      duration: getDurationMinutes(input.start, input.end),
      timezone: input.timeZone,
    }),
  });
}

export async function deleteZoomMeeting(meetingId: string) {
  await zoomRequest<void>(`/meetings/${meetingId}`, {
    method: "DELETE",
  });
}
