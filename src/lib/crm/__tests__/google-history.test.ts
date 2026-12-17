import { describe, expect, it, vi } from "vitest";
const gmail = vi.hoisted(() => ({
  users: {
    history: { list: vi.fn() },
    drafts: { list: vi.fn(), get: vi.fn() },
    messages: { modify: vi.fn() },
  },
}));
// Pacing and quota bookkeeping need the database; here every request goes
// straight through, counted.
const paced = vi.hoisted(() =>
  vi.fn((_signal: AbortSignal, request: () => Promise<unknown>) => request()),
);
vi.mock("@/lib/google-gmail", () => ({ getGmailClient: async () => gmail }));
vi.mock("@/lib/google-calendar", () => ({
  getCalendarClient: async () => ({}),
}));
vi.mock("../sync/quota", () => ({ runCrmGmailRead: paced }));
import { googleSources } from "../sync/google";

describe("Gmail history for the CRM", () => {
  it("passes on new, deleted, trashed and un-spammed mail, not reading, archiving or starring", async () => {
    gmail.users.history.list.mockResolvedValue({
      data: {
        historyId: "120",
        history: [
          { id: "101", messagesAdded: [{ message: { id: "new" } }] },
          {
            id: "102",
            messages: [{ id: "read" }],
            labelsRemoved: [{ message: { id: "read" }, labelIds: ["UNREAD"] }],
          },
          {
            id: "103",
            labelsRemoved: [
              { message: { id: "archived" }, labelIds: ["INBOX"] },
            ],
          },
          {
            id: "104",
            labelsAdded: [{ message: { id: "trashed" }, labelIds: ["TRASH"] }],
          },
          {
            id: "105",
            labelsAdded: [
              { message: { id: "starred" }, labelIds: ["STARRED", "Label_5"] },
            ],
          },
          { id: "106", messagesDeleted: [{ message: { id: "gone" } }] },
          {
            id: "107",
            labelsRemoved: [
              { message: { id: "unspammed" }, labelIds: ["SPAM"] },
            ],
          },
          // Reading a new message later keeps the version it arrived with.
          {
            id: "108",
            labelsRemoved: [{ message: { id: "new" }, labelIds: ["UNREAD"] }],
          },
        ],
      },
    });
    const source = await googleSources(new AbortController().signal);
    expect(await source.history("100", null)).toEqual({
      items: [
        { id: "new", version: "101" },
        { id: "trashed", version: "trashed:104" },
        { id: "gone", version: "106" },
        // Out of Spam by his own hand: downloaded as any change, and marked
        // so the block leaves it where he put it.
        { id: "unspammed", version: "restored:107" },
      ],
      pageToken: null,
      cursor: "120",
    });
  });
  it("marks mail sent to Trash or Spam as needing no download, and a later restore as needing one", async () => {
    gmail.users.history.list.mockResolvedValue({
      data: {
        historyId: "220",
        history: [
          {
            id: "201",
            labelsAdded: [{ message: { id: "spammed" }, labelIds: ["SPAM"] }],
          },
          {
            id: "202",
            labelsAdded: [
              { message: { id: "restored" }, labelIds: ["TRASH"] },
            ],
            labelsRemoved: [
              { message: { id: "restored" }, labelIds: ["INBOX"] },
            ],
          },
          {
            id: "203",
            labelsRemoved: [
              { message: { id: "restored" }, labelIds: ["TRASH"] },
            ],
          },
          // Arrived and went straight to Trash: there is nothing to keep.
          { id: "204", messagesAdded: [{ message: { id: "binned" } }] },
          {
            id: "205",
            labelsAdded: [{ message: { id: "binned" }, labelIds: ["TRASH"] }],
          },
        ],
      },
    });
    const source = await googleSources(new AbortController().signal);
    expect((await source.history("200", null)).items).toEqual([
      { id: "spammed", version: "trashed:201" },
      { id: "restored", version: "restored:203" },
      { id: "binned", version: "trashed:205" },
    ]);
  });

  it("skips a draft sent or deleted between the list and its read, and still reads the rest", async () => {
    gmail.users.drafts.list.mockResolvedValue({
      data: { drafts: [{ id: "sent" }, { id: "kept" }], nextPageToken: null },
    });
    gmail.users.drafts.get.mockImplementation(async ({ id }: { id: string }) => {
      if (id === "sent")
        throw Object.assign(new Error("Requested entity was not found."), {
          response: { status: 404 },
        });
      return {
        data: {
          message: {
            payload: { headers: [{ name: "To", value: "Sam <sam@example.org>" }] },
          },
        },
      };
    });
    const source = await googleSources(new AbortController().signal);
    expect(await source.draftPage(null)).toEqual({
      items: [{ id: "kept", to: "Sam <sam@example.org>" }],
      pageToken: null,
    });
  });
});

describe("the block's move for the CRM", () => {
  it("moves one email to Spam and out of the Inbox, through the CRM's paced share of Gmail", async () => {
    gmail.users.messages.modify.mockReset().mockResolvedValue({ data: {} });
    const source = await googleSources(new AbortController().signal);
    paced.mockClear();
    await source.moveToSpam("m9");
    expect(gmail.users.messages.modify).toHaveBeenCalledTimes(1);
    expect(gmail.users.messages.modify.mock.calls[0][0]).toEqual({
      userId: "me",
      id: "m9",
      requestBody: { addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] },
    });
    // No retry of its own: the mail check decides what a refusal means.
    expect(gmail.users.messages.modify.mock.calls[0][1]).toMatchObject({
      retry: false,
    });
    expect(paced).toHaveBeenCalledTimes(1);
  });
  it("hands Gmail's refusal to the mail check", async () => {
    gmail.users.messages.modify
      .mockReset()
      .mockRejectedValue(
        Object.assign(new Error("Backend Error"), { response: { status: 500 } }),
      );
    const source = await googleSources(new AbortController().signal);
    await expect(source.moveToSpam("m9")).rejects.toThrow("Backend Error");
  });
});
