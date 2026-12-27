import { expect, test } from "vitest";

import { Eye } from "./camera";
import { arrange, type Memory, seenOf, type Shape } from "./layout";
import { modelOf, type One } from "./model";
import { many, shop } from "./scenes";

const thread = (id: number, w = 300, d = 240): Shape => ({
  ...{ id, w, d, s: 1, people: 3, lines: () => 3 },
  folk: [1, 2, 3].map((step) => ({ at: `${step}`, step, x: (step - 2) * 90, z: 0, k: 0.7, name: 30 })),
});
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
  for (const w of [120, 260, 480, 900, 1440, 2560])
    for (const h of [90, 180, 320, 550, 1440])
      for (const n of [0, 1, 2, 5, 16])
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
            expect(
              a.k > 0 && Object.values({ ...a, ...a.row, row: 0, named: 0, words: 0, tags: 0 }).every(Number.isFinite),
              what,
            ).toBe(true);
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

test("in the side panel no figure lies over another one or over words, however many threads there are", () => {
  for (const w of [360, 388, 480])
    for (const h of [172, 190, 210])
      for (const n of [3, 5, 8]) {
        const what = `${w}x${h}, ${n} threads`;
        const threads = Array.from({ length: n }, (_, i) => thread(i + 1, 300 + 200 * (i % 3)));
        const { places, words, probe } = lay(threads, [], none(), { w, h });
        const boxes = [...places.values()].flatMap((a) => {
          const row = a.row!;
          expect(row, what).toBeDefined();
          const unit = probe.at(a.x + 1, 0, a.z + row.z)[0] - probe.at(a.x, 0, a.z + row.z)[0];
          const people = Array.from({ length: row.n }, (_, i) => {
            const [x, y] = probe.at(a.x + row.x + (i - (row.n - 1) / 2) * row.gap, 0, a.z + row.z);
            const u = row.size * unit;
            expect(u, what).toBeGreaterThan(20);
            // (the first may hold up a sign, the last one an hourglass)
            return [x - (i ? 0.45 : 0.65) * u, y - u, x + (i < row.n - 1 ? 0.45 : 0.65) * u, y];
          });
          const middle = probe.at(a.x, 0, a.z)[1];
          const feet = probe.at(a.x + row.x, 0, a.z + row.z)[0];
          const right = row.words ? feet + row.words[0] : probe.at(a.x + a.w / 2, 0, a.z + a.d / 2)[0] + 6;
          const tall = (words.lines * 18) / 2;
          return [...people, [right, middle - tall, right + words.w - 6, middle + tall]];
        });
        boxes.forEach((a, i) => {
          expect(a[0] > 0 && a[1] > 0 && a[2] < w && a[3] < h, `${what}: ${a.join(",")}`).toBe(true);
          for (const b of boxes.slice(i + 1))
            expect(
              a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1],
              `${what}: ${a.join(",")} / ${b.join(",")}`,
            ).toBe(true);
        });
      }
});

test("where only one person of a thread has room, it is who waits for the boss, then who is stuck", () => {
  const threads = Array.from({ length: 10 }, (_, i) => thread(i + 1));
  const { places } = lay(threads, [], none(), { w: 480, h: 172 });
  const room = places.get(4)!.row!.n;
  expect(room).toBe(1);
  const { zones } = modelOf(many.read, many.project, many.forms, null);
  const seen = (id: number, does: Partial<Record<string, One["does"]>> = {}) => {
    const z = zones.find((z) => z.id === id)!;
    const all = z.people.map(({ one, at }) => ({
      does: does[one.name] ?? one.does,
      on: at !== null,
      is: z.steps.find((s) => s.id === at)?.state || undefined,
    }));
    return seenOf(all, room).map((i) => z.people[i].one.name);
  };
  expect(seen(3)).toEqual(["omar"]);
  expect(seen(8)).toEqual(["tomas"]);
  // (Ravi waits at the blocked task, Clara works)
  expect(seen(4)).toEqual(["ravi"]);
  expect(seen(4, { clara: "ask" })).toEqual(["clara"]);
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
            expect(
              Math.abs(a.y - b.y) > words.lines * 18 - 1 || a.x[1] <= b.x[0] + 1 || b.x[1] <= a.x[0] + 1,
              `${w}x${h}, ${n}`,
            ).toBe(true);
        });
      }
});

test("a crowd in the panel of a common window: everybody has a place of their own, on nobody's map", () => {
  const { zones } = modelOf(shop.read, shop.project, shop.forms, null);
  const shapes = zones.map(({ id, front }) => ({
    ...{ ...thread(id, 420, 300), people: front.length },
    // (more of them at one step than it has room for)
    folk: front.map(({ one }, i) => ({ at: "1", step: 1, x: 20 * i, z: 0, k: 0.7, name: 8 * one.name.length })),
  }));
  for (const size of [
    { w: 366, h: 600 },
    { w: 480, h: 790 },
    { w: 366, h: 440 },
    { w: 640, h: 600 },
  ]) {
    const { places, probe } = lay(shapes, [], none(), size);
    const what = `${size.w}x${size.h}`;
    const [bodies, maps]: [number[][], number[][]] = [[], []];
    for (const { id, front } of zones) {
      const { x, z, w, d, row } = places.get(id)!;
      expect(row, what).toBeTruthy();
      expect(row!.n, what).toBeGreaterThanOrEqual(Math.min(front.length, 2));
      const [x0, y0] = probe.at(x - w / 2, 0, z - d / 2);
      const [x1, y1] = probe.at(x + w / 2, 0, z + d / 2);
      if (row!.words) maps.push([x0, y0, x1, y1]);
      for (let i = 0; i < row!.n; i++) {
        const at = x + row!.x + (i - (row!.n - 1) / 2) * row!.gap;
        const [px, py] = probe.at(at, 0, z + row!.z);
        const side = probe.at(at + row!.size / 2, 0, z + row!.z)[0] - px;
        bodies.push([px - side, py - 2 * side, px + side, py + 14]);
      }
    }
    const meet = (a: number[], b: number[]) => a[0] < b[2] - 1 && b[0] < a[2] - 1 && a[1] < b[3] - 1 && b[1] < a[3] - 1;
    bodies.forEach((a, i) => {
      expect(a[0] >= 0 && a[1] >= 0 && a[2] <= size.w && a[3] <= size.h, `${what} in the panel`).toBe(true);
      expect(
        bodies.slice(i + 1).some((b) => meet(a, b)),
        `${what} person ${i} on another`,
      ).toBe(false);
      expect(
        maps.some((b) => meet(a, b)),
        `${what} person ${i} on a map`,
      ).toBe(false);
    });
  }
});

test("ten threads in a slim panel still have their maps, beside their people", () => {
  const { places, probe } = lay(
    Array.from({ length: 10 }, (_, i) => thread(i + 1, 420, 300)),
    [],
    none(),
  );
  for (const { x, z, w, row } of places.values()) {
    const [right] = probe.at(x + w / 2, 0, z);
    expect(row?.words).toBeTruthy();
    expect(probe.at(x + row!.x - ((row!.n - 1) * row!.gap + row!.size) / 2, 0, z + row!.z)[0]).toBeGreaterThan(
      right - 2,
    );
  }
});
