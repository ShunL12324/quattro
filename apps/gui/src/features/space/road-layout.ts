// The road of a thread's tasks, from its start at the top to its end: which tasks stand side by side, where across, and
// the way of every line. It knows nothing of words and pictures, so the map of a thread and the small one in the
// overview are the same road in two sizes.
import type { Job } from "./model";

/** A stop on the road: a task by its number, all finished work in one, or the end. */
export type Stop = number | "fold" | "end";
/** A stop, or in a step it only passes the free lane of a line. */
type Key = number | string;

/** `all`: every finished task is a stop. `folded`: one stop stands for them. `opened`: both, to fold them again. */
export type Finished = "all" | "folded" | "opened";

export interface Road {
  /** From the top down: the stops that stand side by side. */
  steps: Stop[][];
  links: { from: Stop; to: Stop }[];
  /** Where each stop's line runs, and how much room there is from it to the right. */
  x: ReadonlyMap<Stop, number>;
  room: ReadonlyMap<Stop, number>;
  /** How many heights the lines need to change sides before each step. */
  tracks: number[];
  /** The places a line passes, one for each step it goes down, and at which height it changes to them. */
  way: (from: Stop, to: Stop) => { x: number; track: number }[];
}

/** From this width on, three tasks have room side by side, else two. */
const WIDE_FROM = 480;
const EDGE = 34;
const LANE_EDGE = 14;
const LANE_GAP = 18;
const RIGHT = 10;
const BESIDE = 14;
const BESIDE_LANE = 40;
const LANE_INSIDE = 26;
const ALONE_ROOM = 330;
const ALONE_LEAST = 210;
/** Words of a task narrower than this cannot be read. */
const LEAST_ROOM = 105;
const START_AT = 0.3;
/** What a crossing, a free lane and a further step count for against one more height of lines. */
const COST = { crossing: 10, lane: 5, step: 2, bend: 1 / 400 };
/** Rows up to this many places, and lines up to this many heights, are tried in every order. */
const TRY_ALL = 3;
const MAX_TRACKS = 4;
const MAX_BUSY = 4;
const PASSES = 3;
/** Places drawn while looking for simpler lines, all tries together: a plan of any size is laid out in a moment. */
const WORK = 12000;
/** What counts as simpler. */
const LESS = 0.01;

const ORDER: readonly Job["state"][] = ["ask", "bad", "question", "run", "handed"];
/** What should stand first, when the lines allow it. */
const FIRST = 2;

/** Somebody is on it, or was stopped on it. */
export const isLive = (job: Pick<Job, "state">): boolean => ORDER.includes(job.state);

const orderCache = new Map<number, number[][]>();
function ordersOf(n: number): number[][] {
  const known = orderCache.get(n);
  if (known) return known;
  const out =
    n === 0
      ? [[]]
      : ordersOf(n - 1).flatMap((rest) =>
          rest.concat(n - 1).map((_, i) => [...rest.slice(0, i), n - 1, ...rest.slice(i)]),
        );
  // The order as it is comes first, so that nothing moves without a gain.
  out.sort((a, b) => {
    const i = a.findIndex((v, k) => v !== b[k]);
    return i < 0 ? 0 : a[i] - b[i];
  });
  orderCache.set(n, out);
  return out;
}

/** Every order of a short list; a long one stays as it is. */
function orders<T>(list: T[], most: number): T[][] {
  return list.length > most ? [list] : ordersOf(list.length).map((order) => order.map((i) => list[i]));
}

