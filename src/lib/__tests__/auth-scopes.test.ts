import { describe, expect, it, vi } from "vitest";

type GoogleOptions = { authorization: { params: { scope: string } } };
const captured = vi.hoisted(() => ({ providers: [] as Array<{ id: string; options: GoogleOptions }> }));
// Capture the configuration Auth.js is given; signing in itself is Auth.js's to test.
vi.mock("next-auth", () => ({
  default: (config: { providers: typeof captured.providers }) => {
    captured.providers = config.providers;
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
  },
}));
vi.mock("next-auth/providers/google", () => ({
  default: (options: GoogleOptions) => ({ id: "google", options }),
}));
vi.mock("@auth/pg-adapter", () => ({ default: () => ({}) }));
vi.mock("../db", () => ({ pool: {}, query: vi.fn() }));
vi.mock("../google-gmail", () => ({ invalidateGmailTokenCache: vi.fn() }));

import "../auth";
import { OTHER_CONTACTS_SCOPE, SAVED_CONTACTS_SCOPE } from "../google-contacts";

describe("Google sign-in", () => {
  it("asks for every contact list the mail search reads, so Reconnect Google turns it on", () => {
    const google = captured.providers.find((provider) => provider.id === "google");
    expect(google?.options.authorization.params.scope.split(" ")).toEqual(
      expect.arrayContaining([OTHER_CONTACTS_SCOPE, SAVED_CONTACTS_SCOPE]),
    );
  });
});
