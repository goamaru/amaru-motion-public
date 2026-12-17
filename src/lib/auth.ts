import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import PostgresAdapter from "@auth/pg-adapter";
import { pool } from "./db";
import { invalidateGmailTokenCache } from "./google-gmail";
import { ALLOWED_EMAIL_DOMAIN, isAllowedSignInEmail } from "./auth-allowlist";

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PostgresAdapter(pool),
  debug: process.env.NODE_ENV !== "production",
  // Vercel supplies trusted proxy headers for both preview and production.
  // An explicit false here would disable Auth.js platform auto-detection.
  trustHost:
    process.env.VERCEL === "1" ||
    process.env.AUTH_TRUST_HOST === "true" ||
    process.env.NODE_ENV !== "production",
  providers: [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      authorization: {
        params: {
          scope: [
            "openid",
            "email",
            "profile",
            "https://www.googleapis.com/auth/calendar",
            "https://www.googleapis.com/auth/calendar.events",
            "https://www.googleapis.com/auth/gmail.readonly",
            "https://www.googleapis.com/auth/gmail.modify",
            "https://www.googleapis.com/auth/gmail.send",
            "https://www.googleapis.com/auth/gmail.compose",
            // Read-only, so mail search can match part of a contact's name
            // (google-contacts.ts). Added after people had signed in: each
            // gets it on their next Reconnect Google, and goes without until.
            "https://www.googleapis.com/auth/contacts.readonly",
            "https://www.googleapis.com/auth/contacts.other.readonly",
          ].join(" "),
          access_type: "offline",
          prompt: "consent",
        },
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account, profile }) {
      const email = user.email ?? profile?.email;
      if (!isAllowedSignInEmail(email)) {
        console.warn(
          `[auth] Sign-in rejected for ${email ?? "<no email>"}: only @${ALLOWED_EMAIL_DOMAIN} accounts may sign in.`
        );
        return false;
      }

      if (account?.provider !== "google" || !account.providerAccountId) {
        return true;
      }

      await pool.query(
        `UPDATE accounts
         SET access_token = $1,
             refresh_token = COALESCE($2, refresh_token),
             expires_at = $3,
             scope = $4,
             id_token = $5,
             token_type = $6,
             session_state = $7
         WHERE provider = $8
           AND "providerAccountId" = $9`,
        [
          account.access_token ?? null,
          account.refresh_token ?? null,
          account.expires_at ?? null,
          account.scope ?? null,
          account.id_token ?? null,
          account.token_type ?? null,
          account.session_state ?? null,
          account.provider,
          account.providerAccountId,
        ]
      );
      invalidateGmailTokenCache();

      return true;
    },

    async session({ session, user }) {
      if (session.user) {
        session.user.id = user.id;
      }
      return session;
    },
  },
  pages: {
    signIn: "/login",
    error: "/login",
  },
});
