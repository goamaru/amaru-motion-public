import { auth, signIn } from "@/lib/auth";
import { GoogleReauthSubmit } from "@/components/google-reauth-submit";
import Image from "next/image";
import { redirect } from "next/navigation";

type LoginPageProps = {
  searchParams?: Promise<{
    google_reauth?: string | string[];
    returnTo?: string | string[];
    error?: string | string[];
  }>;
};

function authErrorMessage(code: string): string {
  if (code === "AccessDenied") {
    return "Access denied — only @goamaru.com Google accounts can sign in.";
  }
  return `Sign-in failed (${code}). Please try again.`;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = (await searchParams) ?? {};
  const googleReauth = firstParam(params.google_reauth) === "1";
  const authError = firstParam(params.error);
  const requestedReturnTo = firstParam(params.returnTo);
  const returnTo =
    requestedReturnTo && requestedReturnTo.startsWith("/")
      ? requestedReturnTo
      : "/";

  const session = await auth();
  if (session?.user && !googleReauth) {
    redirect("/");
  }

  return (
    <div className="motion-login">
      <div className="motion-login-card space-y-8">
        {/* Logo / Brand */}
        <div className="text-center space-y-3">
          <Image src="/amaru-logo.svg" width={42} height={42} alt="" className="mx-auto mb-5" />
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">
            Amaru <span className="text-[#DC2626]">Motion</span>
          </h1>
          <p className="text-sm text-muted-foreground">
            {googleReauth
              ? "Refreshing Google permissions for Gmail actions"
              : "Your day, with room to focus."}
          </p>
        </div>

        {authError && (
          <p
            role="alert"
            className="rounded-xl border border-[#DC2626]/40 bg-[#DC2626]/10 px-4 py-3 text-center text-sm text-[var(--red)]"
          >
            {authErrorMessage(authError)}
          </p>
        )}

        {/* Sign in */}
        <form
          action={async () => {
            "use server";
            await signIn(
              "google",
              { redirectTo: returnTo },
              googleReauth
                ? {
                    prompt: "consent",
                    access_type: "offline",
                    include_granted_scopes: "true",
                  }
                : undefined
            );
          }}
        >
          {googleReauth && <GoogleReauthSubmit />}
          <button
            type="submit"
            className="flex w-full items-center justify-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24">
              <path
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
                fill="#4285F4"
              />
              <path
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                fill="#34A853"
              />
              <path
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                fill="#FBBC05"
              />
              <path
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                fill="#EA4335"
              />
            </svg>
            {googleReauth ? "Continue With Google" : "Sign in with Google"}
          </button>
        </form>

        <p className="text-center text-xs text-muted-foreground">
          {googleReauth
            ? "If the redirect does not start automatically, use the button above."
            : "Calendar, Gmail, and AI — all in one place."}
        </p>
      </div>
    </div>
  );
}
