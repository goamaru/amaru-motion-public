"use client";

import { useEffect } from "react";

const APP_CACHE_PREFIX = "amaru-motion-";

async function cleanupDevPwa() {
  const [registrations, cacheKeys] = await Promise.all([
    navigator.serviceWorker.getRegistrations(),
    "caches" in window ? caches.keys() : Promise.resolve([] as string[]),
  ]);

  await Promise.all([
    ...registrations.map((registration) => registration.unregister()),
    ...cacheKeys
      .filter((cacheKey) => cacheKey.startsWith(APP_CACHE_PREFIX))
      .map((cacheKey) => caches.delete(cacheKey)),
  ]);
}

export function PwaRegister() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }

    if (process.env.NODE_ENV !== "production") {
      void cleanupDevPwa();
      return;
    }

    const register = async () => {
      try {
        const registration = await navigator.serviceWorker.register("/service-worker.js", {
          scope: "/",
        });
        registration.update().catch(() => {
          // Non-fatal. Existing worker may already be current.
        });
      } catch (error) {
        console.warn("[pwa] Service worker registration failed", error);
      }
    };

    if (document.readyState === "complete") {
      void register();
      return;
    }

    const onLoad = () => {
      void register();
    };

    window.addEventListener("load", onLoad, { once: true });
    return () => {
      window.removeEventListener("load", onLoad);
    };
  }, []);

  return null;
}
