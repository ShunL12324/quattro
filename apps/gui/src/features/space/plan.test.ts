import { expect, test } from "vitest";

import { Eye, fit } from "./camera";
import { type Job, without } from "./model";
import { arrange, type Before, crewed, GOAL, LARGEST, MARGIN, type Panel, PAST, routeOf } from "./plan";

const job = (id: number, state: Job["state"], ...after: number[]): Job => ({
  ...{ id, title: `Step ${id}`, who: "", state, says: "", after },
});
const panel: Panel = { w: 600, h: 490, top: 80, low: 120 };
const words = () => undefined;
const lay = (jobs: Job[], before?: Before, size = panel) => arrange(routeOf(jobs, true), words, size, before);
/** Two chains of work, and one step that both lead to. */
const plan = () => [
  ...[job(1, "done"), job(2, "run", 1), job(3, "", 2), job(4, "run", 1), job(5, "", 4), job(6, "", 3, 5)],
];
const spots = ({ plan }: Before) =>
  new Map([...plan.nodes].filter(([id]) => id !== PAST).map(([id, n]) => [id, [n.x, n.z]]));

test("rooms with the same shape keep their own steps and paths on a return visit", () => {
  const first = lay(plan());
  const other = plan().map((s) => ({ ...s, id: s.id + 10, after: s.after.map((id) => id + 10) }));
  const next = lay(other);
  expect(next.plan.nodes.has(2)).toBe(false);
  expect(next.plan.nodes.get(12)?.x).toBe(first.plan.nodes.get(2)?.x);
  expect(next.plan.ways.get("12>13")).toEqual(first.plan.ways.get("2>3"));
  expect(spots(lay(plan()))).toEqual(spots(first));
});

test("longer labels can change the fit even if they measure the same at full width", () => {
  const measure = (h: number) => (_: number, width: number) => ({ w: 100, h: width < 230 ? h : 22 });
  const steps = routeOf(plan(), true);
  const short = arrange(steps, measure(22), panel);
  const tall = arrange(steps, measure(90), panel);
  expect(spots(tall)).not.toEqual(spots(short));
  expect(spots(arrange(steps, measure(22), panel))).toEqual(spots(short));
});

test("a path goes to every step that waits, and from the last ones to the goal", () => {
  const { ways } = routeOf(plan(), true);
  expect(ways.map((w) => w.key).sort()).toEqual(["1>2", "1>4", "2>3", "3>6", "4>5", "5>6", "6>0"]);
  expect(routeOf([job(1, "run"), job(2, "")], true).ways.map((w) => w.key)).toEqual(["1>0", "2>0"]);
  expect(routeOf([job(1, "run"), job(2, "")], false).ways).toEqual([]);
});

test("a link that others already say is no path of its own, and a circle is none", () => {
  const { steps } = routeOf([job(1, "run"), job(2, "", 1), job(3, "", 1, 2)], true);
  expect(steps.get(3)!.waits).toEqual([2]);
  const { ways, steps: round } = routeOf([job(1, "", 2), job(2, "", 1)], true);
  expect(ways).toHaveLength(2);
  expect(round.get(1)!.rank).not.toBe(round.get(2)!.rank);
});

test("a finished last step does not become its own prerequisite after an earlier step reopens", () => {
  const jobs = [job(1, ""), job(2, "bad", 1), job(3, "done", 2)];
  expect(routeOf(jobs, true).steps.get(1)?.waits).toEqual([]);
  const { nodes } = lay(jobs).plan;
  expect(nodes.get(3)!.z).toBeLessThan(nodes.get(1)!.z);
});

test("what waited for a dropped step waits for what that one waited for", () => {
  const steps = without([job(1, "run"), job(2, "", 1), job(3, "", 2), job(4, "", 3)], (s) => s.id === 2 || s.id === 3);
  expect(steps.map((s) => [s.id, s.after])).toEqual([
    [1, []],
    [4, [1]],
  ]);
});

test("what holds up the goal is what asks or is stuck, else the longest chain, and nothing between equal ones", () => {
  expect(routeOf(plan(), true).holds).toEqual([]);
  expect(routeOf([...plan(), job(7, "bad")], true).holds).toEqual([7]);
  expect(routeOf([...plan(), job(7, "bad"), job(8, "ask")], true).holds).toEqual([8]);
  expect(routeOf([job(1, "run"), job(2, "", 1), job(3, "run")], true).holds).toEqual([1, 2]);
});

