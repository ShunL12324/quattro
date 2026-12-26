import { expect, test } from "vitest";

import { Eye, fit, rim, type Zoned } from "./camera";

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
