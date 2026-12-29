import { expect, test } from "vitest";

import { canvasLayout } from "./canvas-layout";
import { flatRoute } from "./flat-route";
import type { Job } from "./model";

const task = (id: number, after: number[] = [], state: Job["state"] = "done"): Job => ({
  id,
  after,
  state,
  title: `Task ${id}`,
  who: "Alex",
  says: "",
});
const deps: Record<number, number[]> = {
  9: [6, 7, 8],
  10: [9],
  11: [10],
  14: [13],
  15: [13],
  16: [13],
  17: [14],
  18: [14, 15],
  19: [16, 17],
  22: [21],
  27: [23, 24, 25],
  28: [26, 27],
  29: [26, 27],
  30: [28, 29],
  31: [30],
  32: [30],
  33: [30],
  34: [31],
  35: [31, 32],
  36: [33, 34, 35],
};
const history = Array.from({ length: 36 }, (_, i) => task(i + 1, deps[i + 1]));
type MapLayout = ReturnType<typeof canvasLayout>;
interface Point {
  x: number;
  y: number;
}

function trace(path: string) {
  const samples: Point[] = [];
  for (const [, cmd, arg] of path.matchAll(/([MVC])([^MVC]*)/g)) {
    const [x1, y1, x2, y2, x3, y3] = arg.trim().split(/\s+/).map(Number);
    const last = samples[samples.length - 1];
    if (cmd === "M") samples.push({ x: x1, y: y1 });
    if (cmd === "V") samples.push({ x: last.x, y: x1 });
    if (cmd === "C") {
      for (let i = 1; i <= 24; i++) {
        const t = i / 24,
          u = 1 - t;
        samples.push({
          x: u ** 3 * last.x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3,
          y: u ** 3 * last.y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3,
        });
      }
    }
  }
  return samples;
}

function crossesBox(a: Point, b: Point, box: MapLayout["nodes"][number]) {
  let lo = 0,
    hi = 1;
  for (const [axis, size] of [
    ["x", "width"],
    ["y", "height"],
  ] as const) {
    const delta = b[axis] - a[axis],
      low = box[axis] + 0.001,
      high = box[axis] + box[size] - 0.001;
    if (!delta) {
      if (a[axis] < low || a[axis] > high) return false;
      continue;
    }
    const t0 = (low - a[axis]) / delta,
      t1 = (high - a[axis]) / delta;
    lo = Math.max(lo, Math.min(t0, t1));
    hi = Math.min(hi, Math.max(t0, t1));
  }
  return lo < hi;
}

// All forward cubics in a tier use the same vertical controls. Their order
// reverses exactly once if and only if their end x positions swap.
function crossingLinks(map: MapLayout) {
  const tiers = new Map<string, { start: number; end: number; link: string }[]>();
  const crossings: string[][] = [];
  for (const edge of map.edges) {
    const link = [edge.from, edge.to].map((i) => map.nodes[i].row.key).join(">");
    let x = 0,
      y = 0;
    for (const [, command, args] of edge.path.matchAll(/([MVC])([^MVC]*)/g)) {
      const v = args.trim().split(/\s+/).map(Number);
      if (command === "M") [x, y] = v;
      if (command === "V") y = v[0];
      if (command !== "C") continue;
      const key = [y, v[5]].join("/");
      const tier = tiers.get(key) ?? [];
      for (const other of tier) {
        if ((other.start - x) * (other.end - v[4]) < 0) crossings.push([other.link, link]);
      }
      tier.push({ start: x, end: v[4], link });
      tiers.set(key, tier);
      [x, y] = v.slice(4);
    }
  }
  return crossings;
}

function check(map: MapLayout) {
  for (const [i, n] of map.nodes.entries()) {
    expect(n.index).toBe(i);
    expect(n.x >= 0 && n.y >= 0 && n.x + n.width <= map.width && n.y + n.height <= map.height).toBe(true);
    expect(
      map.nodes
        .slice(i + 1)
        .find((m) => n.x < m.x + m.width && m.x < n.x + n.width && n.y < m.y + m.height && m.y < n.y + n.height),
    ).toBeUndefined();
  }
  for (const e of map.edges) {
    const points = trace(e.path),
      a = map.nodes[e.from],
      b = map.nodes[e.to];
    expect(points[0]).toEqual({ x: a.x + a.width / 2, y: a.y + a.height });
    expect(points[points.length - 1]).toEqual({ x: b.x + b.width / 2, y: b.y });
    expect(points.every((p) => p.x >= 0 && p.x <= map.width && p.y >= 0 && p.y <= map.height)).toBe(true);
    expect(
      map.nodes.find((n) => points.some((p, i) => i > 0 && crossesBox(points[i - 1], p, n)))?.row.key,
      e.path,
    ).toBeUndefined();
  }
}

