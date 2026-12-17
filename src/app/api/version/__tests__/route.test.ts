import { afterEach, describe, expect, it, vi } from "vitest";

/* GET /api/version: which build is answering, by the stamp next.config.ts gives every build. An open window compares
   it with its own stamp to learn that a newer one went live. */

import { GET } from "../route";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/version", () => {
  it("names the build that answered", async () => {
    vi.stubEnv("NEXT_PUBLIC_MOTION_BUILD", "dpl_live");

    expect(await GET().json()).toEqual({ id: "dpl_live" });
  });

  it("names none where builds carry no stamp, as on a laptop", async () => {
    vi.stubEnv("NEXT_PUBLIC_MOTION_BUILD", "");

    expect(await GET().json()).toEqual({ id: null });
  });

  it("is never answered from a cache", () => {
    expect(GET().headers.get("cache-control")).toBe("no-store");
  });
});
