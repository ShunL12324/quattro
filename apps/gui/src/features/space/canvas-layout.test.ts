import { expect, test } from "vitest";

import { canvasLayout } from "./canvas-layout";
import { flatRoute } from "./flat-route";
import type { Job } from "./model";

const task = (id: number, after: number[] = [], state: Job["state"] = "", part?: string): Job => ({
  id,
  after,
  state,
  part,
  title: `Task ${id}`,
  who: state ? "Alex" : "",
  says: "",
});
const busy = [
  task(1, [], "done", "Payment"),
  task(2, [1], "done", "Payment"),
  task(3, [2], "done", "Payment"),
  task(4, [], "done", "Shipping"),
  task(5, [4], "done", "Shipping"),
  task(6, [5], "done", "Shipping"),
  task(7, [3], "ask"),
  task(8, [3, 6], "run"),
  task(9, [6], "bad"),
  task(10, [7, 8]),
  task(11, [8, 9]),
  task(12, [10, 11]),
];
type Canvas = ReturnType<typeof canvasLayout>;
interface Point {
  x: number;
  y: number;
}
type Node = Canvas["nodes"][number];

function vertices(path: string) {
  const points: Point[] = [];
  for (const [, command, values] of path.matchAll(/([MLHV])([^MLHV]+)/g)) {
    const [a, b] = values.trim().split(/\s+/).map(Number);
    const prev = points[points.length - 1];
    if (command === "H") points.push({ x: a, y: prev.y });
    else if (command === "V") points.push({ x: prev.x, y: a });
    else points.push({ x: a, y: b });
  }
  return points;
}

function insideSegment(a: Point, b: Point, box: Node) {
  // An open rectangle intersects a segment if the interior intervals on both axes overlap.
  let low = 0,
    high = 1;
  for (const [axis, size] of [
    ["x", "width"],
    ["y", "height"],
  ] as const) {
    const start = box[axis],
      end = start + box[size],
      delta = b[axis] - a[axis];
    if (!delta) {
      if (a[axis] <= start || a[axis] >= end) return false;
      continue;
    }
    const t1 = (start - a[axis]) / delta,
      t2 = (end - a[axis]) / delta;
    low = Math.max(low, Math.min(t1, t2));
    high = Math.min(high, Math.max(t1, t2));
  }
  return low < high;
}

function onBorder(p: Point, n: Node) {
  const right = n.x + n.width,
    bottom = n.y + n.height;
  return (
    ((p.x === n.x || p.x === right) && p.y >= n.y && p.y <= bottom) ||
    ((p.y === n.y || p.y === bottom) && p.x >= n.x && p.x <= right)
  );
}

