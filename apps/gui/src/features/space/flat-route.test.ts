import { expect, test } from "vitest";

import { flatRoute } from "./flat-route";
import type { Job } from "./model";

function task(id: number, after: number[] = [], state: Job["state"] = "", part?: string): Job {
  return { id, title: `Task ${id}`, who: "", state, after, says: "", part };
}

type Route = ReturnType<typeof flatRoute>;
const tasks = (route: Route) => route.rows.flatMap((r) => (r.kind === "task" ? [r.job.id] : []));
const links = (route: Route) =>
  route.edges.map(({ from, to }) => `${route.rows[from].key}>${route.rows[to].key}`).sort();

test("current work retains real direct finished predecessors, their links and earlier history indicators", () => {
  const jobs = [
    task(1, [], "done"),
    task(2, [1, 99, 1], "done"),
    task(3, [2], "done"),
    task(4, [2, 3], "ask"),
    task(5, [4]),
    task(6, [], "done"),
    task(-7.5, [], "ask"),
  ];
  const route = flatRoute(jobs, new Map(), "current");
  expect(tasks(route).sort((a, b) => a - b)).toEqual([-7.5, 2, 3, 4, 5]);
  expect(links(route)).toEqual(["task:2>task:3", "task:2>task:4", "task:3>task:4", "task:4>task:5"]);
  expect(route.rows.find((r) => r.key === "task:2")).toMatchObject({ earlierIds: [1] });
  expect(route.rows.find((r) => r.key === "task:3")).not.toHaveProperty("earlierIds");
  expect(route.areas.every((area) => area.headerIndex === null)).toBe(true);
});

test("completed components and unlinked tasks open and fold independently; reopening restores all original links", () => {
  const jobs = [
    task(1, [], "done", "Payment"),
    task(2, [1], "done", "Payment"),
    task(3, [], "done"),
    task(4, [3], "done"),
    task(5, [], "done"),
    task(6, [], "done"),
  ];
  const route = flatRoute(jobs);
  expect(route.areas.map((a) => a.ids)).toEqual([
    [1, 2],
    [3, 4],
    [5, 6],
  ]);
  expect(links(route)).toHaveLength(2);
  expect(route.rows[0]).toMatchObject({ kind: "branch", title: "Payment", folded: false });
  const fold = new Map([
    ["branch:1", true],
    ["standalone:done", true],
  ]);
  expect(tasks(flatRoute(jobs, fold))).toEqual([3, 4]);
  expect(links(flatRoute(jobs, fold))).toEqual(["task:3>task:4"]);
  expect(flatRoute([...jobs].reverse(), new Map(), "current")).toEqual(route);
  expect(flatRoute(jobs, new Map([["branch:1", false]]))).toEqual(route);
  const reopened = flatRoute([...jobs, task(7, [2], "run")], fold);
  expect(tasks(reopened)).toEqual(expect.arrayContaining([1, 2, 7]));
});

test("duplicate, missing and self references cannot invent links; stored cycles keep both directions", () => {
  const jobs = [task(1, [1, 2, 2, 99]), task(2, [1]), task(3)];
  const route = flatRoute(jobs);
  expect(links(route)).toEqual(["task:1>task:2", "task:2>task:1"]);
  expect(route.areas.map((a) => a.kind)).toEqual(["linked", "standalone"]);
  expect(flatRoute([])).toEqual({ rows: [], edges: [], areas: [] });
});

test("an independent new task after a completed plan has the canvas to itself", () => {
  const jobs = Array.from({ length: 36 }, (_, i) => task(i + 1, i ? [i] : [], "done"));
  const route = flatRoute([...jobs, task(37)], new Map(), "current");
  expect(tasks(route)).toEqual([37]);
  expect(links(route)).toEqual([]);
});
