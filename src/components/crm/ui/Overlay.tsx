// Ported from job-toolkit 1fdbc1b; adapted for Motion CRM. src/components/crm/ui/Overlay.tsx
"use client";

import {
  useId,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Confirm } from "./Confirm";
import { buttonClass } from "./Field";

export const APP_ROOT_ID = "crm-app";

/** A person who steps away mid-form gets asked, not overruled. Closing is still one click when there is nothing to lose. */
const UNSAVED_MESSAGE = "You have not saved this yet.";

// Every open overlay listens on the document, and DOM listeners run in the order they were registered — so the
// layer underneath answers first and closes the wrong thing. The layers record themselves here in the order they
// mount instead (an overlay opened from a record or a form always mounts after it), and only the top one acts.
let previousBodyOverflow = "";
const layers: Array<{ current: () => void }> = [];

function useOverlay(onEscape: () => void) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  // The Escape handler changes as an overlay fills up and as it asks its question, so it travels by ref: the
  // listener, and this layer's place in the stack above, are then settled for as long as the overlay is open.
  const escape = useRef(onEscape);
  useEffect(() => {
    escape.current = onEscape;
  }, [onEscape]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = document.getElementById(APP_ROOT_ID);
    if (root) {
      root.inert = true;
      root.setAttribute("aria-hidden", "true");
    }
    if (!layers.length) previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    titleRef.current?.focus();
    // Escape belongs to the top layer alone: a dirty form must be asked about, and a drawer underneath it must
    // not answer for it. Marking the event handled keeps anything outside the stack out of it as well.
    layers.push(escape);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab" && layers[layers.length - 1] === escape) {
        const dialog = titleRef.current?.closest('[role="dialog"]');
        const nodes = Array.from(
          dialog?.querySelectorAll<HTMLElement>(
            'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]',
          ) ?? [],
        ).filter((n) => !n.hidden);
        if (nodes.length) {
          const first = nodes[0],
            last = nodes.at(-1)!;
          if (
            event.shiftKey &&
            (document.activeElement === first ||
              document.activeElement === titleRef.current)
          ) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
      }
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        layers[layers.length - 1] === escape
      ) {
        event.preventDefault();
        escape.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      layers.splice(layers.indexOf(escape), 1);
      if (!layers.length) {
        if (root) {
          root.inert = false;
          root.removeAttribute("aria-hidden");
        }
        document.body.style.overflow = previousBodyOverflow;
      }
      previous?.focus();
    };
  }, []);
  return titleRef;
}

/** Every way out of an overlay — the backdrop, Escape, the ✕, Cancel — comes through here, so one answer covers all four. */
function useCloseGuard(onClose: () => void, unsaved?: boolean) {
  const [asking, setAsking] = useState(false);
  const close = () => {
    if (unsaved) setAsking(true);
    else onClose();
  };
  const titleRef = useOverlay(() => {
    if (asking) setAsking(false);
    else close();
  });
  // Registered only while there is something to lose. A listener left behind would question every
  // reload of an overlay holding nothing, which is a worse nuisance than the loss it guards against.
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
  // Focus goes to "Keep editing": the person was typing, not answering, and a space or an Enter that lands on
  // "Discard it" would throw away the very work this question exists to save.
  const confirm = asking ? (
    <Confirm
      message={UNSAVED_MESSAGE}
      confirmLabel="Discard it"
      cancelLabel="Keep editing"
      focus="cancel"
      onConfirm={onClose}
      onCancel={() => setAsking(false)}
    />
  ) : null;
  return { titleRef, close, confirm };
}

const CloseContext = createContext<() => void>(() => undefined);

