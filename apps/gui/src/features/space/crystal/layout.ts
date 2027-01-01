// Where everything of the crystal map stands: which tasks are drawn, their platforms, columns and rows, the lines
// between them, the camera, and the places of the words over the picture. One unit is about 58 px. The platforms lie
// behind each other (along z). Wide: the order runs along x, to the goal at the right. Narrow: along z, goal first.
import { checkpointCount } from "../flat-plan-helpers";
import type { Job } from "../model";
import { distances, isLive, neededBy, type Needs, reduced, type TreeId, without, withoutRings } from "../task-graph";
import type { MapCamera, MapScene, MapState } from "./render";

type Point = [number, number, number];
type Flat = [number, number];
type Route = MapScene["routes"][number];
type Tier = MapScene["tiers"][number];

/** Below this width the order runs from top to bottom. */
export const NARROW = 620;
const MOST = 24;
/** A narrow map is long: it shows fewer, so that the way through it stays short. */
const MOST_NARROW = 14;
const MOST_TIERS = 6;
const MOST_ROUTES = 40;
const MOST_STEPS = 8;
const MOST_PLATES = 24;

const FLOOR = -0.3;
const BLOCK = { width: 1.66, one: 0.66, depth: 0.6, high: 0.57 };
/** From the middle of the outermost rows and columns to the edge of the platform. */
const EDGE = { side: 0.42, front: 0.72, back: 1.05 };
const TIER_GAP = 0.5;
const RAMP = 0.45;
const TOWER = { width: 2.3, depth: 2, base: 0.3, plate: 0.148 };
/** How steeply it is looked at. */
const PITCH = (40 * Math.PI) / 180;
const [SIN, COS] = [Math.sin(PITCH), Math.cos(PITCH)];
const LIFT: Record<Route["state"], number> = { todo: 0.012, done: 0.016, now: 0.02 };

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface TaskPlace {
  id: number;
  state: MapState;
  /** With a portrait and a second line. */
  big: boolean;
  /** The blocks in the picture. */
  blocks: Box;
  /** The room for its words. */
  label: Box;
}
export interface TierPlace {
  id: string;
  /** The title of the task these are parts of; "" when they are parts of none. */
  name: string;
  done: number;
  total: number;
  /** How many of its tasks are not drawn. */
  hiddenDone: number;
  hiddenTodo: number;
  label: Box;
}
export interface CrystalLayout {
  narrow: boolean;
  scene: MapScene;
  camera: Omit<MapCamera, "view">;
  width: number;
  height: number;
  tasks: TaskPlace[];
  tiers: TierPlace[];
  goal: { label: Box; tower: Box };
  /** Tasks of platforms that are not drawn. */
  rest: { done: number; todo: number; label: Box } | null;
  /** What each drawn task waits for among the drawn ones. */
  needs: ReadonlyMap<number, readonly number[]>;
}
export interface CrystalInput {
  steps: readonly Job[];
  done: number;
  total: number;
  width: number;
  height: number;
  uiSize: number;
}

export function stateOf(job: Job): MapState {
  if (job.state === "done") return "done";
  if (job.state === "ask") return "ask";
  if (job.state === "bad") return "bad";
  return job.state === "" ? "todo" : "now";
}

/** Its blocks: one for each checkpoint, one when it has none, and never more than can be told apart. */
export function blocksOf(job: Job): { steps: number; done: number } {
  const count = checkpointCount(job);
  const steps = Math.min(MOST_STEPS, Math.max(1, count?.total ?? 1));
  if (job.state === "done" || job.state === "handed") return { steps, done: steps };
  if (!count) return { steps, done: 0 };
  const done = Math.floor((count.done * steps) / count.total);
  // (the amber or the red block is the one after the finished ones)
  return { steps, done: Math.min(done, job.state === "ask" || job.state === "bad" ? steps - 1 : steps) };
}

// ---- Which tasks are drawn

const URGENT: Partial<Record<Job["state"], number>> = { ask: 0, bad: 1, question: 2, run: 2, handed: 2 };

