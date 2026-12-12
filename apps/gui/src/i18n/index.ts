// Languages of the app (i18next + react-i18next).
//
// - Text lives in `i18n/locales/<locale>/<namespace>.json`: one namespace per area of the app
//   (NAMESPACES), so each area's text sits in its own file. English (`en`) is the reference: its
//   files type every key (i18next.d.ts), and `pnpm check` (scripts/check-i18n.mjs) holds every other
//   locale to the same keys, plural forms and placeholders.
// - A locale's files are loaded when it is first used (one chunk per file), all of them before the
//   app shows it, so nothing renders half translated.
// - Components read text with `useTranslation(ns)`, which also re-renders them when the language
//   changes; code outside React (formatters, the store) calls `i18n.t` at the moment it builds text.
// - Adding a locale: a folder under locales/ with the same files, and an entry in LOCALES.
import i18n from "i18next";
import resourcesToBackend from "i18next-resources-to-backend";
import { initReactI18next } from "react-i18next";

// (not imported from lib/api, which itself uses this module)
const inTauri = "__TAURI_INTERNALS__" in window;

/** The app's languages, each named in itself (so a wrong pick can always be undone). */
export const LOCALES = [
  { code: "zh-CN", name: "简体中文" },
  { code: "en", name: "English" },
] as const;
export type Locale = (typeof LOCALES)[number]["code"];
/** The setting: a locale, or whatever the OS uses. */
export type LocalePref = Locale | "system";

/** Areas of the app, one text file each. */
export const NAMESPACES = [
  "common",
  "app",
  "settings",
  "chat",
  "panel",
  "tasks",
  "changes",
  "files",
  "library",
  "members",
  "activity",
  "notices",
  "errors",
] as const;
export type Namespace = (typeof NAMESPACES)[number];

/** Used for anything a locale lacks (the check keeps that from happening in a release). */
const FALLBACK: Locale = "en";

const codes: readonly string[] = LOCALES.map((l) => l.code);
const has = (code: string): code is Locale => codes.includes(code);

/**
 * Any BCP-47 tag (from the OS, the browser or a setting) onto a supported locale:
 * 1. the tag itself when it is one (zh-CN, en, a future zh-TW or ja);
 * 2. Chinese by script — Traditional (Hant, TW, HK, MO) → zh-TW, Simplified → zh-CN — when that
 *    locale exists, else the other Chinese one;
 * 3. the language alone (ja-JP → ja, en-GB → en);
 * 4. English.
 */
export function matchLocale(tag: string | null | undefined): Locale {
  let canonical = "";
  try {
    canonical = tag ? Intl.getCanonicalLocales(tag)[0] : "";
  } catch {
    // not a valid tag: the fallback below
  }
  if (has(canonical)) return canonical;
  const loc = canonical ? new Intl.Locale(canonical).maximize() : null;
  if (loc?.language === "zh") {
    const traditional = loc.script === "Hant";
    const preferred = traditional ? "zh-TW" : "zh-CN";
    const other = traditional ? "zh-CN" : "zh-TW";
    if (has(preferred)) return preferred;
    if (has(other)) return other;
  }
  if (loc && has(loc.language)) return loc.language;
  return FALLBACK;
}

/**
 * The OS language. In the desktop app it comes from the OS itself (the webview's navigator.language
 * is often the browser engine's, not the user's); in a browser from navigator.languages.
 */
async function systemLocale(): Promise<Locale> {
  if (inTauri) {
    try {
      const { locale } = await import("@tauri-apps/plugin-os");
      const tag = await locale();
      if (tag) return matchLocale(tag);
    } catch {
      // no OS answer: the webview's guess below
    }
  }
  return matchLocale(navigator.languages?.[0] ?? navigator.language);
}

let pref: LocalePref = "system";
// each request to change the language gets a number; only the newest one is applied (a slow OS
// lookup started before a manual choice must not undo it)
let request = 0;

const resolve = async (p: LocalePref): Promise<Locale> => (p === "system" ? systemLocale() : p);

/** Loads the language the setting picks and starts i18next; awaited before the first render. */
export async function initI18n(initial: LocalePref) {
  pref = initial;
  const lng = await resolve(initial);
  await i18n
    .use(resourcesToBackend((l: string, ns: string) => import(`./locales/${l}/${ns}.json`)))
    .use(initReactI18next)
    .init({
      lng,
      fallbackLng: FALLBACK,
      supportedLngs: LOCALES.map((l) => l.code),
      load: "currentOnly",
      ns: NAMESPACES,
      defaultNS: "common",
      // React escapes what it renders
      interpolation: { escapeValue: false },
      react: { useSuspense: false },
    });
  document.documentElement.lang = lng;
  i18n.on("languageChanged", (l) => (document.documentElement.lang = l));
  // a "system" choice follows the OS when it changes while the app runs (checked when it comes back to focus)
  window.addEventListener("focus", () => {
    if (pref === "system") void setLocalePref("system");
  });
}

/** Applies a new setting; the whole app switches in place (drafts, scroll and open views stay). */
export async function setLocalePref(next: LocalePref) {
  pref = next;
  const mine = ++request;
  const lng = await resolve(next);
  if (mine !== request) return;
  // always asked, even when it is the language shown: it supersedes a switch still loading
  await i18n.changeLanguage(lng);
}

/**
 * Text for a key known only at run time (an error code from the daemon, an engine's effort name):
 * null when the locale has no such key, so the caller keeps its own text. Static keys use the typed t().
 */
export function tDynamic(key: string, params?: Record<string, unknown>): string | null {
  // the same options for both: a plural (count) or context key exists only in its forms
  if (!i18n.exists(key, params)) return null;
  return (i18n.t as unknown as (k: string, o?: object) => string)(key, params);
}

/** The language in use now (for Intl formatters): the locale the app shows, as registered. */
export const currentLocale = (): Locale => (has(i18n.language) ? i18n.language : matchLocale(i18n.language));

export default i18n;
