import { describe, expect, it } from "vitest";

import type { Job } from "./model";
import { taskGraph, type TreeId } from "./task-graph";

const job = (id: number, state: Job["state"], after: number[] = []): Job => ({
  ...{ id, state, after },
  ...{ title: `Task ${id}`, who: "Lin", says: "" },
});
const lines = (graph: ReturnType<typeof taskGraph>) =>
  Object.fromEntries([...graph.values()].filter((n) => n.next !== null).map((n) => [String(n.id), n.next as TreeId]));

describe("taskGraph", () => {
  it("draws one line for a task, to the next one furthest from the goal, and counts what else is waited for", () => {
    const graph = taskGraph([job(1, "run"), job(2, "run"), job(3, "", [1]), job(4, "", [3]), job(5, "", [1, 2])]);
    expect(lines(graph)).toEqual({ 1: 3, 2: 5, 3: 4, 4: "goal", 5: "goal" });
    expect(graph.get(5)).toMatchObject({ needs: [1, 2], more: 1 });
    expect(graph.get(3)!.more).toBe(0);
  });

  it("leaves out what another task already waits for", () => {
    const graph = taskGraph([job(1, "run"), job(2, "", [1]), job(3, "", [1, 2])]);
    expect(graph.get(3)).toMatchObject({ needs: [2], more: 0 });
  });

  it("folds finished work into one stop for each task it leads to, and leaves a single one as it is", () => {
    const jobs = [job(1, "done"), job(2, "done", [1]), job(3, "run", [2]), job(4, "done"), job(5, "run", [4])];
    const graph = taskGraph(jobs);
    expect(graph.get("f1")!.fold).toEqual({ ids: [1, 2], open: false });
    expect(lines(graph)).toEqual({ f1: 3, 3: "goal", 4: 5, 5: "goal" });
  });

  it("shows only the tasks of the stop somebody opened, above it", () => {
    const jobs = [
      ...[job(1, "done"), job(2, "done", [1]), job(3, "run", [2])],
      ...[job(4, "done"), job(5, "done"), job(6, "run", [4, 5])],
    ];
    expect(lines(taskGraph(jobs, new Set([2])))).toEqual({ 1: 2, 2: "f1", f1: 3, 3: "goal", f4: 6, 6: "goal" });
    expect(taskGraph(jobs, new Set([1, 5])).size).toBe(9);
  });

  it("survives a ring, a task that is gone, and a thread without tasks", () => {
    const graph = taskGraph([job(1, "run", [2]), job(2, "", [1, 99])]);
    expect(graph.size).toBe(3);
    expect(Object.values(lines(graph))).toContain("goal");
    expect([...taskGraph([]).keys()]).toEqual(["goal"]);
  });
});
