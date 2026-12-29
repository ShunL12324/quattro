import { describe, expect, it } from "vitest";

import { buildMiniMap, inColumns } from "./mini-map";
import type { Job } from "./model";
import { layRoad } from "./road-layout";

const job = (id: number, state: Job["state"], after: number[] = [], more: Partial<Job> = {}): Job => ({
  ...{ id, title: `Task ${id}`, who: state === "" ? "" : "Lin", state, says: "", after, finished: `2026-01-0${id}` },
  ...more,
});

const plan = [job(1, "done"), job(2, "ask", [1]), job(3, "run", [1]), job(4, "", [2, 3])];

describe("the small map of a thread", () => {
  it("is the road from inside the thread, only narrower", () => {
    const road = layRoad(plan, 389, "all");
    const map = buildMiniMap(plan, 389, 160);
    expect(map.stops.map((s) => s.job?.id ?? "end")).toEqual(road.steps.flat());
    expect(map.links).toHaveLength(road.links.length);
    const across = (id: number) => map.stops.find((s) => s.job?.id === id)!.x;
    expect(across(3) - across(2)).toBeCloseTo(((road.x.get(3)! - road.x.get(2)!) * 160) / 389);
    expect(Math.min(...map.stops.map((s) => s.x))).toBeGreaterThan(0);
    expect(Math.max(...map.stops.map((s) => s.x))).toBeLessThan(160);
  });

  it("puts heads where somebody sits, in line with the dots beside them", () => {
    const map = buildMiniMap(plan, 389, 160);
    const [first, ask, run] = map.stops;
    expect([first.seated, ask.seated, run.seated]).toEqual([false, true, true]);
    expect(ask.y).toBe(run.y);
    const handed = buildMiniMap([job(1, "handed")], 389, 160).stops[0];
    expect(handed.seated).toBe(false);
  });

  it("shows more than four finished tasks as one stop", () => {
    const done = [1, 2, 3, 4, 5].map((id) => job(id, "done"));
    const few = buildMiniMap([...done.slice(0, 4), job(6, "run")], 389, 160);
    expect(few.stops.some((s) => s.folded)).toBe(false);
    const many = buildMiniMap([...done, job(6, "run")], 389, 160);
    expect(many.stops[0]).toMatchObject({ folded: 5, job: null });
    expect(many.stops).toHaveLength(3);
    expect(many.links[many.links.length - 1].past).toBe(true);
  });

  it("puts threads side by side where the most room is left", () => {
    expect(inColumns([9, 2, 3, 1, 5], 2, (h) => h)).toEqual([[9], [2, 3, 1, 5]]);
    expect(inColumns([], 3, () => 1)).toEqual([[], [], []]);
  });
});
