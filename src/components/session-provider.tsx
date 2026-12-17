"use client";

import { SessionProvider as NextAuthSessionProvider } from "next-auth/react";

/**
 * Wraps NextAuth SessionProvider. When bypassAuth is true (DEV_BYPASS_AUTH=true),
 * disables refetch to suppress ClientFetchError console noise.
 */
export function SessionProvider({
  children,
  bypassAuth = false,
}: {
  children: React.ReactNode;
  bypassAuth?: boolean;
}) {
  return (
    <NextAuthSessionProvider
      refetchInterval={bypassAuth ? 0 : undefined}
      refetchOnWindowFocus={!bypassAuth}
    >
      {children}
    </NextAuthSessionProvider>
  );
}
