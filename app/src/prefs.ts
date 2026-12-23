// What the boss chose on the settings page. Kept on this computer, not in the core.
import { type Theme } from "@quattro/kit";
import { useSyncExternalStore } from "react";

export interface Prefs {
  /** `system` follows the computer. */
  theme: Theme | "system";
  /** Whether the computer notifies when a post needs the boss, stops or is done. */
  notify: boolean;
}

const KEY = "quattro.forum.prefs.v1";
const listeners = new Set<() => void>();
let current: Prefs | null = null;

function load(): Prefs {
  let saved: Partial<Record<keyof Prefs, unknown>> | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    // no storage, or not ours: the defaults
  }
  return {
    theme: saved?.theme === "light" || saved?.theme === "dark" ? saved.theme : "system",
    notify: saved?.notify !== false,
  };
}

export const getPrefs = (): Prefs => (current ??= load());

export function setPrefs(patch: Partial<Prefs>): void {
  current = { ...getPrefs(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // holds until the window closes
  }
  for (const fn of [...listeners]) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const usePrefs = (): Prefs => useSyncExternalStore(subscribe, getPrefs, getPrefs);

/** Reads again from storage; for tests. */
export function _resetPrefsForTests(): void {
  current = null;
}
