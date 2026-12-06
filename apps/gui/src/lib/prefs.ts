// App-level preferences (the settings dialog): theme and motion. Kept in localStorage and applied
// to <html> as data-theme / data-motion, which the stylesheets read.
import { useSyncExternalStore } from "react";

export type ThemePref = "dark" | "paper" | "system";
export type MotionPref = "full" | "reduce";
export interface Prefs {
  theme: ThemePref;
  motion: MotionPref;
}

const KEY = "quattro.prefs";
// motion plays by default whatever the OS "reduce animations" setting says (product decision)
const DEFAULTS: Prefs = { theme: "dark", motion: "full" };

function load(): Prefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

let prefs = load();
const listeners = new Set<() => void>();
const light = matchMedia("(prefers-color-scheme: light)");

function apply() {
  const root = document.documentElement;
  const paper = prefs.theme === "paper" || (prefs.theme === "system" && light.matches);
  if (paper) root.dataset.theme = "paper";
  else delete root.dataset.theme;
  root.dataset.motion = prefs.motion;
}

/** Applies the saved preferences (at startup) and follows the OS theme while "system" is chosen. */
export function startPrefs() {
  apply();
  light.addEventListener("change", apply);
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  prefs = { ...prefs, [key]: value };
  localStorage.setItem(KEY, JSON.stringify(prefs));
  apply();
  listeners.forEach((l) => l());
}

export const usePrefs = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => prefs,
  );
