// Stacked monotone area wave of new tokens over time.
// Drawn as pure SVG (no chart library, no SVG <text> so i18n checks stay clean);
// morphs smoothly and interruptibly across range changes, and jumps directly under reduced motion.
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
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
import { ENGINES, type EngineStats, type StatsBucket, type TokenStats, type Usage } from "../../lib/api";
import {
  addUsage,
  type AxisTick,
  bezierAreaPath,
  bezierLinePath,
  buildAxisTicks,
  buildStackedWave,
  easeStandard,
  engineColorVar,
  estimateTickWidth,
  formatCompact,
  niceCeiling,
  sampledAreaPath,
  sampledLinePath,
  sampleStackedWave,
  totalTokens,
  USAGE_PARTS,
  zeroUsage,
} from "./math";

const SAMPLES = 128;
const CHART_H = 140;
const PAD_TOP = 14;
const PAD_BOTTOM = 6;
const PLOT_H = CHART_H - PAD_TOP - PAD_BOTTOM;

const engineLabel = (id: string) => ENGINES.find((e) => e[0] === id)?.[1] ?? id;

/** Format an axis tick cleanly for the active bucket granularity. */
function formatTick(iso: string, range: TokenStats["range"]): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const locale = currentLocale();
  if (range === "today") {
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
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

interface FrameState {
  ids: string[];
  /** Cumulative top curves normalized to [0, 1], keyed by engine id. */
  tops: Record<string, number[]>;
}

interface WaveModel {
  rawLayers: number[][];
  curves: ReturnType<typeof buildStackedWave>;
  peak: number;
  yMax: number;
  frame: FrameState;
}

interface ActiveDot {
  engine: string;
  y: number;
  val: number;
}

interface ActiveBucketDetails {
  heading: string;
  rows: { engine: string; name: string; used: number }[];
  sum: Usage;
}

const ZERO_SAMPLES = new Array<number>(SAMPLES + 1).fill(0);

function usePlotWidth(plotRef: RefObject<HTMLDivElement | null>, initial: number): number {
  const [width, setWidth] = useState(initial);
  // Measure the exact inner plot box (excluding stage horizontal padding) so SVG coords,
  // pointer tracking, and x-axis tick percentages align pixel-for-pixel.
  useEffect(() => {
    const el = plotRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w >= 120) setWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [plotRef]);
  return width;
}

function computeWaveModel(bucketCount: number, reportedEngines: EngineStats[]): WaveModel {
  const rawLayers = reportedEngines.map((e) =>
    Array.from({ length: bucketCount }, (_, i) => (e.series[i] ? totalTokens(e.series[i]) : 0)),
  );
  const curves = buildStackedWave(rawLayers);
  let peak = 0;
  for (let i = 0; i < bucketCount; i++) {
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
  return { rawLayers, curves, peak, yMax, frame: { ids, tops } };
}

function alignMorphFrames(ids: string[], prevFrame: FrameState, targetTops: Record<string, number[]>) {
  // Align previous and target cumulative arrays per layer so layers never cross mid-morph.
  const startCum: Record<string, number[]> = {};
  const endCum: Record<string, number[]> = {};
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k];
    const belowId = k > 0 ? ids[k - 1] : null;
    startCum[id] = prevFrame.tops[id] ?? (belowId ? startCum[belowId] : ZERO_SAMPLES);
    endCum[id] = targetTops[id] ?? (belowId ? endCum[belowId] : ZERO_SAMPLES);
  }
  return { startCum, endCum };
}

function interpolateTops(
  ids: string[],
  startCum: Record<string, number[]>,
  endCum: Record<string, number[]>,
  eased: number,
): Record<string, number[]> {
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
  return interpTops;
}