/** The tasks by how much they matter now: what stands still or is worked on, what comes next, the finished ones
 *  directly before that, and then the others, the nearer ones first. */
function byWeight(steps: readonly Job[], needs: Needs): Job[] {
  const jobs = new Map<TreeId, Job>(steps.map((job) => [job.id, job]));
  const open = without(needs, new Set(steps.filter((job) => job.state === "done").map((job) => job.id)));
  const ready = (job: Job) => open.get(job.id)?.every((id) => isLive(jobs.get(id)!)) ?? false;
  const front = new Set<TreeId>();
  for (const job of steps) {
    if (job.state === "done" || !(isLive(job) || ready(job))) continue;
    for (const id of needs.get(job.id)!) front.add(id);
  }
  const way = distances(open);
  const far = (job: Job): number => {
    const up = open.get(job.id) ?? [];
    return up.length ? 1 + Math.max(...up.map((id) => far(jobs.get(id)!))) : 0;
  };
  const weight = (job: Job): number => {
    const urgent = URGENT[job.state];
    if (urgent !== undefined) return urgent;
    if (job.state === "") return ready(job) ? 3 : 5 + far(job);
    return front.has(job.id) ? 4 : 100;
  };
  const weights = new Map(steps.map((job) => [job.id, weight(job)]));
  return [...steps].sort(
    (a, b) =>
      weights.get(a.id)! - weights.get(b.id)! ||
      (a.state === "done" && b.state === "done" ? (b.finished ?? "").localeCompare(a.finished ?? "") : 0) ||
      (a.state === "" && b.state === "" ? way(b.id) - way(a.id) : 0),
  );
}

// ---- Columns, rows and platforms

interface Cell {
  job: Job;
  tier: number;
  col: number;
  row: number;
}
interface Grid {
  cells: Cell[];
  tiers: { name: string; jobs: Job[]; rows: number }[];
  /** Platforms that find no place. */
  left: Job[];
  cols: number;
  needs: Map<number, number[]>;
}

/** On which level of the order each task stands: one after the last of those it waits for. */
function levels(needs: Needs): (id: TreeId) => number {
  const known = new Map<TreeId, number>();
  const level = (id: TreeId): number => {
    const seen = known.get(id);
    if (seen !== undefined) return seen;
    const at = Math.max(-1, ...needs.get(id)!.map(level)) + 1;
    known.set(id, at);
    return at;
  };
  return level;
}

const RANK: Record<MapState, number> = { done: 0, now: 1, bad: 1, ask: 1, todo: 2 };
const byProgress = (a: Job, b: Job) => RANK[stateOf(a)] - RANK[stateOf(b)];

function groupsOf(steps: readonly Job[], drawn: ReadonlySet<number>, level: (id: TreeId) => number) {
  const parts = new Map<string, Job[]>();
  for (const job of steps) {
    const part = job.part ?? "";
    if (!parts.has(part)) parts.set(part, []);
    parts.get(part)!.push(job);
  }
  const groups = [...parts].map(([name, jobs]) => {
    const seen = jobs.filter((job) => drawn.has(job.id));
    return {
      name,
      jobs,
      seen,
      live: seen.some((job) => isLive(job)),
      first: Math.min(...seen.map((job) => level(job.id))),
      last: Math.max(...seen.map((job) => level(job.id))),
    };
  });
  const shown = groups
    .filter(({ seen }) => seen.length > 0)
    .sort((a, b) => Number(b.live) - Number(a.live) || b.seen.length - a.seen.length)
    .slice(0, MOST_TIERS);
  const kept = new Set(shown);
  return {
    shown: groups.filter((group) => kept.has(group)).sort((a, b) => a.first - b.first || a.last - b.last),
    left: groups.filter((group) => !kept.has(group)).flatMap(({ jobs }) => jobs),
  };
}

