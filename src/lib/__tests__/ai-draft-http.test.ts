import { describe, expect, it, vi } from "vitest";
import { draftNoticeHeaders, readDraftResponse } from "@/lib/ai-draft-http";

function streamedResponse(
  chunks: string[],
  headers: Record<string, string> = {}
): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/plain; charset=utf-8", ...headers } }
  );
}

describe("readDraftResponse", () => {
  it("reports streamed text as it arrives and returns the whole draft", async () => {
    const onProgress = vi.fn();

    const result = await readDraftResponse(
      streamedResponse(["Hi Maya,\n\n", "Thanks for the update."]),
      onProgress
    );

    expect(onProgress.mock.calls).toEqual([
      ["Hi Maya,\n\n"],
      ["Hi Maya,\n\nThanks for the update."],
    ]);
    expect(result).toEqual({
      draft: "Hi Maya,\n\nThanks for the update.",
      hold: null,
      notice: null,
    });
  });

  it("returns the holds that were created alongside a buffered draft", async () => {
    const response = Response.json({
      draft: "Hi Maya,\n\nI'm holding three times.",
      hold: {
        id: "hold-1",
        status: "pending",
        proposedTimes: [{}, {}, {}],
        expiresAt: "2026-09-25T16:00:00.000Z",
      },
      meetingType: { id: "strategy-meeting", name: "Strategy meeting", durationMinutes: 60 },
    });

    await expect(readDraftResponse(response)).resolves.toEqual({
      draft: "Hi Maya,\n\nI'm holding three times.",
      hold: {
        id: "hold-1",
        meetingTypeName: "Strategy meeting",
        durationMinutes: 60,
        proposedCount: 3,
        expiresAt: "2026-09-25T16:00:00.000Z",
      },
      notice: null,
    });
  });

  it("reads the outro of a held draft", async () => {
    const body = { draft: "Hi\n\nTue\n\nBye", hold: { id: "h", proposedTimes: [{}, {}] }, meetingType: { name: "Call", durationMinutes: 30 } };
    const held = await readDraftResponse(Response.json({ ...body, emailIntro: "Hi", emailOffer: "Tue", emailOutro: "Bye" }));
    expect(held).toMatchObject({ emailIntro: "Hi", emailOffer: "Tue", emailOutro: "Bye" });
    const bare = await readDraftResponse(Response.json({ ...body, emailIntro: "Hi", emailOutro: "Bye" }));
    expect(bare.emailOutro).toBeUndefined();
    const empty = await readDraftResponse(Response.json({ ...body, emailIntro: "Hi", emailOffer: "Tue", emailOutro: "" }));
    expect(empty.emailOutro).toBe("");
    const today = await readDraftResponse(Response.json({ ...body, emailIntro: "Hi", emailOffer: "Tue" }));
    expect(today.emailOutro).toBeUndefined();
  });

  it("carries a notice about holds that could not be created through the response header", async () => {
    const notice =
      "No holds were created — only 2 open days 3–7 business days out.";

    const result = await readDraftResponse(
      streamedResponse(["Hi Maya,"], draftNoticeHeaders(notice))
    );

    expect(result.notice).toBe(notice);
  });

  it("throws the server's error message", async () => {
    const response = Response.json(
      { error: "Assistant backend unavailable" },
      { status: 500 }
    );

    await expect(readDraftResponse(response)).rejects.toThrow(
      "Assistant backend unavailable"
    );
  });

  it("refuses an empty draft rather than returning nothing to write", async () => {
    await expect(
      readDraftResponse(streamedResponse(["  \n"]))
    ).rejects.toThrow("The AI returned an empty reply");
  });
});
