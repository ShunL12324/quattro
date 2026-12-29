// Settings → Statistics: token usage across all projects on this computer.
// Top to bottom: range switcher, the total with its four parts under it,
// stacked monotone wave, engines, models, threads (top 8 + ShowMore).
import "./stats.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { EngineMark, Icon } from "../../design";
import { roll } from "../../design/motion";
import { currentLocale } from "../../i18n";
import { ApiError, engineFacts, errorText, type StatsRange, type TokenStats, type Usage } from "../../lib/api";
import { useStore } from "../../lib/store";
import { Seg, type SegOption } from "../../ui/Seg";
import { ShowMore } from "../../ui/ShowMore";
import { tip } from "../../ui/tooltip";
import { formatCompact, formatExact, isAllUnreported, totalTokens, USAGE_PARTS } from "./math";
import { type StatsState } from "./types";
import { WaveChart } from "./WaveChart";

const THREADS_PAGE = 8;

function formatDateMedium(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(currentLocale(), { year: "numeric", month: "short", day: "numeric" }).format(d);
}

function formatSpan(fromIso: string, toIso: string, range: StatsRange): string {
  const from = new Date(fromIso);
  const to = new Date(toIso);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return "";
  const locale = currentLocale();
  if (range === "today") {
    return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(from);
  }
  const sameYear = from.getFullYear() === to.getFullYear();
  const fmt = new Intl.DateTimeFormat(
    locale,
    sameYear ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" },
  );
  return `${fmt.format(from)} – ${fmt.format(to)}`;
}

/** Smooth rolling digit display (jumps straight under reduced motion via motion.ts roll()). */
function RollingNumber({ value, className }: { value: string; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const init = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!init.current) {
      init.current = true;
      el.dataset.value = value;
      el.textContent = value;
      el.setAttribute("aria-label", value);
      return;
    }
    roll(el, value);
  }, [value]);
  return <span ref={ref} className={className} />;
}

/**
 * Reads GET /api/stats/tokens?range=... from the daemon.
 * - Keeps the previous range's numbers on screen while a new range loads.
 * - Drops any late/out-of-order response for a range that is no longer selected.
 * - Distinguishes an older daemon (404) from general request errors.
 */
function useTokenStats(range: StatsRange): { state: StatsState; retry: () => void } {
  const api = useStore((s) => s.api);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<StatsState>({ kind: "loading" });
  const reqIdRef = useRef(0);
  const lastDataRef = useRef<TokenStats | null>(null);

  const retry = useCallback(() => {
    lastDataRef.current = null;
    setState({ kind: "loading" });
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!api) return;
    const seq = ++reqIdRef.current;
    const ctrl = new AbortController();

    // Keep the old picture visible while switching ranges; only show skeleton on initial load or retry.
    setState((cur) => {
      if (cur.kind === "ready") return { kind: "ready", data: cur.data, refreshing: true };
      if (lastDataRef.current) return { kind: "ready", data: lastDataRef.current, refreshing: true };
      return { kind: "loading" };
    });

    api
      .tokenStats(range, ctrl.signal)
      .then((data) => {
        if (ctrl.signal.aborted || reqIdRef.current !== seq) return;
        lastDataRef.current = data;
        setState({ kind: "ready", data, refreshing: false });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || reqIdRef.current !== seq) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof ApiError && err.status === 404) {
          lastDataRef.current = null;
          setState({ kind: "unsupported" });
          return;
        }
        setState({ kind: "error", message: errorText(err) });
      });

    return () => {
      ctrl.abort();
    };
  }, [api, range, attempt]);

  return { state, retry };
}

function usageTip(u: Usage, t: ReturnType<typeof useTranslation<"settings">>["t"], extra?: string): string {
  const parts: string[] = [
    t("stats.tipLine", { label: t("stats.allTokens"), amount: formatExact(totalTokens(u)) }),
    ...USAGE_PARTS.map((part) => t("stats.tipLine", { label: t(part.label), amount: formatExact(u[part.key]) })),
  ];
  if (extra) parts.push(extra);
  return parts.join("\n");
}

