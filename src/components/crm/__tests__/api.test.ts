import { afterEach, describe, expect, it, vi } from "vitest";
import { crmApi } from "../api";

/* What a screen is told when the CRM's request fails: the server's own words
   and the boxes it refused, or, when something other than the CRM answered,
   one plain line. */

const answer = (response: Response) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );
afterEach(() => vi.unstubAllGlobals());

describe("A failed CRM request", () => {
  it("says Motion couldn't reach the CRM when a gateway's page comes back instead", async () => {
    answer(
      new Response("<html><body><h1>504 Gateway Time-out</h1></body></html>", {
        status: 504,
        headers: { "Content-Type": "text/html" },
      }),
    );
    const unreached = {
      message: "Motion couldn't reach the CRM. Try again.",
      fields: [],
    };
    await expect(
      crmApi("records/deals", { name: "Acme pilot" }),
    ).rejects.toMatchObject(unreached);
    // A page that says it worked is no answer either.
    answer(new Response("<html>Sign in</html>", { status: 200 }));
    await expect(crmApi("board")).rejects.toMatchObject(unreached);
  });
  it("carries the server's words and the boxes it refused", async () => {
    answer(
      Response.json(
        {
          error: "Check Currency: use three letters, like USD.",
          fields: ["currency"],
        },
        { status: 400 },
      ),
    );
    await expect(
      crmApi("records/deals", { name: "Acme pilot", currency: "US" }),
    ).rejects.toMatchObject({
      message: "Check Currency: use three letters, like USD.",
      fields: ["currency"],
    });
    // A refusal that names no box carries none.
    answer(Response.json({ error: "Choose a record." }, { status: 400 }));
    await expect(crmApi("records/deals/x", {}, "PATCH")).rejects.toMatchObject({
      message: "Choose a record.",
      fields: [],
    });
  });
  it("lets a request that was called off say so", async () => {
    const stopped = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => {
          stopped.abort();
          throw new DOMException("The operation was aborted.", "AbortError");
        },
      })),
    );
    await expect(
      crmApi("board", undefined, undefined, stopped.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