function useWaveMorph(dataKey: string, computed: WaveModel, width: number) {
  // Interruptible direct-DOM rAF morph between previous and target wave frames.
  // Updating SVG path `d` attributes inside useLayoutEffect avoids any 1-frame flash of the
  // destination curve and keeps morphing at full frame rate with zero React re-renders.
  const areaRefs = useRef<Record<string, SVGPathElement | null>>({});
  const strokeRefs = useRef<Record<string, SVGPathElement | null>>({});
  const currentFrameRef = useRef<FrameState | null>(null);
  const morphingRef = useRef(false);
  const rafRef = useRef<number | null>(null);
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
    const skipMorph = prevKeyRef.current === null || prevKeyRef.current === dataKey;
    prevKeyRef.current = dataKey;

    if (skipMorph || !prevFrame || reduced() || ids.length === 0) {
      writeExact();
      return;
    }

    const dur = ms("shift") || 240;
    const { startCum, endCum } = alignMorphFrames(ids, prevFrame, computed.frame.tops);

    // Paint t = 0 synchronously before browser paint so the destination never flashes for 1 frame.
    morphingRef.current = true;
    writeSampled(startCum);

    // Always read performance.now() directly (not rAF's argument) so virtual clocks stay in sync.
    const startTime = performance.now();
    const step = () => {
      const rawT = Math.min(1, Math.max(0, (performance.now() - startTime) / dur));
      if (reduced() || rawT >= 1) {
        writeExact();
        rafRef.current = null;
        return;
      }
      const interpTops = interpolateTops(ids, startCum, endCum, easeStandard(rawT));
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

  return { areaRefs, strokeRefs, morphingRef };
}

interface WavePlotSvgProps {
  uid: string;
  width: number;
  reportedEngines: EngineStats[];
  axisTicks: AxisTick[];
  areaRefs: RefObject<Record<string, SVGPathElement | null>>;
  strokeRefs: RefObject<Record<string, SVGPathElement | null>>;
  activeX: number | null;
  activeDots: ActiveDot[];
}

function WavePlotSvg({
  uid,
  width,
  reportedEngines,
  axisTicks,
  areaRefs,
  strokeRefs,
  activeX,
  activeDots,
}: WavePlotSvgProps) {
  return (
    <svg
      className="stats-wave-svg"
      viewBox={`0 0 ${width} ${CHART_H}`}
      width={width}
      height={CHART_H}
      aria-hidden="true"
    >
      <defs>
        {reportedEngines.map((e) => (
          <linearGradient key={e.engine} id={`${uid}-grad-${e.engine}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={engineColorVar(e.engine)} stopOpacity="0.34" />
            <stop offset="100%" stopColor={engineColorVar(e.engine)} stopOpacity="0.05" />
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

      {/* Tiny baseline ticks locking each x-axis label to its exact bucket start */}
      {axisTicks.map((tick) => {
        const tx = tick.pos * width;
        return (
          <line
            key={tick.idx}
            className="stats-wave-tickmark"
            x1={tx}
            x2={tx}
            y1={PAD_TOP + PLOT_H}
            y2={PAD_TOP + PLOT_H + 4}
          />
        );
      })}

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
      {activeX !== null && (
        <g className="stats-wave-cursor">
          <line className="stats-wave-hairline" x1={activeX} x2={activeX} y1={0} y2={PAD_TOP + PLOT_H} />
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
  );
}

interface WavePopoverProps {
  details: ActiveBucketDetails;
  stageRef: RefObject<HTMLDivElement | null>;
  width: number;
  activeX: number;
}

function WavePopover({ details, stageRef, width, activeX }: WavePopoverProps) {
  const { t } = useTranslation("settings");
  const popoverRef = useRef<HTMLDivElement>(null);
  const [popoverWidth, setPopoverWidth] = useState(216);
  const [popoverBelow, setPopoverBelow] = useState(false);

  // Measure the floating popover and check whether enough space exists above the plot
  // inside the scrollable Settings body; if scrolled near the top, flip below the plot
  // so it never covers the curve AND never clips at the top edge.
  useLayoutEffect(() => {
    const pop = popoverRef.current;
    const stage = stageRef.current;
    if (pop) {
      const pw = Math.ceil(pop.getBoundingClientRect().width);
      if (pw > 0 && pw !== popoverWidth) setPopoverWidth(pw);
    }
    if (stage) {
      const scrollHost = stage.closest(".settings-content") ?? stage.closest(".settings-body");
      const needed = (pop?.getBoundingClientRect().height ?? 96) + 12;
      const roomAbove = scrollHost
        ? stage.getBoundingClientRect().top - scrollHost.getBoundingClientRect().top
        : stage.getBoundingClientRect().top;
      setPopoverBelow(roomAbove < needed);
    }
  }, [details, popoverWidth, stageRef]);

  // Center the popover horizontally over the pointer crosshair, clamped cleanly to the plot edges.
  const maxLeft = Math.max(0, width - popoverWidth);
  const left = Math.max(0, Math.min(maxLeft, activeX - popoverWidth / 2));
  const sumTokens = totalTokens(details.sum);

  return (
    <div
      ref={popoverRef}
      className={`stats-popover ${popoverBelow ? "is-below" : "is-above"}`}
      style={{ left: `${Math.round(left)}px` }}
      role="status"
      aria-live="polite"
    >
      <div className="stats-popover-time">
        <span>{details.heading}</span>
        {sumTokens > 0 && <span>{formatCompact(sumTokens)}</span>}
      </div>
      {sumTokens > 0 ? (
        <div className="stats-popover-rows">
          {details.rows.map((r) => (
            <div key={r.engine} className="stats-popover-row">
              <span className="stats-swatch" style={{ color: engineColorVar(r.engine) }} aria-hidden="true" />
              <span className="stats-popover-name">{r.name}</span>
              <span className="stats-popover-value">{formatCompact(r.used)}</span>
            </div>
          ))}
          <div className="stats-popover-parts">
            {USAGE_PARTS.map((part) => (
              <div key={part.key} className="stats-popover-row">
                <span className="stats-popover-name">{t(part.label)}</span>
                <span className="stats-popover-value">{formatCompact(details.sum[part.key])}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="stats-popover-empty">{t("stats.bucketEmpty")}</div>
      )}
    </div>
  );
}

function computeAxisTicks(data: TokenStats, width: number): AxisTick[] {
  let maxLabelW = 0;
  const step = Math.max(1, Math.floor(data.buckets.length / 24));
  for (let i = 0; i < data.buckets.length; i += step) {
    maxLabelW = Math.max(maxLabelW, estimateTickWidth(formatTick(data.buckets[i], data.range)));
  }
  if (data.buckets.length > 0) {
    maxLabelW = Math.max(maxLabelW, estimateTickWidth(formatTick(data.buckets[data.buckets.length - 1], data.range)));
  }
  return buildAxisTicks(data.buckets, data.bucket, data.range, width, maxLabelW || undefined);
}

function WaveFooter({
  axisTicks,
  range,
  reportedEngines,
}: {
  axisTicks: AxisTick[];
  range: TokenStats["range"];
  reportedEngines: EngineStats[];
}) {
  return (
    <>
      {/* HTML x-axis labels anchored at exact bucket positions (no SVG <text>) */}
      {axisTicks.length > 0 && (
        <div className="stats-wave-ticks" aria-hidden="true">
          <div className="stats-wave-ticks-inner">
            {axisTicks.map((tick) => (
              <span
                key={tick.idx}
                className={`stats-wave-tick is-${tick.align}`}
                style={{ left: `${(tick.pos * 100).toFixed(4)}%` }}
              >
                {formatTick(tick.iso, range)}
              </span>
            ))}
          </div>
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
    </>
  );
}

export function WaveChart({ data }: { data: TokenStats }) {
  const { t } = useTranslation("settings");
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const stageRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const width = usePlotWidth(plotRef, 440);
  const [hover, setHover] = useState<{ key: string; idx: number } | null>(null);
  const [focus, setFocus] = useState<{ key: string; idx: number } | null>(null);

  // Only engines with reported tokens contribute layers to the wave (largest at bottom).
  const reportedEngines = useMemo<EngineStats[]>(
    () => data.engines.filter((e) => totalTokens(e.total) > 0),
    [data.engines],
  );

  // Build exact analytical monotone curves + resampled normalized frames for morphing.
  const computed = useMemo(
    () => computeWaveModel(data.buckets.length, reportedEngines),
    [data.buckets.length, reportedEngines],
  );

  const dataKey = `${data.range}:${data.from}:${data.to}:${data.turns}:${reportedEngines.map((e) => e.engine).join(",")}`;
  const { areaRefs, strokeRefs, morphingRef } = useWaveMorph(dataKey, computed, width);

  const hoverIdx = hover && hover.key === dataKey ? hover.idx : null;
  const focusIdx = focus && focus.key === dataKey ? focus.idx : null;
  const bucketCount = data.buckets.length;
  const activeIdx = hoverIdx ?? focusIdx;
  const safeActiveIdx = activeIdx !== null && activeIdx >= 0 && activeIdx < bucketCount ? activeIdx : null;

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (morphingRef.current || bucketCount === 0) return;
    const rect = plotRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const idx = bucketCount === 1 ? 0 : Math.round(ratio * (bucketCount - 1));
    setHover({ key: dataKey, idx });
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

  const axisTicks = useMemo(() => computeAxisTicks(data, width), [data, width]);

  const activeX =
    safeActiveIdx !== null ? (bucketCount <= 1 ? width / 2 : (safeActiveIdx / (bucketCount - 1)) * width) : 0;

  const activeDots = useMemo<ActiveDot[]>(() => {
    if (safeActiveIdx === null) return [];
    const baseY = PAD_TOP + PLOT_H;
    let cum = 0;
    return reportedEngines.map((e, k) => {
      const val = computed.rawLayers[k]?.[safeActiveIdx] ?? 0;
      cum += val;
      return { engine: e.engine, y: baseY - (cum / computed.yMax) * PLOT_H, val };
    });
  }, [safeActiveIdx, reportedEngines, computed.rawLayers, computed.yMax]);

  const activeDetails = useMemo<ActiveBucketDetails | null>(() => {
    if (safeActiveIdx === null) return null;
    const iso = data.buckets[safeActiveIdx];
    const heading = formatBucketHeading(iso, data.bucket, data.range, (date) => t("stats.weekOf", { date }));
    const rows = reportedEngines.map((e) => {
      const u = e.series[safeActiveIdx];
      return { engine: e.engine, name: engineLabel(e.engine), used: u ? totalTokens(u) : 0 };
    });
    const sum = reportedEngines.reduce((acc, e) => addUsage(acc, e.series[safeActiveIdx] ?? zeroUsage()), zeroUsage());
    return { heading, rows, sum };
  }, [safeActiveIdx, data.buckets, data.bucket, data.range, reportedEngines, t]);

  const peakUnit =
    data.bucket === "hour" ? t("stats.perHour") : data.bucket === "day" ? t("stats.perDay") : t("stats.perWeek");
  const hasWave = reportedEngines.length > 0 && computed.peak > 0;

  return (
    <div className="stats-wave">
      {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- chart stage supports pointer and arrow-key bucket inspection */}
      <div
        ref={stageRef}
        className="stats-wave-stage"
        // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- focusable chart stage for keyboard bucket inspection
        tabIndex={hasWave ? 0 : -1}
        role="img"
        aria-label={t("stats.waveAria")}
        onPointerMove={hasWave ? onPointerMove : undefined}
        onPointerDown={hasWave ? onPointerMove : undefined}
        onPointerLeave={hasWave ? () => setHover(null) : undefined}
        onKeyDown={hasWave ? onKeyDown : undefined}
        onBlur={() => setFocus(null)}
      >
        {hasWave && (
          <span className="stats-wave-peak" aria-hidden="true">
            {t("stats.peakLabel", { amount: formatCompact(computed.peak), unit: peakUnit })}
          </span>
        )}

        <div ref={plotRef} className="stats-wave-plot">
          <WavePlotSvg
            uid={uid}
            width={width}
            reportedEngines={reportedEngines}
            axisTicks={axisTicks}
            areaRefs={areaRefs}
            strokeRefs={strokeRefs}
            activeX={safeActiveIdx !== null ? activeX : null}
            activeDots={activeDots}
          />
          {activeDetails && <WavePopover details={activeDetails} stageRef={stageRef} width={width} activeX={activeX} />}
        </div>

        {!hasWave && <div className="stats-wave-quiet">{t("stats.waveNone")}</div>}
      </div>

      <WaveFooter axisTicks={axisTicks} range={data.range} reportedEngines={reportedEngines} />
    </div>
  );
}
