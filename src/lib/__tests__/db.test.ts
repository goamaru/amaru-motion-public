import { describe, it, expect } from "vitest";
import { resolveDatabaseUrl } from "@/lib/db";

// The app, the openclaw install script, and Vercel (Production + Preview) all
// read DATABASE_URL. A local .env.local historically supplied the same string
// under MOTION_DB_URL, which nothing read — so pg fell back to localhost:5432
// and every DB-backed path failed with ECONNREFUSED. resolveDatabaseUrl accepts
// either name, with DATABASE_URL authoritative so production is never affected.
describe("resolveDatabaseUrl", () => {
  it("prefers DATABASE_URL when both are set (production stays on DATABASE_URL)", () => {
    expect(
      resolveDatabaseUrl({
        DATABASE_URL: "postgres://canonical/db",
        MOTION_DB_URL: "postgres://legacy/db",
      })
    ).toBe("postgres://canonical/db");
  });

  it("falls back to MOTION_DB_URL when DATABASE_URL is absent", () => {
    expect(
      resolveDatabaseUrl({ MOTION_DB_URL: "postgres://legacy/db" })
    ).toBe("postgres://legacy/db");
  });

  it("falls back to MOTION_DB_URL when DATABASE_URL is present but empty", () => {
    expect(
      resolveDatabaseUrl({
        DATABASE_URL: "",
        MOTION_DB_URL: "postgres://legacy/db",
      })
    ).toBe("postgres://legacy/db");
  });

  it("returns undefined when neither is set (pg then uses its own defaults)", () => {
    expect(resolveDatabaseUrl({})).toBeUndefined();
  });
});
