// Rough spans of time, and what counts as long.
import i18n from "../i18n";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** After how long a colour hints that it lasts long (seconds). Nothing else follows from it. */
export const LONG = { step: 15 * MINUTE, asks: HOUR, waits: 4 * HOUR };

/** A rough span: 刚刚, N 分钟, N 小时, N 天; `ahead`: one still to come. */
export function rough(seconds: number, ahead = false) {
  const [key, unit] =
    seconds < MINUTE
      ? (["now", MINUTE] as const)
      : seconds < HOUR
        ? (["minutes", MINUTE] as const)
        : seconds < 2 * DAY
          ? (["hours", HOUR] as const)
          : (["days", DAY] as const);
  return i18n.t(`members:time.${ahead ? "in" : "for"}.${key}`, { count: Math.floor(seconds / unit) });
}
