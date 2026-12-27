// The engines' allowances (#663/#664): Codex and Antigravity say how much of each usage window is
// used and when it resets. Settings → 引擎 shows every window; the rail shows one quiet chip only when
// something is nearly or wholly used up; a member whose engine is used up is marked 受限.
import { Fragment } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import i18n, { currentLocale } from "../../i18n";
import { daemonErrorText, ENGINES, type QuotaSnapshot, type QuotaWindow } from "../../lib/api";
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
        : w.window === "monthly"
          ? i18n.t("settings:quota.windowMonthly")
          : w.window;
  return span;
}

/** An amount as a person reads it: "1.2M", "$12.50". */
function amount(n: number, unit: QuotaWindow["unit"]) {
  if (unit === "usd")
    return n.toLocaleString(currentLocale(), { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" });
  return n.toLocaleString(currentLocale(), { notation: "compact", maximumFractionDigits: 1 });
}

/** How much of a window is used: "1.2M of 5M tokens", what there is of it, or the percentage. */
function usedText(w: QuotaWindow) {
  const pct = w.used_pct == null ? "" : i18n.t("settings:quota.used", { pct: w.used_pct });
  if (!w.unit || w.unit === "percent") return pct;
  const said = (key: "amountOf" | "amountUsed" | "amountLeft" | "amountLimit", n: number) =>
    i18n
      .t(`settings:quota.${key}`, {
        n: amount(n, w.unit),
        limit: w.limit == null ? "" : amount(w.limit, w.unit),
        unit: w.unit === "usd" ? "" : i18n.t(w.unit === "tokens" ? "settings:quota.tokens" : "settings:quota.requests"),
      })
      .trim();
  if (w.used != null) return said(w.limit == null ? "amountUsed" : "amountOf", w.used);
  if (w.remaining != null) return said("amountLeft", w.remaining);
  return w.limit == null ? pct : said("amountLimit", w.limit);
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
  // (nothing known: a script that came or went)
  if (!snapshot || (!snapshot.windows.length && !snapshot.error && !snapshot.plan)) return null;
  const facts = [
    snapshot.plan && t("quota.plan", { plan: snapshot.plan }),
    snapshot.credits != null && t("quota.credits", { n: snapshot.credits.toLocaleString(currentLocale()) }),
    snapshot.script && t("quota.fromScript"),
    // (a script that never worked has nothing of any age)
    (snapshot.windows.length > 0 || !snapshot.error) &&
      t("quota.observed", { ago: agoText(snapshot.observed_at, now) }),
  ].filter(Boolean);
  const limitedUntil = snapshot.limited_until ? resetText(snapshot.limited_until, now) : null;
  const seenWindows = new Map<string, number>();
  const windows = snapshot.windows.map((w, i) => {
    const base = `${w.group ?? ""}\0${w.window}`;
    const n = seenWindows.get(base) ?? 0;
    seenWindows.set(base, n + 1);
    return { key: `${base}\0${n}`, w, showGroup: !!w.group && w.group !== snapshot.windows[i - 1]?.group };
  });
  return (
    <div className="quota" data-limited={snapshot.limited || undefined}>
      {snapshot.limited && (
        <div className="quota-limited">
          <Icon name="warning" size={14} />
          {limitedUntil ? t("quota.limitedUntil", { when: limitedUntil }) : t("quota.limited")}
        </div>
      )}
      {snapshot.error && (
        <div className="quota-error">
          <Icon name="warning" size={14} />
          <span>{t("quota.scriptFailed", { error: daemonErrorText(snapshot.error) })}</span>
        </div>
      )}
      {windows.length > 0 && (
        <div className="quota-list">
          {windows.map(({ key, w, showGroup }) => {
            const reset = w.resets_at ? resetText(w.resets_at, now) : null;
            return (
              <Fragment key={key}>
                {/* a model group's windows sit under its name (Antigravity) */}
                {showGroup && <span className="quota-group clip">{w.group}</span>}
                <div className={`quota-window ${(w.used_pct ?? 0) >= NEAR ? "near" : ""}`}>
                  <span className="quota-label clip">{windowLabel(w)}</span>
                  {w.used_pct == null ? (
                    <span />
                  ) : (
                    <span className="meter-bar" aria-hidden="true">
                      <i style={{ transform: `scaleX(${Math.min(100, w.used_pct) / 100})` }} />
                    </span>
                  )}
                  <span className="quota-used">{usedText(w)}</span>
                  <span className="quota-reset">{reset ? t("quota.resets", { when: reset }) : ""}</span>
                </div>
              </Fragment>
            );
          })}
        </div>
      )}
      {facts.length > 0 && <small className="quota-facts">{facts.join(" · ")}</small>}
    </div>
  );
}

/** The one thing worth saying in the rail: an engine used up, else the fullest window from 80 %. */
function alertOf(quota: Record<string, QuotaSnapshot>, now: number) {
  const all = Object.values(quota);
  const limited = all.find((q) => q.limited);
  if (limited) {
    const engine = engineName(limited.engine);
    const until = limited.limited_until ? resetText(limited.limited_until, now) : null;
    return {
      engine: limited.engine,
      limited: true,
      short: i18n.t("settings:quota.chipLimited", { engine }),
      text: until
        ? i18n.t("settings:quota.chipLimitedUntil", { engine, when: until })
        : i18n.t("settings:quota.chipLimited", { engine }),
    };
  }
  let top: { q: QuotaSnapshot; w: QuotaWindow; pct: number } | null = null;
  for (const q of all)
    for (const w of q.windows) {
      const pct = w.used_pct ?? 0;
      if (pct >= NEAR && (!top || pct > top.pct)) top = { q, w, pct };
    }
  if (!top) return null;
  const engine = top.w.group ?? engineName(top.q.engine);
  const reset = top.w.resets_at ? resetText(top.w.resets_at, now) : null;
  return {
    engine: top.q.engine,
    limited: false,
    short: i18n.t("settings:quota.chipNoReset", { engine, pct: top.pct }),
    text: reset
      ? i18n.t("settings:quota.chip", { engine, pct: top.pct, when: reset })
      : i18n.t("settings:quota.chipNoReset", { engine, pct: top.pct }),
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