test.each([367, 389, 590])(
  "the 36-step history keeps all 32 wires, four components and the unlinked tasks at %ipx",
  (width) => {
    const route = flatRoute(history),
      map = canvasLayout(route, width);
    expect(map.areas.map((a) => a.ids.length)).toEqual([6, 7, 2, 14, 7]);
    expect(map.width).toBe(width);
    expect(map.edges).toHaveLength(32);
    const crossings = crossingLinks(map);
    expect(crossings, JSON.stringify(crossings)).toHaveLength(1);
    expect(crossings[0].every((s) => /^task:2[67]>task:2[89]$/.test(s))).toBe(true);
    const links = map.edges.map(({ from, to }) => [route.rows[from].key, route.rows[to].key].join(">")).sort();
    expect(links).toEqual(history.flatMap((j) => j.after.map((p) => `task:${p}>task:${j.id}`)).sort());
    check(map);
    expect(canvasLayout(flatRoute([...history].reverse()), width)).toEqual(map);
    if (width === 590) expect(map.areas[1].y).toBe(map.areas[2].y);
  },
);

test("a closed area keeps its header and reopening restores the same coordinates and every edge", () => {
  const full = canvasLayout(flatRoute(history), 389);
  const fold = canvasLayout(flatRoute(history, new Map([["branch:23", true]])), 389);
  const group = fold.areas.find((a) => a.key === "branch:23")!;
  expect(group.members).toHaveLength(0);
  expect(fold.nodes[group.headerIndex!].row).toMatchObject({ folded: true });
  expect(fold.nodes).toHaveLength(full.nodes.length - 14);
  expect(fold.height).toBeLessThan(full.height);
  check(fold);
  expect(canvasLayout(flatRoute(history, new Map([[group.key, false]])), 389)).toEqual(full);
});

test("a new job shares a curve with the one finished prerequisite it still needs", () => {
  const route = flatRoute([...history, task(37, [36], "ask")], new Map(), "current");
  const map = canvasLayout(route, 389);
  expect(map.nodes.map((n) => n.row.key)).toEqual(["task:36", "task:37"]);
  expect(map.edges).toHaveLength(1);
  expect(map.nodes[0].row).toMatchObject({ earlierIds: [33, 34, 35] });
  check(map);
});

test("busy forks and joins, long forward links and legacy cyclic returns all avoid other cards", () => {
  const jobs = [
    task(1),
    task(2, [1]),
    task(3, [1], "ask"),
    task(4, [2], "run"),
    task(5, [4, 3], "bad"),
    task(6, [5, 1]),
    task(7, [6, 8]),
    task(8, [7]),
    task(9, [8, 3, 2]),
  ];
  const map = canvasLayout(flatRoute(jobs), 389);
  expect(map.edges).toHaveLength(jobs.reduce((n, j) => n + j.after.length, 0));
  expect(map.edges.some((e) => e.path.split(" C").length > 2)).toBe(true);
  check(map);
});

test("wide fanouts keep readable widths, reachable tasks and a finite layout at zero panel width", () => {
  const arms = Array.from({ length: 35 }, (_, i) => task(i + 2, [1], "run"));
  const jobs = [
    task(1),
    ...arms,
    task(
      37,
      arms.map((a) => a.id),
    ),
    ...Array.from({ length: 36 }, (_, i) => task(i + 38, [], "")),
  ];
  const map = canvasLayout(flatRoute(jobs), 367);
  expect(map.nodes.filter((n) => n.row.kind === "task")).toHaveLength(73);
  expect(map.edges).toHaveLength(70);
  expect(map.nodes.every((n) => n.width >= 104)).toBe(true);
  expect(map.width).toBeGreaterThan(367);
  check(map);
  expect(canvasLayout(flatRoute(jobs), 0).nodes).toHaveLength(map.nodes.length);
  expect(canvasLayout(flatRoute([]), 0).nodes).toEqual([]);
});

