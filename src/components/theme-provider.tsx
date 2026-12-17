"use client";

import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

type Theme = "light" | "dark";
const THEME_KEY = "amaru-motion-theme";
const THEME_EVENT = "amaru-motion-theme-change";
const ThemeContext = createContext<{ theme: Theme; toggle: () => void }>({ theme: "light", toggle: () => {} });
export const useTheme = () => useContext(ThemeContext);

let fallbackTheme: Theme = "light";
function readTheme(): Theme {
  try { return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light"; }
  catch { return fallbackTheme; }
}
function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(THEME_EVENT, notify);
  return () => { window.removeEventListener("storage", notify); window.removeEventListener(THEME_EVENT, notify); };
}
function toggleTheme() {
  fallbackTheme = readTheme() === "light" ? "dark" : "light";
  try { localStorage.setItem(THEME_KEY, fallbackTheme); } catch { /* Still works when storage is unavailable. */ }
  window.dispatchEvent(new Event(THEME_EVENT));
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const theme = useSyncExternalStore(subscribe, readTheme, () => "light" as const);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(theme);
  }, [theme]);
  return <ThemeContext value={{ theme, toggle: toggleTheme }}>{children}</ThemeContext>;
}
