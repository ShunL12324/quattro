import { describe, expect, it } from "vitest";

import { type StatsRange } from "../../lib/api";
import {
  addUsage,
  buildAxisTicks,
  buildStackedWave,
  easeStandard,
  estimateTickWidth,
  evalCurveAt,
  formatCompact,
  isAllUnreported,
  sampleStackedWave,
  totalTokens,
  USAGE_PARTS,
  zeroUsage,
} from "./math";
import { getMockStats } from "./mockData";

describe("stats math", () => {
  it("counts everything, and the four parts shown add up to it", () => {
    const u = { input: 1000, cache_read: 90_000, cache_write: 500, output: 250 };
    expect(totalTokens(u)).toBe(91_750);
    expect(USAGE_PARTS.reduce((sum, part) => sum + u[part.key], 0)).toBe(91_750);
  });

  it("formats compact token numbers across scales", () => {
    expect(formatCompact(0)).toBe("0");
    expect(formatCompact(950)).toBe("950");
    expect(formatCompact(1_000)).toBe("1k");
    expect(formatCompact(76_640)).toBe("76.6k");
    expect(formatCompact(1_234_567)).toBe("1.23M");
    expect(formatCompact(1_450_000_000)).toBe("1.45B");
  });

  it("never dips below zero or overshoots real values on sharp spikes", () => {
    const raw = [0, 0, 100, 0, 0, 80, 80, 0];
    const [curve] = buildStackedWave([raw]);
    expect(curve).toHaveLength(raw.length - 1);

    for (let i = 0; i < curve.length; i++) {
      const seg = curve[i];
      const lo = Math.min(raw[i], raw[i + 1]);
      const hi = Math.max(raw[i], raw[i + 1]);
      for (let s = 0; s <= 40; s++) {
        const u = seg.x0 + (seg.x1 - seg.x0) * (s / 40);
        const y = evalCurveAt(curve, u);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(lo - 1e-9);
        expect(y).toBeLessThanOrEqual(hi + 1e-9);
      }
    }
  });

  it("keeps stacked layers non-crossing and within local bounds", () => {
    const layers = [
      [0, 100, 0, 80, 0, 40],
      [50, 0, 90, 0, 60, 0],
      [10, 20, 0, 60, 10, 50],
    ];
    const curves = buildStackedWave(layers);
    expect(curves).toHaveLength(3);

    for (let s = 0; s <= 250; s++) {
      const u = s / 250;
      const y0 = evalCurveAt(curves[0], u);
      const y1 = evalCurveAt(curves[1], u);
      const y2 = evalCurveAt(curves[2], u);
      expect(y0).toBeGreaterThanOrEqual(-1e-9);
      expect(y1).toBeGreaterThanOrEqual(y0 - 1e-9);
      expect(y2).toBeGreaterThanOrEqual(y1 - 1e-9);
    }

    const sampled = sampleStackedWave(curves, 200, 64);
    expect(sampled[0]).toHaveLength(65);
    for (let i = 0; i < sampled[0].length; i++) {
      expect(sampled[0][i]).toBeGreaterThanOrEqual(0);
      expect(sampled[1][i]).toBeGreaterThanOrEqual(sampled[0][i] - 1e-9);
      expect(sampled[2][i]).toBeGreaterThanOrEqual(sampled[1][i] - 1e-9);
    }
  });

  it("handles 0 and 1 bucket series without NaN", () => {
    expect(buildStackedWave([[]])).toEqual([[]]);
    const single = buildStackedWave([[42]]);
    expect(evalCurveAt(single[0], 0.5)).toBeCloseTo(42, 6);
  });

  it("evaluates standard easing monotonically from 0 to 1", () => {
    expect(easeStandard(0)).toBe(0);
    expect(easeStandard(1)).toBe(1);
    let prev = 0;
    for (let i = 1; i <= 20; i++) {
      const val = easeStandard(i / 20);
      expect(val).toBeGreaterThanOrEqual(prev);
      prev = val;
    }
  });

  it("detects when every turn in the range is unreported", () => {
    expect(isAllUnreported({ turns: 0, unreported: 0 })).toBe(false);
    expect(isAllUnreported({ turns: 5, unreported: 2 })).toBe(false);
    expect(isAllUnreported({ turns: 5, unreported: 5 })).toBe(true);
  });

  it("places 7d axis ticks strictly at true local day starts and drops to every 2nd day when narrow", () => {
    const d = getMockStats("7d", "much");
    const wide = buildAxisTicks(d.buckets, "hour", "7d", 480);
    // 7 distinct local days (Dec 21..27), each tick at 00:00 local and exact idx/(n-1)
    expect(wide).toHaveLength(7);
    for (const tick of wide) {
      expect(tick.pos).toBeCloseTo(tick.idx / (d.buckets.length - 1), 10);
      const dt = new Date(tick.iso);
      expect(dt.getHours()).toBe(0);
      expect(dt.getMinutes()).toBe(0);
    }

    const narrow = buildAxisTicks(d.buckets, "hour", "7d", 240);
    // Falls back to every 2nd day (Dec 21, 23, 25, 27) without shifting off true day starts
    expect(narrow.length).toBeGreaterThanOrEqual(3);
    expect(narrow.length).toBeLessThan(7);
    for (const tick of narrow) {
      expect(tick.pos).toBeCloseTo(tick.idx / (d.buckets.length - 1), 10);
      expect(new Date(tick.iso).getHours()).toBe(0);
    }

    // Wider CJK date labels step down cleanly so adjacent labels never touch
    const zhLabel = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(new Date(d.buckets[0]));
    const zhW = estimateTickWidth(zhLabel);
    expect(zhW).toBeGreaterThan(estimateTickWidth("Dec 21"));
    const zhTicks = buildAxisTicks(d.buckets, "hour", "7d", 449, zhW);
    expect(zhTicks.length).toBeLessThan(7);
    expect(zhTicks.length).toBeGreaterThanOrEqual(3);
    for (const tick of zhTicks) {
      expect(tick.pos).toBeCloseTo(tick.idx / (d.buckets.length - 1), 10);
      expect(new Date(tick.iso).getHours()).toBe(0);
    }
  });

  it("places today, 30d, and all ticks at exact bucket coordinates without overlap", () => {
    for (const range of ["today", "30d", "all"] as StatsRange[]) {
      const d = getMockStats(range, "much");
      const ticks = buildAxisTicks(d.buckets, d.bucket, range, 440);
      expect(ticks.length).toBeGreaterThanOrEqual(2);
      for (const tick of ticks) {
        expect(tick.pos).toBeCloseTo(tick.idx / (d.buckets.length - 1), 10);
      }
      for (let i = 1; i < ticks.length; i++) {
        expect(ticks[i].idx).toBeGreaterThan(ticks[i - 1].idx);
      }
    }
    expect(buildAxisTicks([], "hour", "today", 440)).toEqual([]);
    expect(buildAxisTicks(["2026-12-27T00:00:00.000Z"], "hour", "today", 440)).toHaveLength(1);
  });
});

describe("mock token stats consistency", () => {
  const ranges: StatsRange[] = ["today", "7d", "30d", "all"];

  for (const range of ranges) {
    it(`sums engines, models, threads, and series consistently for "much" (${range})`, () => {
      const d = getMockStats(range, "much");
      const engSum = d.engines.reduce((a, e) => addUsage(a, e.total), zeroUsage());
      const modSum = d.models.reduce((a, m) => addUsage(a, m.total), zeroUsage());
      const thrSum = d.threads.reduce((a, t) => addUsage(a, t.total), zeroUsage());

      expect(engSum).toEqual(d.total);
      expect(modSum).toEqual(d.total);
      expect(thrSum).toEqual(d.total);
      for (const e of d.engines) {
        expect(e.series).toHaveLength(d.buckets.length);
        expect(e.series.reduce(addUsage, zeroUsage())).toEqual(e.total);
      }
      expect(d.turns).toBe(d.engines.reduce((a, e) => a + e.turns, 0));
      expect(d.unreported).toBe(d.engines.reduce((a, e) => a + e.unreported, 0));
    });
  }
});
