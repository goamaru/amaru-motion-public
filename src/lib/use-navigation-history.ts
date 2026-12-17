"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

const STATE_KEY = "__motionNavigation";

type Snapshot = Record<string, unknown>;
type Entry = { version: 1; session: string; id: string; index: number; scopes: Snapshot };
export type NavigationRestoreResult<Value> = boolean | void | { value: Value };
type Restore = (next: unknown, previous: unknown) => NavigationRestoreResult<unknown> | Promise<NavigationRestoreResult<unknown>>;
type Mode = "push" | "replace";

export interface NavigationHistoryOptions<Value> {
  enabled?: boolean;
  /** State before this scope first opened, e.g. false for a conditionally mounted sheet. */
  initialValue?: Value;
  /** Higher priorities restore first, allowing a draft save to veto a workspace change. */
  priority?: number;
  mode?: Mode | ((next: Value, previous: Value) => Mode);
}

interface Observer {
  value: () => unknown;
  restore: Restore;
  priority: number;
  initialValue?: unknown;
  awaiting?: string;
}

/** Only the native history surface is needed, so the coordinator can be tested without a browser. */
export interface NavigationHistoryHost {
  history: Pick<History, "state" | "replaceState" | "pushState" | "go" | "back">;
  addEventListener(type: "popstate", listener: (event: PopStateEvent) => void): void;
  removeEventListener(type: "popstate", listener: (event: PopStateEvent) => void): void;
}

function key(value: unknown): string {
  return JSON.stringify(value, (_name, item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right)));
    }
    return item;
  });
}

function entryFrom(state: unknown): Entry | null {
  if (!state || typeof state !== "object") return null;
  const candidate = (state as Record<string, unknown>)[STATE_KEY] as Entry | undefined;
  return candidate?.version === 1 && typeof candidate.session === "string" &&
    typeof candidate.id === "string" && Number.isInteger(candidate.index) && candidate.index >= 0 &&
    candidate.scopes && typeof candidate.scopes === "object" ? candidate : null;
}

const identifier = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;

/**
 * One coordinator owns all Motion scopes. History contains navigation metadata only,
 * never draft text or message bodies. It preserves Next's fields in history.state.
 */
