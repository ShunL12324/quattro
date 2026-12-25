import { describe, expect, it } from "vitest";

import { bounds, FIGURE, HOME, layoutFor, plan, project, seenFrom } from "./floor";

describe("a room's plan", () => {
  it.each([0, 1, 2, 3, 5, 9, 12, 25, 40, 90])("seats %i people without two at one desk", (n) => {
    const p = plan(n);
    expect(p.desks.length).toBe(Math.max(2, n));
    expect(new Set(p.desks.map(String)).size).toBe(p.desks.length);
    for (const [x, y] of p.desks) {
      expect(x).toBeGreaterThan(0.5);
      expect(x).toBeLessThan(p.w - 0.5);
      expect(y).toBeGreaterThan(0.5);
      expect(y).toBeLessThan(p.d - 0.5);
    }
  });

  it("draws from the back to the front, so that who sits in front covers who sits behind", () => {
    const { desks } = plan(12);
    const rows = desks.map(([, y]) => y);
    expect(rows).toEqual([...rows].sort((a, b) => b - a));
  });

  it("keeps every figure inside the picture", () => {
    for (const n of [2, 5, 12, 40]) {
      const p = plan(n);
      const box = bounds(p);
      for (const desk of p.desks) {
        const [x, y] = project(desk);
        // (the picture has empty edges: the figure in it fills about 0.1 to 0.9 of the width)
        expect(x - FIGURE.size * (FIGURE.x - 0.12)).toBeGreaterThan(box.left - 0.05);
        expect(x + FIGURE.size * (0.88 - FIGURE.x)).toBeLessThan(box.left + box.width + 0.05);
        expect(y - FIGURE.size * (FIGURE.y - 0.05)).toBeGreaterThan(box.top - 0.15);
        expect(y + FIGURE.size * (0.98 - FIGURE.y)).toBeLessThan(box.top + box.height + 0.05);
      }
    }
  });
});

describe("a room seen from elsewhere", () => {
  it("is at home exactly as drawn, and keeps its corners in the picture all the way round", () => {
    for (const count of [1, 3, 8, 12, 25, 40]) {
      const layout = layoutFor(count, true);
      const { w, d } = layout.plan;
      const home = seenFrom(layout, HOME);
      for (const k of ["left", "top", "width", "height"] as const) expect(home[k]).toBeCloseTo(layout.box[k], 9);
      const beyond = (view: typeof HOME) => {
        const b = seenFrom(layout, view);
        const k = layout.box.width / b.width;
        const at = [0, w].flatMap((x) => [0, d].map((y) => [x, y, 0] as const));
        // (seen from behind the lift has faded away)
        const lift = [0.1, 1.2].flatMap((x) => [0, 0.5].map((y) => [w - x, d + y, 1.95] as const));
        const out = (Math.cos(view.turn) > 0.25 ? [...at, ...lift] : at).map((p) => {
          const [px, py] = project(p, view);
          return Math.max(b.left - px, px - b.left - b.width, b.top - py, py - b.top - b.height) * k;
        });
        return Math.max(...out);
      };
      for (let turn = -180; turn < 180; turn += 10)
        for (const tilt of [16, 30, 45, 62])
          expect(beyond({ turn: (turn * Math.PI) / 180, tilt: (tilt * Math.PI) / 180 })).toBeLessThan(1e-6);
    }
  });
});
