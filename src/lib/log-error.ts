/**
 * What went wrong, for a log line, without what the error carries: Google's
 * client errors hold their request, and a failed token refresh's request holds
 * the user's refresh token, which a logged error would print.
 */
export function errorForLog(error: unknown): string | { message: string; status?: number; code?: string | number } {
  if (!(error instanceof Error)) return String(error);
  const { status, code } = error as { status?: unknown; code?: unknown };
  return {
    message: error.message,
    ...(typeof status === "number" ? { status } : {}),
    ...(typeof code === "string" || typeof code === "number" ? { code } : {}),
  };
}

/** The error's code, else its status, else "unknown": all a log line may say about it. */
export function errorCodeForLog(error: unknown): string {
  const logged = errorForLog(error);
  if (typeof logged === "string") return "unknown";
  return String(logged.code ?? logged.status ?? "unknown");
}