/** What each open task waits for among the open ones, without those that another of them waits for already. */
function openParents(open: readonly Job[], jobs: readonly Job[]): Map<number, number[]> {
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const isOpen = new Set(open.map((job) => job.id));
  const known = new Map<number, ReadonlySet<number>>();
  // (old plans may hold circles)
  const before = (id: number): ReadonlySet<number> => {
    const have = known.get(id);
    if (have) return have;
    const seen = new Set<number>();
    const queue = [id];
    for (const at of queue)
      for (const next of byId.get(at)?.after ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
    known.set(id, seen);
    return seen;
  };
  return new Map(
    open.map((job) => {
      const after = [...new Set(job.after)].filter((id) => id !== job.id && byId.has(id));
      const needed = (id: number) => !after.some((o) => o !== id && before(o).has(id) && !before(id).has(o));
      return [job.id, after.filter((id) => isOpen.has(id) && needed(id))];
    }),
  );
}

/** Each task stands below all it waits for, and never more side by side than have room. */
function stepsOf(order: readonly number[], parents: ReadonlyMap<number, number[]>, most: number): number[][] {
  const at = new Map<number, number>();
  const steps: number[][] = [];
  let left = [...order];
  while (left.length > 0) {
    const id = left.find((x) => parents.get(x)!.every((p) => at.has(p))) ?? left[0];
    let step = Math.max(0, ...parents.get(id)!.map((p) => (at.get(p) ?? -1) + 1));
    while ((steps[step]?.length ?? 0) >= most) step++;
    at.set(id, step);
    (steps[step] ??= []).push(id);
    left = left.filter((x) => x !== id);
  }
  return steps;
}

interface Cell {
  key: Key;
  lane: boolean;
}

/** The stops and free lanes of each step, and which of them a line joins. */
interface Grid {
  steps: Stop[][];
  links: Road["links"];
  rows: Cell[][];
  up: Map<Key, Key[]>;
  down: Map<Key, Key[]>;
  /** What a line passes in each step it goes down. */
  passes: (from: Stop, to: Stop) => Key[];
}

function linksOf(steps: Stop[][], start: Stop | null, parents: ReadonlyMap<number, number[]>): Road["links"] {
  const at = new Map(steps.flatMap((row, i) => row.map((stop) => [stop, i] as const)));
  const links: Road["links"] = [];
  const goesOn = new Set<Stop>();
  for (const stop of steps.flat()) {
    if (typeof stop !== "number" || stop === start) continue;
    // (a circle in the plan is cut where it would lead up again)
    const from = parents.get(stop)!.filter((p) => at.get(p)! < at.get(stop)!);
    for (const p of from) {
      links.push({ from: p, to: stop });
      goesOn.add(p);
    }
    if (from.length === 0 && start !== null) links.push({ from: start, to: stop });
  }
  const open = steps.flat().filter((stop) => typeof stop === "number" && stop !== start);
  for (const stop of open) if (!goesOn.has(stop)) links.push({ from: stop, to: "end" });
  if (open.length === 0 && start !== null) links.push({ from: start, to: "end" });
  return links;
}

function add(map: Map<Key, Key[]>, key: Key, value: Key) {
  const list = map.get(key);
  if (!list) map.set(key, [value]);
  else if (!list.includes(value)) list.push(value);
}

/** A line over several steps keeps a free lane in each. Those that leave from, or arrive at, the same task share it. */
function gridOf(steps: Stop[][], links: Road["links"]): Grid {
  const at = new Map(steps.flatMap((row, i) => row.map((stop) => [stop, i] as const)));
  const far = new Map<Stop, number>();
  for (const { from, to } of links) if (at.get(to)! - at.get(from)! > 1) far.set(from, (far.get(from) ?? 0) + 1);
  const passes = (from: Stop, to: Stop): Key[] => {
    const lane = (far.get(from) ?? 0) > 1 ? `from ${from}` : `to ${to}`;
    const [first, last] = [at.get(from)! + 1, at.get(to)!];
    return Array.from({ length: last - first + 1 }, (_, i) => (first + i === last ? to : `${first + i} ${lane}`));
  };
  const rows: Cell[][] = steps.map((row) => row.map((key) => ({ key, lane: false })));
  const up = new Map<Key, Key[]>();
  const down = new Map<Key, Key[]>();
  for (const { from, to } of links) {
    let last: Key = from;
    passes(from, to).forEach((key, i) => {
      add(down, last, key);
      add(up, key, last);
      last = key;
      const row = rows[at.get(from)! + 1 + i];
      if (key !== to && !row.some((cell) => cell.key === key)) row.push({ key, lane: true });
    });
  }
  return { steps, links, rows, up, down, passes };
}

const lanesBefore = (row: readonly Cell[]) => row.findIndex((cell) => !cell.lane);
function lanesBehind(row: readonly Cell[]): number {
  let n = 0;
  while (row[row.length - 1 - n].lane) n++;
  return n;
}

interface Across {
  x: Map<Key, number>;
  room: Map<Key, number>;
}

/** One alone stands below those it comes from, and lines that only pass keep to the edges. */
function placeAlone(row: readonly Cell[], up: Grid["up"], width: number, gap: number, { x, room }: Across) {
  const k = lanesBefore(row);
  const { key } = row[k];
  const right = (i: number) => width - LANE_EDGE - (row.length - 1 - i) * gap;
  const from = up.get(key) ?? [];
  const wish = from.length ? from.reduce<number>((sum, p) => sum + x.get(p)!, 0) / from.length : width * START_AT;
  const own = Math.max(EDGE + k * gap, Math.min(wish, right(k) - ALONE_LEAST));
  row.forEach((cell, i) => x.set(cell.key, i < k ? LANE_EDGE + i * gap : i === k ? own : right(i)));
  room.set(key, Math.min(ALONE_ROOM, right(k) - own));
}

/** Several stand side by side with equal room, in columns that are the same from the first step to the last. */
function placeBeside(row: readonly Cell[], left: number, right: number, width: number, { x, room }: Across) {
  const count = row.filter((cell) => !cell.lane).length;
  const [before, behind] = [lanesBefore(row), lanesBehind(row)];
  const start = EDGE + left * LANE_GAP;
  const column = (width - start - RIGHT - right * LANE_GAP) / count;
  let n = 0;
  let last: Key = "";
  row.forEach(({ key, lane }, i) => {
    if (!lane) {
      x.set(key, start + n * column);
      room.set(key, column - BESIDE);
      last = key;
      n++;
    } else if (i < before) x.set(key, LANE_EDGE + i * LANE_GAP);
    else if (i >= row.length - behind) x.set(key, width - LANE_EDGE - (row.length - 1 - i) * LANE_GAP);
    else {
      x.set(key, start + n * column - LANE_INSIDE);
      room.set(last, column - BESIDE_LANE);
    }
  });
}

/** Where all stand one below the other, the lines that pass move together rather than take a task's words their room. */
function gapOf(rows: readonly Cell[][], width: number): number {
  const most = Math.max(1, ...rows.map((row) => row.length - 1));
  return Math.min(LANE_GAP, Math.max(0, width - EDGE - LANE_EDGE - LEAST_ROOM) / most);
}

function acrossOf(rows: readonly Cell[][], up: Grid["up"], width: number): Across {
  const beside = rows.filter((row) => row.length - lanesBefore(row) - lanesBehind(row) > 1);
  const left = Math.max(0, ...beside.map(lanesBefore));
  const right = Math.max(0, ...beside.map(lanesBehind));
  const gap = beside.length ? LANE_GAP : gapOf(rows, width);
  const across: Across = { x: new Map(), room: new Map() };
  for (const row of rows) {
    if (row.filter((cell) => !cell.lane).length === 1) placeAlone(row, up, width, gap, across);
    else placeBeside(row, left, right, width, across);
  }
  return across;
}

/** Lines that part from, or meet in, the same places: they share one height. */
interface Bundle {
  to: Set<Key>;
  above: number[];
  below: number[];
  left: number;
  right: number;
}

function bundlesOf(row: readonly Cell[], down: Grid["down"], x: ReadonlyMap<Key, number>): Bundle[] {
  let bundles: { from: Key[]; to: Set<Key> }[] = [];
  for (const { key } of row) {
    const to = down.get(key);
    if (!to) continue;
    const same = bundles.filter((b) => to.some((k) => b.to.has(k)));
    bundles = bundles.filter((b) => !same.includes(b));
    bundles.push({
      from: [key, ...same.flatMap((b) => b.from)],
      to: new Set([...to, ...same.flatMap((b) => [...b.to])]),
    });
  }
  return bundles.map(({ from, to }) => {
    const above = from.map((k) => x.get(k)!);
    const below = [...to].map((k) => x.get(k)!);
    return { to, above, below, left: Math.min(...above, ...below), right: Math.max(...above, ...below) };
  });
}

const spans = (b: Bundle, x: number) => x > b.left - 1 && x < b.right + 1;

/** The heights at which lines change sides between two steps, in the order with the fewest crossings. */
function tracksOf(bundles: Bundle[]): { crossings: number; tracks: Set<Key>[] } {
  const bent = bundles.filter((b) => b.right - b.left > 1);
  const straight = bundles.filter((b) => b.right - b.left <= 1);
  let best: { crossings: number; tracks: Set<Key>[] } | null = null;
  for (const order of orders(bent, MAX_TRACKS)) {
    let crossings = 0;
    order.forEach((b, i) => {
      for (const lower of order.slice(i + 1)) {
        crossings += b.below.filter((x) => spans(lower, x)).length + lower.above.filter((x) => spans(b, x)).length;
      }
      crossings += straight.filter((s) => spans(b, s.left)).length;
    });
    if (!best || crossings < best.crossings) best = { crossings, tracks: order.map((b) => b.to) };
    if (best.crossings === 0) break;
  }
  return best!;
}

interface Drawn {
  cost: number;
  rows: Cell[][];
  across: Across;
  tracks: Set<Key>[][];
}

function draw(grid: Grid, rows: Cell[][], width: number): Drawn {
  const across = acrossOf(rows, grid.up, width);
  const tracks: Set<Key>[][] = [[]];
  let cost = 0;
  for (const row of rows.slice(0, -1)) {
    const best = tracksOf(bundlesOf(row, grid.down, across.x));
    tracks.push(best.tracks);
    cost += best.crossings * COST.crossing + best.tracks.length;
  }
  for (const [from, to] of grid.down)
    for (const key of to) cost += Math.abs(across.x.get(from)! - across.x.get(key)!) * COST.bend;
  return { cost, rows, across, tracks };
}

/** Short rows in every order; in longer ones any two change places. */
function rowOrders(row: Cell[]): Cell[][] {
  if (row.length <= TRY_ALL) return orders(row, TRY_ALL).slice(1);
  return row.flatMap((_, a) =>
    row.slice(a + 1).map((__, i) => {
      const next = [...row];
      const b = a + 1 + i;
      [next[a], next[b]] = [row[b], row[a]];
      return next;
    }),
  );
}

/** Changes the order in each step as long as the lines get simpler, and there are tries left. */
function untangle(grid: Grid, first: Drawn, width: number, tries: { left: number }): Drawn {
  let best = first;
  for (let pass = 0; pass < PASSES; pass++) {
    const was = best;
    for (let i = 0; i < grid.rows.length; i++) {
      for (const order of rowOrders(best.rows[i])) {
        if (tries.left-- <= 0) return best;
        const next = draw(
          grid,
          best.rows.map((row, k) => (k === i ? order : row)),
          width,
        );
        if (next.cost < best.cost - LESS) best = next;
      }
    }
    if (best === was) break;
  }
  return best;
}

const byFinish = (a: Job, b: Job) => (a.finished ?? "").localeCompare(b.finished ?? "") || a.id - b.id;

/** Which task stands where, and the way of each line, at this width. */
export function layRoad(jobs: readonly Job[], width: number, finished: Finished): Road {
  for (let abreast = width > WIDE_FROM ? 3 : 2; ; abreast--) {
    const road = layAbreast(jobs, width, finished, abreast);
    // (lines that pass between may leave too little for the words: then fewer stand side by side)
    if (abreast === 1 || Math.min(...road.room.values()) >= LEAST_ROOM) return road;
  }
}

function layAbreast(jobs: readonly Job[], width: number, finished: Finished, abreast: number): Road {
  const done = jobs.filter((job) => job.state === "done").sort(byFinish);
  const open = jobs.filter((job) => job.state !== "done").sort((a, b) => rank(a) - rank(b) || a.id - b.id);
  const walked: Stop[] = finished === "folded" ? [] : done.map((job) => job.id);
  if (finished !== "all") walked.push("fold");
  const start = walked.length ? walked[walked.length - 1] : null;

  const parents = openParents(open, jobs);
  const busy = open.filter(isLive);
  const idle = open.filter((job) => !isLive(job));
  const plans = orders(busy, MAX_BUSY).map((order) => {
    const ids = [...order, ...idle].map((job) => job.id);
    const steps: Stop[][] = [...(start === null ? [] : [[start]]), ...stepsOf(ids, parents, abreast), ["end"]];
    const grid = gridOf(steps, linksOf(steps, start, parents));
    const late = order.reduce((sum, job, i) => sum + (rank(job) < FIRST ? i : 0), 0);
    const lanes = grid.rows.flat().filter((cell) => cell.lane).length;
    return { grid, drawn: draw(grid, grid.rows, width), fixed: lanes * COST.lane + steps.length * COST.step + late };
  });
  const cost = (plan: (typeof plans)[number]) => plan.drawn.cost + plan.fixed;
  // (the most promising one first, should the tries not last for all)
  plans.sort((a, b) => cost(a) - cost(b));
  const tries = { left: Math.ceil(WORK / plans[0].grid.rows.flat().length) };
  for (const plan of plans) plan.drawn = untangle(plan.grid, plan.drawn, width, tries);
  const { grid, drawn } = plans.reduce((best, plan) => (cost(plan) < cost(best) - LESS ? plan : best));
  return roadOf(grid, drawn, walked);
}

const rank = (job: Job) => (isLive(job) ? ORDER.indexOf(job.state) : ORDER.length);

/** The road with the finished stops above the one the search began at: one below the other, in a straight line. */
function roadOf(grid: Grid, { rows, across, tracks }: Drawn, walked: readonly Stop[]): Road {
  const earlier = walked.slice(0, -1);
  const last = walked[walked.length - 1];
  const x = new Map(across.x);
  const room = new Map(across.room);
  for (const stop of earlier) {
    x.set(stop, x.get(last)!);
    room.set(stop, room.get(last)!);
  }
  const heights = new Map<Key, number>();
  for (const step of tracks) step.forEach((keys, i) => keys.forEach((key) => heights.set(key, i)));
  return {
    steps: [
      ...earlier.map((stop) => [stop]),
      ...rows.map((row) => row.filter((cell) => !cell.lane).map((cell) => cell.key as Stop)),
    ],
    links: [...earlier.map((from, i) => ({ from, to: walked[i + 1] })), ...grid.links],
    x: x as ReadonlyMap<Key, number> as Road["x"],
    room: room as ReadonlyMap<Key, number> as Road["room"],
    tracks: [...earlier.map(() => 0), ...tracks.map((step) => step.length)],
    way: (from, to) =>
      (earlier.includes(from) ? [to] : grid.passes(from, to)).map((key) => ({
        x: x.get(key)!,
        track: heights.get(key) ?? 0,
      })),
  };
}

export interface RoadSize {
  top: number;
  /** Between two steps: when all lines run straight on, and when one changes sides. */
  straight: number;
  turn: number;
  /** Between the heights of two lines. */
  track: number;
  corner: number;
  height: (stop: Stop) => number;
  /** How far below the top of a stop the road has it. */
  middle: (stop: Stop) => number;
}

export interface StandingRoad {
  /** Below the last step. */
  height: number;
  steps: { y: number; bottom: number }[];
  y: ReadonlyMap<Stop, number>;
  links: { from: Stop; to: Stop; path: string }[];
}

/** The road at one size: how far down each step stands, and the lines between them. */
export function standRoad(road: Road, size: RoadSize): StandingRoad {
  const steps: StandingRoad["steps"] = [];
  const y = new Map<Stop, number>();
  const at = new Map<Stop, number>();
  let bottom = size.top;
  road.steps.forEach((row, i) => {
    const tracks = road.tracks[i];
    const top = bottom + (i === 0 ? 0 : tracks ? size.turn + size.track * (tracks - 1) : size.straight);
    for (const stop of row) {
      y.set(stop, top);
      at.set(stop, i);
    }
    bottom = top + Math.max(...row.map(size.height));
    steps.push({ y: top, bottom });
  });
  const links = road.links.map(({ from, to }) => {
    let x = road.x.get(from)!;
    const points: [number, number][] = [[x, y.get(from)! + size.middle(from)]];
    road.way(from, to).forEach((next, i) => {
      if (Math.abs(next.x - x) <= 1) return;
      const height = steps[at.get(from)! + i].bottom + size.track * (next.track + 1);
      points.push([x, height], [next.x, height]);
      ({ x } = next);
    });
    points.push([x, y.get(to)! + size.middle(to)]);
    return { from, to, path: roundPath(points, size.corner) };
  });
  return { height: bottom, steps, y, links };
}

const n = (value: number) => Number(value.toFixed(1));

/** A line through these corners, each made round. */
function roundPath(points: readonly (readonly [number, number])[], corner: number): string {
  let path = `M${n(points[0][0])} ${n(points[0][1])}`;
  points.slice(1).forEach(([x, y], i) => {
    const next = points[i + 2];
    const [px, py] = points[i];
    const from = Math.hypot(x - px, y - py);
    const to = next ? Math.hypot(next[0] - x, next[1] - y) : 0;
    const r = Math.min(corner, from / 2, to / 2);
    if (r < 0.5) {
      path += `L${n(x)} ${n(y)}`;
      return;
    }
    path += `L${n(x - ((x - px) / from) * r)} ${n(y - ((y - py) / from) * r)}`;
    path += `Q${n(x)} ${n(y)} ${n(x + ((next[0] - x) / to) * r)} ${n(y + ((next[1] - y) / to) * r)}`;
  });
  return path;
}
