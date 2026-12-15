// App-level preferences (the settings dialog): language, theme, motion and desktop notifications.
// Kept in localStorage; theme and motion are applied to <html> as data-theme / data-motion (the
// stylesheets read them), the language through i18n.
import { useSyncExternalStore } from "react";

import { finishMotion } from "../design/motion";
import { type LocalePref, setLocalePref } from "../i18n";

export type ThemePref = "dark" | "paper" | "system";
export type MotionPref = "full" | "reduce";
export type NotifyPref = "all" | "mentions" | "mute";
export interface Prefs {
  locale: LocalePref;
  theme: ThemePref;
  motion: MotionPref;
  notify: NotifyPref;
  notifySound: boolean;
}

const KEY = "quattro.prefs";
// motion plays by default whatever the OS "reduce animations" setting says (product decision)
const DEFAULTS: Prefs = { locale: "system", theme: "dark", motion: "full", notify: "mentions", notifySound: true };

/** Whether an incoming message should trigger a desktop notification under the chosen level. */
export function shouldNotifyMessage(
  m: { kind: string; sender: string; mentions: readonly string[] },
  mode: NotifyPref,
): boolean {
  if (mode === "mute" || m.kind === "system" || m.sender === "boss") return false;
  if (mode === "all") return true;
  return m.mentions.includes("boss") || m.kind === "ask";
}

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
  root.dataset.motion = prefs.motion;
  if ((root.dataset.theme === "paper") === paper) return;
  const swap = () => {
    if (paper) root.dataset.theme = "paper";
    else delete root.dataset.theme;
  };
  // A new theme restyles the whole window in one long frame. Cross-fade the old picture into the
  // new one (140 ms, base.css :root[data-swap]) so no half-old, half-new frame is ever shown.
  if (prefs.motion === "reduce" || !document.startViewTransition) return swap();
  root.dataset.swap = "theme";
  void document.startViewTransition(swap).finished.finally(() => delete root.dataset.swap);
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
