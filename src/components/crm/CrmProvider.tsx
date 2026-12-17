"use client";
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { nameFromEmail } from "@/lib/crm/fields";
import type { RecordKind } from "@/lib/crm/store/records";
import { crmApi } from "./api";
import { RecordBubble } from "./RecordBubble";
export type RecordTarget =
  | { kind: RecordKind; id: string }
  | { kind: "email"; email: string; name: string };
type NoticeAction = { label: string; run: () => Promise<void> };
/** A screen still showing what loaded at `loadedAt`: its reload failed. */
type Stale = { scope: string; loadedAt: number };
interface Context {
  revision: number;
  invalidate: () => void;
  /** A reload nobody asked for: the minute timer, window focus, a retry. It
   * waits while a reply is being written on Today, then catches up. */
  refresh: () => void;
  /** Holds those reloads until the returned function is called. */
  holdRefresh: () => () => void;
  /** Marks a screen as showing old data; the returned function clears it. */
  reportStale: (scope: string, loadedAt: number) => () => void;
  stale: Stale[];
  open: (target: RecordTarget) => void;
  back: () => void;
  close: () => void;
  history: RecordTarget[];
  expanded: boolean;
  expand: () => void;
  notify: (message: string, action?: NoticeAction | NoticeAction[]) => void;
  load: <T>(path: string, signal: AbortSignal) => Promise<T>;
}
type Shared = { promise: Promise<unknown>; abort: AbortController; users: number };
const CrmContext = createContext<Context | null>(null);
/** Where a failed reload is reported: the workspace, or a record bubble. */
const ScopeContext = createContext("workspace");
/** How long a screen showing old data waits before reloading again. */
const RETRY_MS = 30000;
export function CrmProvider({ children }: { children: ReactNode }) {
  const [revision, setRevision] = useState(0),
    [history, setHistory] = useState<RecordTarget[]>([]),
    [expanded, setExpanded] = useState(false),
    [notice, setNotice] = useState(""),
    [noticeAction, setNoticeAction] = useState<NoticeAction[]>([]),
    [stale, setStale] = useState<Stale[]>([]);
  const invalidate = useCallback(() => {
    setRevision((v) => v + 1);
    window.dispatchEvent(new Event("motion:crm-changed"));
  }, []);
  // A reload while a reply is being written can move its card to another
  // list mid-sentence, so automatic reloads wait for the reply to be sent,
  // minimized or emptied. What the user does still reloads at once.
  const holds = useRef(0),
    missed = useRef(false);
  const refresh = useCallback(() => {
    if (holds.current > 0) missed.current = true;
    else invalidate();
  }, [invalidate]);
  const holdRefresh = useCallback(() => {
    holds.current++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (--holds.current === 0 && missed.current) {
        missed.current = false;
        invalidate();
      }
    };
  }, [invalidate]);
  const reportStale = useCallback((scope: string, loadedAt: number) => {
    const entry = { scope, loadedAt };
    setStale((list) => [...list, entry]);
    return () => setStale((list) => list.filter((e) => e !== entry));
  }, []);
  // Old data on screen tries again on its own, not only on the minute timer,
  // which stops while the CRM workspace is hidden.
  const anyStale = stale.length > 0;
  useEffect(() => {
    if (!anyStale) return;
    const timer = window.setTimeout(refresh, RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [anyStale, revision, refresh]);
  // Identical loads in flight share one request: every "Needs a look" picker
  // asks for the same first page, and each one used to send it separately.
  const shared = useRef(new Map<string, Shared>());
  const load = useCallback(
    <T,>(path: string, signal: AbortSignal): Promise<T> => {
      const key = `${revision}:${path}`;
      let entry = shared.current.get(key);
      if (!entry) {
        const abort = new AbortController();
        const created: Shared = {
          abort,
          users: 0,
          promise: crmApi<T>(path, undefined, undefined, abort.signal).finally(
            () => {
              if (shared.current.get(key) === created)
                shared.current.delete(key);
            },
          ),
        };
        shared.current.set(key, created);
        entry = created;
      }
      const current = entry;
      current.users++;
      signal.addEventListener(
        "abort",
        () => {
          if (--current.users > 0) return;
          current.abort.abort();
          if (shared.current.get(key) === current) shared.current.delete(key);
        },
        { once: true },
      );
      return current.promise as Promise<T>;
    },
    [revision],
  );
  const open = useCallback(
      (target: RecordTarget) => setHistory((h) => [...h, target]),
      [],
    ),
    close = useCallback(() => {
      setHistory([]);
      setExpanded(false);
    }, []),
    back = useCallback(() => setHistory((h) => h.slice(0, -1)), []);
  // Email opening anything takes the screen: a record left open would hide it,
  // and on a phone a record covers everything.
  useEffect(() => {
    window.addEventListener("motion:crm-email", close);
    return () => window.removeEventListener("motion:crm-email", close);
  }, [close]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(
      () => setNotice(""),
      noticeAction.length ? 20000 : 6000,
    );
    return () => clearTimeout(timer);
  }, [notice, noticeAction]);
  return (
    <CrmContext.Provider
      value={{
        revision,
        invalidate,
        refresh,
        holdRefresh,
        reportStale,
        stale,
        open,
        back,
        close,
        history,
        expanded,
        expand: () => setExpanded(true),
        load,
        notify: (message, action) => {
          setNotice(message);
          setNoticeAction(
            action ? (Array.isArray(action) ? action : [action]) : [],
          );
        },
      }}
    >
      {children}
      {history.length > 0 && createPortal(<RecordBubble />, document.body)}
      {notice && (
        <div role="status" className="crm-toast">
          {notice}
          {noticeAction.map((action) => (
            <button
              key={action.label}
              onClick={() => {
                void action
                  .run()
                  .then(() => setNotice(""))
                  .catch((e) => setNotice((e as Error).message));
              }}
            >
              {action.label}
            </button>
          ))}
          <button
            aria-label="Dismiss notification"
            onClick={() => setNotice("")}
          >
            ×
          </button>
        </div>
      )}
    </CrmContext.Provider>
  );
}
export function useCrm() {
  const value = useContext(CrmContext);
  if (!value) throw new Error("CRM needs its provider.");
  return value;
}
/** The CRM, where a screen outside it has one around it; else null. */
export function useOptionalCrm() {
  return useContext(CrmContext);
}
export function RecordLink({
  kind,
  id,
  children,
}: {
  kind: RecordKind;
  id: string;
  children: ReactNode;
}) {
  const crm = useContext(CrmContext);
  return (
    <button
      type="button"
      className="crm-record-link"
      onClick={(event) => {
        event.stopPropagation();
        crm?.open({ kind, id });
      }}
    >
      {children}
    </button>
  );
}
/** Who a deal with no company is with: "with Talia Clark", each name opening
 *  that person's record. */
