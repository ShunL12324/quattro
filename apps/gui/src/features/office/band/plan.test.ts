import { describe, expect, it } from "vitest";

import { planOf, seat, seen } from "./plan";

const SIZES = [
  [384, 300],
  [480, 320],
  [600, 400],
] as const;

describe("the office floor", () => {
  it("has a desk for everybody in view, and none left over", () => {
    for (const [width, height] of SIZES)
      for (const people of [1, 3, 12, 17, 40]) {
        const plan = planOf(people, width, height);
        expect(plan.far).toBe(0);
        expect(plan.seats.length).toBe(people);
        for (const { x, y } of plan.seats) expect(Math.abs(seen(x, y)[0]) * plan.scale).toBeLessThan(width / 2);
      }
  });

  it("goes on to both sides where a crowd does not fit", () => {
    const plan = planOf(120, 384, 250);
    expect(plan.far).toBeGreaterThan(0);
    expect(plan.seats.length).toBe(120);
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
