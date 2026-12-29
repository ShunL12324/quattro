import { describe, expect, it } from "vitest";

import type { Job } from "./model";
import { buildTaskMap, homeTransform, type TaskMap } from "./task-map";

function job(id: number, state: Job["state"], after: number[] = []): Job {
  return { id, title: `Task ${id}`, who: "Lin", state, says: "", after };
}

function map(jobs: Job[], history = false, viewportWidth = 389): TaskMap {
  return buildTaskMap(jobs, { viewportWidth, history, textHeight: (_, live) => (live ? 80 : 40) });
}

const at = (m: TaskMap, id: number) => m.nodes.find((node) => node.job.id === id)!;
const ends = (m: TaskMap) => m.links.map((link) => `${link.from}>${link.to}`).sort();

/** First and last point of a link's path. */
function tips(path: string) {
  const all = [...path.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number);
  return { x1: all[0], y1: all[1], x2: all[all.length - 2], y2: all[all.length - 1] };
}

const done36 = Array.from({ length: 36 }, (_, i) => job(i + 1, "done", i > 3 ? [i - 3] : []));

describe("buildTaskMap", () => {
  it("puts time from left to right, with nobody on tasks that wait or are finished", () => {
    const m = map([job(1, "done"), job(2, "run", [1]), job(3, "ask", [1]), job(4, "", [2, 3])]);
    expect(at(m, 1).x).toBeLessThan(at(m, 2).x);
    expect(at(m, 2).x + at(m, 2).width).toBeLessThan(at(m, 4).x);
    expect(
      m.nodes
        .filter((node) => node.figure > 0)
        .map((node) => node.job.id)
        .sort(),
    ).toEqual([2, 3]);
  });

  it("joins the end of one line to the start of the next", () => {
    const m = map([job(1, "run"), job(2, "bad"), job(3, "", [1, 2])]);
    for (const link of m.links) {
      const [from, to, tip] = [at(m, link.from), at(m, link.to), tips(link.path)];
      expect(tip.x1).toBeGreaterThanOrEqual(from.x + from.width);
      expect(tip.x1 - from.x - from.width).toBeLessThan(12);
      expect(tip.y1).toBeCloseTo(from.line, 0);
      expect(tip.x2).toBeLessThanOrEqual(to.x);
      expect(tip.y2).toBeCloseTo(to.line, 0);
    }
  });

  it("leaves out a link another path already says", () => {
    expect(ends(map([job(1, "run"), job(2, "", [1]), job(3, "", [1, 2])]))).toEqual(["1>2", "2>3"]);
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

  it("folds finished work into one line that opens it to the left", () => {
    const jobs = [...done36, job(40, "run", [36])];
    const folded = map(jobs);
    expect(folded.done).toMatchObject({ count: 36, opens: true });
    // The finished task the open one came from stays.
    expect(folded.nodes.map((node) => node.job.id)).toEqual([36, 40]);

    const open = map(jobs, true);
    expect(open.nodes).toHaveLength(37);
    expect(Math.max(...open.nodes.filter((n) => n.zone === "done").map((n) => n.x))).toBeLessThan(at(open, 40).x);
  });

  it("puts the lead after the last tasks when everything is done, and is empty without tasks", () => {
    const m = map(done36);
    expect(m.nodes).toHaveLength(36);
    expect(m.done?.opens).toBe(false);
    expect(m.rest!.x).toBeGreaterThan(Math.max(...m.nodes.map((node) => node.x)));
    expect(map([])).toMatchObject({ width: 0, height: 0, nodes: [], done: null, rest: null });
  });

  it("survives tasks that wait for each other or for a task that is gone", () => {
    expect(map([job(1, "", [2]), job(2, "", [1]), job(3, "run", [99])]).nodes).toHaveLength(3);
  });
});

describe("homeTransform", () => {
  const viewport = { width: 389, height: 560 };

  it("opens at the work of now, large enough to read", () => {
    const m = map([...done36, job(40, "run", [36]), job(41, "", [40]), job(42, "", [41]), job(43, "", [42])], true);
    const home = homeTransform(m, { world: m, viewport });
    expect(home.scale).toBeGreaterThanOrEqual(0.86);
    const x = home.x + at(m, 40).x * home.scale;
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThan(viewport.width);
  });

  it("keeps a map that fits in the middle at full size", () => {
    const m = map([job(1, "run")]);
    const home = homeTransform(m, { world: m, viewport });
    expect(home.scale).toBe(1);
    expect(home.x * 2 + m.width).toBeCloseTo(viewport.width, 0);
  });
});