function checkGeometry(map: Canvas) {
  for (const [i, a] of map.nodes.entries()) {
    expect(a.index).toBe(i);
    expect(a.x >= 0 && a.y >= 0 && a.x + a.width <= map.width && a.y + a.height <= map.height).toBe(true);
    const collision = map.nodes
      .slice(i + 1)
      .find((b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height);
    expect(collision, a.row.key).toBeUndefined();
  }
  for (const edge of map.edges) {
    const points = vertices(edge.path);
    expect(onBorder(points[0], map.nodes[edge.from])).toBe(true);
    expect(onBorder(points[points.length - 1], map.nodes[edge.to])).toBe(true);
    expect(points.every((p) => p.x >= 0 && p.y >= 0 && p.x <= map.width && p.y <= map.height)).toBe(true);
    const touched = map.nodes.find((node) => points.some((p, i) => i > 0 && insideSegment(points[i - 1], p, node)));
    expect(touched?.row.key, edge.path).toBeUndefined();
  }
}

function mapFor(jobs: Job[], width: number, overrides?: Map<string, boolean>) {
  const route = flatRoute(jobs, overrides);
  const map = canvasLayout(route, width);
  expect(map.nodes.map((n) => n.row)).toEqual(route.rows);
  expect(map.edges.map(({ from, to }) => [from, to])).toEqual(route.edges.map(({ from, to }) => [from, to]));
  checkGeometry(map);
  return map;
}

test.each([367, 389, 580])("two finished chains feed three people, two joins and a final task at %ipx", (width) => {
  const map = mapFor(busy, width);
  const nodes = new Map(map.nodes.map((n) => [n.row.key, n]));
  const [a, b, c] = [7, 8, 9].map((id) => nodes.get(`task:${id}`)!);
  expect(a.x).toBeLessThan(b.x);
  expect(b.x).toBeLessThan(c.x);
  expect([a.y, c.y]).toEqual([b.y, b.y]);
  expect(nodes.get("task:10")!.y).toBe(nodes.get("task:11")!.y);
  expect(map.width).toBe(width);
  expect(b.height).toBe(width >= 460 ? 132 : 118);
  expect(b.width).toBeGreaterThanOrEqual(105);
  expect(map.edges).toHaveLength(10);
  expect(map.nodes.filter((n) => n.row.kind === "branch")).toHaveLength(2);
  const one = mapFor(busy, width, new Map([["branch:1", false]]));
  expect(one.nodes.length).toBe(map.nodes.length + 3);
  expect(one.edges.length).toBe(map.edges.length + 2);
});

test("short finished chains open across the page, fold to one node and reopen with identical geometry", () => {
  const jobs = [
    task(1, [], "done"),
    task(2, [1], "done"),
    task(3, [2], "done"),
    task(4, [3], "done"),
    task(5, [4], "ask"),
    task(6, [4], "run"),
    task(7, [5, 6]),
  ];
  const open = mapFor(jobs, 389);
  const run = open.nodes.slice(1, 5);
  expect(new Set(run.map((n) => n.y)).size).toBe(1);
  expect(run[3].x).toBeGreaterThan(run[0].x);
  const fold = mapFor(jobs, 389, new Map([["branch:1", true]]));
  expect(fold.edges.map((e) => [fold.nodes[e.from].row.key, fold.nodes[e.to].row.key])).toContainEqual([
    "branch:1",
    "task:6",
  ]);
  expect(mapFor([...jobs].reverse(), 389, new Map([["branch:1", false]]))).toEqual(open);
});

test("long and cyclic dependencies pass around cards, including open branch controls", () => {
  const jobs = [
    task(1),
    task(2, [1], "done"),
    task(3, [2], "done"),
    task(4, [3, 2], "done"),
    task(5, [4]),
    task(6, [5, 1]),
    task(7, [6, 8]),
    task(8, [7]),
    task(9, [8, 1]),
  ];
  mapFor(jobs, 389);
  mapFor(jobs, 389, new Map([["branch:2", true]]));
});

test("a 73-task map keeps a wide fork and all its links reachable, including independent roots", () => {
  const arms = Array.from({ length: 35 }, (_, i) => task(i + 2, [1]));
  const independent = Array.from({ length: 36 }, (_, i) => task(i + 38));
  const jobs = [
    task(1),
    ...arms,
    task(
      37,
      arms.map((a) => a.id),
    ),
    ...independent,
  ];
  const map = mapFor(jobs, 367);
  expect(map.nodes).toHaveLength(73);
  expect(map.edges).toHaveLength(70);
  expect(map.width).toBeGreaterThan(367);
  expect(
    new Set(map.nodes.filter((n) => n.row.kind === "task" && n.row.job.id >= 38).map((n) => n.y)).size,
  ).toBeGreaterThan(1);
});

test("a long completed chain can be opened, including at a narrow or initially unmeasured width", () => {
  const jobs = Array.from({ length: 73 }, (_, i) => task(i + 1, i ? [i] : [], "done"));
  for (const width of [0, 367, 580]) {
    const map = mapFor(jobs, width, new Map([["branch:1", false]]));
    expect(map.nodes).toHaveLength(74);
    expect(map.edges).toHaveLength(72);
  }
  expect(mapFor([], 389).nodes).toEqual([]);
});

test("an open completed fork keeps both arms on the same tier", () => {
  const jobs = [task(1, [], "done"), task(2, [1], "done"), task(3, [1], "done"), task(4, [2, 3])];
  const map = mapFor(jobs, 389);
  const tasks = map.nodes.filter((n) => n.row.kind === "task");
  expect(tasks[1].y).toBe(tasks[2].y);
  expect(tasks[1].y).toBeGreaterThan(tasks[0].y);
  expect(tasks[3].y).toBeGreaterThan(tasks[2].y);
});
