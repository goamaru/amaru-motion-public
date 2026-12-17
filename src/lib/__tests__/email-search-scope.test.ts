import { describe, it, expect } from "vitest";
import {
  normalizeEmailSearchQuery,
  resolveEmailListScope,
} from "@/lib/email-search-scope";

describe("normalizeEmailSearchQuery", () => {
  it("maps natural attachment phrases to Gmail's attachment operator", () => {
    expect(normalizeEmailSearchQuery("attachment")).toBe("has:attachment");
    expect(normalizeEmailSearchQuery("with attachments")).toBe(
      "has:attachment"
    );
  });

  it("searches a bare email address across sender and recipient fields", () => {
    expect(normalizeEmailSearchQuery("casey@example.com")).toBe(
      "{from:casey@example.com to:casey@example.com cc:casey@example.com}"
    );
  });

  it("normalizes conversational sender and recipient address searches", () => {
    expect(normalizeEmailSearchQuery("from casey@example.com")).toBe(
      "from:casey@example.com"
    );
    expect(normalizeEmailSearchQuery("to: casey@example.com")).toBe(
      "to:casey@example.com"
    );
    expect(normalizeEmailSearchQuery("cc casey@example.com")).toBe(
      "cc:casey@example.com"
    );
  });

  it("preserves advanced Gmail search syntax", () => {
    expect(normalizeEmailSearchQuery("filename:proposal.pdf has:attachment")).toBe(
      "filename:proposal.pdf has:attachment"
    );
  });

  it("returns null for an empty search", () => {
    expect(normalizeEmailSearchQuery("   ")).toBeNull();
  });
});
/**
 * Searching used to inherit the browsing filter: a query typed while reading
 * Primary was ANDed with labelIds ["INBOX", "CATEGORY_PERSONAL"], so archived
 * threads, Sent mail and every non-Primary category were silently excluded.
 * Gmail's own search box covers all mail; these tests pin that parity.
 */
describe("resolveEmailListScope", () => {
  describe("without a search query", () => {
    it("keeps the inbox category filter while browsing Primary", () => {
      const scope = resolveEmailListScope({ folder: "inbox", category: "primary" });

      expect(scope).toMatchObject({
        folder: "inbox",
        category: "primary",
        labelId: null,
        q: null,
        searchesAllMail: false,
      });
    });

    it("keeps the label filter while browsing a label", () => {
      const scope = resolveEmailListScope({
        folder: "inbox",
        category: "primary",
        labelId: "Label_12",
      });

      expect(scope).toMatchObject({
        folder: null,
        labelId: "Label_12",
        category: null,
        searchesAllMail: false,
      });
    });

    it("omits the category when the inbox tab is All", () => {
      const scope = resolveEmailListScope({ folder: "inbox", category: "all" });

      expect(scope.category).toBeNull();
    });
  });

  describe("with a search query", () => {
    it("searches all mail instead of only Primary", () => {
      const scope = resolveEmailListScope({
        folder: "inbox",
        category: "primary",
        search: "marlowbriannejean@gmail.com",
      });

      expect(scope).toMatchObject({
        folder: "all",
        category: null,
        labelId: null,
        q: "{from:marlowbriannejean@gmail.com to:marlowbriannejean@gmail.com cc:marlowbriannejean@gmail.com}",
        searchesAllMail: true,
      });
    });

    it("escapes the active label so results are not capped to it", () => {
      const scope = resolveEmailListScope({
        folder: "inbox",
        category: "primary",
        labelId: "Label_12",
        search: "brianne",
      });

      expect(scope).toMatchObject({
        folder: "all",
        labelId: null,
        searchesAllMail: true,
      });
    });

    it("escapes Sent so a search there also finds received mail", () => {
      const scope = resolveEmailListScope({ folder: "sent", search: "brianne" });

      expect(scope).toMatchObject({ folder: "all", searchesAllMail: true });
    });

    it("trims the query before sending it", () => {
      const scope = resolveEmailListScope({ folder: "inbox", search: "  brianne  " });

      expect(scope.q).toBe("brianne");
    });

    it("treats a whitespace-only query as no search", () => {
      const scope = resolveEmailListScope({
        folder: "inbox",
        category: "primary",
        search: "   ",
      });

      expect(scope).toMatchObject({
        folder: "inbox",
        category: "primary",
        q: null,
        searchesAllMail: false,
      });
    });
  });

  describe("folders an all-mail search would empty out", () => {
    // Gmail's `q` excludes trash and spam by default, so promoting a Trash
    // search to all mail would return zero of the messages actually on screen.
    it("keeps a Trash search inside Trash", () => {
      const scope = resolveEmailListScope({ folder: "trash", search: "brianne" });

      expect(scope).toMatchObject({
        folder: "trash",
        q: "brianne",
        searchesAllMail: false,
      });
    });

    it("keeps a Drafts search inside Drafts", () => {
      const scope = resolveEmailListScope({ folder: "drafts", search: "brianne" });

      expect(scope).toMatchObject({
        folder: "drafts",
        q: "brianne",
        searchesAllMail: false,
      });
    });
  });
});
