/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { useOpenThreadSync } from "@/lib/use-open-thread-sync";

afterEach(cleanup);

const THREAD = [{ id: "m1" }, { id: "m2" }];

describe("useOpenThreadSync", () => {
  it("does not fetch when no thread is open", () => {
    const fetchThread = vi.fn().mockResolvedValue(THREAD);

    renderHook(() =>
      useOpenThreadSync({
        threadId: null,
        refreshTick: 0,
        fetchThread,
        onSynced: vi.fn(),
      })
    );

    expect(fetchThread).not.toHaveBeenCalled();
  });

  it("loads the thread when one is opened", async () => {
    const fetchThread = vi.fn().mockResolvedValue(THREAD);
    const onSynced = vi.fn();

    renderHook(() =>
      useOpenThreadSync({ threadId: "t1", refreshTick: 0, fetchThread, onSynced })
    );

    await waitFor(() => expect(onSynced).toHaveBeenCalledWith(THREAD));
    expect(fetchThread).toHaveBeenCalledWith("t1");
  });

  /* The bug this hook exists for: an open thread used to be a one-shot
     snapshot, so a reply arriving mid-read never joined the conversation. */
  it("re-fetches the open thread when the inbox refreshes", async () => {
    const grown = [...THREAD, { id: "m3" }];
    const fetchThread = vi
      .fn()
      .mockResolvedValueOnce(THREAD)
      .mockResolvedValueOnce(grown);
    const onSynced = vi.fn();

    const { rerender } = renderHook(
      ({ refreshTick }) =>
        useOpenThreadSync({ threadId: "t1", refreshTick, fetchThread, onSynced }),
      { initialProps: { refreshTick: 0 } }
    );

    await waitFor(() => expect(onSynced).toHaveBeenCalledWith(THREAD));

    rerender({ refreshTick: 1 });

    await waitFor(() => expect(onSynced).toHaveBeenCalledWith(grown));
    expect(fetchThread).toHaveBeenCalledTimes(2);
  });

  it("does not re-fetch when nothing changed", async () => {
    const fetchThread = vi.fn().mockResolvedValue(THREAD);
    const onSynced = vi.fn();

    const { rerender } = renderHook(() =>
      useOpenThreadSync({ threadId: "t1", refreshTick: 0, fetchThread, onSynced })
    );

    await waitFor(() => expect(onSynced).toHaveBeenCalledTimes(1));

    rerender();
    rerender();

    expect(fetchThread).toHaveBeenCalledTimes(1);
  });

  it("drops a result that arrives after the reader left the thread", async () => {
    let release: (messages: typeof THREAD) => void = () => {};
    const fetchThread = vi
      .fn()
      .mockImplementation(() => new Promise((resolve) => (release = resolve)));
    const onSynced = vi.fn();

    const { unmount } = renderHook(() =>
      useOpenThreadSync({ threadId: "t1", refreshTick: 0, fetchThread, onSynced })
    );

    unmount();
    release(THREAD);
    await Promise.resolve();

    expect(onSynced).not.toHaveBeenCalled();
  });

  it("keeps the thread on screen when the re-sync fails", async () => {
    const fetchThread = vi.fn().mockRejectedValue(new Error("offline"));
    const onSynced = vi.fn();

    renderHook(() =>
      useOpenThreadSync({ threadId: "t1", refreshTick: 0, fetchThread, onSynced })
    );

    await waitFor(() => expect(fetchThread).toHaveBeenCalled());
    await Promise.resolve();

    expect(onSynced).not.toHaveBeenCalled();
  });

  it("reports a failed initial load when the caller needs to stop a spinner", async () => {
    const error = new Error("offline");
    const fetchThread = vi.fn().mockRejectedValue(error);
    const onError = vi.fn();

    renderHook(() =>
      useOpenThreadSync({
        threadId: "t1",
        refreshTick: 0,
        fetchThread,
        onSynced: vi.fn(),
        onError,
      })
    );

    await waitFor(() => expect(onError).toHaveBeenCalledWith(error));
  });
});
