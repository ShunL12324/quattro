// Stacked monotone area wave of new tokens over time.
// Drawn as pure SVG (no chart library, no SVG <text> so i18n checks stay clean);
// morphs smoothly and interruptibly across range changes, and jumps directly under reduced motion.
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { ms, reduced } from "../../design/motion";
import { currentLocale } from "../../i18n";
import { ENGINES } from "../../lib/api";
import {
  bezierAreaPath,
  bezierLinePath,
  buildStackedWave,
  cacheRead,
  easeStandard,
  engineColorVar,
  formatCompact,
  newTokens,
  niceCeiling,
  sampledAreaPath,
  sampledLinePath,
  sampleStackedWave,
} from "./math";
import { type EngineStats, type StatsBucket, type TokenStats } from "./types";

const SAMPLES = 128;
const CHART_H = 136;
const PAD_TOP = 14;
const PAD_BOTTOM = 4;
const PLOT_H = CHART_H - PAD_TOP - PAD_BOTTOM;

const engineLabel = (id: string) => ENGINES.find((e) => e[0] === id)?.[1] ?? id;

/** Format an axis tick cleanly for the active bucket granularity. */
function formatTick(iso: string, bucket: StatsBucket, range: TokenStats["range"]): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const locale = currentLocale();
  if (range === "today") {
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  }
  if (bucket === "hour") {
    return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(d);
  }
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(d);
}

/** Format a bucket header for the hover/keyboard readout. */
function formatBucketHeading(
  iso: string,
  bucket: StatsBucket,
  range: TokenStats["range"],
  weekOf: (date: string) => string,
): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const locale = currentLocale();
  if (bucket === "hour") {
    const end = new Date(d.getTime() + 3_600_000);
    const hm = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
    if (range === "today") return `${hm.format(d)} – ${hm.format(end)}`;
    const md = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
    return `${md.format(d)}, ${hm.format(d)} – ${hm.format(end)}`;
  }
  if (bucket === "day") {
    return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", weekday: "short" }).format(d);
  }
  const md = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(d);
  return weekOf(md);
}

/** Pick 4–5 evenly distributed bucket indices for crisp, non-overlapping x-axis labels. */
function pickTickIndices(count: number, maxTicks = 5): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0];
  const steps = Math.min(maxTicks - 1, count - 1);
  const set = new Set<number>();
  for (let i = 0; i <= steps; i++) {
    set.add(Math.round((i / steps) * (count - 1)));
  }
  return [...set].sort((a, b) => a - b);
}

interface FrameState {
  ids: string[];
  /** Cumulative top curves normalized to [0, 1], keyed by engine id. */
  tops: Record<string, number[]>;
}

const ZERO_SAMPLES = new Array<number>(SAMPLES + 1).fill(0);