/** The free row that suits it best: beside what it waits for, else the first one. */
function rowFor(taken: ReadonlySet<number>, wanted: number | undefined, rows: number): number {
  const free = Array.from({ length: rows }, (_, row) => row).filter((row) => !taken.has(row));
  if (wanted === undefined) return free[0];
  return free.sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted))[0];
}

function gridOf(steps: readonly Job[], all: Needs, drawn: ReadonlySet<number>, narrow: boolean, across: number): Grid {
  const hidden = new Set<TreeId>(steps.filter((job) => !drawn.has(job.id)).map((job) => job.id));
  const needs = reduced(without(all, hidden));
  const level = levels(needs);
  const { shown, left } = groupsOf(steps, drawn, level);
  const placed = new Map<TreeId, Cell>();
  const rowsMost = narrow ? across : shown.length > 2 ? 2 : shown.length === 2 ? 3 : 4;
  // (wide: every level begins at the same column on all platforms)
  const widths = new Map<number, number>();
  const levelsOf = (jobs: Job[]) => {
    const by = new Map<number, Job[]>();
    for (const job of jobs) by.set(level(job.id), [...(by.get(level(job.id)) ?? []), job]);
    for (const list of by.values()) list.sort(byProgress);
    return [...by].sort(([a], [b]) => a - b);
  };
  const plans = shown.map(({ seen }) => levelsOf(seen));
  for (const plan of plans)
    for (const [at, list] of plan) widths.set(at, Math.max(widths.get(at) ?? 0, Math.ceil(list.length / rowsMost)));
  const starts = new Map<number, number>();
  let cols = 0;
  for (const at of [...widths.keys()].sort((a, b) => a - b)) {
    starts.set(at, cols);
    cols += widths.get(at)!;
  }

  const tiers = plans.map((plan, tier) => {
    let [rows, next] = [1, 0];
    for (const [at, list] of plan) {
      const first = narrow ? next : starts.get(at)!;
      const wanted = (job: Job) => {
        const before = needs.get(job.id)!.map((id) => placed.get(id)).filter((cell) => cell?.tier === tier);
        return before.length ? Math.round(before.reduce((sum, cell) => sum + cell!.row, 0) / before.length) : undefined;
      };
      for (let from = 0, col = first; from < list.length; from += rowsMost, col++) {
        const taken = new Set<number>();
        const now = list.slice(from, from + rowsMost);
        for (const job of now.sort((a, b) => (wanted(a) ?? 99) - (wanted(b) ?? 99))) {
          const row = rowFor(taken, wanted(job), rowsMost);
          taken.add(row);
          rows = Math.max(rows, row + 1);
          placed.set(job.id, { job, tier, col, row });
        }
        next = col + 1;
      }
    }
    return { name: shown[tier].name, jobs: shown[tier].jobs, rows: narrow ? next : rows };
  });
  const cells = [...placed.values()];
  const have = (id: TreeId) => placed.has(id);
  return {
    cells,
    tiers,
    left,
    cols: narrow ? across : cols,
    needs: new Map(cells.map(({ job }) => [job.id, needs.get(job.id)!.filter(have) as number[]])),
  };
}

/** As many of the tasks as there is room for, those that matter first. */
function choose(input: CrystalInput, narrow: boolean, across: number): Grid {
  const { steps } = input;
  const all = withoutRings(new Map<TreeId, TreeId[]>(steps.map((job) => [job.id, job.after])));
  const order = byWeight(steps, all);
  const live = steps.filter((job) => isLive(job)).length;
  const least = Math.max(1, Math.min(live, MOST));
  for (let count = Math.min(steps.length, narrow ? MOST_NARROW : MOST); ; count--) {
    const drawn = new Set(order.slice(0, Math.max(count, Math.min(least, count))).map((job) => job.id));
    const grid = gridOf(steps, all, drawn, narrow, across);
    if (narrow || grid.cols <= across || count <= least) return grid;
  }
}

// ---- Lines

interface Spot {
  cell: Cell;
  x: number;
  z: number;
  width: number;
}
interface Ground {
  tiers: Tier[];
  x0: number;
  x1: number;
}

