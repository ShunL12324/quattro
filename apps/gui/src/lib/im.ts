// IM channels on the app side: the language they speak in follows the app's, so what the channel
// says itself (command replies, labels) reads like the app.
import i18n, { currentLocale, tDynamic } from "../i18n";
import type { Api, ImStatus } from "./api";

/** Tells every channel the app's language. */
export function syncImLang(api: Api, channels: readonly ImStatus[]) {
  const lang = currentLocale();
  for (const ch of channels) {
    if (ch.lang !== lang) void api.imLang(ch.id, lang).catch(() => undefined);
  }
}

let listening = false;

/** Keeps the channels' language in step with the app's (once per app run). */
export function followAppLanguage(read: () => { api: Api | null; im: ImStatus[] }) {
  if (listening) return;
  listening = true;
  i18n.on("languageChanged", () => {
    // A restart can replace both the client and the channels after this listener is installed.
    const { api, im } = read();
    if (api) syncImLang(api, im);
  });
}

/** A channel's name in the app's language ("微信" / "WeChat"); its id for one the app does not know. */
export const channelName = (id: string) => tDynamic(`common:channel.${id}`) ?? id;

/** Whole hours until a time (epoch ms), not below 0. */
export const hoursUntil = (at: number | null) => (at ? Math.max(0, Math.round((at - Date.now()) / 3_600_000)) : 0);
