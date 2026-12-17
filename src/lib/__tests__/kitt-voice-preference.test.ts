import { describe, it, expect, afterEach, vi } from "vitest";
import {
  VOICE_ENABLED_STORAGE_KEY,
  loadVoiceEnabledPreference,
  persistVoiceEnabledPreference,
} from "@/lib/kitt-voice-preference";

function fakeLocalStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    __store: store,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadVoiceEnabledPreference — no window (SSR / this repo's node-env tests)", () => {
  it("defaults to enabled when window is undefined", () => {
    expect(typeof window).toBe("undefined");
    expect(loadVoiceEnabledPreference()).toBe(true);
  });
});

describe("persistVoiceEnabledPreference — no window (SSR / this repo's node-env tests)", () => {
  it("is a safe no-op rather than throwing", () => {
    expect(() => persistVoiceEnabledPreference(false)).not.toThrow();
  });
});

describe("loadVoiceEnabledPreference — with a stubbed window.localStorage", () => {
  it("defaults to enabled when nothing has been stored yet", () => {
    vi.stubGlobal("window", { localStorage: fakeLocalStorage() });
    expect(loadVoiceEnabledPreference()).toBe(true);
  });

  it("reads back an explicit 'true'", () => {
    vi.stubGlobal("window", {
      localStorage: fakeLocalStorage({ [VOICE_ENABLED_STORAGE_KEY]: "true" }),
    });
    expect(loadVoiceEnabledPreference()).toBe(true);
  });

  it("reads back an explicit 'false' — muted stays muted, it is not treated as unset", () => {
    vi.stubGlobal("window", {
      localStorage: fakeLocalStorage({ [VOICE_ENABLED_STORAGE_KEY]: "false" }),
    });
    expect(loadVoiceEnabledPreference()).toBe(false);
  });

  it("falls back to enabled if localStorage throws (e.g. private-mode/quota)", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("blocked");
        },
      },
    });
    expect(loadVoiceEnabledPreference()).toBe(true);
  });
});

describe("persistVoiceEnabledPreference — with a stubbed window.localStorage", () => {
  it("writes the stringified boolean under the shared key", () => {
    const storage = fakeLocalStorage();
    vi.stubGlobal("window", { localStorage: storage });
    persistVoiceEnabledPreference(false);
    expect(storage.__store.get(VOICE_ENABLED_STORAGE_KEY)).toBe("false");
    persistVoiceEnabledPreference(true);
    expect(storage.__store.get(VOICE_ENABLED_STORAGE_KEY)).toBe("true");
  });

  it("does not throw if localStorage.setItem throws (e.g. private-mode/quota)", () => {
    vi.stubGlobal("window", {
      localStorage: {
        setItem: () => {
          throw new Error("blocked");
        },
      },
    });
    expect(() => persistVoiceEnabledPreference(true)).not.toThrow();
  });
});

describe("round trip", () => {
  it("a persisted value is exactly what the next load returns", () => {
    const storage = fakeLocalStorage();
    vi.stubGlobal("window", { localStorage: storage });
    persistVoiceEnabledPreference(false);
    expect(loadVoiceEnabledPreference()).toBe(false);
    persistVoiceEnabledPreference(true);
    expect(loadVoiceEnabledPreference()).toBe(true);
  });
});
