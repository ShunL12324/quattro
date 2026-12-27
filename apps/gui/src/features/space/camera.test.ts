import { expect, test } from "vitest";

import { boxOf, Eye, fit, give, PASSING, RESTING, rim, toZone, within, type Zoned } from "./camera";

const zone = (x: number, z: number): Zoned => ({ x, z, w: 220, d: 180 });
const sizes = [
  { w: 340, h: 250 },
  { w: 340, h: 344 },
  { w: 388, h: 170 },
  { w: 388, h: 636 },
  { w: 600, h: 400 },
];

test.each(sizes)("all threads are in the picture of $w x $h, however far apart they stand", (size) => {
  const out: string[] = [];
  for (const deep of [300, 900, 1500, 2100, 2700, 3600, 5000])
    for (const side of [0, 300, 700, 1200]) {
      const zones = [zone(0, 0), zone(side, -deep / 2), zone(-side / 2, -deep), zone(180, deep / 3)];
      const eye = new Eye(size);
      eye.look(fit(new Eye(size), zones, size, Math.log(1.55), [12, 12, 12, 12]));
      const lost = zones
        .flatMap((h) => rim(h, 12))
        .some(([x, z]) => {
          const [a, b] = eye.at(x, 0, z);
          return eye.behind(x, 0, z) || !(a > 0 && a < size.w && b > 0 && b < size.h);
        });
      if (lost) out.push(`${deep} deep, ${side} aside`);
    }
  expect(out).toEqual([]);
});

test.each(sizes)("however far the map is dragged in $w x $h, a thread stays well in the picture", (size) => {
  const zones = [zone(0, 0), zone(300, 0), zone(0, 260)];
  const eye = new Eye(size);
  const out: string[] = [];
  for (const s of [-0.6, 0, 0.7, Math.log(4)])
    for (let i = 0; i < 16; i++) {
      const [x, z] = [4000 * Math.cos((i / 8) * Math.PI), 4000 * Math.sin((i / 8) * Math.PI)];
      eye.look({ ...within({ x, z, s }, zones, size, RESTING), s });
      const seen = zones.some((h) => {
        const box = boxOf(rim(h, 24).map(([x, z]) => eye.at(x, 0, z)));
        const both = (a: number, b: number, long: number) =>
          (Math.min(b, long) - Math.max(a, 0)) / Math.min(b - a, long) > 0.4;
        return both(box[0], box[2], size.w) && both(box[1], box[3], size.h);
      });
      if (!seen) out.push(`scale ${s.toFixed(1)}, direction ${i}`);
    }
  expect(out).toEqual([]);
});

test("a view that is allowed stays as it is, and past the end the map gives only a little", () => {
  const size = { w: 388, h: 636 };
  const zones = [zone(0, 0), zone(300, 0)];
  expect(within({ x: 120, z: 30, s: 0.4 }, zones, size, PASSING)).toEqual({ x: 120, z: 30 });
  expect(give(0, 0, 40)).toEqual([0, 0]);
  expect(Math.hypot(...give(3, 4, 40))).toBeGreaterThan(4);
  expect(Math.hypot(...give(3000, 4000, 40))).toBeLessThan(40);
});

test("between two threads the way is to the nearest one, in one of them there is none", () => {
  const zones = [zone(0, 0), zone(400, 0)];
  expect(toZone({ x: 150, z: 10 }, zones)).toEqual([-95, 0]);
  expect(toZone({ x: 260, z: 0 }, zones)).toEqual([85, 0]);
  expect(toZone({ x: 100, z: 80 }, zones)).toEqual([0, 0]);
});