export function DealWith({
  people,
}: {
  people: Array<{ id: string; name: string }>;
}) {
  return (
    <>
      with{" "}
      {people.map((person, i) => (
        <Fragment key={person.id}>
          {i > 0 && ", "}
          <RecordLink kind="people" id={person.id}>
            {person.name}
          </RecordLink>
        </Fragment>
      ))}
    </>
  );
}
export function CrmAddress({ email, name }: { email: string; name?: string }) {
  const crm = useContext(CrmContext);
  if (!crm) return <>{name || email}</>;
  return (
    <button
      type="button"
      className="crm-record-link"
      onClick={(event) => {
        event.stopPropagation();
        // The card goes by the person's name, as the email card does: not
        // the whole address line the link may show, nor the address itself.
        crm.open({
          kind: "email",
          email,
          name: nameFromEmail(name ?? "", email),
        });
      }}
      title={`Open CRM record for ${email}`}
    >
      {name || email}
    </button>
  );
}
export function useCrmResource<T>(path: string | null) {
  const { revision, load, reportStale } = useCrm(),
    scope = useContext(ScopeContext);
  const [state, setState] = useState<{
    key: string | null;
    revision: number;
    data?: T;
    /** When `data` arrived. */
    loadedAt?: number;
    error?: string;
  }>({ key: null, revision: -1 });
  // A load that failed with nothing to show is dropped once the path
  // changes, so coming back to it (a company picked again, say) reads as
  // loading rather than as the old error. What did load stays, as below.
  const [shownPath, setShownPath] = useState(path);
  if (shownPath !== path) {
    setShownPath(path);
    if (state.data === undefined && state.error !== undefined)
      setState({ key: null, revision: -1 });
  }
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    load<T>(path, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted)
          setState({ key: path, revision, data, loadedAt: Date.now() });
      })
      .catch((error) => {
        if (abort.signal.aborted) return;
        // A failed reload keeps what loaded before: a moment offline must not
        // blank the screen or close what is being written on it.
        setState((current) =>
          current.key === path
            ? { ...current, revision, error: error.message }
            : { key: path, revision, error: error.message },
        );
      });
    return () => abort.abort();
  }, [path, revision, load]);
  const current = state.key === path,
    data = current ? state.data : undefined,
    staleSince =
      current && data !== undefined && state.error ? state.loadedAt! : null;
  useEffect(() => {
    if (staleSince !== null) return reportStale(scope, staleSince);
  }, [reportStale, scope, staleSince]);
  return {
    data,
    // The full error only while nothing has loaded; after that, one quiet
    // line per screen (RefreshNotice) says the data is older.
    error: current && data === undefined ? state.error : undefined,
    loading: !current || state.revision !== revision,
  };
}
/** Reports this part's failed reloads to its own notice: a record bubble's,
 * apart from the workspace's. */
export function CrmScope({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) {
  return <ScopeContext.Provider value={name}>{children}</ScopeContext.Provider>;
}
/** One quiet line when a reload failed and older data stays on screen. */
export function RefreshNotice() {
  const { stale } = useCrm(),
    scope = useContext(ScopeContext),
    since = Math.min(
      ...stale.filter((s) => s.scope === scope).map((s) => s.loadedAt),
    );
  if (!Number.isFinite(since)) return null;
  const at = new Date(since).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <p role="status" className="crm-refresh-notice">
      {`Couldn't refresh — showing what loaded at ${at}. Trying again.`}
    </p>
  );
}
/** Waits for typing to pause so each keystroke doesn't send a search. */
export function useDebounced<T>(value: T, ms = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
export function ResourceError({ message }: { message?: string }) {
  return message ? (
    <p role="alert" className="crm-error">
      {message}
    </p>
  ) : null;
}
