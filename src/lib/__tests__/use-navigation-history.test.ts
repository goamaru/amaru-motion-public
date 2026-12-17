import { describe, expect, it, vi } from "vitest";
import { createNavigationHistory, type NavigationHistoryHost, type NavigationRestoreResult } from "../use-navigation-history";

function browser() {
  const entries: unknown[] = [{ __NA: true, tree: { route: "/" } }];
  let position = 0;
  const listeners = new Set<(event: PopStateEvent) => void>();
  const go = vi.fn((delta: number) => {
    const next = position + delta;
    if (next < 0 || next >= entries.length) return;
    position = next;
    const state = entries[position];
    queueMicrotask(() => listeners.forEach((listener) => listener({ state } as PopStateEvent)));
  });
  const pushState = vi.fn((state: unknown) => {
    entries.splice(position + 1);
    entries.push(state);
    position += 1;
  });
  const replaceState = vi.fn((state: unknown) => { entries[position] = state; });
  const host: NavigationHistoryHost = {
    history: {
      get state() { return entries[position]; },
      pushState,
      replaceState,
      go,
      back: () => go(-1),
    },
    addEventListener: (_type, listener) => { listeners.add(listener); },
    removeEventListener: (_type, listener) => { listeners.delete(listener); },
  };
  const navigation = createNavigationHistory(host);
  function scope<Value>(name: string, initial: Value, options: {
    priority?: number;
    initialValue?: Value;
    restore?: (next: Value, previous: Value) => NavigationRestoreResult<Value> | Promise<NavigationRestoreResult<Value>>;
  } = {}) {
    let value = initial;
    const restore = vi.fn(async (next: unknown, previous: unknown) => {
      const accepted = await options.restore?.(next as Value, previous as Value);
      if (accepted === false) return false;
      value = accepted && typeof accepted === "object" ? accepted.value : next as Value;
      navigation.sync(name, value);
      return accepted;
    });
    const observer = {
      value: () => value,
      restore,
      priority: options.priority ?? 0,
      ...(Object.hasOwn(options, "initialValue") ? { initialValue: options.initialValue } : {}),
    };
    let unregister = navigation.register(name, observer);
    navigation.sync(name, value);
    return {
      get value() { return value; },
      set(next: Value, mode: "push" | "replace" = "push") {
        value = next;
        navigation.sync(name, value, mode);
      },
      restore,
      hide() { unregister(); },
      show() { unregister = navigation.register(name, observer); navigation.sync(name, value); },
    };
  }
  return { navigation, scope, host, entries, go, pushState, replaceState, get position() { return position; } };
}

const settle = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };

