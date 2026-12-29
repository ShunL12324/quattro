import { describe, expect, it } from "vitest";

import type { Job } from "./model";
import { buildTaskMap, homeTransform, type TaskMap, taskRoads } from "./task-map";

function job(id: number, state: Job["state"], after: number[] = []): Job {
  return { id, title: `Task ${id}`, who: "Lin", state, says: "", after };
}

const words = { task: (_: Job, live: boolean) => (live ? 80 : 40), fold: 34, end: 18 };

function map(jobs: Job[], history = false, viewportWidth = 389): TaskMap {
  return buildTaskMap(taskRoads(jobs, viewportWidth), { viewportHeight: 560, history, words });
}

const at = (m: TaskMap, id: number) => m.nodes.find((node) => node.job.id === id)!;
const done36 = Array.from({ length: 36 }, (_, i) => job(i + 1, "done", i > 3 ? [i - 3] : []));

describe("buildTaskMap", () => {
  it("goes from the top down, with nobody on tasks that wait or are finished", () => {
    const m = map([job(1, "done"), job(2, "run", [1]), job(3, "ask", [1]), job(4, "", [2, 3])]);
    expect(at(m, 1).y).toBeLessThan(at(m, 2).y);
    expect(at(m, 2).y).toBe(at(m, 3).y);
    expect(at(m, 2).y + at(m, 2).height).toBeLessThan(at(m, 4).y);
    expect(m.end!.y).toBeGreaterThan(at(m, 4).y);
    expect(m.nodes.filter((node) => node.figure > 0).map((node) => node.job.id)).toEqual([3, 2]);
  });

  it("never lets two tasks touch, whatever the plan", () => {
    const plans = [
      Array.from({ length: 14 }, (_, i) => job(i + 1, "run")),
      [...done36, job(40, "ask", [36]), job(41, "bad", [30]), job(42, "", [40, 2]), job(43, "", [42, 41]), job(44, "")],
    ];
    for (const plan of plans) {
      for (const history of [false, true]) {
        const { nodes, width, height } = map(plan, history);
        for (const [i, a] of nodes.entries()) {
          expect(a.x).toBeGreaterThanOrEqual(0);
          expect(a.x + a.width).toBeLessThanOrEqual(width);
          expect(a.y).toBeGreaterThanOrEqual(0);
          expect(a.y + a.height).toBeLessThanOrEqual(height);
          for (const b of nodes.slice(i + 1)) {
            const apart =
              a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
            expect(apart, `${a.job.id} touches ${b.job.id}`).toBe(true);
          }
        }
      }
    }
  });

  it("makes finished work one stop only when the whole road does not fit", () => {
    const small = map([job(1, "done"), job(2, "done", [1]), job(3, "done", [2]), job(4, "run", [3])]);
    expect(small.fold).toBeNull();
    expect(small.nodes).toHaveLength(4);

    const jobs = [...done36, job(40, "run", [36])];
    const folded = map(jobs);
    expect(folded.fold).toMatchObject({ count: 36 });
    expect(folded.nodes.map((node) => node.job.id)).toEqual([40]);

    const open = map(jobs, true);
    expect(open.nodes).toHaveLength(37);
    expect(Math.max(...open.nodes.filter((n) => n.job.state === "done").map((n) => n.y))).toBeLessThan(open.fold!.y);
    expect(open.fold!.y).toBeLessThan(at(open, 40).y);
  });

  it("tells the road already walked from the rest, and how far a task is", () => {
    const steps = [true, false, false].map((done, i) => ({ text: `Step ${i}`, done }));
    const m = map([job(1, "done"), { ...job(2, "run", [1]), checkpoints: steps }, job(3, "", [2])]);
    const past = m.links.filter((link) => link.past);
    expect(past.map(({ from, to }) => [from, to])).toEqual([[1, 2]]);
    expect(m.parts.map((part) => part.job.id)).toEqual([2]);
  });

  it("puts the lead below the end when everything is done, and is empty without tasks", () => {
    const m = map(done36);
    expect(m.fold?.count).toBe(36);
    expect(m.rest!.y).toBeGreaterThan(m.end!.y);
    expect(map([job(1, "run")]).rest).toBeNull();
    expect(map([])).toMatchObject({ width: 0, height: 0, nodes: [], fold: null, rest: null });
  });

  it("survives tasks that wait for each other or for a task that is gone", () => {
    expect(map([job(1, "", [2]), job(2, "", [1]), job(3, "run", [99])]).nodes).toHaveLength(3);
  });
});

describe("homeTransform", () => {
  const viewport = { width: 389, height: 560 };

  it("opens at the work of now, large enough to read", () => {
    const rest = Array.from({ length: 12 }, (_, i) => job(41 + i, "", [40 + i]));
    const m = map([...done36, job(40, "run", [36]), ...rest], true);
    const home = homeTransform(m, { world: m, viewport });
    expect(home.scale).toBeGreaterThanOrEqual(0.86);
    const y = home.y + at(m, 40).y * home.scale;
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThan(viewport.height / 2);
  });

  it("keeps a map that fits in the middle at full size", () => {
    const m = map([job(1, "run")]);
    const home = homeTransform(m, { world: m, viewport });
    expect(home.scale).toBe(1);
    expect(home.x * 2 + m.width).toBeCloseTo(viewport.width, 0);
  });
});
