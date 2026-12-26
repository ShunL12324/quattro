import { describe, expect, it } from "vitest";

import { desks, lounge, pack } from "./plan";

const room = { width: 560, height: 235, top: 8, side: 20, bottom: 2, arrow: 48, edge: 16 };
const groups = (...sizes: number[]) => sizes.map((n) => desks(n));

describe("the groups on the floor", () => {
  const few = pack([...groups(2, 3, 3, 3), desks(1, true), lounge(3)], room);
  const many = pack([...groups(3, 2, 3, 4, 3, 2, 3, 3, 5, 2, 3), desks(1, true), lounge(6)], room);

  it("stand in two rows for a small team, all in view", () => {
    expect([few.lanes.length, few.width, few.stops]).toEqual([2, room.width, [0]]);
  });

  it("keep about that size for a large one, six places in view", () => {
    expect(many.lanes.length).toBe(2);
    expect(many.scale).toBeGreaterThan(few.scale * 0.85);
    const end = many.stops[many.stops.length - 1];
    for (const stop of many.stops) {
      const whole = many.at.filter(
        (p) => p.left - stop >= (stop ? 47 : 16) && p.left + p.width - stop <= room.width - (stop < end ? 47 : 16),
      );
      // (the last one alone in its column)
      expect(whole.length).toBeGreaterThanOrEqual(stop === end ? 5 : 6);
    }
    expect(many.at.slice(0, 6).every((p) => p.left + p.width <= room.width - 47)).toBe(true);
  });

  it("are not much larger for a handful", () => {
    for (const some of [[], groups(1), groups(1, 2), groups(2, 1, 3)])
      for (const width of [505, 560, 900]) {
        const { scale } = pack([...some, desks(1, true), lounge(2)], { ...room, width });
        const big = pack([...groups(3, 2, 3, 4, 3, 2, 3), desks(1, true), lounge(6)], { ...room, width });
        expect(scale / big.scale).toBeLessThan(1.8);
        expect(scale / big.scale).toBeGreaterThan(0.95);
      }
  });

  it("leave air between the text of one row and the next", () => {
    for (const p of [few, many]) {
      const text = Math.max(...p.at.filter((x) => x.row === 0).map((x) => x.text)) + 38;
      expect(p.lanes[1] - text).toBeGreaterThan(50);
    }
  });
});
