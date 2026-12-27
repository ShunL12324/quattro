// Pure math and formatting for token statistics: the total and its four parts,
// Fritsch-Carlson monotone stacked Bezier curves (never < 0, never overshoots, never crosses),
// and normalized resampling for smooth, interruptible range-change morphing.
import { currentLocale } from "../../i18n";
import { type StatsBucket, type StatsRange, type TokenStats, type Usage } from "../../lib/api";

/** Everything a turn used: the four parts below add up to it. */
export const totalTokens = (u: Usage): number => u.cache_read + u.cache_write + u.input + u.output;

/** The parts of the total with their labels, in the order they are shown. */
export const USAGE_PARTS = [
  { key: "cache_read", label: "stats.cacheRead" },
  { key: "cache_write", label: "stats.cacheWrite" },
  { key: "input", label: "stats.newInput" },
  { key: "output", label: "stats.output" },
] as const satisfies readonly { key: keyof Usage; label: string }[];

/** True when turns occurred in this range, yet none reported token usage. */
export const isAllUnreported = (data: Pick<TokenStats, "turns" | "unreported">): boolean =>
  data.turns > 0 && data.unreported === data.turns;

export const zeroUsage = (): Usage => ({ input: 0, cache_read: 0, cache_write: 0, output: 0 });

export const addUsage = (a: Usage, b: Usage): Usage => ({
  input: a.input + b.input,
  cache_read: a.cache_read + b.cache_read,
  cache_write: a.cache_write + b.cache_write,
  output: a.output + b.output,
});

/** Compact decimal formatting: 950 → "950", 76,640 → "76.6k", 1,234,567 → "1.23M", 1.45B. */
export function formatCompact(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 999_950) return `${+(n / 1e3).toFixed(1)}k`;
  if (n < 999_950_000) return `${+(n / 1e6).toFixed(2)}M`;
  return `${+(n / 1e9).toFixed(2)}B`;
}

/** Exact integer with the active locale's grouping separator. */
export const formatExact = (n: number): string => Math.round(n).toLocaleString(currentLocale());

/** Theme-adaptive CSS custom property for an engine's chart series & bar color. */
export function engineColorVar(id: string): string {
  if (id === "claude") return "var(--stats-claude)";
  if (id === "codex") return "var(--stats-codex)";
  if (id === "agy") return "var(--stats-agy)";
  return "var(--stats-other)";
}

/** Clean chart ceiling with gentle headroom above the highest peak. */
export function niceCeiling(maxValue: number): number {
  if (maxValue <= 0) return 1;
  const padded = maxValue * 1.1;
  const exp = Math.pow(10, Math.floor(Math.log10(padded)));
  const frac = padded / exp;
  const nice =
    frac <= 1.2
      ? 1.2
      : frac <= 1.5
        ? 1.5
        : frac <= 2
          ? 2
          : frac <= 2.5
            ? 2.5
            : frac <= 3
              ? 3
              : frac <= 4
                ? 4
                : frac <= 5
                  ? 5
                  : frac <= 6
                    ? 6
                    : frac <= 8
                      ? 8
                      : 10;
  return nice * exp;
}

/** One cubic Bezier segment in normalized x ∈ [0, 1] and raw y ≥ 0. */
export interface CubicSegment {
  x0: number;
  y0: number;
  cx1: number;
  cy1: number;
  cx2: number;
  cy2: number;
  x1: number;
  y1: number;
}

/** Monotone cubic Hermite tangents (Fritsch-Carlson) for uniformly spaced y values on x ∈ [0, 1]. */
function monotoneTangents(ys: number[]): number[] {
  const n = ys.length;
  if (n <= 1) return ys.map(() => 0);
  const h = 1 / (n - 1);
  const d: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / h;

  const m: number[] = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  }

  for (let i = 0; i < n - 1; i++) {
    const di = d[i];
    if (di === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const alpha = m[i] / di;
    const beta = m[i + 1] / di;
    const magSq = alpha * alpha + beta * beta;
    if (magSq > 9) {
      const tau = 3 / Math.sqrt(magSq);
      m[i] = tau * alpha * di;
      m[i + 1] = tau * beta * di;
    }
  }
  return m;
}

