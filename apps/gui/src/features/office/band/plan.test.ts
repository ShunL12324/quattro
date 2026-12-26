import { describe, expect, it } from "vitest";

import { fit, Lens, planOf, seat, TILT } from "./plan";

const SIZES = [
  [384, 300],
  [480, 320],
  [600, 400],
] as const;

describe("the office floor", () => {
  it("has everybody in view from every side", () => {
    for (const [width, height] of SIZES)
      for (const people of [1, 3, 12, 17, 40, 120]) {
        const plan = planOf(people, width, height);
        expect(plan.seats.length).toBe(people);
        for (let turn = 0; turn < 6.3; turn += 0.4) {
          const lens = new Lens(fit(plan, turn, TILT, width, height), width, height);
          for (const { x, y } of plan.seats)
            for (const p of [lens.at(x, y), lens.at(x, y, 1.4)]) {
              expect(Math.abs(p.x - width / 2)).toBeLessThan(width / 2);
              expect(Math.abs(p.y - height / 2)).toBeLessThan(height / 2);
            }
        }
      }
  });

  it("finds the place on the floor again that is seen somewhere", () => {
    const lens = new Lens({ turn: 2.1, tilt: 0.6, x: 1, y: -2, far: 14, cx: 5, cy: -8 }, 480, 320);
    const p = lens.at(2.5, 1.5, 0.5);
    const [x, y] = lens.floor(p.x, p.y, 0.5);
    expect(x).toBeCloseTo(2.5);
    expect(y).toBeCloseTo(1.5);
  });

  it("stands the coffee where nobody has a desk", () => {
    const { seats, corners } = planOf(3, 600, 400);
    const bar = corners.find((c) => c.is === "coffee")!;
    for (const s of seats) expect(Math.hypot(s.x - bar.x, s.y - bar.y)).toBeGreaterThan(1.5);
  });
});

describe("who sits where", () => {
  const { seats } = planOf(12, 480, 320);
  const team = ["a", "b", "c"];
  const others = ["d", "e", "f", "g"];
  const first = seat(seats, [team], others, new Map());
  const before = new Map([...first].map(([name, s]) => [name, s.key]));

  it("everybody has a desk of their own, those of a thread next to each other", () => {
    expect(new Set([...first.values()].map((s) => s.key)).size).toBe(7);
    for (const name of team) {
      const s = first.get(name)!;
      const next = team.some((o) => o !== name && Math.hypot(first.get(o)!.x - s.x, first.get(o)!.y - s.y) < 2.2);
      expect(next).toBe(true);
    }
  });

  it("nobody moves while nothing changes, nor when somebody else goes", () => {
    const again = seat(seats, [team], ["d", "f", "g"], before);
    for (const [name, s] of again) expect(s.key).toBe(before.get(name));
  });
});
