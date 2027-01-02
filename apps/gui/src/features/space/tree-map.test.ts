import { describe, expect, it } from "vitest";

import { togetherTransform } from "./canvas-focus-logic";
import { MIN_HOME_SCALE } from "./canvas-viewport-math";
import type { Job } from "../work/model";
import {
  buildTreeMap,
  endsOf,
  sameLayout,
  traceOf,
  TREE_HEAD,
  treeHome,
  type TreeMap,
  type TreeWords,
} from "./tree-map";

const WORDS: TreeWords = {
  uiSize: 13,
  goal: "The shop opens",
  counted: true,
  offCardAsk: "A question",
  resting: false,
};

const job = (id: number, after: number[] = [], rest: Partial<Job> = {}): Job => ({
  ...{ id, title: `Task ${id}`, who: "Lin", state: "", says: "", after },
  ...rest,
});

/** 2 and 4 both wait for 1; its line goes to 2, from where it is further to the goal. */
const web = [job(1, [], { state: "run" }), job(2, [1]), job(3, [2]), job(4, [1]), job(5, [], { state: "ask" })];

const space = (map: { width: number; height: number }, width = 389, height = 500) => ({
  world: { width: map.width, height: map.height },
  viewport: { width, height },
  padding: 0,
});

/** The cards that an edge of the view goes through. */
const cutCards = (map: TreeMap, view: { x: number; y: number; scale: number }, wide: number, high: number) =>
  [...map.nodes, { ...map.goal, seated: false }].filter(({ x, y, width, height, seated }) => {
    const [left, right] = [x * view.scale + view.x, (x + width) * view.scale + view.x];
    const top = (y - (seated ? TREE_HEAD : 0)) * view.scale + view.y;
    const bottom = (y + height) * view.scale + view.y;
    if (right <= 1 || left >= wide - 1 || bottom <= 1 || top >= high - 1) return false;
    return left < -1 || right > wide + 1 || top < -1 || bottom > high + 1;
  });

