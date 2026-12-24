import { describe, expect, it } from "vitest";

import { bounds, FIGURE, plan, project } from "./floor";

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