/** A way on the ground with the height of what it lies on: from one platform to the next it goes straight. */
function draped(way: readonly Flat[], { tiers }: Ground, state: Route["state"]): Point[] {
  const lift = LIFT[state];
  const inside = (z: number) => tiers.find((tier) => z >= tier.z0 - 1e-6 && z <= tier.z1 + 1e-6);
  const out: Point[] = [];
  const add = (x: number, y: number, z: number) => {
    const last = out.at(-1);
    if (!last || Math.hypot(last[0] - x, last[1] - y, last[2] - z) > 1e-4) out.push([x, y, z]);
  };
  way.forEach(([x, z], i) => {
    const before = way[i - 1];
    if (before && before[1] !== z) {
      const down = z > before[1];
      const [low, high] = down ? [before[1], z] : [z, before[1]];
      const edges = tiers.flatMap((tier) => [
        { at: tier.z0, top: tier.top },
        { at: tier.z1, top: tier.top },
      ]);
      for (const { at, top } of edges
        .filter((edge) => edge.at > low && edge.at < high)
        .sort((a, b) => (down ? a.at - b.at : b.at - a.at)))
        add(x, top + lift, at);
    }
    add(x, (inside(z)?.top ?? FLOOR) + lift, z);
  });
  return out;
}

function stateOfRoute(from: Job | null, to: Job | null): Route["state"] {
  if (from && from.state !== "done") return "todo";
  if (!to || to.state === "done") return "done";
  return isLive(to) ? "now" : "todo";
}

/** The ways between the tasks of a wide map: along the row, and across between two columns. */
function wideRoutes(spots: Map<number, Spot>, grid: Grid, ground: Ground, goal: Flat): Route[] {
  const all = [...spots.values()];
  const taken = (at: Spot, x0: number, x1: number) =>
    all.some((o) => o.z === at.z && o !== at && o.x + o.width / 2 > x0 && o.x - o.width / 2 < x1);
  const routes: Route[] = [];
  const add = (id: string, points: Point[], state: Route["state"]) => routes.push({ id, points, state });
  const out = ({ x, width }: Spot) => x + width / 2;
  const into = ({ x, width }: Spot) => x - width / 2;
  const gapBefore = (spot: Spot) => spot.x - BLOCK.width / 2 - 0.34;
  const gapAfter = (spot: Spot) => spot.x + BLOCK.width / 2 + 0.34;
  const lane = (spot: Spot) => spot.z + 0.52;

  const needed = new Set<number>();
  for (const spot of all) {
    for (const id of grid.needs.get(spot.cell.job.id)!) {
      const from = spots.get(id)!;
      needed.add(id);
      const state = stateOfRoute(from.cell.job, spot.cell.job);
      const turn = gapBefore(spot);
      const way: Flat[] = [[out(from), from.z]];
      if (taken(from, out(from), turn))
        way.push([gapAfter(from), from.z], [gapAfter(from), lane(from)], [turn, lane(from)]);
      else way.push([turn, from.z]);
      way.push([turn, spot.z], [into(spot), spot.z]);
      add(`${id}-${spot.cell.job.id}`, draped(way, ground, state), state);
    }
  }

  const top = (spot: Spot) => ground.tiers[spot.cell.tier].top;
  const isOrdered = ({ cell }: Spot) => needed.has(cell.job.id) || grid.needs.get(cell.job.id)!.length > 0;
  const [collectIn, collectOut] = [ground.x0 - RAMP - 0.35, ground.x1 + RAMP + 0.35];
  const middle = (ground.tiers[0].z0 + ground.tiers.at(-1)!.z1) / 2;
  for (const spot of all) {
    const { job } = spot.cell;
    if (!isOrdered(spot) || grid.needs.get(job.id)!.length || taken(spot, ground.x0, into(spot))) continue;
    const state = stateOfRoute(null, job);
    const y = LIFT[state];
    add(
      `start-${job.id}`,
      [
        [collectIn - 0.8, FLOOR + y, middle],
        [collectIn, FLOOR + y, middle],
        [collectIn, FLOOR + y, spot.z],
        [ground.x0 - RAMP, FLOOR + y, spot.z],
        [ground.x0, top(spot) + y, spot.z],
        [into(spot), top(spot) + y, spot.z],
      ],
      state,
    );
  }
  const leave = (id: string, way: Flat[], height: number, state: Route["state"]) => {
    const [y, z] = [LIFT[state], way.at(-1)![1]];
    add(
      id,
      [
        ...way.map(([x, at]): Point => [x, height + y, at]),
        [ground.x1, height + y, z],
        [ground.x1 + RAMP, FLOOR + y, z],
        [collectOut, FLOOR + y, z],
        [collectOut, FLOOR + y, goal[1]],
        [goal[0] - TOWER.width / 2, FLOOR + y, goal[1]],
      ],
      state,
    );
  };
  const joined = new Set<number>();
  for (const spot of all) {
    const { job, tier } = spot.cell;
    if (!isOrdered(spot) || needed.has(job.id)) continue;
    joined.add(tier);
    const way: Flat[] = [[out(spot), spot.z]];
    if (taken(spot, out(spot), ground.x1)) way.push([gapAfter(spot), spot.z], [gapAfter(spot), lane(spot)]);
    leave(`${job.id}-goal`, way, top(spot), stateOfRoute(job, null));
  }
  // tasks in no order are not joined with each other: their platform is what leads to the goal
  ground.tiers.forEach((tier, i) => {
    const inTier = all.filter((spot) => spot.cell.tier === i);
    if (joined.has(i) || inTier.some((spot) => needed.has(spot.cell.job.id))) return;
    const done = grid.tiers[i].jobs.every((job) => job.state === "done");
    leave(`${tier.id}-goal`, [[ground.x1 - 0.2, inTier[0].z]], tier.top, done ? "done" : "todo");
  });
  return routes;
}