function StatsHero({ data, allRangeUnreported }: { data: TokenStats; allRangeUnreported: boolean }) {
  const { t } = useTranslation("settings");
  return (
    <>
      {/* The total, and under it the four parts it is made of; never 0 if all unreported */}
      {allRangeUnreported ? (
        <div className="stats-hero">
          <div className="stats-metric">
            <span className="stats-metric-label">{t("stats.allTokens")}</span>
            <span className="stats-metric-big is-unreported">{t("stats.notReported")}</span>
          </div>
        </div>
      ) : (
        <div className="stats-hero" {...tip(usageTip(data.total, t))}>
          <div className="stats-metric">
            <span className="stats-metric-label">{t("stats.allTokens")}</span>
            <RollingNumber value={formatCompact(totalTokens(data.total))} className="stats-metric-big" />
          </div>
          <div className="stats-parts">
            {USAGE_PARTS.map((part) => (
              <div key={part.key} className="stats-metric">
                <span className="stats-metric-label">{t(part.label)}</span>
                <RollingNumber value={formatCompact(data.total[part.key])} className="stats-metric-sub" />
              </div>
            ))}
          </div>
        </div>
      )}

      {(data.unreported > 0 || allRangeUnreported) && (
        <p className="stats-footnote">
          {allRangeUnreported
            ? t("stats.allUnreported", { count: data.turns })
            : t("stats.someUnreported", { unreported: data.unreported, turns: data.turns })}
        </p>
      )}
    </>
  );
}

function EnginesBreakdown({ engines }: { engines: TokenStats["engines"] }) {
  const { t } = useTranslation("settings");
  const maxEngine = Math.max(1, ...engines.map((e) => totalTokens(e.total)));
  return (
    <section className="stats-group" aria-label={t("stats.enginesHeading")}>
      <h3 className="stats-heading">{t("stats.enginesHeading")}</h3>
      <div className="stats-list">
        {engines.map((e) => {
          const used = totalTokens(e.total);
          const allUnreported =
            (e.turns > 0 && e.unreported === e.turns) ||
            (used === 0 && (e.unreported > 0 || !engineFacts(e.engine).reportsTokens));
          const ratio = allUnreported ? 0 : Math.max(used > 0 ? 0.02 : 0, used / maxEngine);
          const detail = allUnreported
            ? e.turns > 0
              ? t("stats.notReportedTip", { count: e.turns })
              : t("stats.notReported")
            : usageTip(
                e.total,
                t,
                e.unreported > 0
                  ? t("stats.turnsPartialTip", { turns: e.turns, unreported: e.unreported })
                  : t("stats.turnsTip", { count: e.turns }),
              );
          return (
            <div key={e.engine} className="stats-bar-row" {...tip(detail)}>
              <span className="stats-name clip">
                <EngineMark id={e.engine} size={15} color />
                <span className="clip">{engineFacts(e.engine).name}</span>
              </span>
              {allUnreported ? (
                <span className="stats-unreported">
                  {e.turns > 0 ? t("stats.notReportedTurns", { count: e.turns }) : t("stats.notReported")}
                </span>
              ) : (
                <>
                  <span className="stats-bar-track" aria-hidden="true">
                    <span
                      className="stats-bar-fill"
                      style={{
                        color: engineFacts(e.engine).color,
                        transform: `scaleX(${ratio})`,
                      }}
                    />
                  </span>
                  <span className="stats-value">{formatCompact(used)}</span>
                </>
              )}
            </div>
          );
        })}
      </div>
      {engines.map(({ engine }) => {
        const note = engineFacts(engine).tokensNote;
        return (
          note && (
            <p key={engine} className="stats-footnote">
              {t(note)}
            </p>
          )
        );
      })}
    </section>
  );
}