test("finished steps that nothing waits for any more are one stone, and still count", () => {
  const route = routeOf([job(1, "done"), job(2, "done", 1), job(3, "done", 2), job(4, "run", 3)], true);
  expect([...route.steps.keys()].sort()).toEqual([PAST, 3, 4]);
  expect([route.done, route.total]).toEqual([3, 4]);
});

test("what was drawn when the last step was finished still stands, with its path to the goal", () => {
  const jobs = (last: Job["state"]) => [job(1, "done"), job(2, "done", 1), job(3, "done", 2), job(4, last, 3)];
  const as = routeOf(jobs("run"), true);
  const route = routeOf(jobs("done"), true, false, as);
  expect([...route.steps.keys()].sort()).toEqual([...as.steps.keys()].sort());
  expect(route.ways.map((w) => w.key).sort()).toEqual(as.ways.map((w) => w.key).sort());
  expect([route.done, route.total]).toEqual([4, 4]);
});

test("a finished task that is opened again, after all were one stone, is laid out as if it were new", () => {
  const jobs = (last: Job["state"]) => [job(1, "done"), job(2, "done", 1), job(3, "done", 1), job(4, last, 2, 3)];
  const before = lay(jobs("done"), lay(jobs("run")));
  expect(spots(lay(jobs("run"), before))).toEqual(spots(lay(jobs("run"))));
});

test("each row is nearer to the goal than what it waits for, and no two steps of a row lie over each other", () => {
  const { nodes } = lay(plan()).plan;
  const z = (id: number) => nodes.get(id)!.z;
  for (const [a, b] of [
    [1, 2],
    [2, 3],
    [4, 5],
    [3, 6],
    [6, GOAL],
  ])
    expect(z(b)).toBeLessThan(z(a));
  const all = [...nodes.values()];
  all.forEach((a, i) => {
    for (const b of all.slice(i + 1))
      expect(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.z - b.z) >= (a.d + b.d) / 2).toBe(true);
  });
});

test("every path starts at its step and ends in the middle of the next", () => {
  const { plan: at } = lay(plan());
  for (const { key, a, b } of routeOf(plan(), true).ways) {
    const way = at.ways.get(key)!;
    expect(way[0][0]).toBeCloseTo(at.nodes.get(a)!.x);
    expect(way[way.length - 1][0]).toBeCloseTo(at.nodes.get(b)!.x);
  }
});

test.each([
  ["starts", (l: Job[]) => l.map((s) => (s.id === 3 ? { ...s, state: "run" as const } : s))],
  ["is stuck", (l: Job[]) => l.map((s) => (s.id === 2 ? { ...s, state: "bad" as const } : s))],
  ["finishes", (l: Job[]) => l.map((s) => (s.id === 2 ? { ...s, state: "done" as const } : s))],
])("no other step moves when one %s", (_, change) => {
  const before = lay(plan());
  const after = spots(lay(change(plan()), before));
  for (const [id, [x, z]] of spots(before)) {
    expect(after.get(id)![0]).toBeCloseTo(x, 0);
    expect(after.get(id)![1]).toBeCloseTo(z, 0);
  }
});

test("a new step finds a place in a row, and the others stay in their order", () => {
  const before = lay(plan());
  const after = spots(lay([...plan(), job(7, "", 1)], before));
  const order = (at: Map<number, number[]>, ids: number[]) => [...ids].sort((a, b) => at.get(a)![0] - at.get(b)![0]);
  for (const row of [
    [2, 4],
    [3, 5],
  ])
    expect(order(after, row)).toEqual(order(spots(before), row));
});

test("a panel that shows its map smaller than asked for keeps the places too", () => {
  const deep = (state: Job["state"]) => [
    ...[job(1, "done"), job(2, "done", 1), job(3, state, 2), job(4, "run", 2), job(5, "handed", 1)],
    ...[job(6, "", 3), job(7, "", 3, 4), job(8, "", 3), job(9, "", 6, 7), job(10, "", 9), job(11, "", 10)],
  ];
  const small = { ...panel, w: 380, h: 430 };
  const before = lay(deep("run"), undefined, small);
  const after = lay(deep("done"), before, small);
  expect(after.s).toBe(before.s);
  for (const [id, [x, z]] of spots(before)) {
    expect(Math.abs(spots(after).get(id)![0] - x)).toBeLessThan(20);
    expect(Math.abs(spots(after).get(id)![1] - z)).toBeLessThan(20);
  }
});

