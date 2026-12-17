import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db", () => ({ pool: { query: vi.fn() } }));
vi.mock("../google-gmail", () => ({ invalidateGmailTokenCache: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("AUTH_TRUST_HOST", undefined);
  vi.stubEnv("AUTH_URL", undefined);
  vi.stubEnv("NEXTAUTH_URL", undefined);
  vi.stubEnv("AUTH_SECRET", "test-only-auth-secret-at-least-32-characters");
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-google-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-google-secret");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function getProviders(origin: string) {
  const { handlers } = await import("../auth");
  return handlers.GET(new NextRequest(`${origin}/api/auth/providers`));
}

describe("authentication host trust", () => {
  it.each([
    ["preview", "https://motion-preview.vercel.app"],
    ["production", "https://motion.goamaru.com"],
  ])("allows Google sign-in discovery on Vercel %s", async (environment, origin) => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", environment);

    const response = await getProviders(origin);

    expect(response.status).toBe(200);
    expect((await response.json()).google.callbackUrl).toBe(
      `${origin}/api/auth/callback/google`
    );
  });

  it("still rejects an untrusted production host outside Vercel", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await getProviders("https://untrusted.example");

    expect(response.status).toBe(500);
    expect(error.mock.calls.flat().join(" ")).toContain("UntrustedHost");
  });

  it("honors explicit host trust for a configured self-hosted proxy", async () => {
    vi.stubEnv("AUTH_TRUST_HOST", "true");

    const response = await getProviders("https://motion.example");

    expect(response.status).toBe(200);
  });

  it("supports local development without the Vercel environment", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const response = await getProviders("http://localhost:3000");

    expect(response.status).toBe(200);
  });
});