function ModelsBreakdown({
  models,
  modelsSince,
  from,
}: {
  models: TokenStats["models"];
  modelsSince: string | null;
  from: string;
}) {
  const { t } = useTranslation("settings");
  const maxModel = Math.max(1, ...models.map((m) => totalTokens(m.total)));
  const hasUnknownModel = models.some((m) => m.model === null);
  const showModelsSince = modelsSince !== null && (hasUnknownModel || Date.parse(modelsSince) > Date.parse(from));
  return (
    <section className="stats-group" aria-label={t("stats.modelsHeading")}>
      <h3 className="stats-heading">{t("stats.modelsHeading")}</h3>
      <div className="stats-list">
        {models.map((m) => {
          const used = totalTokens(m.total);
          const unreported = used === 0 && !engineFacts(m.engine).reportsTokens;
          const ratio = unreported ? 0 : Math.max(used > 0 ? 0.02 : 0, used / maxModel);
          const unknown = m.model === null;
          return (
            <div
              key={m.model === null ? `${m.engine}:unknown` : `${m.engine}:model:${m.model}`}
              className="stats-bar-row"
              {...tip(unreported ? t("stats.notReported") : usageTip(m.total, t))}
            >
              <span className={`stats-name clip ${unknown ? "is-muted" : ""}`}>
                <EngineMark id={m.engine} size={14} color />
                <span className="clip">
                  {unknown ? t("stats.modelNotKept", { engine: engineFacts(m.engine).name }) : m.model}
                </span>
              </span>
              {unreported ? (
                <span className="stats-unreported">{t("stats.notReported")}</span>
              ) : (
                <>
                  <span className="stats-bar-track" aria-hidden="true">
                    <span
                      className="stats-bar-fill"
                      style={{
                        color: engineFacts(m.engine).color,
                        transform: `scaleX(${ratio})`,
                      }}
                    />
                  </span>
                  <span className="stats-value">{formatCompact(used)}</span>
                </>
              )}
            </div>
          );
        })}
      </div>
      {showModelsSince && modelsSince && (
        <p className="stats-footnote">{t("stats.modelsSince", { date: formatDateMedium(modelsSince) })}</p>
      )}
    </section>
  );
}

function ThreadsBreakdown({ threads, range }: { threads: TokenStats["threads"]; range: StatsRange }) {
  const { t } = useTranslation("settings");
  const [expanded, setExpanded] = useState<{ range: StatsRange; count: number }>({
    range,
    count: THREADS_PAGE,
  });
  const shownThreads = expanded.range === range ? expanded.count : THREADS_PAGE;
  const visibleThreads = threads.slice(0, shownThreads);
  const hiddenThreads = Math.max(0, threads.length - visibleThreads.length);

  return (
    <section className="stats-group" aria-label={t("stats.threadsHeading")}>
      <h3 className="stats-heading">{t("stats.threadsHeading")}</h3>
      <div className="stats-list">
        {visibleThreads.map((th) => {
          const used = totalTokens(th.total);
          const allUnreported =
            used === 0 && (th.unreported > 0 || th.engines.some((e) => !engineFacts(e.engine).reportsTokens));
          const engineSplit = th.engines
            .map((e) => {
              const n = totalTokens(e.total);
              const label = engineFacts(e.engine).name;
              return n === 0 && (!engineFacts(e.engine).reportsTokens || th.unreported > 0)
                ? t("stats.tipLine", { label, amount: t("stats.notReported") })
                : `${label} ${formatCompact(n)}`;
            })
            .join(" · ");
          const detail = allUnreported
            ? th.unreported > 0
              ? t("stats.notReportedTip", { count: th.unreported })
              : t("stats.notReported")
            : usageTip(th.total, t, engineSplit || undefined);
          return (
            <div key={th.group_id} className="stats-thread-row" {...tip(detail)}>
              <span className="stats-thread-title clip">{th.title === null ? t("stats.headquarters") : th.title}</span>
              <span className="stats-thread-project clip">{th.project}</span>
              {allUnreported ? (
                <span className="stats-unreported">{t("stats.notReported")}</span>
              ) : (
                <span className="stats-value">{formatCompact(used)}</span>
              )}
            </div>
          );
        })}
      </div>
      {hiddenThreads > 0 && (
        <div className="stats-more">
          <ShowMore
            left={hiddenThreads}
            page={THREADS_PAGE}
            onMore={() =>
              setExpanded((cur) => ({
                range,
                count: (cur.range === range ? cur.count : THREADS_PAGE) + THREADS_PAGE,
              }))
            }
          />
        </div>
      )}
    </section>
  );
}

