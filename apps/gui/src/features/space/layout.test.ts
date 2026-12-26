import { expect, test } from "vitest";

import { arrange, type Memory, type Shape } from "./layout";

const thread = (id: number, w = 300, d = 240): Shape => ({ id, w, d, work: true, loose: false });
const slim = { w: 388, h: 636 };

test("threads never lie over each other, and stand in the shape of the panel", () => {
  const threads = [thread(1, 420, 520), ...[2, 3, 4, 5, 6, 7].map((n) => thread(n))];
  const kept: Memory = { at: new Map() };
  const all = [...arrange(threads, [], kept, slim).values()];
  all.forEach((a, i) => {
    for (const b of all.slice(i + 1))
      expect(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.z - b.z) >= (a.d + b.d) / 2).toBe(true);
  });
  const span = (k: "x" | "z", s: "w" | "d") =>
    Math.max(...all.map((p) => p[k] + p[s] / 2)) - Math.min(...all.map((p) => p[k] - p[s] / 2));
  expect(span("z", "d") / span("x", "w")).toBeGreaterThan(1.5);
});

test("a thread keeps its place when another one comes or ends", () => {
  const kept: Memory = { at: new Map() };
  const first = arrange([thread(1), thread(2)], [], kept, slim);
  const more = arrange([thread(1), thread(2), thread(3)], [], kept, slim);
  for (const id of [1, 2]) expect([more.get(id)!.x, more.get(id)!.z]).toEqual([first.get(id)!.x, first.get(id)!.z]);
  const less = arrange([thread(2)], [], kept, slim);
  expect(less.get(2)!.x).toBe(first.get(2)!.x);
});

test("threads with the same files stand nearer than those with nothing in common", () => {
  const threads = [1, 2, 3, 4].map((n) => thread(n));
  const at = arrange(threads, [{ a: 1, b: 4, files: 6 }], { at: new Map() }, slim);
  const far = (a: number, b: number) => Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.z - at.get(b)!.z);
  expect(far(1, 4)).toBeLessThan((far(1, 2) + far(1, 3)) / 2);
});