export function createNavigationHistory(host: NavigationHistoryHost) {
  let current: Entry | null = null;
  let listening = false;
  let busy = false;
  let correction: string | null = null;
  let localTraversal: string | null = null;
  let scheduled = false;
  const defaults: Snapshot = {};
  const observers = new Map<string, Observer>();
  const known = new Map<number, Entry>();
  const updates = new Map<string, { value: unknown; mode: Mode; persist?: boolean }>();
  const pops: Entry[] = [];

  function nativeWrite(entry: Entry, mode: Mode) {
    const previous = host.history.state;
    const state = { ...(previous && typeof previous === "object" ? previous : {}), [STATE_KEY]: entry };
    if (mode === "push") host.history.pushState(state, "");
    else host.history.replaceState(state, "");
    current = entry;
    known.set(entry.index, entry);
  }

  function initialize() {
    if (!observers.size && current && entryFrom(host.history.state)?.session !== current.session) {
      current = null;
      known.clear();
      updates.clear();
      pops.length = 0;
      for (const scope of Object.keys(defaults)) delete defaults[scope];
      busy = false;
      correction = null;
      localTraversal = null;
    }
    if (!current) {
      const saved = entryFrom(host.history.state);
      current = saved ?? { version: 1, session: identifier(), id: identifier(), index: 0, scopes: {} };
      known.set(current.index, current);
      if (!saved) nativeWrite(current, "replace");
    }
    if (!listening) {
      host.addEventListener("popstate", onPop);
      listening = true;
    }
    return current;
  }

  const normalized = (snapshot: Snapshot) => ({ ...defaults, ...snapshot });

  async function restoreObserver(scope: string, observer: Observer, next: unknown): Promise<boolean> {
    const previous = observer.value();
    if (key(next) === key(previous)) return true;
    observer.awaiting = key(next);
    try {
      const result = await observer.restore(next, previous);
      if (result && typeof result === "object" && Object.hasOwn(result, "value")) {
        observer.awaiting = key(result.value) === key(observer.value()) ? undefined : key(result.value);
        if (current) {
          current = { ...current, scopes: { ...current.scopes, [scope]: result.value } };
          known.set(current.index, current);
          // A second physical Back may already have moved farther while an
          // async save ran. Never replace a different native history entry.
          if (entryFrom(host.history.state)?.id === current.id) nativeWrite(current, "replace");
        }
      }
      if (result !== false) return true;
    } catch {
      // The owner reports its own save error. Navigation must leave its editor intact.
    }
    observer.awaiting = undefined;
    return false;
  }

  async function drainPops() {
    if (busy) return;
    busy = true;
    while (pops.length) {
      const target = pops.shift()!;
      const previous = current!;
      current = target;
      known.set(target.index, target);
      const changed: Array<[string, Observer]> = [];
      let accepted = true;
      for (const [scope, observer] of [...observers].sort((left, right) => right[1].priority - left[1].priority)) {
        const next = Object.hasOwn(target.scopes, scope) ? target.scopes[scope] : defaults[scope];
        if (key(next) === key(observer.value())) continue;
        if (!(await restoreObserver(scope, observer, next))) {
          accepted = false;
          break;
        }
        changed.push([scope, observer]);
      }
      if (!accepted) {
        current = previous;
        for (const [scope, observer] of changed.reverse()) {
          await restoreObserver(scope, observer, Object.hasOwn(previous.scopes, scope) ? previous.scopes[scope] : defaults[scope]);
        }
        pops.length = 0;
        updates.clear();
        const at = entryFrom(host.history.state);
        if (at?.session === previous.session && at.index !== previous.index) {
          // A rejected Back goes forward to the same entry; retrying Back retries
          // the save. A rejected Forward goes back, without creating a trap.
          correction = previous.id;
          host.history.go(previous.index - at.index);
          return;
        }
        nativeWrite(previous, "replace");
      }
    }
    busy = false;
  }

  function onPop(event: PopStateEvent) {
    const target = entryFrom(event.state);
    if (!target || target.session !== current?.session) return;
    if (localTraversal === target.id) {
      // The Close button already changed the UI. A new tap may have opened a
      // sheet before this asynchronous history traversal arrived; preserve it.
      localTraversal = null;
      current = target;
      known.set(target.index, target);
      if (updates.size && !scheduled) {
        scheduled = true;
        queueMicrotask(flushUpdates);
      }
      return;
    }
    updates.clear();
    if (correction === target.id) {
      correction = null;
      current = target;
      busy = false;
      return;
    }
    pops.push(target);
    void drainPops();
  }

  function flushUpdates() {
    scheduled = false;
    if (busy || localTraversal || !current || !updates.size) return;
    const changes = [...updates];
    updates.clear();
    const scopes = { ...current.scopes };
    for (const [scope, change] of changes) scopes[scope] = change.value;
    if (key(normalized(scopes)) === key(normalized(current.scopes))) return;

    // A Close button returns to the existing reader/list entry instead of adding
    // a second stop. Batched sheet-to-composer transitions produce one entry.
    const wanted = key(normalized(scopes));
    for (let index = current.index - 1; index >= 0; index -= 1) {
      const previous = known.get(index);
      if (previous && key(normalized(previous.scopes)) === wanted) {
        localTraversal = previous.id;
        host.history.go(index - current.index);
        return;
      }
    }
    const mode = changes.some(([, change]) => change.mode === "replace") ? "replace" : "push";
    const next: Entry = { ...current, id: identifier(), index: current.index + (mode === "push" ? 1 : 0), scopes };
    for (const index of known.keys()) if (index >= next.index) known.delete(index);
    nativeWrite(next, mode);
  }

  return {
    register(scope: string, observer: Observer) {
      const entry = initialize();
      if (!Object.hasOwn(defaults, scope)) defaults[scope] = Object.hasOwn(observer, "initialValue") ? observer.initialValue : observer.value();
      observers.set(scope, observer);
      if (!Object.hasOwn(entry.scopes, scope)) {
        nativeWrite({ ...entry, scopes: { ...entry.scopes, [scope]: defaults[scope] } }, "replace");
      } else if (key(entry.scopes[scope]) !== key(observer.value())) {
        // Activity can pause effects while retaining the component's state. On
        // resumption, the currently selected history entry is authoritative.
        void restoreObserver(scope, observer, entry.scopes[scope]).then((accepted) => {
          if (!accepted && observers.get(scope) === observer && current) {
            nativeWrite({ ...current, scopes: { ...current.scopes, [scope]: observer.value() } }, "replace");
          }
        });
      }
      return () => {
        if (observers.get(scope) === observer) {
          observers.delete(scope);
          if (!updates.get(scope)?.persist) updates.delete(scope);
        }
        // Unmount/Activity/StrictMode cleanup never changes the browser's stack.
      };
    },
    sync(scope: string, value: unknown, mode: Mode = "push", persist = false) {
      const observer = observers.get(scope);
      if (!observer) return;
      if (observer.awaiting !== undefined) {
        if (observer.awaiting === key(value)) observer.awaiting = undefined;
        return;
      }
      if (busy) return;
      // A re-render repeats a change still waiting to be written. Its mode was
      // decided against the screen it left, which the repeat no longer sees,
      // so the repeat keeps it. An explicit record decides for itself.
      const pending = updates.get(scope);
      const repeat = !persist && pending && key(pending.value) === key(value);
      updates.set(scope, { value, mode: repeat ? pending.mode : mode, persist: persist || pending?.persist });
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(flushUpdates);
      }
    },
    back() {
      const entry = initialize();
      if (busy || localTraversal || entry.index <= 0) return false;
      host.history.back();
      return true;
    },
    dispose() {
      if (listening) host.removeEventListener("popstate", onPop);
      listening = false;
      observers.clear();
      updates.clear();
    },
  };
}