test("blocked and question cards reserve space for live failure or status notes even without saved says text", () => {
  const longTitle =
    "Keep the three-line blocked task title and its live failure note readable without clipping at the bottom edge";
  const badBare = task(1, [], "bad");
  badBare.title = longTitle;
  const badSaved = { ...badBare, id: 2, says: "Failed to build" };
  const askBare = task(3, [], "ask");
  askBare.title = longTitle;
  const askSaved = { ...askBare, id: 4, says: "14 or 30 days?" };
  const liveNote = (j: Job) => j.says || (j.state === "bad" ? "Failed" : j.state === "ask" ? "Needs input" : "");
  const badMap = canvasLayout(flatRoute([badBare, badSaved]), 389, { noteFor: liveNote });
  const askMap = canvasLayout(flatRoute([askBare, askSaved]), 389, { noteFor: liveNote });
  expect(badMap.nodes[0].height).toBe(badMap.nodes[1].height);
  expect(askMap.nodes[0].height).toBe(askMap.nodes[1].height);
  check(badMap);
  check(askMap);
});

test("single-line English titles, optional notes, CJK wrapping and long unbreakable words size accurately", () => {
  const shortDone = { ...task(1), title: "Put the tracking page together" };
  const longWordDone = {
    ...task(2, [1]),
    title: "https://very-long-unbreakable-domain.example.com/deployments/canary-rollout-check",
  };
  // i18n-ignore -- CJK wrapping unit test fixture
  const zhDone = { ...task(3, [2]), title: "在慢网络下测试物流跟踪页并核对状态文案与退货指南" };
  const map = canvasLayout(flatRoute([shortDone, longWordDone, zhDone]), 389);
  const [n1, n2, n3] = map.nodes.filter((n) => n.row.kind === "task");
  expect(n1.height).toBe(48);
  expect(n2.height).toBeGreaterThan(n1.height);
  expect(n3.height).toBeGreaterThan(n1.height);
  // Linked rows have a 44 px vertical gap so wide S-curves stay smooth.
  expect(n2.y - (n1.y + n1.height)).toBe(44);
  check(map);

  const noNote = { ...task(10, [], "run"), title: "Let customers change the delivery day" };
  const oneLineNote = { ...noNote, id: 11, outcome: "Editing routes" };
  const twoLineNote = {
    ...noNote,
    id: 12,
    outcome: "Comparing checkout delivery windows across all active courier partners before switching",
  };
  const noteMap = canvasLayout(flatRoute([noNote, oneLineNote, twoLineNote]), 389);
  const [m0, m1, m2] = noteMap.nodes;
  expect(m1.height - m0.height).toBe(18);
  expect(m2.height - m1.height).toBe(16);
  check(noteMap);
});

test("finished prerequisites bottom-align beside tall open cards and lone standalone tasks use narrow width", () => {
  const doneA = { ...task(1, [], "done"), title: "Collect orders" };
  const doneB = { ...task(2, [], "done"), title: "Review returns" };
  const askC = {
    ...task(3, [], "ask"),
    askId: 91,
    title: "Should customers pick a morning or evening delivery slot?",
    says: "Choose 14 or 30 days for the trial window",
  };
  const runNext = { ...task(4, [1, 2, 3], "run"), title: "Wire delivery picker" };
  const map = canvasLayout(flatRoute([doneA, doneB, askC, runNext]), 389);
  const byKey = new Map(map.nodes.map((n) => [n.row.key, n]));
  const a = byKey.get("task:1")!;
  const b = byKey.get("task:2")!;
  const c = byKey.get("task:3")!;
  expect(a.height).toBeLessThan(c.height);
  expect(a.y + a.height).toBe(c.y + c.height);
  expect(b.y + b.height).toBe(c.y + c.height);
  check(map);

  // Lone standalone task fills the narrow panel width and caps comfortably on wide panels.
  const alone = { ...task(50, [], "run"), title: "Let customers change the delivery day" };
  const narrow = canvasLayout(flatRoute([alone]), 389);
  const wide = canvasLayout(flatRoute([alone]), 590);
  expect(narrow.nodes[0].width).toBe(357);
  expect(wide.nodes[0].width).toBe(360);
  check(narrow);
  check(wide);

  // Larger Settings -> Appearance UI size increases card heights at the same panel width.
  const larger = canvasLayout(flatRoute([alone]), 389, { uiSize: 17 });
  expect(larger.nodes[0].width).toBe(narrow.nodes[0].width);
  expect(larger.nodes[0].height).toBeGreaterThan(narrow.nodes[0].height);
  expect(larger.height).toBeGreaterThan(narrow.height);
  check(larger);
});
