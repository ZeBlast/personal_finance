import { useSyncExternalStore } from "react";
import type { Settings } from "../types/api";

/** The Theme setting: follow Windows, or always light or dark. */
export type ThemeChoice = Settings["theme"];

const STORAGE_KEY = "pf.theme";
const SYSTEM_QUERY = "(prefers-color-scheme: dark)";

/** Whether the app looks dark for a choice, given whether the system is dark. Pure. */
export function isDark(choice: ThemeChoice, systemDark: boolean): boolean {
  return choice === "dark" || (choice === "system" && systemDark);
}

const systemQuery = (): MediaQueryList | null =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(SYSTEM_QUERY)
    : null;

let choice: ThemeChoice = "system";
let dark = false;
const listeners = new Set<() => void>();
let watching: MediaQueryList | null = null;

function update(): void {
  const next = isDark(choice, systemQuery()?.matches === true);
  const root = typeof document !== "undefined" ? document.documentElement : null;
  if (root) {
    // Tailwind's dark: classes and the app's own styles follow this class (see index.css).
    root.classList.toggle("dark", next);
    root.style.colorScheme = next ? "dark" : "light";
  }
  if (next !== dark) {
    dark = next;
    listeners.forEach((l) => l());
  }
}

/**
 * Shows the app light or dark for `next`, and remembers the choice on this computer so the next
 * launch opens in it before the settings load. "system" keeps following Windows as it changes.
 */
export function applyTheme(next: ThemeChoice): void {
  choice = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage can be unavailable; the setting itself is still saved in the app.
  }
  const query = systemQuery();
  if (query !== watching) {
    watching?.removeEventListener("change", update);
    query?.addEventListener("change", update);
    watching = query;
  }
  update();
}

/** At launch: the choice remembered from last time (until the settings load), or follow Windows. */
export function startTheme(): void {
  let saved: string | null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    saved = null;
  }
  applyTheme(saved === "light" || saved === "dark" ? saved : "system");
}

/** True while the app looks dark, kept up to date (for colors drawn by code, such as a canvas). */
export function useDarkMode(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => dark,
    () => false,
  );
}