type Coordinator = ReturnType<typeof createNavigationHistory>;
let shared: { window: Window; coordinator: Coordinator } | undefined;
function coordinator() {
  if (!shared || shared.window !== window) shared = { window, coordinator: createNavigationHistory(window) };
  return shared.coordinator;
}

/** Track screen metadata. Return false to keep work, or { value } to replace a stale destination. */
export function useNavigationHistory<Value>(
  scope: string,
  value: Value,
  onRestore: (next: Value, previous: Value) => NavigationRestoreResult<Value> | Promise<NavigationRestoreResult<Value>>,
  options: NavigationHistoryOptions<Value> = {},
) {
  const enabled = options.enabled !== false;
  const modeOption = options.mode;
  const latest = useRef({ value, onRestore, options });
  useLayoutEffect(() => { latest.current = { value, onRestore, options }; }, [value, onRestore, options]);
  const previous = useRef(value);
  useEffect(() => {
    if (!enabled) return;
    return coordinator().register(scope, {
      value: () => latest.current.value,
      restore: (next, prior) => latest.current.onRestore(next as Value, prior as Value),
      priority: latest.current.options.priority ?? 0,
      ...(Object.hasOwn(latest.current.options, "initialValue") ? { initialValue: latest.current.options.initialValue } : {}),
    });
  }, [scope, enabled]);
  useEffect(() => {
    if (!enabled) return;
    const mode = typeof modeOption === "function" ? modeOption(value, previous.current) : modeOption;
    previous.current = value;
    coordinator().sync(scope, value, mode);
  }, [scope, value, enabled, modeOption]);
  return {
    back: () => enabled && coordinator().back(),
    /** Queue a close before an action hides this component in the same React commit. */
    record: (next: Value, mode: Mode = "push") => {
      if (enabled) coordinator().sync(scope, next, mode, true);
    },
  };
}