describe("shared native navigation history", () => {
  it("records screen changes while preserving Next fields, and ignores equal snapshots", async () => {
    const page = browser();
    const workspace = page.scope("workspace", "home");
    const email = page.scope("email", { reader: null as string | null, composer: null as number | null });
    await settle();
    expect(page.pushState).not.toHaveBeenCalled();
    workspace.set("email");
    await settle();
    email.set({ reader: "thread-1", composer: null });
    await settle();
    email.set({ composer: null, reader: "thread-1" });
    await settle();
    expect(page.pushState).toHaveBeenCalledTimes(2);
    expect(page.host.history.state).toMatchObject({ __NA: true, tree: { route: "/" } });
    expect(JSON.stringify(page.host.history.state)).not.toContain("message body");
  });

  it("walks sheet, composer, reader and workspace in order without duplicate pushes", async () => {
    const page = browser();
    const workspace = page.scope("workspace", "home");
    const email = page.scope("email", { reader: null as string | null, composer: null as number | null }, { priority: 10 });
    const sheet = page.scope("sheet", false, { priority: 20 });
    workspace.set("email"); await settle();
    email.set({ reader: "thread-1", composer: null }); await settle();
    email.set({ reader: "thread-1", composer: 1 }); await settle();
    sheet.set(true); await settle();
    const pushes = page.pushState.mock.calls.length;
    page.navigation.back(); await settle();
    expect(sheet.value).toBe(false);
    expect(email.value.composer).toBe(1);
    page.navigation.back(); await settle();
    expect(email.value).toEqual({ reader: "thread-1", composer: null });
    page.navigation.back(); await settle();
    expect(email.value.reader).toBeNull();
    page.navigation.back(); await settle();
    expect(workspace.value).toBe("home");
    expect(page.navigation.back()).toBe(false);
    expect(page.pushState).toHaveBeenCalledTimes(pushes);
  });

  it("consumes a sheet entry after an explicit Close, leaving Back for the reader", async () => {
    const page = browser();
    const email = page.scope("email", "list");
    const sheet = page.scope("sheet", false);
    email.set("reader"); await settle();
    sheet.set(true); await settle();
    sheet.set(false, "replace"); await settle();
    expect(page.position).toBe(1);
    expect(page.entries).toHaveLength(3);
    page.navigation.back(); await settle();
    expect(email.value).toBe("list");
  });

  it("keeps a replacement that a re-render repeats before it is written", async () => {
    const page = browser();
    const email = page.scope("email", "list");
    email.set("thread-1"); await settle();
    email.set("thread-2", "replace");
    // The next render reports the same screen, measured against itself.
    email.set("thread-2");
    await settle();
    expect(page.entries).toHaveLength(2);
    page.navigation.back(); await settle();
    expect(email.value).toBe("list");
  });

  it("batches AI sheet to composer into one replacement rather than a stale sheet stop", async () => {
    const page = browser();
    const email = page.scope("email", "reader");
    const sheet = page.scope("sheet", false);
    sheet.set(true); await settle();
    sheet.set(false, "replace");
    email.set("composer");
    await settle();
    expect(page.entries).toHaveLength(2);
    page.navigation.back(); await settle();
    expect(email.value).toBe("reader");
    expect(sheet.value).toBe(false);
  });

  it("keeps the editor and the same history entry after a failed save, then retries on Back", async () => {
    const page = browser();
    let fail = true;
    const save = vi.fn(async () => !fail);
    const email = page.scope("email", "reader", { priority: 10, restore: save });
    email.set("composer"); await settle();
    page.navigation.back(); await settle();
    expect(email.value).toBe("composer");
    expect(page.position).toBe(1);
    expect(page.entries).toHaveLength(2);
    fail = false;
    page.navigation.back(); await settle();
    expect(email.value).toBe("reader");
    expect(page.position).toBe(0);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("rejects an expired sheet on Forward without adding an entry or trapping Back", async () => {
    const page = browser();
    const email = page.scope("email", "list");
    const sheet = page.scope("sheet", false, { priority: 20, restore: (next) => !next });
    email.set("reader"); await settle();
    sheet.set(true); await settle();
    sheet.set(false, "replace"); await settle();
    page.go(1); await settle();
    expect(page.position).toBe(1);
    expect(sheet.value).toBe(false);
    expect(page.entries).toHaveLength(3);
    page.navigation.back(); await settle();
    expect(email.value).toBe("list");
  });

  it("honors a locked sheet before attempting to save or dismiss the underlying composer", async () => {
    const page = browser();
    const email = page.scope("email", "reader", { priority: 10 });
    const sheet = page.scope("sheet", false, { priority: 20, restore: () => false });
    email.set("composer"); await settle();
    sheet.set(true); await settle();
    page.go(-2); await settle();
    expect(page.position).toBe(2);
    expect(sheet.value).toBe(true);
    expect(email.value).toBe("composer");
    expect(email.restore).not.toHaveBeenCalled();
  });

  it("preserves email state through Activity cleanup and a return from KITT", async () => {
    const page = browser();
    const workspace = page.scope("workspace", "home");
    const email = page.scope("email", "list", { priority: 10 });
    workspace.set("email"); await settle();
    email.set("reader"); await settle();
    email.hide();
    workspace.set("chat"); await settle();
    const pushes = page.pushState.mock.calls.length;
    page.navigation.back(); await settle();
    email.show(); await settle();
    expect(workspace.value).toBe("email");
    expect(email.value).toBe("reader");
    expect(page.pushState).toHaveBeenCalledTimes(pushes);
    page.navigation.back(); await settle();
    expect(email.value).toBe("list");
  });

  it("does not alter history during StrictMode cleanup and re-registration", async () => {
    const page = browser();
    const email = page.scope("email", "list");
    email.hide(); email.show(); await settle();
    expect(page.entries).toHaveLength(1);
    email.set("reader"); await settle();
    email.hide(); email.show(); await settle();
    expect(page.entries).toHaveLength(2);
    expect(email.restore).not.toHaveBeenCalled();
  });

  it("creates a Back entry for a sheet first mounted open when its initial value is false", async () => {
    const page = browser();
    const sheet = page.scope("sheet", true, { initialValue: false });
    await settle();
    expect(page.entries).toHaveLength(2);
    page.navigation.back(); await settle();
    expect(sheet.value).toBe(false);
  });

  it("rolls back both fast Back presses when the composer save fails", async () => {
    const page = browser();
    const email = page.scope("email", "list", { restore: () => false });
    email.set("reader"); await settle();
    email.set("composer"); await settle();
    page.navigation.back(); page.navigation.back(); await settle();
    expect(email.value).toBe("composer");
    expect(page.position).toBe(2);
  });

  it("keeps a newly opened sheet when the prior Close's history traversal arrives late", async () => {
    const page = browser();
    const sheet = page.scope("sheet", false);
    sheet.set(true); await settle();
    sheet.set(false, "replace");
    await Promise.resolve(); // Close has requested go(-1); its pop event is still queued.
    sheet.set(true);
    await settle();
    expect(sheet.value).toBe(true);
    expect(page.position).toBe(1);
    page.navigation.back(); await settle();
    expect(sheet.value).toBe(false);
  });

  it("keeps an explicitly recorded drawer close when its workspace hides in the same commit", async () => {
    const page = browser();
    const workspace = page.scope("workspace", "email");
    const drawer = page.scope("drawer", false, { priority: 20 });
    drawer.set(true); await settle();
    page.navigation.sync("drawer", false, "replace", true);
    drawer.hide();
    workspace.set("chat");
    await settle();
    expect(page.entries).toHaveLength(2);
    page.navigation.back(); await settle();
    expect(workspace.value).toBe("email");
    expect(page.host.history.state.__motionNavigation.scopes.drawer).toBe(false);
  });

  it("normalizes a missing email to the inbox and accepts later navigation", async () => {
    const page = browser();
    const workspace = page.scope("workspace", "home");
    const email = page.scope("email", "list", {
      priority: 10,
      restore: (next) => next === "deleted-thread" ? { value: "list" } : undefined,
    });
    workspace.set("email"); await settle();
    email.set("deleted-thread"); await settle();
    email.set("another-thread"); await settle();
    page.navigation.back(); await settle();
    expect(email.value).toBe("list");
    expect(page.host.history.state.__motionNavigation.scopes.email).toBe("list");
    email.set("new-thread"); await settle();
    expect(page.host.history.state.__motionNavigation.scopes.email).toBe("new-thread");
    page.navigation.back(); await settle();
    expect(email.value).toBe("list");
  });
});
