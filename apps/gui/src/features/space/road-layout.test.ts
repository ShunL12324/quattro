import { describe, expect, it } from "vitest";

import type { Job } from "./model";
import { layRoad, standRoad, type Stop } from "./road-layout";

function job(id: number, state: Job["state"], after: number[] = []): Job {
  return { id, title: `Task ${id}`, who: "Lin", state, says: "", after };
}

/** The shape of a real thread: 6 of 19 done, 2 at work, and a long way to go. */
const long = [
  ...[1, 2, 3, 4].map((id) => job(id, "done")),
  ...[job(5, "done", [1, 2, 3, 4]), job(6, "done", [5]), job(7, "run", [6]), job(8, "run", [6]), job(9, "", [7])],
  ...[job(10, "", [8]), job(11, "", [9, 10]), job(12, "", [10]), job(13, "", [11, 12]), job(14, "", [13])],
  ...[job(15, "", [13]), job(16, "", [14, 15]), job(17, "", [16]), job(18, "", [17]), job(19, "", [18])],
];

/** Any plan at all, the same one for the same number. */
function anyPlan(seed: number): Job[] {
  let s = seed;
  const next = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const states: Job["state"][] = ["run", "ask", "bad", "done", "", "", "", ""];
  return Array.from({ length: 4 + Math.floor(next() * 30) }, (_, i) => {
    const after = Array.from({ length: Math.floor(next() * 3) }, () => 1 + Math.floor(next() * (i + 3)));
    const known = after.filter((id) => id !== i + 1);
    return job(i + 1, states[Math.floor(next() * states.length)], known);
  });
}

const SIZE = { top: 10, straight: 14, turn: 26, track: 12, corner: 9, height: () => 40, middle: () => 9 };
const numbers = (path: string) => [...path.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number);

describe("the road", () => {
  it("leaves every task room for its words, however many lines pass it", () => {
    for (const pairs of [19, 40]) {
      const ids = Array.from({ length: pairs }, (_, i) => i + 1);
      const jobs = [...ids.map((id) => job(id, "")), ...ids.map((id) => job(pairs + id, "", [id]))];
      const road = layRoad(jobs, 389, "all");
      expect(road.steps.flat()).toHaveLength(pairs * 2 + 1);
      for (const [stop, room] of road.room) {
        expect(room).toBeGreaterThan(104.99);
        expect(road.x.get(stop)! + room).toBeLessThanOrEqual(389);
      }
    }
  });

  it("lays a long plan out in few steps, the finished work first and the end last", () => {
    for (const width of [389, 590]) {
      const { steps } = layRoad(long, width, "folded");
      expect(steps).toEqual([["fold"], [7, 8], [9, 10], [11, 12], [13], [14, 15], [16], [17], [18], [19], ["end"]]);
    }
  });

  it("shows finished tasks one after the other, as they were finished", () => {
    const jobs = [
      { ...job(1, "done"), finished: "2026-12-03" },
      { ...job(2, "done"), finished: "2026-12-01" },
      { ...job(3, "done"), finished: "2026-12-02" },
      job(4, "run"),
    ];
    expect(layRoad(jobs, 389, "all").steps).toEqual([[2], [3], [1], [4], ["end"]]);
    expect(layRoad(jobs, 389, "opened").steps).toEqual([[2], [3], [1], ["fold"], [4], ["end"]]);
  });

  it("puts a task that can begin now beside those at work", () => {
    expect(layRoad([job(1, "run"), job(2, "")], 389, "all").steps).toEqual([[1, 2], ["end"]]);
  });

  it("leaves out a line that another way already says", () => {
    const { links } = layRoad([job(1, "run"), job(2, "", [1]), job(3, "", [1, 2])], 389, "all");
    expect(links.map(({ from, to }) => `${from}>${to}`).sort()).toEqual(["1>2", "2>3", "3>end"]);
  });

  it.each(Array.from({ length: 12 }, (_, i) => i + 1))("holds for any plan (%i)", (seed) => {
    const jobs = anyPlan(seed * 7919);
    for (const width of [389, 590]) {
      for (const finished of ["all", "folded"] as const) {
        const road = layRoad(jobs, width, finished);
        const stops = road.steps.flat();
        const own = jobs.filter((one) => finished === "all" || one.state !== "done");
        expect(stops.filter((stop) => typeof stop === "number").sort((a, b) => a - b)).toEqual(own.map((x) => x.id));
        // Never more side by side than there is room for, and each inside the map.
        for (const row of road.steps) {
          expect(row.length).toBeLessThanOrEqual(width > 480 ? 3 : 2);
          row.forEach((stop, i) => {
            const [left, room] = [road.x.get(stop)!, road.room.get(stop)!];
            expect(room).toBeGreaterThanOrEqual(105);
            expect(left + room).toBeLessThanOrEqual(i + 1 < row.length ? road.x.get(row[i + 1])! : width);
          });
        }
        const step = new Map<Stop, number>(road.steps.flatMap((row, i) => row.map((stop) => [stop, i] as const)));
        const standing = standRoad(road, SIZE);
        for (const { from, to, path } of standing.links) {
          expect(step.get(from)!).toBeLessThan(step.get(to)!);
          // From stop to stop without a gap.
          const all = numbers(path);
          expect(all[0]).toBeCloseTo(road.x.get(from)!, 0);
          expect(all[1]).toBeCloseTo(standing.y.get(from)! + 9, 0);
          expect(path).not.toMatch(/M.*M/);
        }
        // Everybody has a way in and a way on to the end.
        for (const stop of stops) {
          if (stop !== "end") expect(standing.links.some((link) => link.from === stop)).toBe(true);
          if (step.get(stop)! > 0 && stops.includes("fold"))
            expect(standing.links.some((link) => link.to === stop)).toBe(true);
        }
      }
    }
  });
});