export function WaveChart({ data }: { data: TokenStats }) {
  const { t } = useTranslation("settings");
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const stageRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(460);
  const [hover, setHover] = useState<{ key: string; idx: number } | null>(null);
  const [focus, setFocus] = useState<{ key: string; idx: number } | null>(null);

  // Track exact container width so SVG stroke widths and hover dots never stretch.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w >= 120) setWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Only engines with reported new tokens contribute layers to the wave (largest at bottom).
  const reportedEngines = useMemo<EngineStats[]>(
    () => data.engines.filter((e) => newTokens(e.total) > 0),
    [data.engines],
  );

  // Build exact analytical monotone curves + resampled normalized frames for morphing.
  const computed = useMemo(() => {
    const n = data.buckets.length;
    const rawLayers = reportedEngines.map((e) =>
      Array.from({ length: n }, (_, i) => (e.series[i] ? newTokens(e.series[i]) : 0)),
    );
    const curves = buildStackedWave(rawLayers);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (const layer of rawLayers) sum += layer[i];
      if (sum > peak) peak = sum;
    }
    const yMax = niceCeiling(peak);
    const sampled = sampleStackedWave(curves, yMax, SAMPLES);
    const ids = reportedEngines.map((e) => e.engine);
    const tops: Record<string, number[]> = {};
    ids.forEach((id, idx) => {
      tops[id] = sampled[idx];
    });
    return { rawLayers, curves, peak, yMax, frame: { ids, tops } as FrameState };
  }, [data.buckets.length, reportedEngines]);

  // Interruptible direct-DOM rAF morph between previous and target wave frames.
  // Updating SVG path `d` attributes inside useLayoutEffect avoids any 1-frame flash of the
  // destination curve and keeps morphing at full frame rate with zero React re-renders.
  const areaRefs = useRef<Record<string, SVGPathElement | null>>({});
  const strokeRefs = useRef<Record<string, SVGPathElement | null>>({});
  const currentFrameRef = useRef<FrameState | null>(null);
  const morphingRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const dataKey = `${data.range}:${data.from}:${data.to}:${data.turns}:${reportedEngines.map((e) => e.engine).join(",")}`;
  const prevKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    const ids = computed.frame.ids;

    const writeExact = () => {
      for (let k = 0; k < ids.length; k++) {
        const id = ids[k];
        const top = computed.curves[k];
        const bottom = k > 0 ? computed.curves[k - 1] : null;
        const area = top && top.length > 0 ? bezierAreaPath(top, bottom, computed.yMax, width, PAD_TOP, PLOT_H) : "";
        const stroke = top && top.length > 0 ? bezierLinePath(top, computed.yMax, width, PAD_TOP, PLOT_H) : "";
        areaRefs.current[id]?.setAttribute("d", area);
        strokeRefs.current[id]?.setAttribute("d", stroke);
      }
      currentFrameRef.current = computed.frame;
      morphingRef.current = false;
    };

    const writeSampled = (tops: Record<string, number[]>) => {
      for (let k = 0; k < ids.length; k++) {
        const id = ids[k];
        const top = tops[id] ?? ZERO_SAMPLES;
        const bottom = k > 0 ? (tops[ids[k - 1]] ?? ZERO_SAMPLES) : null;
        areaRefs.current[id]?.setAttribute("d", sampledAreaPath(top, bottom, width, PAD_TOP, PLOT_H));
        strokeRefs.current[id]?.setAttribute("d", sampledLinePath(top, width, PAD_TOP, PLOT_H));
      }
    };

    const prevFrame = currentFrameRef.current;
    const isFirst = prevKeyRef.current === null;
    const isSameData = prevKeyRef.current === dataKey;
    prevKeyRef.current = dataKey;

    if (isFirst || isSameData || !prevFrame || reduced() || ids.length === 0) {
      writeExact();
      return;
    }

    const dur = ms("shift") || 240;

    // Align previous and target cumulative arrays per layer so layers never cross mid-morph.
    const startCum: Record<string, number[]> = {};
    const endCum: Record<string, number[]> = {};
    for (let k = 0; k < ids.length; k++) {
      const id = ids[k];
      const belowId = k > 0 ? ids[k - 1] : null;
      startCum[id] = prevFrame.tops[id] ?? (belowId ? startCum[belowId] : ZERO_SAMPLES);
      endCum[id] = computed.frame.tops[id] ?? (belowId ? endCum[belowId] : ZERO_SAMPLES);
    }

    // Paint t = 0 synchronously before browser paint so the destination never flashes for 1 frame.
    morphingRef.current = true;
    writeSampled(startCum);

    // Always read performance.now() directly (not rAF's argument) so virtual clocks stay in sync.
    const startTime = performance.now();
    const step = () => {
      if (reduced()) {
        writeExact();
        rafRef.current = null;
        return;
      }
      const rawT = Math.min(1, Math.max(0, (performance.now() - startTime) / dur));
      if (rawT >= 1) {
        writeExact();
        rafRef.current = null;
        return;
      }
      const eased = easeStandard(rawT);
      const interpTops: Record<string, number[]> = {};
      for (let k = 0; k < ids.length; k++) {
        const id = ids[k];
        const a = startCum[id];
        const b = endCum[id];
        const prevTop = k > 0 ? interpTops[ids[k - 1]] : null;
        const arr = new Array<number>(SAMPLES + 1);
        for (let s = 0; s <= SAMPLES; s++) {
          const val = a[s] + (b[s] - a[s]) * eased;
          arr[s] = prevTop ? Math.max(prevTop[s], val) : Math.max(0, val);
        }
        interpTops[id] = arr;
      }
      currentFrameRef.current = { ids, tops: interpTops };
      writeSampled(interpTops);
      rafRef.current = requestAnimationFrame(step);
    };

    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [dataKey, computed, width]);

  const hoverIdx = hover && hover.key === dataKey ? hover.idx : null;
  const focusIdx = focus && focus.key === dataKey ? focus.idx : null;

  const bucketCount = data.buckets.length;
  const activeIdx = hoverIdx ?? focusIdx;
  const safeActiveIdx = activeIdx !== null && activeIdx >= 0 && activeIdx < bucketCount ? activeIdx : null;

  const indexFromClientX = (clientX: number): number | null => {
    const el = stageRef.current;
    if (!el || bucketCount === 0) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return bucketCount === 1 ? 0 : Math.round(ratio * (bucketCount - 1));
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (morphingRef.current) return;
    const idx = indexFromClientX(e.clientX);
    if (idx !== null) setHover({ key: dataKey, idx });
  };

  const onPointerLeave = () => {
    setHover(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (bucketCount === 0) return;
    if (e.key === "Escape") {
      setFocus(null);
      setHover(null);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const cur = focusIdx ?? hoverIdx ?? bucketCount - 1;
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? bucketCount - 1
          : Math.max(0, Math.min(bucketCount - 1, cur + (e.key === "ArrowRight" ? 1 : -1)));
    setHover(null);
    setFocus({ key: dataKey, idx: next });
  };

  const tickIndices = useMemo(() => pickTickIndices(bucketCount, width < 380 ? 4 : 5), [bucketCount, width]);

  // Active bucket inspection coordinates & values
  const activeX =
    safeActiveIdx !== null ? (bucketCount <= 1 ? width / 2 : (safeActiveIdx / (bucketCount - 1)) * width) : 0;
  const activeDots = useMemo(() => {
    if (safeActiveIdx === null) return [];
    const baseY = PAD_TOP + PLOT_H;
    let cum = 0;
    return reportedEngines.map((e, k) => {
      const val = computed.rawLayers[k]?.[safeActiveIdx] ?? 0;
      cum += val;
      const y = baseY - (cum / computed.yMax) * PLOT_H;
      return { engine: e.engine, y, val };
    });
  }, [safeActiveIdx, reportedEngines, computed.rawLayers, computed.yMax]);

  const activeDetails = useMemo(() => {
    if (safeActiveIdx === null) return null;
    const iso = data.buckets[safeActiveIdx];
    const heading = formatBucketHeading(iso, data.bucket, data.range, (date) => t("stats.weekOf", { date }));
    const rows = reportedEngines.map((e) => {
      const u = e.series[safeActiveIdx];
      return {
        engine: e.engine,
        name: engineLabel(e.engine),
        added: u ? newTokens(u) : 0,
        cached: u ? cacheRead(u) : 0,
      };
    });
    const anyReported = rows.some((r) => r.added > 0 || r.cached > 0);
    return { heading, rows, anyReported };
  }, [safeActiveIdx, data.buckets, data.bucket, data.range, reportedEngines, t]);

  // Clamp floating popover within stage bounds so it never clips left/right.
  const popoverStyle = useMemo(() => {
    if (safeActiveIdx === null) return undefined;
    const pct = bucketCount <= 1 ? 50 : (safeActiveIdx / (bucketCount - 1)) * 100;
    const alignRight = pct > 62;
    const alignLeft = pct < 38;
    if (alignRight) return { right: `${Math.max(0, width - activeX + 10)}px`, left: "auto" };
    if (alignLeft) return { left: `${Math.max(0, activeX + 10)}px`, right: "auto" };
    return { left: `${activeX}px`, transform: "translateX(-50%)" };
  }, [safeActiveIdx, bucketCount, width, activeX]);

  const peakUnit =
    data.bucket === "hour" ? t("stats.perHour") : data.bucket === "day" ? t("stats.perDay") : t("stats.perWeek");

  const hasWave = reportedEngines.length > 0 && computed.peak > 0;
  const renderIds = reportedEngines.map((e) => e.engine);

  return (
    <div className="stats-wave">
      <div
        ref={stageRef}
        className="stats-wave-stage"
        tabIndex={hasWave ? 0 : -1}
        role="img"
        aria-label={t("stats.waveAria")}
        onPointerMove={hasWave ? onPointerMove : undefined}
        onPointerDown={hasWave ? onPointerMove : undefined}
        onPointerLeave={hasWave ? onPointerLeave : undefined}
        onKeyDown={hasWave ? onKeyDown : undefined}
        onBlur={() => setFocus(null)}
      >
        {hasWave && !activeDetails && (
          <span className="stats-wave-peak" aria-hidden="true">
            {t("stats.peakLabel", { amount: formatCompact(computed.peak), unit: peakUnit })}
          </span>
        )}

        <svg
          className="stats-wave-svg"
          viewBox={`0 0 ${width} ${CHART_H}`}
          width={width}
          height={CHART_H}
          aria-hidden="true"
        >
          <defs>
            {renderIds.map((id) => (
              <linearGradient key={id} id={`${uid}-grad-${id}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={engineColorVar(id)} stopOpacity="0.34" />
                <stop offset="100%" stopColor={engineColorVar(id)} stopOpacity="0.05" />
              </linearGradient>
            ))}
          </defs>

          {/* Subtle horizontal reference guides */}
          <line
            className="stats-wave-guide"
            x1={0}
            x2={width}
            y1={PAD_TOP + PLOT_H / 2}
            y2={PAD_TOP + PLOT_H / 2}
            strokeDasharray="2 4"
          />
          <line className="stats-wave-baseline" x1={0} x2={width} y1={PAD_TOP + PLOT_H} y2={PAD_TOP + PLOT_H} />

          {/* Stacked wave layers: path `d` managed synchronously in useLayoutEffect for zero-flash morphs */}
          {reportedEngines.map((e) => (
            <g key={e.engine}>
              <path
                ref={(el) => {
                  areaRefs.current[e.engine] = el;
                }}
                fill={`url(#${uid}-grad-${e.engine})`}
              />
              <path
                ref={(el) => {
                  strokeRefs.current[e.engine] = el;
                }}
                fill="none"
                stroke={engineColorVar(e.engine)}
                strokeWidth="1.6"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </g>
          ))}

          {/* Hover / keyboard crosshair and points */}
          {safeActiveIdx !== null && (
            <g className="stats-wave-cursor">
              <line className="stats-wave-hairline" x1={activeX} x2={activeX} y1={PAD_TOP} y2={PAD_TOP + PLOT_H} />
              {activeDots.map(
                (dot) =>
                  dot.val > 0 && (
                    <circle
                      key={dot.engine}
                      className="stats-wave-dot"
                      cx={activeX}
                      cy={dot.y}
                      r="3.5"
                      fill={engineColorVar(dot.engine)}
                    />
                  ),
              )}
            </g>
          )}
        </svg>

        {!hasWave && <div className="stats-wave-quiet">{t("stats.waveNone")}</div>}

        {/* Floating bucket inspection readout (liquid glass via --surface-menu / --depth-menu) */}
        {activeDetails && (
          <div className="stats-popover" style={popoverStyle} role="status" aria-live="polite">
            <div className="stats-popover-time">{activeDetails.heading}</div>
            {activeDetails.anyReported ? (
              <div className="stats-popover-rows">
                {activeDetails.rows.map((r) => (
                  <div key={r.engine} className="stats-popover-row">
                    <span className="stats-swatch" style={{ color: engineColorVar(r.engine) }} aria-hidden="true" />
                    <span className="stats-popover-name">{r.name}</span>
                    <span className="stats-popover-new" aria-label={t("stats.newTokens")}>
                      {formatCompact(r.added)}
                    </span>
                    <span className="stats-popover-cache">
                      {t("stats.cacheShort", { amount: formatCompact(r.cached) })}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="stats-popover-empty">{t("stats.bucketEmpty")}</div>
            )}
          </div>
        )}
      </div>

      {/* HTML x-axis labels (no SVG <text>) */}
      {tickIndices.length > 0 && (
        <div className="stats-wave-ticks" aria-hidden="true">
          {tickIndices.map((idx) => (
            <span key={idx}>{formatTick(data.buckets[idx], data.bucket, data.range)}</span>
          ))}
        </div>
      )}

      {/* Compact color key when reported engines exist (numbers stay in the Engines list below) */}
      {reportedEngines.length > 0 && (
        <div className="stats-legend">
          {reportedEngines.map((e) => (
            <span key={e.engine} className="stats-legend-item">
              <span className="stats-swatch" style={{ color: engineColorVar(e.engine) }} aria-hidden="true" />
              <span>{engineLabel(e.engine)}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
