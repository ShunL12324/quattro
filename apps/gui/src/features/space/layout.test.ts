import { expect, test } from "vitest";

import { arrange, type Memory } from "./layout";
import type { Slot, Zone } from "./model";

const slot = (id: number, after: number[] = []): Slot => ({
  key: `j${id}`,
  job: { id, title: `Task ${id}`, asks: false, lines: 0, after } as Slot["job"],
});
const zone = (id: number, slots: Slot[] = []): Zone => ({
  id,
  name: `Thread ${id}`,
  standing: "working",
  slots,
  done: [],
});
const slim = { w: 388, h: 636 };

test("threads never lie over each other, and stand in the shape of the panel", () => {
  const zones = [
    zone(
      1,
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => slot(n)),
    ),
    ...[2, 3, 4, 5, 6, 7].map((n) => zone(n)),
  ];
  const kept: Memory = { at: new Map() };
  const all = [...arrange(zones, [], kept, slim).values()];
  all.forEach((a, i) => {
    for (const b of all.slice(i + 1))
      expect(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.z - b.z) >= (a.d + b.d) / 2).toBe(true);
  });
  const span = (k: "x" | "z", s: "w" | "d") =>
    Math.max(...all.map((p) => p[k] + p[s] / 2)) - Math.min(...all.map((p) => p[k] - p[s] / 2));
  console.log(
    span("x", "w"),
    span("z", "d"),
    all.map((p) => [p.x, p.z, p.w, p.d]),
  );
  expect(span("z", "d") / span("x", "w")).toBeGreaterThan(1.5);
});

test("a thread keeps its place when another one comes or ends", () => {
  const kept: Memory = { at: new Map() };
  const first = arrange([zone(1, [slot(1)]), zone(2, [slot(2)])], [], kept, slim);
  const more = arrange([zone(1, [slot(1)]), zone(2, [slot(2)]), zone(3)], [], kept, slim);
  for (const id of [1, 2]) expect([more.get(id)!.x, more.get(id)!.z]).toEqual([first.get(id)!.x, first.get(id)!.z]);
  const less = arrange([zone(2, [slot(2)])], [], kept, slim);
  expect(less.get(2)!.x).toBe(first.get(2)!.x);
});

test("threads with the same files stand nearer than those with nothing in common", () => {
  const zones = [1, 2, 3, 4].map((n) => zone(n, [slot(n)]));
  const at = arrange(zones, [{ a: 1, b: 4, files: 6 }], { at: new Map() }, slim);
  const far = (a: number, b: number) => Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.z - at.get(b)!.z);
  expect(far(1, 4)).toBeLessThan((far(1, 2) + far(1, 3)) / 2);
});

test("a task stands behind the one it waits for", () => {
  const { slots } = arrange([zone(1, [slot(1, [2]), slot(2), slot(3)])], [], { at: new Map() }, slim).get(1)!;
  expect(slots.get("j1")!.z).toBeLessThan(slots.get("j2")!.z);
  expect(slots.get("j1")!.x).toBe(slots.get("j2")!.x);
});