/**
 * Build stacked cumulative monotone cubic Bezier curves from per-layer series (bottom to top).
 * Guarantees:
 * 1. Non-negative everywhere (y >= 0).
 * 2. Local bounds preserved: between bucket i and i+1, y stays within [min(Y_i, Y_{i+1}), max(Y_i, Y_{i+1})].
 * 3. Non-crossing stack: curve[k](x) <= curve[k+1](x) for all x in [0, 1].
 */
export function buildStackedWave(layers: number[][]): CubicSegment[][] {
  const kCount = layers.length;
  if (kCount === 0) return [];
  const n = layers[0].length;
  if (n === 0) return layers.map(() => []);

  // Build cumulative sums Y_k[i] >= 0
  const cum: number[][] = [];
  for (let k = 0; k < kCount; k++) {
    const prev = k > 0 ? cum[k - 1] : null;
    const row: number[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const v = Math.max(0, layers[k][i] ?? 0);
      row[i] = (prev ? prev[i] : 0) + v;
    }
    cum.push(row);
  }

  if (n === 1) {
    return cum.map((ys) => [{ x0: 0, y0: ys[0], cx1: 1 / 3, cy1: ys[0], cx2: 2 / 3, cy2: ys[0], x1: 1, y1: ys[0] }]);
  }

  const h = 1 / (n - 1);
  const curves: CubicSegment[][] = cum.map((ys) => {
    const m = monotoneTangents(ys);
    const segs: CubicSegment[] = new Array(n - 1);
    for (let i = 0; i < n - 1; i++) {
      const x0 = i * h;
      const x1 = (i + 1) * h;
      const y0 = ys[i];
      const y1 = ys[i + 1];
      const lo = Math.min(y0, y1);
      const hi = Math.max(y0, y1);
      const cy1 = Math.max(lo, Math.min(hi, y0 + (h / 3) * m[i]));
      const cy2 = Math.max(lo, Math.min(hi, y1 - (h / 3) * m[i + 1]));
      segs[i] = { x0, y0, cx1: x0 + h / 3, cy1, cx2: x1 - h / 3, cy2, x1, y1 };
    }
    return segs;
  });

  // Top-down clamp on control points guarantees non-crossing via Bernstein convex hull
  for (let k = kCount - 2; k >= 0; k--) {
    const lower = curves[k];
    const upper = curves[k + 1];
    for (let i = 0; i < lower.length; i++) {
      lower[i].cy1 = Math.max(0, Math.min(lower[i].cy1, upper[i].cy1));
      lower[i].cy2 = Math.max(0, Math.min(lower[i].cy2, upper[i].cy2));
    }
  }

  return curves;
}

/** Evaluate a 1D cubic Bezier at t ∈ [0, 1]. */
export function evalCubic(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
}

/** Evaluate a curve (in normalized x ∈ [0, 1]) at u ∈ [0, 1]. */
export function evalCurveAt(segs: CubicSegment[], u: number): number {
  if (segs.length === 0) return 0;
  const clamped = Math.max(0, Math.min(1, u));
  const scaled = clamped * segs.length;
  const idx = Math.min(segs.length - 1, Math.floor(scaled));
  const seg = segs[idx];
  const span = seg.x1 - seg.x0;
  const t = span > 0 ? Math.max(0, Math.min(1, (clamped - seg.x0) / span)) : 0;
  return evalCubic(seg.y0, seg.cy1, seg.cy2, seg.y1, t);
}

/** Resample stacked curves to (steps + 1) uniform points normalized by yMax into [0, 1]. */
export function sampleStackedWave(curves: CubicSegment[][], yMax: number, steps = 128): number[][] {
  const denom = yMax > 0 ? yMax : 1;
  return curves.map((segs) => {
    const pts: number[] = new Array(steps + 1);
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      pts[s] = Math.max(0, Math.min(1, evalCurveAt(segs, u) / denom));
    }
    return pts;
  });
}

const fmtCoord = (n: number) => n.toFixed(2);

/** Convert a normalized [0, 1] sample array into an SVG stroke path. */
export function sampledLinePath(pts: number[], width: number, topPad: number, plotHeight: number): string {
  const n = pts.length;
  if (n === 0) return "";
  const baseY = topPad + plotHeight;
  let d = "";
  for (let i = 0; i < n; i++) {
    const x = (i / Math.max(1, n - 1)) * width;
    const y = baseY - pts[i] * plotHeight;
    d += (i === 0 ? "M" : "L") + fmtCoord(x) + "," + fmtCoord(y);
  }
  return d;
}