/** The ways of a narrow map: down beside the blocks, like the lines of a tree of folders. */
function narrowRoutes(spots: Map<number, Spot>, grid: Grid, ground: Ground): Route[] {
  const routes: Route[] = [];
  for (const spot of spots.values()) {
    for (const id of grid.needs.get(spot.cell.job.id)!) {
      const from = spots.get(id)!;
      const state = stateOfRoute(from.cell.job, spot.cell.job);
      // (the gutter at the left of the right one of the two)
      const gutter = Math.max(from.x - from.width / 2, spot.x - spot.width / 2) - 0.3;
      const side = (at: Spot) => (at.x > gutter ? at.x - at.width / 2 : at.x + at.width / 2);
      const way: Flat[] = [
        [side(from), from.z],
        [gutter, from.z],
        [gutter, spot.z],
        [side(spot), spot.z],
      ];
      routes.push({ id: `${id}-${spot.cell.job.id}`, points: draped(way, ground, state), state });
    }
  }
  return routes;
}

// ---- The camera

type Project = (x: number, y: number, z: number) => Flat;

/** A camera far away, so that what is behind is only a little smaller. `px` is the size of one unit at the target. */
function cameraOf(target: Point, far: number, px: number) {
  const project: Project = (x, y, z) => {
    const [dx, dy, dz] = [x - target[0], y - target[1], z - target[2]];
    const depth = far - dy * SIN - dz * COS;
    return [(px * far * dx) / depth, (-px * far * (dy * COS - dz * SIN)) / depth];
  };
  const position: Point = [target[0], target[1] + far * SIN, target[2] + far * COS];
  return { project, position };
}

const bounds = (points: readonly Flat[]): Box => {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
};
const corners = ({ x, y, width, height }: Box): Flat[] => [
  [x, y],
  [x + width, y + height],
];

function boxOf(project: Project, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Box {
  const points: Flat[] = [];
  for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) points.push(project(x, y, z));
  return bounds(points);
}

// ---- The words

