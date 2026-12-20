// The engines' allowances (#663/#664): Codex and Antigravity say how much of each usage window is
// used and when it resets. Settings → 引擎 shows every window; the rail shows one quiet chip only when
// something is nearly or wholly used up; a member whose engine is used up is marked 受限.
import { Fragment } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import i18n, { currentLocale } from "../../i18n";
import { ENGINES, type QuotaSnapshot, type QuotaWindow } from "../../lib/api";
import { actions, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { useNow } from "../chat/runs";
import { resetText } from "./limits";

/** From this much used, the rail mentions it. */
const NEAR = 80;

const engineName = (id: string) => ENGINES.find((e) => e[0] === id)?.[1] ?? id;

/** "5 小时", "每周", or the daemon's own label for another window. */
function windowLabel(w: QuotaWindow) {
  const span =
    w.window === "5h"
      ? i18n.t("settings:quota.window5h")
      : w.window === "weekly"
        ? i18n.t("settings:quota.windowWeekly")
        : w.window;
  return span;
}

function agoText(iso: string, now: number) {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return i18n.t("settings:quota.justNow");
  if (minutes < 60) return i18n.t("settings:quota.minutesAgo", { n: minutes });
  return i18n.t("settings:quota.hoursAgo", { n: Math.round(minutes / 60) });
}

/** An engine's windows in Settings → 引擎: a bar each, how much is used, when it resets. */
export function QuotaBars({ snapshot }: { snapshot: QuotaSnapshot | undefined }) {
  const { t } = useTranslation("settings");
  const now = useNow(!!snapshot, 60_000);
  if (!snapshot) return null;
  const facts = [
    snapshot.plan && t("quota.plan", { plan: snapshot.plan }),
    snapshot.credits != null && t("quota.credits", { n: snapshot.credits.toLocaleString(currentLocale()) }),
    t("quota.observed", { ago: agoText(snapshot.observed_at, now) }),
  ].filter(Boolean);
  return (
    <div className="quota" data-limited={snapshot.limited || undefined}>
      {snapshot.limited && (
        <div className="quota-limited">
          <Icon name="warning" size={14} />
          {snapshot.limited_until
            ? t("quota.limitedUntil", { when: resetText(snapshot.limited_until, now) })
            : t("quota.limited")}
        </div>
      )}
      {snapshot.windows.map((w, i) => (
        <Fragment key={i}>
          {/* a model group's windows sit under its name (Antigravity) */}
          {w.group && w.group !== snapshot.windows[i - 1]?.group && <span className="quota-group clip">{w.group}</span>}
          <div className={`quota-window ${w.used_pct >= NEAR ? "near" : ""}`}>
            <span className="quota-label clip">{windowLabel(w)}</span>
            <span className="meter-bar" aria-hidden="true">
              <i style={{ transform: `scaleX(${Math.min(100, w.used_pct) / 100})` }} />
            </span>
            <span className="quota-used">{t("quota.used", { pct: w.used_pct })}</span>
            <span className="quota-reset">
              {w.resets_at ? t("quota.resets", { when: resetText(w.resets_at, now) }) : ""}
            </span>
          </div>
        </Fragment>
      ))}
      <small className="quota-facts">{facts.join(" · ")}</small>
    </div>
  );
}

/** The one thing worth saying in the rail: an engine used up, else the fullest window from 80 %. */
function alertOf(quota: Record<string, QuotaSnapshot>, now: number) {
  const all = Object.values(quota);
  const limited = all.find((q) => q.limited);
  if (limited) {
    const engine = engineName(limited.engine);
    return {
      engine: limited.engine,
      limited: true,
      short: i18n.t("settings:quota.chipLimited", { engine }),
      text: limited.limited_until
        ? i18n.t("settings:quota.chipLimitedUntil", { engine, when: resetText(limited.limited_until, now) })
        : i18n.t("settings:quota.chipLimited", { engine }),
    };
  }
  let top: { q: QuotaSnapshot; w: QuotaWindow } | null = null;
  for (const q of all)
    for (const w of q.windows) if (w.used_pct >= NEAR && (!top || w.used_pct > top.w.used_pct)) top = { q, w };
  if (!top) return null;
  const engine = top.w.group ?? engineName(top.q.engine);
  return {
    engine: top.q.engine,
    limited: false,
    short: i18n.t("settings:quota.chipNoReset", { engine, pct: top.w.used_pct }),
    text: top.w.resets_at
      ? i18n.t("settings:quota.chip", { engine, pct: top.w.used_pct, when: resetText(top.w.resets_at, now) })
      : i18n.t("settings:quota.chipNoReset", { engine, pct: top.w.used_pct }),
  };
}

/** The rail's quiet chip: only when an engine is nearly or wholly used up; it opens Settings → 引擎. */
export function QuotaChip() {
  const quota = useStore((s) => s.quota);
  const now = useNow(Object.keys(quota).length > 0, 60_000);
  const alert = alertOf(quota, now);
  if (!alert) return null;
  return (
    <button
      type="button"
      className={`nav-row rail-util quota-chip ${alert.limited ? "limited" : ""}`}
      {...tip(alert.text)}
      onClick={() => actions.appSettings("engines")}
    >
      <Icon name={alert.limited ? "warning" : "activity"} size={18} />
      {/* short words in the rail; the reset time is in the tip */}
      <span className="wide clip fill">{alert.short}</span>
    </button>
  );
}
