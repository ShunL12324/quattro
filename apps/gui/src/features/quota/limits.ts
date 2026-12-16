// The engines' allowances, outside the components (#664): when a window resets, and whether a
// member's engine is used up.
import { currentLocale } from "../../i18n";
import { type Engine } from "../../lib/api";
import { useStore } from "../../lib/store";

/** When a window resets: "22:30" today, "周一 08:00" within a week, "12/22 08:00" after that. */
export function resetText(iso: string, now = Date.now()) {
  const at = new Date(iso);
  const locale = currentLocale();
  const time = at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const days = (at.getTime() - now) / 86_400_000;
  if (days < 1 && at.getDate() === new Date(now).getDate()) return time;
  if (days < 6) return `${at.toLocaleDateString(locale, { weekday: "short" })} ${time}`;
  return `${at.toLocaleDateString(locale, { month: "numeric", day: "numeric" })} ${time}`;
}

/** Whether a member's engine can run no turns now (its allowance used up). */
export function useEngineLimited(engine: Engine | string) {
  return useStore((s) => !!s.quota[engine]?.limited);
}
