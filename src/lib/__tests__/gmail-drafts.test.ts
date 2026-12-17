import { beforeEach, describe, expect, it, vi } from "vitest";

const { query, draftsList, draftsGet, draftsDelete } = vi.hoisted(() => ({
  query: vi.fn(),
  draftsList: vi.fn(),
  draftsGet: vi.fn(),
  draftsDelete: vi.fn(),
}));

vi.mock("googleapis", () => {
  class OAuth2 {
    setCredentials() {}
    on() {}
  }

  return {
    google: {
      auth: { OAuth2 },
      gmail: () => ({
        users: {
          drafts: {
            list: draftsList,
            get: draftsGet,
            delete: draftsDelete,
          },
        },
      }),
    },
  };
});

vi.mock("../db", () => ({ query }));
vi.mock("../settings", () => ({ getSetting: vi.fn() }));
/* Gmail work is always performed on behalf of someone; these tests are about
   draft races rather than about who is signed in. */
vi.mock("../acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-test"),
  runAsUser: <T,>(_userId: string, work: () => Promise<T>) => work(),
}));

import {
  deleteDraft,
  invalidateGmailTokenCache,
  listDraftsPage,
} from "../google-gmail";

beforeEach(() => {
  query.mockReset();
  draftsList.mockReset();
  draftsGet.mockReset();
  draftsDelete.mockReset();
  query.mockResolvedValue([
    {
      access_token: "access-token",
      refresh_token: "refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    },
  ]);
  invalidateGmailTokenCache();
});

describe("Gmail draft deletion races", () => {
  it("omits a draft that vanishes between list and metadata fetch", async () => {
    draftsList.mockResolvedValue({
      data: {
        drafts: [{ id: "draft-kept" }, { id: "draft-gone" }],
        nextPageToken: "next-page",
      },
    });
    draftsGet.mockImplementation(({ id }: { id: string }) => {
      if (id === "draft-gone") {
        return Promise.reject({
          response: { status: 404 },
          message: "Requested entity was not found.",
        });
      }
      return Promise.resolve({
        data: {
          message: {
            id: "message-1",
            threadId: "thread-1",
            snippet: "Still here",
            internalDate: "1785173400000",
            payload: {
              headers: [
                { name: "To", value: "vanessa@example.com" },
                { name: "Subject", value: "Intro" },
              ],
            },
          },
        },
      });
    });

    await expect(listDraftsPage(25)).resolves.toMatchObject({
      drafts: [
        {
          draftId: "draft-kept",
          messageId: "message-1",
          threadId: "thread-1",
          subject: "Intro",
        },
      ],
      nextPageToken: "next-page",
    });
  });

  it("treats deleting an already-missing draft as success", async () => {
    draftsDelete.mockRejectedValue({
      response: { status: 404 },
      message: "Requested entity was not found.",
    });

    await expect(deleteDraft("draft-gone")).resolves.toBeUndefined();
  });

  it("still surfaces non-404 Gmail failures", async () => {
    draftsDelete.mockRejectedValue({
      response: { status: 403 },
      message: "Insufficient permission",
    });

    await expect(deleteDraft("draft-forbidden")).rejects.toMatchObject({
      message: "Insufficient permission",
    });
  });
});
