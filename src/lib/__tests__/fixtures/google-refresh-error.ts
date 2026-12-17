/**
 * A failed refresh of someone's Google sign-in, shaped as Google's client
 * (gaxios 7) throws it. The error carries its request, and the request's body
 * holds the user's refresh token: in `config.data`, again in `config.body`, and
 * once more through `response.config`. Logging the whole error prints it.
 */
export function failedTokenRefresh(refreshToken: string, status = 503, message = "backendError"): Error {
  const redacted = "<<REDACTED> - See `errorRedactor` option in `gaxios` for configuration>.";
  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: "motion.apps.googleusercontent.com",
    client_secret: redacted,
    grant_type: redacted,
  });
  const config = { method: "POST", url: new URL("https://oauth2.googleapis.com/token"), data: body, body };
  return Object.assign(new Error(message), {
    config,
    response: { status, data: { error: message }, config },
    status,
    code: status,
  });
}
