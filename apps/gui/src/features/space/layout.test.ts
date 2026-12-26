import { expect, test } from "vitest";

import { Eye } from "./camera";
import { arrange, type Memory, type Shape } from "./layout";

const thread = (id: number, w = 300, d = 240): Shape => ({ id, w, d, s: 1 });
const slim = { w: 388, h: 636 };
const none = (): Memory => ({ at: new Map(), cols: 0, rows: 0 });
const lay = (threads: Shape[], links: Parameters<typeof arrange>[1], kept: Memory, size = slim) => {
  const probe = new Eye(size);
  const lot = arrange(threads, links, kept, size, 1, probe);
  probe.look(lot.view);
  return { ...lot, probe };
};

test("threads never lie over each other, and all of them are in the panel", () => {
  for (const size of [slim, { w: 480, h: 550 }, { w: 600, h: 490 }, { w: 1100, h: 300 }])
    for (const n of [2, 3, 7, 11, 16]) {
      const threads = Array.from({ length: n }, (_, i) => thread(i + 1, i ? 300 : 420, i ? 240 : 900));
      const { places, probe } = lay(threads, [], none(), size);
      const all = [...places.values()];
      all.forEach((a, i) => {
        const [x0, y0] = probe.at(a.x - a.w / 2, 0, a.z - a.d / 2);
        const [x1, y1] = probe.at(a.x + a.w / 2, 0, a.z + a.d / 2);
        expect(Math.min(x0, y0)).toBeGreaterThan(-24);
        expect(x1).toBeLessThan(size.w + 24);
        expect(y1).toBeLessThan(size.h + 1);
        for (const b of all.slice(i + 1))
          expect(Math.abs(a.x - b.x) > (a.w + b.w) / 2 || Math.abs(a.z - b.z) > (a.d + b.d) / 2).toBe(true);
      });
    }
});

test("a thread keeps its cell when another one comes or ends", () => {
  const kept = none();
  const threads = [1, 2, 3, 4, 5].map((n) => thread(n));
  lay(threads, [], kept);
  const cells = new Map(kept.at);
  lay([...threads, thread(6)], [], kept);
  for (const [id, at] of cells) expect(kept.at.get(id)).toBe(at);
  lay([...threads.slice(1), thread(6)], [], kept);
  expect(kept.at.get(6)).toBe(5);
});

test("threads with the same files stand next to each other", () => {
  const kept = none();
  lay(
    [1, 2, 3, 4].map((n) => thread(n)),
    [{ a: 1, b: 4, files: 6 }],
    kept,
  );
  expect(kept.at.get(4)).toBe(kept.at.get(1)! + 1);
});