const small = (uiSize: number) => Math.max(12, uiSize - 1);
/** Heights of the words, as in crystal.css. */
export const lineHeights = (uiSize: number) => ({
  name: Math.round(uiSize * 1.35),
  second: Math.round(small(uiSize) * 1.35),
  percent: Math.round(uiSize * 2.7),
});

interface Words {
  input: CrystalInput;
  grid: Grid;
  spots: Map<number, Spot>;
  ground: Ground;
  narrow: boolean;
  tower: { x: number; z: number; high: number };
}

const SIDE = 12;

function wordsOf({ input, grid, spots, ground, narrow, tower }: Words, project: Project) {
  const lines = lineHeights(input.uiSize);
  const [left] = project(ground.x0, ground.tiers.at(-1)!.top, ground.tiers.at(-1)!.z1);
  const tasks = [...spots.values()].map((spot): TaskPlace & { spot: Spot } => {
    const { job } = spot.cell;
    const { top } = ground.tiers[spot.cell.tier];
    const state = stateOf(job);
    const big = state !== "done" && state !== "todo";
    const [x0, x1] = [spot.x - spot.width / 2, spot.x + spot.width / 2];
    const blocks = boxOf(
      project,
      x0,
      x1,
      top,
      top + (state === "todo" ? 0.34 : BLOCK.high),
      spot.z - BLOCK.depth / 2,
      spot.z + BLOCK.depth / 2,
    );
    const height = big ? lines.name + lines.second : lines.name;
    return { id: job.id, state, big, blocks, label: { x: 0, y: blocks.y - height - 4, width: 0, height }, spot };
  });
  // each label takes the room up to the next one in its row
  const edge = (tier: Tier, x: number, z: number) => project(x, tier.top, z)[0];
  for (const place of tasks) {
    const { spot, label, blocks } = place;
    const tier = ground.tiers[spot.cell.tier];
    const row = tasks.filter((o) => o.spot.cell.tier === spot.cell.tier && o.spot.z === spot.z && o !== place);
    const after = row.filter((o) => o.spot.x > spot.x).sort((a, b) => a.spot.x - b.spot.x)[0];
    const before = row.filter((o) => o.spot.x < spot.x).sort((a, b) => b.spot.x - a.spot.x)[0];
    const middle = blocks.x + blocks.width / 2;
    const middleOf = (o: typeof place) => o.blocks.x + o.blocks.width / 2;
    if (narrow) {
      label.x = blocks.x;
      label.width = (after ? after.blocks.x - 10 : edge(tier, ground.x1, spot.z) - 6) - label.x;
    } else {
      const x0 = before ? (middle + middleOf(before)) / 2 + 5 : edge(tier, ground.x0, spot.z) + 2;
      const x1 = after ? (middle + middleOf(after)) / 2 - 5 : edge(tier, ground.x1, spot.z) - 2;
      // (done and to come stand in the middle over their blocks)
      const half = Math.min(middle - x0, x1 - middle, 120);
      label.x = place.big ? Math.max(x0, blocks.x - 18) : middle - half;
      label.width = place.big ? Math.min(x1 - label.x, 240) : 2 * half;
    }
  }
  const tiers = ground.tiers.map((tier, i): TierPlace => {
    const { name, jobs } = grid.tiers[i];
    const face = boxOf(project, ground.x0, ground.x1, FLOOR, tier.top, tier.z1, tier.z1);
    const hidden = jobs.filter((job) => !spots.has(job.id));
    const done = jobs.filter((job) => job.state === "done").length;
    const hiddenDone = hidden.filter((job) => job.state === "done").length;
    return {
      ...{ id: tier.id, name, done, total: jobs.length },
      ...{ hiddenDone, hiddenTodo: hidden.length - hiddenDone },
      label: {
        x: face.x + 10,
        y: face.y + Math.max(0, (face.height - lines.name) / 2),
        width: face.width - 20,
        height: lines.name,
      },
    };
  });
  const body = boxOf(
    project,
    tower.x - TOWER.width / 2,
    tower.x + TOWER.width / 2,
    FLOOR,
    FLOOR + tower.high,
    tower.z - TOWER.depth / 2,
    tower.z + TOWER.depth / 2,
  );
  const goalHeight = lines.percent + lines.name * 2 + lines.second * 2;
  const goal: Box = narrow
    ? {
        x: body.x + body.width + 16,
        y: body.y + Math.max(0, (body.height - goalHeight) / 2),
        width: edge(ground.tiers[0], ground.x1, ground.tiers[0].z0) - body.x - body.width - 16,
        height: goalHeight,
      }
    : { x: body.x + body.width / 2 - 92, y: body.y - goalHeight - 8, width: 184, height: goalHeight };
  const under = project(ground.x0, FLOOR, ground.tiers.at(-1)!.z1)[1];
  const rest = grid.left.length ? { x: left + 10, y: under + 8, width: 260, height: lines.name } : null;
  return { tasks, tiers, goal: { label: goal, tower: body }, rest };
}

