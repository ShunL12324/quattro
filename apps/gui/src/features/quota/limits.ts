// The engines' allowances, outside the components (#664): when a window resets, and whether a
// member's engine is used up.
import { currentLocale } from "../../i18n";
import { type Engine } from "../../lib/api";
import { hhmm } from "../../lib/format";
import { useStore } from "../../lib/store";

/** When a window resets: "22:30" today, "周一 08:00" within a week, "12/22 08:00" after that; null once passed. */
export function resetText(iso: string, now = Date.now()): string | null {
  const at = new Date(iso);
  const ms = at.getTime() - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const locale = currentLocale();
  const time = hhmm(iso);
  const days = ms / 86_400_000;
  const today = new Date(now);
  const sameDay =
    at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate();
  if (sameDay) return time;
  if (days < 6) return `${at.toLocaleDateString(locale, { weekday: "short" })} ${time}`;
  return `${at.toLocaleDateString(locale, { month: "numeric", day: "numeric" })} ${time}`;
}

/** Whether a member's engine can run no turns now (its allowance used up). */
export function useEngineLimited(engine: Engine | string) {
  return useStore((s) => !!s.quota[engine]?.limited);
}