/** Convert top and bottom normalized [0, 1] sample arrays into a closed stacked area SVG path. */
export function sampledAreaPath(
  topPts: number[],
  bottomPts: number[] | null,
  width: number,
  topPad: number,
  plotHeight: number,
): string {
  const n = topPts.length;
  if (n === 0) return "";
  const baseY = topPad + plotHeight;
  let d = sampledLinePath(topPts, width, topPad, plotHeight);
  if (!bottomPts) {
    d += `L${fmtCoord(width)},${fmtCoord(baseY)}L0,${fmtCoord(baseY)}Z`;
    return d;
  }
  for (let i = n - 1; i >= 0; i--) {
    const x = (i / Math.max(1, n - 1)) * width;
    const y = baseY - bottomPts[i] * plotHeight;
    d += `L${fmtCoord(x)},${fmtCoord(y)}`;
  }
  return d + "Z";
}

/** Convert exact analytical Bezier segments into an SVG stroke path (zero sampling error at rest). */
export function bezierLinePath(
  segs: CubicSegment[],
  yMax: number,
  width: number,
  topPad: number,
  plotHeight: number,
): string {
  if (segs.length === 0) return "";
  const denom = yMax > 0 ? yMax : 1;
  const baseY = topPad + plotHeight;
  const mapX = (u: number) => fmtCoord(u * width);
  const mapY = (v: number) => fmtCoord(baseY - Math.max(0, Math.min(1, v / denom)) * plotHeight);
  let d = `M${mapX(segs[0].x0)},${mapY(segs[0].y0)}`;
  for (const s of segs) {
    d += `C${mapX(s.cx1)},${mapY(s.cy1)},${mapX(s.cx2)},${mapY(s.cy2)},${mapX(s.x1)},${mapY(s.y1)}`;
  }
  return d;
}

/** Convert top and optional bottom exact Bezier segment arrays into a closed area SVG path. */
export function bezierAreaPath(
  topSegs: CubicSegment[],
  bottomSegs: CubicSegment[] | null,
  yMax: number,
  width: number,
  topPad: number,
  plotHeight: number,
): string {
  if (topSegs.length === 0) return "";
  const denom = yMax > 0 ? yMax : 1;
  const baseY = topPad + plotHeight;
  const mapX = (u: number) => fmtCoord(u * width);
  const mapY = (v: number) => fmtCoord(baseY - Math.max(0, Math.min(1, v / denom)) * plotHeight);
  let d = bezierLinePath(topSegs, yMax, width, topPad, plotHeight);
  if (!bottomSegs || bottomSegs.length === 0) {
    return `${d}L${fmtCoord(width)},${fmtCoord(baseY)}L0,${fmtCoord(baseY)}Z`;
  }
  const last = bottomSegs[bottomSegs.length - 1];
  d += `L${mapX(last.x1)},${mapY(last.y1)}`;
  for (let i = bottomSegs.length - 1; i >= 0; i--) {
    const s = bottomSegs[i];
    d += `C${mapX(s.cx2)},${mapY(s.cy2)},${mapX(s.cx1)},${mapY(s.cy1)},${mapX(s.x0)},${mapY(s.y0)}`;
  }
  return d + "Z";
}

/** Evaluate cubic-bezier(x1, y1, x2, y2) matching design token --ease: (0.2, 0.72, 0.2, 1). */
export function easeStandard(progress: number): number {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  const x1 = 0.2;
  const y1 = 0.72;
  const x2 = 0.2;
  const y2 = 1.0;
  // Binary search for parameter t where Bezier_x(t) = progress
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const x = evalCubic(0, x1, x2, 1, mid);
    if (x < progress) lo = mid;
    else hi = mid;
  }
  return evalCubic(0, y1, y2, 1, (lo + hi) / 2);
}

/** One x-axis label anchored at the exact plotted position of its bucket. */
export interface AxisTick {
  idx: number;
  /** Exact normalized x in [0, 1] matching the SVG plot coordinate for bucket `idx`. */
  pos: number;
  iso: string;
  align: "start" | "center" | "end";
}

function tickSpan(x: number, align: AxisTick["align"], labelWidth: number): [number, number] {
  if (align === "start") return [x, x + labelWidth];
  if (align === "end") return [x - labelWidth, x];
  return [x - labelWidth / 2, x + labelWidth / 2];
}

