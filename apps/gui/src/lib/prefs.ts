// App-level preferences (the settings dialog): language, theme, typography sizes, motion and desktop
// notifications. Kept in localStorage; theme, motion and font sizes are applied to <html> as
// data-theme / data-look / data-motion / --ui-size / --chat-size (the stylesheets read them), the language through i18n.
import { useSyncExternalStore } from "react";

import { finishMotion } from "../design/motion";
import { type LocalePref, setLocalePref } from "../i18n";

export type ThemePref = "dark" | "paper" | "system";
export type MotionPref = "full" | "reduce";
export type NotifyPref = "all" | "mentions" | "mute";

export const UI_SIZE_MIN = 12;
export const UI_SIZE_MAX = 16;
export const DEFAULT_UI_SIZE = 13;

export const CHAT_SIZE_MIN = 13;
export const CHAT_SIZE_MAX = 20;
export const DEFAULT_CHAT_SIZE = 14;

export interface Prefs {
  locale: LocalePref;
  theme: ThemePref;
  motion: MotionPref;
  notify: NotifyPref;
  notifySound: boolean;
  uiSize: number;
  chatSize: number;
  /** The new look (#card-1201), not confirmed yet: off is the app as it was. */
  newLook: boolean;
}

const KEY = "quattro.prefs";
// motion plays by default whatever the OS "reduce animations" setting says (product decision)
const DEFAULTS: Prefs = {
  locale: "system",
  theme: "dark",
  motion: "full",
  notify: "mentions",
  notifySound: true,
  uiSize: DEFAULT_UI_SIZE,
  chatSize: DEFAULT_CHAT_SIZE,
  newLook: false,
};

export function clampFontSize(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Whether an incoming message should trigger a desktop notification under the chosen level. */
export function shouldNotifyMessage(
  m: { kind: string; sender: string; mentions: readonly string[] },
  mode: NotifyPref,
): boolean {
  if (mode === "mute" || m.kind === "system" || m.kind === "aside" || m.sender === "boss") return false;
  if (mode === "all") return true;
  return m.mentions.includes("boss") || m.kind === "ask";
}

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>;
    return {
      ...DEFAULTS,
      ...raw,
      newLook: raw.newLook === true,
      uiSize: clampFontSize(raw.uiSize, UI_SIZE_MIN, UI_SIZE_MAX, DEFAULT_UI_SIZE),
      chatSize: clampFontSize(raw.chatSize, CHAT_SIZE_MIN, CHAT_SIZE_MAX, DEFAULT_CHAT_SIZE),
    };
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
  if (prefs.newLook) root.dataset.look = "new";
  else delete root.dataset.look;
  if (prefs.uiSize === DEFAULT_UI_SIZE) root.style.removeProperty("--ui-size");
  else root.style.setProperty("--ui-size", `${prefs.uiSize}px`);
  if (prefs.chatSize === DEFAULT_CHAT_SIZE) root.style.removeProperty("--chat-size");
  else root.style.setProperty("--chat-size", `${prefs.chatSize}px`);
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
  const nextValue =
    key === "uiSize"
      ? clampFontSize(value, UI_SIZE_MIN, UI_SIZE_MAX, DEFAULT_UI_SIZE)
      : key === "chatSize"
        ? clampFontSize(value, CHAT_SIZE_MIN, CHAT_SIZE_MAX, DEFAULT_CHAT_SIZE)
        : value;
  prefs = { ...prefs, [key]: nextValue };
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

/** Whether the new look is on. Everything new asks this; in CSS it is `:root[data-look="new"]`. */
export const useNewLook = () => usePrefs().newLook;
