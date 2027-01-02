import { describe, expect, it } from "vitest";

import type { MapTask, TaskState } from "./contract";
import { columnsOf, linesOf, pointOn, placeOf } from "./place";
import { planOf } from "./plan";

const task = (id: number, state: TaskState, after: number[] = []): MapTask => ({
  id,
  title: `Task ${id}`,
  state,
  people: [],
  steps: [],
  after,
});
const closed = { done: false, later: false };
const rowsOf = (tasks: MapTask[], unfolded = closed, columns = 3) =>
  planOf(tasks, true, columns, unfolded).rows.map((row) => row.ids);

describe("the rows of the map", () => {
  it("folds what is finished, puts what waits for the boss first, and the goal last", () => {
    const tasks = [task(1, "done"), task(2, "running", [1]), task(3, "waiting", [1]), task(4, "later", [2, 3])];
    expect(rowsOf(tasks)).toEqual([["done"], [3, 2], [4], ["goal"]]);
    expect(rowsOf(tasks, { done: true, later: false })).toEqual([["done"], [1], [3, 2], [4], ["goal"]]);
  });

  it("keeps a waiting task below the running one it needs", () => {
    expect(rowsOf([task(1, "running"), task(2, "waiting", [1])])).toEqual([[1], [2], ["goal"]]);
  });

  it("folds what is far away, but never one task alone", () => {
    const chain = [1, 2, 3, 4, 5].map((id) => task(id, id === 1 ? "running" : "later", id > 1 ? [id - 1] : []));
    expect(rowsOf(chain)).toEqual([[1], [2], [3], ["later"], ["goal"]]);
    expect(planOf(chain, true, 3, closed).far).toBe(2);
    expect(rowsOf(chain.slice(0, 4))).toEqual([[1], [2], [3], [4], ["goal"]]);
    expect(rowsOf(chain, { done: false, later: true })).toEqual([[1], [2], [3], [4], [5], ["later"], ["goal"]]);
  });

  it("draws no line twice, none upwards, and survives a circle", () => {
    const { links } = planOf([task(1, "running"), task(2, "later", [1]), task(3, "later", [1, 2])], true, 3, closed);
    expect(links.map((l) => `${l.from}>${l.to}`)).toEqual(["1>2", "2>3", "3>goal"]);
    const early = planOf([task(1, "later"), task(2, "running", [1])], true, 3, closed);
    expect(early.links.some((l) => l.from === 1 && l.to === 2)).toBe(false);
    expect(rowsOf([task(1, "running", [2]), task(2, "running", [1])]).flat()).toHaveLength(3);
  });
});

describe("the places on the map", () => {
  const tasks = [
    task(1, "running"),
    task(2, "running"),
    task(3, "waiting"),
    task(4, "running"),
    task(5, "later", [1, 2]),
    task(6, "later", [5, 3]),
    task(7, "later", [4]),
  ];
  it.each([300, 340, 420, 600, 1000])("no card lies on another or beside the panel at %i", (width) => {
    const columns = columnsOf(width);
    const plan = planOf(tasks, true, columns.count, closed);
    const { spots, height } = placeOf(plan, columns, width, 0, (id) => (Number(id) % 2 ? 180 : 130), true);
    const cards = [...spots].filter(([id]) => id !== "done" && id !== "later").map(([, s]) => s);
    for (const [i, a] of cards.entries()) {
      expect(a.x - a.w / 2).toBeGreaterThanOrEqual(0);
      expect(a.x + a.w / 2).toBeLessThanOrEqual(width);
      expect(a.y + a.h).toBeLessThan(height);
      for (const b of cards.slice(i + 1))
        expect(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
    }
    // No line goes through a card on its way.
    for (const { pieces } of linesOf(plan, spots, width))
      for (const [x, y] of pieces.flatMap((p) => [0.1, 0.3, 0.5, 0.7, 0.9].map((t) => pointOn(p, t))))
        for (const s of cards) expect(x > s.x - s.w / 2 && x < s.x + s.w / 2 && y > s.y && y < s.y + s.h).toBe(false);
  });
});