function fitTicks(
  indices: number[],
  buckets: string[],
  width: number,
  labelWidth: number,
  minGap: number,
  mode: "start-all" | "edge-clamped",
): AxisTick[] | null {
  const n = buckets.length;
  if (indices.length === 0 || n === 0) return [];
  const ticks: AxisTick[] = [];
  let prevRight = -Infinity;
  for (const idx of indices) {
    const pos = n <= 1 ? 0.5 : idx / (n - 1);
    const x = pos * width;
    const align: AxisTick["align"] =
      mode === "start-all" ? "start" : x < labelWidth / 2 ? "start" : width - x < labelWidth / 2 ? "end" : "center";
    const [left, right] = tickSpan(x, align, labelWidth);
    if (left < -0.5 || right > width + 0.5) return null;
    if (left < prevRight + minGap) return null;
    prevRight = right;
    ticks.push({ idx, pos, iso: buckets[idx], align });
  }
  return ticks;
}

function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** Conservative pixel-width estimate for an axis label (accounts for wider CJK glyphs). */
export function estimateTickWidth(label: string): number {
  let w = 2;
  for (const ch of label) {
    w += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 12 : 6.4;
  }
  return Math.ceil(w);
}

/**
 * Place x-axis ticks ONLY where a true day, hour, or week bucket begins, at its exact
 * normalized x coordinate on the plot (`idx / (n - 1)`).
 * - 7 days (hourly): every local calendar day start (00:00) if all fit, else every 2nd day.
 * - Today (hourly): clean local hour boundaries (1h / 2h / 3h / 4h / 6h / 8h / 12h).
 * - Day / week buckets: clean integer bucket steps that never collide.
 */
export function buildAxisTicks(
  buckets: string[],
  bucket: StatsBucket,
  range: StatsRange,
  width: number,
  labelWidth?: number,
): AxisTick[] {
  const n = buckets.length;
  if (n === 0) return [];
  if (n === 1) return [{ idx: 0, pos: 0.5, iso: buckets[0], align: "center" }];

  const safeW = Math.max(120, width);
  const estW = labelWidth ?? (range === "today" ? 34 : 42);
  const minGap = 8;

  if (range === "today" && bucket === "hour") {
    const hours = buckets.map((iso) => {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? -1 : d.getHours();
    });
    for (const step of [1, 2, 3, 4, 6, 8, 12]) {
      const indices: number[] = [];
      for (let i = 0; i < n; i++) {
        if (hours[i] >= 0 && hours[i] % step === 0) indices.push(i);
      }
      if (indices.length === 0) continue;
      const placed = fitTicks(indices, buckets, safeW, estW, minGap, "edge-clamped");
      if (placed) return placed;
    }
    return [{ idx: 0, pos: 0, iso: buckets[0], align: "start" }];
  }

  if (bucket === "hour") {
    // 7d (or any multi-day hourly series): place ticks only where each local day begins.
    const dayStarts: number[] = [];
    let prevKey = "";
    for (let i = 0; i < n; i++) {
      const d = new Date(buckets[i]);
      if (Number.isNaN(d.getTime())) continue;
      const key = localDayKey(d);
      if (key !== prevKey) {
        dayStarts.push(i);
        prevKey = key;
      }
    }
    for (const step of [1, 2, 3, 4]) {
      const indices = dayStarts.filter((_, k) => k % step === 0);
      const startAll = fitTicks(indices, buckets, safeW, estW, minGap, "start-all");
      if (startAll) return startAll;
      const clamped = fitTicks(indices, buckets, safeW, estW, minGap, "edge-clamped");
      if (clamped) return clamped;
    }
    return [{ idx: 0, pos: 0, iso: buckets[0], align: "start" }];
  }

  // Daily or weekly buckets: every bucket is already a true day/week start.
  for (const step of [1, 2, 3, 4, 5, 7, 10, 14, 21, 30, 60, 90]) {
    const indices: number[] = [];
    for (let i = 0; i < n; i += step) indices.push(i);
    const placed = fitTicks(indices, buckets, safeW, estW, minGap, "edge-clamped");
    if (placed) return placed;
  }
  return [{ idx: 0, pos: 0, iso: buckets[0], align: "start" }];
}
