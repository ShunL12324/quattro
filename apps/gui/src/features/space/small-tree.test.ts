import { describe, expect, it } from "vitest";

import type { Job, Zone } from "../work/model";
import { smallTree } from "./small-tree";
import { buildTreeMap } from "./tree-map";
import { treeOf } from "./tree-maps";

const job = (id: number, state: Job["state"], after: number[] = []): Job => ({
  ...{ id, title: `Task ${id}`, who: state === "" ? "" : `Member ${id}`, state, says: "", after },
});

const words = { uiSize: 13, offCardAsk: "A question", resting: false };
const mapOf = (jobs: Job[]) => buildTreeMap(jobs, 389, { ...words, goal: "The shop opens", counted: true });

const one = mapOf([job(1, "run")]);
const plan = mapOf([job(1, "ask"), job(2, "run"), job(3, "", [1, 2]), job(4, "", [3])]);
/** One after the other, with the work far from the goal, or right before it. */
const chain = (count: number, live: number) =>
  mapOf(Array.from({ length: count }, (_, i) => job(i + 1, i + 1 === live ? "run" : "", i ? [i] : [])));
/** Many at work, each before a waiting task of its own. */
const crowd = mapOf([
  ...Array.from({ length: 9 }, (_, i) => job(i + 1, i % 3 ? "run" : "bad")),
  ...Array.from({ length: 40 }, (_, i) => job(i + 10, "", [i + 1])),
]);

describe("the tree of a thread in small", () => {
  it("is the same tree, as wide as there is room, and never larger than a small map is", () => {
    for (const map of [one, plan, crowd]) {
      const small = smallTree(map, 170);
      expect(small.width).toBeLessThanOrEqual(170.01);
      expect(small.width).toBeCloseTo(small.view.width * small.scale);
      for (const node of map.nodes) expect(node.width * small.scale).toBeLessThanOrEqual(50.01);
    }
    expect(smallTree(one, 170).scale).toBe(smallTree(one, 400).scale);
  });

  it("shows where people work, and the goal, when the tree is too high", () => {
    for (const live of [1, 30, 60]) {
      const map = chain(60, live);
      const small = smallTree(map, 170);
      expect(small.height).toBe(200);
      expect(small.goal.y + small.goal.height).toBeCloseTo(200);
      expect(small.seats.map(({ node }) => node.id)).toEqual([live]);
      const { y, height } = small.view;
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y + height).toBeLessThanOrEqual(map.goal.y + 0.01);
    }
    const asked = mapOf(
      Array.from({ length: 60 }, (_, i) => job(i + 1, i === 0 ? "bad" : i === 49 ? "ask" : "", i ? [i] : [])),
    );
    expect(smallTree(asked, 170).seats.map(({ node }) => node.id)).toContain(50);
    expect(smallTree(plan, 170).cut).toEqual({ above: false, below: false });
  });

  it("seats everybody at their own task, and no head on another", () => {
    const small = smallTree(crowd, 170);
    expect(small.seats).toHaveLength(9);
    for (const a of small.seats)
      for (const b of small.seats)
        if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(small.head * 1.17);
  });
});

describe("the trees that are kept", () => {
  const steps = [job(1, "run"), job(2, "", [1])];
  const zone = { id: 7, name: "Shop", goal: "The shop opens", total: 2, steps } as Zone;

  it("are laid out again only when a task changed", () => {
    const first = treeOf(zone, 389, words);
    expect(treeOf({ ...zone, steps: structuredClone(steps) }, 389, { ...words })).toBe(first);
    const moved = treeOf({ ...zone, steps: [{ ...steps[0], state: "ask" }, steps[1]] }, 389, words);
    expect(moved).not.toBe(first);
    expect(treeOf({ ...zone, steps: [{ ...steps[0], state: "ask" }, steps[1]] }, 590, words)).not.toBe(moved);
  });
});
