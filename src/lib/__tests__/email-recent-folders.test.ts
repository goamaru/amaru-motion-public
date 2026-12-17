/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readRecentMoveFolders, rememberMoveFolder } from "../email-recent-folders";

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe("recent move destinations", () => {
  it("keeps five distinct destinations in last-used order within one mailbox", () => {
    for (let i = 1; i <= 6; i++) rememberMoveFolder("reader@example.test", `Label_${i}`);
    rememberMoveFolder(" READER@example.test ", "Label_3");
    expect(readRecentMoveFolders("reader@example.test")).toEqual(["Label_3", "Label_6", "Label_5", "Label_4", "Label_2"]);
    expect(readRecentMoveFolders("different@example.test")).toEqual([]);
    expect(rememberMoveFolder("", "Label_1")).toEqual([]);
  });

  it("ignores malformed storage and tolerates blocked storage", () => {
    rememberMoveFolder("reader@example.test", "Label_1");
    const key = localStorage.key(0)!;
    localStorage.setItem(key, "{broken");
    expect(readRecentMoveFolders("reader@example.test")).toEqual([]);
    localStorage.setItem(key, JSON.stringify([null, 42, "", "Label_1", "Label_1"]));
    expect(readRecentMoveFolders("reader@example.test")).toEqual(["Label_1"]);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(readRecentMoveFolders("reader@example.test")).toEqual([]);
    expect(rememberMoveFolder("reader@example.test", "Label_2")).toEqual(["Label_2"]);
  });
});