test("when steps are dropped, what is left is laid out as if it were new", () => {
  const jobs = [...plan(), job(7, "", 6)];
  const left = without(jobs, (s) => s.id === 3 || s.id === 6);
  expect(spots(lay(left, lay(jobs)))).toEqual(spots(lay(left)));
});

test("whoever stands at the goal has room above it", () => {
  const route = routeOf(plan(), true);
  const above = (met: boolean) => {
    const { plan: at } = arrange({ ...route, met }, words, panel);
    const goal = at.nodes.get(GOAL)!;
    return (goal.z + at.d / 2) / goal.k ** 0.8;
  };
  expect(above(true)).toBeGreaterThan(108 * 1.3);
  expect(above(true)).toBeGreaterThan(above(false));
});

test.each([
  { w: 365, h: 140, top: 50, low: 12 },
  { w: 365, h: 230, top: 50, low: 12 },
  { w: 388, h: 636, top: 50, low: 12 },
  { w: 1100, h: 300, top: 50, low: 12 },
])("people without a map are whole and beside each other in $w x $h", (size) => {
  const eye = new Eye(size);
  for (const n of [1, 6, 8, 12, 20]) {
    const { w, d, crew } = crewed(routeOf([], false), words, size, n).plan;
    const { cols, gap, line, first, size: high } = crew!;
    const view = fit(eye, [{ x: 0, z: 0, w, d }], size, Math.log(LARGEST), [MARGIN, size.top, MARGIN, size.low]);
    eye.look(view);
    const k = Math.exp(view.s);
    const lines = Math.ceil(n / cols);
    const feet = Array.from({ length: lines }, (_, i) => eye.at(0, 0, first + i * line)[1]);
    const what = `${n} people`;
    expect(feet[0] - high * k, what).toBeGreaterThan(size.top - 8);
    expect(feet[lines - 1], what).toBeLessThan(size.h - size.low + 1);
    // (nobody's head reaches over the feet before them, and nobody stands in their neighbour)
    for (let i = 1; i < lines; i++) expect(feet[i] - high * k, what).toBeGreaterThan(feet[i - 1] - 1);
    expect(gap, what).toBeGreaterThan(1.1 * high);
    expect(eye.at((-cols * gap) / 2, 0, first + (lines - 1) * line)[0], what).toBeGreaterThan(0);
    expect(high * k, what).toBeGreaterThan(18);
  }
});

test.each([
  { w: 365, h: 140, top: 50, low: 12 },
  { w: 365, h: 230, top: 50, low: 12 },
  { w: 388, h: 636, top: 50, low: 12 },
  { w: 1100, h: 300, top: 50, low: 12 },
])("people at no step of a map are whole, and beside each other and the map, in $w x $h", (size) => {
  const eye = new Eye(size);
  const route = routeOf([job(1, "run"), job(2, "run"), job(3, "", 1)], false);
  for (const n of [1, 7, 12, 20]) {
    const at = crewed(route, words, size, n);
    const { w, d, crew, nodes } = at.plan;
    const { cols, gap, line, first, x, size: high } = crew!;
    const view = fit(eye, [{ x: 0, z: 0, w, d }], size, Math.log(LARGEST), [MARGIN, size.top, MARGIN, size.low]);
    eye.look(view);
    const k = Math.exp(view.s);
    const lines = Math.ceil(n / cols);
    const feet = Array.from({ length: lines }, (_, i) => eye.at(x, 0, first + i * line)[1]);
    const what = `${n} people`;
    expect(feet[0] - high * k, what).toBeGreaterThan(size.top - 8);
    expect(feet[lines - 1], what).toBeLessThan(size.h - size.low + 1);
    for (let i = 1; i < lines; i++) expect(feet[i] - high * k, what).toBeGreaterThan(feet[i - 1] - 1);
    expect(gap, what).toBeGreaterThan(1.1 * high);
    expect(high * k, what).toBeGreaterThan(14);
    const [left, top] = [x - (cols * gap) / 2, feet[0] - high * k];
    for (const o of nodes.values())
      expect(o.x + o.r <= left + 1 || eye.at(o.x, 0, o.z + o.d / 2)[1] <= top + 4, what).toBe(true);
    // (and the same again changes nothing)
    expect(spots(crewed(route, words, size, n, at)), what).toEqual(spots(at));
  }
});
