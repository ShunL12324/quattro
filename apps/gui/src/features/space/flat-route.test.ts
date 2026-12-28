import { expect, test } from "vitest";

import { flatPath, flatRoute } from "./flat-route";
import type { Job } from "./model";

function task(id: number, state: Job["state"] = "", after: number[] = [], part?: string): Job {
  return { id, title: `Task ${id}`, who: "", state, after, says: "", part };
}

type Route = ReturnType<typeof flatRoute>;
const keys = (route: Route) => route.rows.map((row) => row.key);
const links = (route: Route) =>
  route.edges.map(({ from, to }) => `${route.rows[from].key}>${route.rows[to].key}`).sort();

test("independent roots stay unconnected, a fork stays beside its root, and a join retains both inputs", () => {
  const tasks = [task(4, "ask", [2]), task(3, "run", [1]), task(1), task(5, "", [3, 4]), task(2)];
  const route = flatRoute(tasks);
  expect(keys(route)).toEqual(["task:1", "task:3", "task:2", "task:4", "task:5"]);
  expect(links(route)).toEqual(["task:1>task:3", "task:2>task:4", "task:3>task:5", "task:4>task:5"]);
  expect(route).toEqual(flatRoute([...tasks].reverse()));
});

test("an expanded short plan contains every original link, including explicit transitive dependencies", () => {
  const tasks = [
    task(1, "run"),
    task(2, "done", [1], "Checkout"),
    task(3, "done", [2], "Checkout"),
    task(4, "done", [2, 3], "Checkout"),
    task(5, "run", [3, 4]),
    task(6, "ask", [2, 4]),
    task(7, "", [5, 6]),
  ];
  const open = flatRoute(tasks);
  const key = "branch:2";
  expect(open.rows[1]).toEqual({ kind: "branch", key, folded: false, title: "Checkout", ids: [2, 3, 4] });
  const folded = flatRoute(tasks, new Map([[key, true]]));
  expect(links(folded)).toEqual([
    "branch:2>task:5",
    "branch:2>task:6",
    "task:1>branch:2",
    "task:5>task:7",
    "task:6>task:7",
  ]);
  expect(folded.rows).toHaveLength(open.rows.length - 3);
  expect(links(open)).toHaveLength(10);
  expect(links(open)).toContain("task:2>task:4");
  expect(flatRoute(tasks, new Map([[key, false]]))).toEqual(open);
});

test("a join with an outside prerequisite stays outside the fold, even if both branches are complete", () => {
  const tasks = [task(1, "done"), task(2, "done", [1]), task(3, "done"), task(4, "done", [2, 3])];
  const route = flatRoute(tasks, new Map([["branch:1", true]]));
  expect(keys(route)).toEqual(["branch:1", "task:3", "task:4"]);
  expect(links(route)).toEqual(["branch:1>task:4", "task:3>task:4"]);
  expect(route.rows[0]).toMatchObject({ kind: "branch", title: "Task 1" });
});

test("long plans initially collapse only contiguous completed work and keep unfinished and off-card questions visible", () => {
  const jobs = Array.from({ length: 73 }, (_, i) => task(i + 1, i < 60 ? "done" : "", i ? [i] : []));
  const question = task(-12.5, "ask");
  const route = flatRoute([...jobs, question]);
  expect(route.rows).toHaveLength(15);
  expect(keys(route)).toContain("task:-12.5");
  expect(route.rows[1]).toMatchObject({ kind: "branch", folded: true });
  expect(route.edges).toHaveLength(13);
  const open = flatRoute([...jobs, question], new Map([["branch:1", false]]));
  expect(open.edges).toHaveLength(72);
  expect(open.rows).toHaveLength(75);
});

test("reopening a task makes it visible even with an old fold choice; unrelated finished roots stay separate", () => {
  const jobs = [task(1, "done"), task(2, "run", [1]), task(3, "done", [2]), task(4, "done")];
  const route = flatRoute(jobs, new Map([["branch:1", true]]));
  expect(keys(route)).toEqual(["task:1", "task:2", "task:3", "task:4"]);
  expect(links(route)).toEqual(["task:1>task:2", "task:2>task:3"]);
});

test("missing and duplicate references cannot create a link, cycles keep their actual endpoints", () => {
  const jobs = [task(1, "done", [1, 2, 2, 99]), task(2, "done", [1]), task(3)];
  const route = flatRoute(jobs);
  expect(keys(route)).toEqual(["task:3", "task:1", "task:2"]);
  expect(links(route)).toEqual(["task:1>task:2", "task:2>task:1"]);
  expect(flatRoute([])).toEqual({ rows: [], edges: [], lanes: 0 });
});

test("a wide fork or join fits one rail, and unrelated overlapping rails use separate lanes", () => {
  const arms = Array.from({ length: 35 }, (_, i) => task(i + 2, "", [1]));
  const join = task(
    60,
    "",
    arms.map(({ id }) => id),
  );
  const fork = flatRoute([task(1), ...arms]);
  expect(fork.lanes).toBe(1);
  expect(fork.edges).toHaveLength(35);
  const both = flatRoute([task(1), ...arms, join]);
  expect(both.lanes).toBe(2);
  expect(both.edges).toHaveLength(70);
  const centers = [10, 38, 103];
  expect(flatPath({ from: 0, to: 2, lane: 1, done: false }, centers, 26, 7)).toBe(
    "M26 10 H16 Q12 10 12 14 V99 Q12 103 16 103 H26",
  );
});
