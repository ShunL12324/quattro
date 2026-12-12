// App-level preferences (the settings dialog): language, theme and motion. Kept in localStorage;
// theme and motion are applied to <html> as data-theme / data-motion (the stylesheets read them),
// the language through i18n.
import { useSyncExternalStore } from "react";

import { finishMotion } from "../design/motion";
import { type LocalePref, setLocalePref } from "../i18n";

export type ThemePref = "dark" | "paper" | "system";
export type MotionPref = "full" | "reduce";
export interface Prefs {
  locale: LocalePref;
  theme: ThemePref;
  motion: MotionPref;
}

const KEY = "quattro.prefs";
// motion plays by default whatever the OS "reduce animations" setting says (product decision)
const DEFAULTS: Prefs = { locale: "system", theme: "dark", motion: "full" };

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

/** The saved preferences, as read at startup (the language is loaded from them before the first render). */
export const initialPrefs = (): Prefs => prefs;

/** Applies the saved preferences (at startup) and follows the OS theme while "system" is chosen. */
export function startPrefs() {
  apply();
  light.addEventListener("change", apply);
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  prefs = { ...prefs, [key]: value };
  localStorage.setItem(KEY, JSON.stringify(prefs));
  apply();
  // switching to reduced motion lands everything that is moving at its end state
  if (key === "motion" && value === "reduce") finishMotion();
  if (key === "locale") void setLocalePref(value as LocalePref);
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
