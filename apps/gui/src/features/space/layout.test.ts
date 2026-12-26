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
        expect(Math.min(x0, y0)).toBeGreaterThan(-1);
        expect(x1).toBeLessThan(size.w + 1);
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

test("a panel of any size has a place in it for every thread", () => {
  for (const w of [120, 200, 260, 320, 480, 600, 900, 1100, 1440, 2560])
    for (const h of [90, 120, 180, 240, 320, 550, 800, 1440])
      for (const n of [0, 1, 2, 3, 5, 8, 16])
        for (const [wide, deep, s] of [
          [300, 240, 1],
          [120, 90, 3],
          [2400, 300, 1.5],
          [200, 2400, 1.5],
        ]) {
          const threads = Array.from({ length: n }, (_, i) => ({ ...thread(i + 1, i % 3 ? 300 : wide, deep), s }));
          const { places, probe } = lay(threads, [], none(), { w, h });
          for (const a of places.values()) {
            const what = `${w}x${h}, ${n} threads of ${wide}x${deep}`;
            expect(a.k > 0 && Object.values(a).every(Number.isFinite), what).toBe(true);
            // (a map is never less than 20 pixels: where so many have no room, it is enough that they are there)
            if (h / n < 40) continue;
            const [x, y] = probe.at(a.x, 0, a.z);
            expect(x > 0 && x < w && y > 0 && y < h, what).toBe(true);
            const half = ((deep + 50) * a.k) / 2;
            const [top, low] = [probe.at(a.x, 0, a.z - half)[1], probe.at(a.x, 0, a.z + half)[1]];
            expect(top > -1 && low < h + 1 && top < low, what).toBe(true);
          }
        }
});

test("in a low panel the words of a thread are not over the next one", () => {
  for (const h of [190, 210, 260])
    for (const w of [388, 480, 600])
      for (const n of [2, 4, 6]) {
        const threads = Array.from({ length: n }, (_, i) => thread(i + 1, 300 + 200 * (i % 3)));
        const { places, words, probe } = lay(threads, [], none(), { w, h });
        const boxes = [...places.values()].map((a) => {
          const right = probe.at(a.x + a.w / 2, 0, a.z + a.d / 2)[0];
          return {
            x: [probe.at(a.x - a.w / 2, 0, a.z)[0], right + (words.beside ? words.w : 0)],
            y: probe.at(a.x, 0, a.z)[1],
          };
        });
        boxes.forEach((a, i) => {
          expect(a.x[1], `${w}x${h}, ${n}`).toBeLessThan(w + 1);
          for (const b of boxes.slice(i + 1))
            expect(Math.abs(a.y - b.y) > 40 || a.x[1] <= b.x[0] + 1 || b.x[1] <= a.x[0] + 1, `${w}x${h}, ${n}`).toBe(
              true,
            );
        });
      }
});
