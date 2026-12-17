"use client";

import { useEffect, useState, type CSSProperties } from "react";

interface ViewportBounds {
  height: number;
  bottom: number;
  shortened: boolean;
}

/** Fixed panels must fit the visual viewport, which the software keyboard
 * shrinks independently of the CSS layout viewport on Android and iOS. */
export function useKeyboardViewport(open: boolean) {
  const [bounds, setBounds] = useState<ViewportBounds | null>(null);

  useEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    let fullHeight = window.innerHeight;
    const update = () => {
      const height = viewport?.height ?? window.innerHeight;
      const offsetTop = viewport?.offsetTop ?? 0;
      fullHeight = Math.max(fullHeight, window.innerHeight, height);
      const next = {
        height,
        bottom: Math.max(0, window.innerHeight - height - offsetTop),
        // Pinch zoom also shrinks the visual viewport; it is not a keyboard.
        shortened: Math.abs((viewport?.scale ?? 1) - 1) < 0.05 && fullHeight - height > 120,
      };
      setBounds((previous) => previous?.height === next.height && previous.bottom === next.bottom && previous.shortened === next.shortened ? previous : next);
    };
    update();
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [open]);

  return {
    keyboardOpen: open && Boolean(bounds?.shortened),
    style: open && bounds ? {
      "--email-move-visible-height": `${bounds.height}px`,
      bottom: `${bounds.bottom}px`,
    } as CSSProperties : undefined,
  };
}
