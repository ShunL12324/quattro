import { describe, expect, it } from "vitest";

import {
  addUsage,
  buildStackedWave,
  cacheRead,
  easeStandard,
  evalCurveAt,
  formatCompact,
  newTokens,
  sampleStackedWave,
  zeroUsage,
} from "./math";
import { getMockStats } from "./mockData";
import { type StatsRange } from "./types";

describe("stats math", () => {
  it("keeps new tokens and cache_read strictly separate", () => {
    const u = { input: 1000, cache_read: 90_000, cache_write: 500, output: 250 };
    expect(newTokens(u)).toBe(1750);
    expect(cacheRead(u)).toBe(90_000);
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