function StatsBody({ data }: { data: TokenStats }) {
  const { t } = useTranslation("settings");
  const allRangeUnreported =
    isAllUnreported(data) ||
    (totalTokens(data.total) === 0 &&
      data.engines.length > 0 &&
      data.engines.every((e) => !engineFacts(e.engine).reportsTokens || (e.turns > 0 && e.unreported === e.turns)));

  // Empty state when no turns were recorded in this window (or ever).
  if (data.turns === 0) {
    return (
      <div className="stats-empty" role="status">
        <span className="stats-empty-icon" aria-hidden="true">
          <Icon name="activity" size={24} />
        </span>
        <p className="stats-empty-title">
          {data.first === null ? t("stats.emptyNeverTitle") : t("stats.emptyRangeTitle")}
        </p>
        <p className="stats-empty-copy">
          {data.first === null ? t("stats.emptyNeverCopy") : t("stats.emptyRangeCopy")}
        </p>
      </div>
    );
  }

  return (
    <>
      <StatsHero data={data} allRangeUnreported={allRangeUnreported} />
      {/* Flowing stacked wave (omitted completely when every turn in the range is unreported) */}
      {!allRangeUnreported && <WaveChart data={data} />}
      {data.engines.length > 0 && <EnginesBreakdown engines={data.engines} />}
      {data.models.length > 0 && (
        <ModelsBreakdown models={data.models} modelsSince={data.models_since} from={data.from} />
      )}
      {data.threads.length > 0 && <ThreadsBreakdown threads={data.threads} range={data.range} />}
    </>
  );
}

export function StatsSection() {
  const { t } = useTranslation(["settings", "common"]);
  const [range, setRange] = useState<StatsRange>("7d");
  const { state, retry } = useTokenStats(range);

  const rangeOptions = useMemo<SegOption<StatsRange>[]>(
    () => [
      { value: "today", label: t("stats.range.today") },
      { value: "7d", label: t("stats.range.7d") },
      { value: "30d", label: t("stats.range.30d") },
      { value: "all", label: t("stats.range.all") },
    ],
    [t],
  );

  const spanText = state.kind === "ready" ? formatSpan(state.data.from, state.data.to, state.data.range) : "";

  return (
    <div className="stack stats" aria-busy={state.kind === "loading" || (state.kind === "ready" && state.refreshing)}>
      <div className="stats-top">
        <Seg options={rangeOptions} value={range} onChange={setRange} small label={t("stats.rangeLabel")} />
        {spanText && <span className="stats-span">{spanText}</span>}
      </div>

      {state.kind === "loading" && (
        <div className="stats-loading" role="status">
          <div className="stats-skel-hero">
            <span className="stats-skel stats-skel--big" />
            <span className="stats-skel stats-skel--sub" />
          </div>
          <div className="stats-skel stats-skel--wave" />
          <div className="stats-skel-rows">
            <span className="stats-skel stats-skel--row" />
            <span className="stats-skel stats-skel--row" />
            <span className="stats-skel stats-skel--row" />
          </div>
          <span className="stats-sr">{t("stats.loading")}</span>
        </div>
      )}

      {state.kind === "unsupported" && (
        <div className="stats-empty" role="status">
          <span className="stats-empty-icon" aria-hidden="true">
            <Icon name="activity" size={24} />
          </span>
          <p className="stats-empty-title">{t("stats.unsupportedTitle")}</p>
          <p className="stats-empty-copy">{t("stats.unsupportedCopy")}</p>
        </div>
      )}

      {state.kind === "error" && (
        <div className="stats-error" role="alert">
          <span className="stats-error-icon" aria-hidden="true">
            <Icon name="warning" size={18} />
          </span>
          <div className="stats-error-copy">
            <p className="stats-error-title">{t("stats.errorTitle")}</p>
            <p className="stats-error-detail">{state.message}</p>
          </div>
          <button type="button" className="btn mini" onClick={retry}>
            <Icon name="retry" size={14} />
            {t("common:action.retry")}
          </button>
        </div>
      )}

      {state.kind === "ready" && <StatsBody data={state.data} />}
    </div>
  );
}