function towerOf(input: CrystalInput) {
  const total = Math.max(1, input.total);
  const plates = Math.min(MOST_PLATES, total);
  // (the last plate is there only when all of it is done)
  const done = input.done >= total ? plates : Math.min(plates - 1, Math.round((input.done / total) * plates));
  return { plates, done, high: TOWER.base + plates * TOWER.plate };
}

const quarter = (value: number) => Math.round(value * 4) / 4;

export function crystalLayout(input: CrystalInput): CrystalLayout {
  const { width, uiSize } = input;
  const narrow = width < NARROW;
  const base = (58 * uiSize) / 13;
  const lines = lineHeights(uiSize);
  const room = Math.max(240, width - 2 * SIDE) / base;
  const sides = 2 * EDGE.side;
  // ---- how many stand side by side, and how far apart
  const across = narrow
    ? room >= sides + 2 * BLOCK.width + 0.7
      ? 2
      : 1
    : Math.max(2, Math.floor((room - sides - BLOCK.width - 4.6) / 2.6) + 1);
  const grid = choose(input, narrow, across);
  const spare = narrow ? room - 0.1 : room - 4.6;
  const colStep =
    grid.cols > 1 ? Math.min(3.25, Math.max(2.35, quarter((spare - sides - BLOCK.width) / (grid.cols - 1) - 0.1))) : 0;
  const rowStep = Math.max(2.1, (BLOCK.high * COS + BLOCK.depth * SIN + (lines.name + lines.second + 12) / base) / SIN);
  // (a wide platform with few tasks still has room for its name)
  const inner = Math.max((grid.cols - 1) * colStep + BLOCK.width, narrow ? Math.min(5, room - sides - 0.1) : 3.4);

  // ---- the platforms, from back to front
  const x1 = inner + sides;
  const tower = towerOf(input);
  const goalSize = tower.high;
  let z = narrow ? TOWER.depth / 2 + 0.6 : 0;
  const count = grid.tiers.length;
  const lift = count > 1 ? Math.min(0.45, 0.9 / (count - 1)) : 0;
  const tiers = grid.tiers.map(({ rows }, i): Tier => {
    const z0 = z;
    const z1 = z0 + EDGE.back + (rows - 1) * rowStep + EDGE.front;
    z = z1 + TIER_GAP;
    return { id: `tier-${i}`, x0: 0, x1, z0, z1, top: 0.2 + lift * (count - 1 - i) };
  });
  const ground: Ground = { tiers, x0: 0, x1 };
  const spots = new Map<number, Spot>();
  const used = (grid.cols - 1) * colStep + BLOCK.width;
  const first = EDGE.side + (narrow ? 0 : (inner - used) / 2) + BLOCK.width / 2;
  const scene: MapScene = { tiers, tasks: [], routes: [], goal: null };
  for (const cell of grid.cells) {
    const [col, row] = narrow ? [cell.row, cell.col] : [cell.col, cell.row];
    const { steps, done } = blocksOf(cell.job);
    const wide = steps === 1 ? BLOCK.one : steps === 2 ? 1.18 : BLOCK.width;
    const x = first + col * colStep - (narrow ? (BLOCK.width - wide) / 2 : 0);
    const at = { x, z: tiers[cell.tier].z0 + EDGE.back + row * rowStep };
    spots.set(cell.job.id, { cell, ...at, width: wide });
    scene.tasks.push({ id: String(cell.job.id), ...at, y: tiers[cell.tier].top, w: wide, steps, done, state: stateOf(cell.job) });
  }
  const middle = (tiers[0].z0 + tiers.at(-1)!.z1) / 2;
  const goal = narrow
    ? { x: TOWER.width / 2, z: 0 }
    : { x: x1 + RAMP + 0.35 + 0.55 + TOWER.width / 2, z: middle };
  scene.goal = { ...goal, plates: tower.plates, done: tower.done };
  const routes = narrow ? narrowRoutes(spots, grid, ground) : wideRoutes(spots, grid, ground, [goal.x, goal.z]);
  const rank: Record<Route["state"], number> = { now: 0, done: 1, todo: 2 };
  scene.routes = routes.sort((a, b) => rank[a.state] - rank[b.state]).slice(0, MOST_ROUTES);

  // ---- the camera looks at the middle of all there is to see, words included
  const words: Words = { input, grid, spots, ground, narrow, tower: { ...goal, high: goalSize } };
  const depth = tiers.at(-1)!.z1 - tiers[0].z0 + goalSize;
  const far = Math.max(34, depth * 3.4);
  const target: Point = [x1 / 2, 0, middle];
  let px = base;
  const look = () => {
    const camera = cameraOf(target, far, px);
    const places = wordsOf(words, camera.project);
    const start = scene.routes.filter(({ id }) => id.startsWith("start-")).map(({ points }) => camera.project(...points[0]));
    const all = [
      ...ground.tiers.flatMap((tier) => corners(boxOf(camera.project, 0, x1, FLOOR, tier.top, tier.z0, tier.z1))),
      ...start.flatMap(([x, y]): Flat[] => [
        [x - 26, y - 26],
        [x + 26, y + 20],
      ]),
      ...places.tasks.flatMap(({ label, blocks }) => [...corners(label), ...corners(blocks)]),
      ...corners(places.goal.label),
      ...corners(places.goal.tower),
      ...(places.rest ? corners(places.rest) : []),
    ];
    return { camera, places, box: bounds(all) };
  };
  let seen = look();
  for (let i = 0; i < 6; i++) {
    const { box } = seen;
    // (larger when there is room for it, never smaller than the words need)
    const grown = Math.min((width - 2 * SIDE) / box.width, narrow ? 1.35 : (input.height - 2 * SIDE) / box.height);
    px = Math.min(base * 1.5, Math.max(base, px * grown));
    target[0] += (box.x + box.width / 2) / px;
    target[2] += (box.y + box.height / 2) / (px * SIN);
    seen = look();
  }
  const { camera, places, box } = seen;
  const size = { width: Math.ceil(box.width + 2 * SIDE), height: Math.ceil(box.height + 2 * SIDE) };
  const move = (b: Box): Box => ({ ...b, x: b.x + size.width / 2, y: b.y + size.height / 2 });
  const hiddenDone = grid.left.filter((job) => job.state === "done").length;
  return {
    narrow,
    scene,
    camera: {
      position: camera.position,
      target: [...target],
      fov: (2 * Math.atan(size.height / 2 / (px * far)) * 180) / Math.PI,
      picture: size,
    },
    ...size,
    tasks: places.tasks.map(({ id, state, big, blocks, label }) => ({
      ...{ id, state, big },
      blocks: move(blocks),
      label: move(label),
    })),
    tiers: places.tiers.map((tier) => ({ ...tier, label: move(tier.label) })),
    goal: { label: move(places.goal.label), tower: move(places.goal.tower) },
    rest: places.rest && {
      done: hiddenDone,
      todo: grid.left.length - hiddenDone,
      label: move(places.rest),
    },
    needs: grid.needs,
  };
}