describe("the map of a thread", () => {
  it("is the same layout until something changes where a task stands or how high it is", () => {
    const was = [job(1, [], { state: "run", checkpoints: [{ text: "a", done: false }] }), job(2, [1])];
    expect(sameLayout(was, structuredClone(was))).toBe(true);
    expect(sameLayout(was, [{ ...was[0], checkpoints: [{ text: "a", done: true }] }, was[1]])).toBe(true);
    expect(sameLayout(was, [{ ...was[0], state: "done" }, was[1]])).toBe(false);
    expect(sameLayout(was, [{ ...was[0], title: "Another" }, was[1]])).toBe(false);
    expect(sameLayout(was, [was[0], { ...was[1], after: [] }])).toBe(false);
    expect(sameLayout(was, [was[0]])).toBe(false);
  });

  it("lights the way to the goal and all that a picked task waits for", () => {
    const map = buildTreeMap(web, 389, WORDS);
    expect(endsOf(map.graph, 1)).toEqual([4]);
    expect(endsOf(map.graph, 4)).toEqual([1]);
    expect(endsOf(map.graph, 2)).toEqual([]);

    const trace = traceOf(map, 4)!;
    expect([...trace.on].map(String).sort()).toEqual(["1", "4", "goal"]);
    expect(trace.also.map(({ from, to }) => [from, to])).toEqual([[1, 4]]);
    expect(traceOf(map, null)).toBeNull();
    expect(traceOf(map, 99)).toBeNull();
  });

  it("opens whole while that can be read, else on the task that waits for the boss", () => {
    const small = buildTreeMap(web.slice(0, 2), 389, WORDS);
    const whole = treeHome(small, space(small));
    expect(whole.scale).toBeGreaterThanOrEqual(0.8);
    expect(whole.y).toBeGreaterThanOrEqual(0);
    expect(whole.y + small.height * whole.scale).toBeLessThanOrEqual(500);

    // Five ways of eight tasks each.
    const many = Array.from({ length: 40 }, (_, i) =>
      job(i + 1, i % 8 ? [i] : [], i === 24 ? { state: "ask", askId: 1 } : i === 0 ? { state: "run" } : {}),
    );
    const large = buildTreeMap(many, 389, WORDS);
    const home = treeHome(large, space(large));
    expect(home.scale).toBeGreaterThanOrEqual(MIN_HOME_SCALE);
    const asks = large.nodes.find((node) => node.id === 25)!;
    const left = home.x + asks.x * home.scale;
    const top = home.y + asks.y * home.scale;
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + asks.width * home.scale).toBeLessThanOrEqual(389);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + asks.height * home.scale).toBeLessThanOrEqual(500);
  });

  it.each([252, 340, 600])("opens with no card cut in half, %i px wide, whole or on a part of the map", (width) => {
    const state = (i: number): Partial<Job> => (i === 4 ? { state: "ask", askId: 1 } : i % 3 ? {} : { state: "run" });
    // Each task waits for two others (a tree that needs many columns), or for none.
    const pairs = (i: number) => [2 * i + 2, 2 * i + 3].filter((id) => id <= 31);
    const plans = [
      ...[3, 9, 18].map((length) => Array.from({ length }, (_, i) => job(i + 1, [], state(i)))),
      Array.from({ length: 31 }, (_, i) => job(i + 1, pairs(i), state(i))),
    ];
    for (const jobs of plans) {
      const map = buildTreeMap(jobs, width, WORDS);
      const home = treeHome(map, space(map, width, 740));
      expect(home.scale).toBeGreaterThanOrEqual(MIN_HOME_SCALE);
      const cut = cutCards(map, home, width, 740);
      expect(cut, `${jobs.length} tasks`).toEqual([]);
      if (jobs.length === 3) expect(map.height * home.scale + home.y).toBeLessThanOrEqual(740);
    }
  });

  /** A tangled plan of 25 tasks, always the same one for a seed. */
  const tangled = (seed: number) => {
    const next = (below: number) => (seed = (seed * 16807) % 2147483647) % below;
    return Array.from({ length: 25 }, (_, i) =>
      job(
        i + 1,
        [0, 1].flatMap(() => (i > 0 && next(2) ? [1 + next(i)] : [])),
        {
          title: "Keep what was typed when the page is reloaded".slice(0, 12 + next(34)),
          ...(i === 2 ? { state: "ask", askId: 1 } : next(3) ? {} : { state: "run" }),
        },
      ),
    );
  };

  // Each of these had a cut card while a whole one could be had by a small step or a slightly smaller size.
  it.each([
    [252, 4],
    [252, 24],
    [389, 48],
    [389, 59],
    [600, 51],
    [600, 70],
  ])("keeps every card whole in a tangled plan, %i px wide (plan %i)", (width, seed) => {
    const map = buildTreeMap(tangled(seed), width, WORDS);
    expect(cutCards(map, treeHome(map, space(map, width, 740)), width, 740)).toEqual([]);
  });

  it.each([252, 300])("cuts no task somebody is at, %i px wide, on a map wider than that", (width) => {
    // Every task waits for two others, with somebody at two neighbours.
    const jobs = Array.from({ length: 15 }, (_, i) =>
      job(
        i + 1,
        i < 7 ? [2 * i + 2, 2 * i + 3] : [],
        i === 7 ? { state: "ask", askId: 1 } : i === 8 ? { state: "run" } : {},
      ),
    );
    const map = buildTreeMap(jobs, width, WORDS);
    expect(width / map.width).toBeLessThan(0.8);
    const home = treeHome(map, space(map, width));
    for (const node of map.nodes.filter(({ id }) => id === 8 || id === 9)) {
      const left = home.x + node.x * home.scale;
      const right = left + node.width * home.scale;
      const top = home.y + node.y * home.scale;
      const seen = right > 0 && left < width && top < 500 && top + node.height * home.scale > 0;
      if (node.id === 8) expect(seen).toBe(true);
      if (seen) expect([left >= 0, right <= width]).toEqual([true, true]);
    }
  });

  it("opens with the task that waits for the boss in view, whole, also far below the first work", () => {
    const jobs = Array.from({ length: 24 }, (_, i) =>
      job(i + 1, i ? [i] : [], i === 0 ? { state: "bad" } : i === 14 ? { state: "ask", askId: 1 } : {}),
    );
    const map = buildTreeMap(jobs, 389, WORDS);
    const asks = map.nodes.find((node) => node.id === 15)!;
    expect(asks.y - map.focus!.top).toBeGreaterThan(500);
    const home = treeHome(map, space(map));
    expect(home.y + (asks.y - TREE_HEAD) * home.scale).toBeGreaterThanOrEqual(0);
    expect(home.y + (asks.y + asks.height) * home.scale).toBeLessThanOrEqual(500);
  });

  it("shows a picked task together with its other end when both can be read", () => {
    const view = { x: 0, y: 0, scale: 1 };
    const room = space({ width: 1000, height: 2000 });
    const picked = { x: 100, y: 100, width: 136, height: 60 };
    const inSight = (rect: typeof picked, at: typeof view) =>
      rect.y * at.scale + at.y >= 0 && (rect.y + rect.height) * at.scale + at.y <= 500;

    const near = { ...picked, y: 520 };
    const both = togetherTransform(view, picked, [near], room);
    expect(both.scale).toBeGreaterThanOrEqual(0.8);
    expect([inSight(picked, both), inSight(near, both)]).toEqual([true, true]);

    const alone = togetherTransform(view, picked, [{ ...picked, y: 1500 }], room);
    expect(alone.scale).toBe(1);
    expect(inSight(picked, alone)).toBe(true);
  });

  it("has a place for one task and for none", () => {
    expect(buildTreeMap([job(1)], 389, WORDS).nodes).toHaveLength(1);
    const done = buildTreeMap([job(1, [], { state: "done" })], 389, { ...WORDS, resting: true });
    expect(done.nodes).toHaveLength(0);
    expect(done.lines).toHaveLength(0);
    expect(done.goal.width).toBeGreaterThan(0);
  });
});