/** A form's own Cancel. It goes through the overlay's close so a stray Cancel asks the same question a stray backdrop click does. */
export function CancelButton({
  children = "Cancel",
  disabled,
}: {
  children?: ReactNode;
  disabled?: boolean;
}) {
  const close = useContext(CloseContext);
  return (
    <button
      type="button"
      className={buttonClass("secondary")}
      onClick={close}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

/** True once the values differ from the ones the overlay opened with. Unsaved means CHANGED, not non-empty: an
 *  untouched edit form still closes on the first click, and a character typed then deleted leaves nothing to lose. */
export function useUnsaved(...values: unknown[]) {
  const now = JSON.stringify(values);
  const [opened] = useState(now);
  return now !== opened;
}

/** A centred dialog for forms. Rounded on every side; the title takes focus first, so a screen reader hears the dialog's name before any control. */
export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
  full,
  unsaved,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  full?: boolean;
  unsaved?: boolean;
}) {
  const titleId = useId();
  const { titleRef, close, confirm } = useCloseGuard(onClose, unsaved);
  return createPortal(
    <CloseContext.Provider value={close}>
      <div
        data-crm-overlay
        className={`crm-overlay-scope ${full ? "crm-expanded" : ""} fixed inset-0 z-[80] flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-6`}
        onMouseDown={(e) => {
          // The second press of the double-click that opened it isn't a press
          // on the backdrop of its own: the first already closes, if meant.
          if (e.target === e.currentTarget && e.detail < 2) close();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className={`flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl sm:rounded-2xl ${wide ? "sm:max-w-5xl" : "sm:max-w-xl"}`}
        >
          <div className="flex items-start justify-between gap-4 border-b border-border-faint px-5 py-4">
            <h2
              id={titleId}
              ref={titleRef}
              tabIndex={-1}
              className="text-lg font-semibold tracking-tight text-text outline-none"
            >
              {title}
            </h2>
            <button
              type="button"
              onClick={close}
              aria-label="Close"
              className="rounded-full p-1.5 text-text-muted hover:bg-bg hover:text-text"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="min-h-[96px] flex-1 overflow-y-auto px-5 py-4">
            {children}
          </div>
          {(confirm || footer) && (
            <div className="flex flex-wrap justify-end gap-2 border-t border-border-faint px-5 py-3">
              {confirm ?? footer}
            </div>
          )}
        </div>
      </div>
    </CloseContext.Provider>,
    document.body,
  );
}

/** A right-side panel for records. Scroll resets to the top on open. */
export function Drawer({
  title,
  icon,
  kicker,
  onClose,
  children,
  actions,
  unsaved,
}: {
  title: string;
  icon?: ReactNode;
  kicker?: string;
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
  unsaved?: boolean;
}) {
  const titleId = useId();
  const { titleRef, close, confirm } = useCloseGuard(onClose, unsaved);
  return createPortal(
    <CloseContext.Provider value={close}>
      <div
        data-crm-overlay
        className="crm-overlay-scope fixed inset-0 z-[80] flex justify-end bg-black/30"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && e.detail < 2) close();
        }}
      >
        <aside
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="flex h-full w-full max-w-2xl flex-col overflow-hidden rounded-l-2xl bg-[#fbfaf8] shadow-xl"
        >
          <div className="flex items-start justify-between gap-4 border-b border-border-faint bg-white px-6 py-4">
            <div className="flex min-w-0 items-center gap-3">
              {icon}
              <div className="min-w-0">
                {kicker && (
                  <p className="text-xs font-semibold uppercase tracking-[0.14em] text-heat">
                    {kicker}
                  </p>
                )}
                <h2
                  id={titleId}
                  ref={titleRef}
                  tabIndex={-1}
                  className="mt-1 truncate text-xl font-semibold tracking-tight text-text outline-none"
                >
                  {title}
                </h2>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {actions}
              <button
                type="button"
                onClick={close}
                aria-label="Close"
                className="rounded-full p-1.5 text-text-muted hover:bg-bg hover:text-text"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
          {confirm && (
            <div className="border-b border-border-faint bg-white px-6 py-3">
              {confirm}
            </div>
          )}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
            {children}
          </div>
        </aside>
      </div>
    </CloseContext.Provider>,
    document.body,
  );
}
