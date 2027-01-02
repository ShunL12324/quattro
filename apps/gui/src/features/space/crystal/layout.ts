// Where everything of the crystal map stands: which tasks are drawn, their platforms, columns and rows, the lines
// between them, the camera, and the places of the words over the picture. One unit is about 58 px. The platforms lie
// behind each other (along z). Wide: the order runs along x, to the goal at the right. Narrow: along z, goal first.
import type { Job } from "../../work/model";
import { isLive } from "../task-graph";
import type { MapCamera, MapScene, MapState } from "./contract";
import { blocksOf, choose, type CrystalInput, type Grid, stateOf } from "./grid";
import { BLOCK, type Flat, FLOOR, lastOf, type Point, RAMP, type Route, type Tier, TOWER } from "./measures";
import { type Ground, narrowRoutes, type Spot, wideRoutes } from "./routes";

/** Below this width the order runs from top to bottom: side by side, names would be cut and tasks left out. */
const NARROW = 840;
const MOST_ROUTES = 40;
/** (a tower in a narrow map leaves the height to the tasks) */
const MOST_PLATES = { wide: 24, narrow: 10 };

/** From the middle of the outermost rows and columns to the edge of the platform. */
const EDGE = { side: 0.42, front: 0.72, back: 1 };
const TIER_GAP = 0.5;
/** How steeply it is looked at. */
const PITCH = (40 * Math.PI) / 180;
const [SIN, COS] = [Math.sin(PITCH), Math.cos(PITCH)];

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
  /** Its name takes two lines. */
  tall: boolean;
  /** The blocks in the picture. */
  blocks: Box;
  /** The room for its words. */
  label: Box;
}
/** Of the tasks that are not drawn: where the list opens for the finished and for the open ones. */
export interface Hidden {
  done?: number;
  todo?: number;
  /** Some of the open ones are at work already. */
  live: boolean;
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
  hidden: Hidden;
  label: Box;
}
export interface CrystalLayout {
  narrow: boolean;
  /** Little room beside the portraits: what is the matter stands below them, over the whole width. */
  stacked: boolean;
  scene: MapScene;
  camera: Omit<MapCamera, "view">;
  width: number;
  height: number;
  tasks: TaskPlace[];
  tiers: TierPlace[];
  goal: { label: Box; tower: Box };
  /** Tasks of platforms that are not drawn. */
  rest: { done: number; todo: number; hidden: Hidden; label: Box } | null;
  /** What each drawn task waits for among the drawn ones. */
  needs: ReadonlyMap<number, readonly number[]>;
}

const firstId = (jobs: readonly (Job | undefined)[]) => jobs[0]?.id;

/** The one that finished last, and the first open one: one at work before all others. */
function hiddenOf(jobs: readonly Job[]): Hidden {
  const done = jobs.filter((job) => job.state === "done");
  const open = jobs.filter((job) => job.state !== "done");
  const latest = [...done].sort((a, b) => (b.finished ?? "").localeCompare(a.finished ?? ""));
  return { done: firstId(latest), todo: open.find(isLive)?.id ?? firstId(open), live: open.some(isLive) };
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

function boxOf(project: Project, xs: Flat, ys: Flat, zs: Flat): Box {
  const points: Flat[] = [];
  for (const x of xs) for (const y of ys) for (const z of zs) points.push(project(x, y, z));
  return bounds(points);
}

// ---- The words

const isBig = (state: MapState) => state !== "done" && state !== "todo";
const small = (uiSize: number) => Math.max(12, uiSize - 1);
/** Heights of the words, as in crystal.css. */
export const lineHeights = (uiSize: number) => ({
  name: Math.round(uiSize * 1.35),
  second: Math.round(small(uiSize) * 1.35),
  percent: Math.round(uiSize * 2.7),
});

/** What is known only once everything stands. */
interface Loose {
  tall: ReadonlySet<number>;
  stacked: boolean;
  /** How much farther apart the rows are, to fill the height. */
  spread: number;
}
const headHeight = ({ tall, stacked }: Loose, lines: ReturnType<typeof lineHeights>, id: number, big: boolean) => {
  const name = lines.name * (tall.has(id) ? 2 : 1);
  return big ? Math.max(name, stacked ? SMALL_FACE : 0) + lines.second : name;
};

interface Words {
  input: CrystalInput;
  grid: Grid;
  spots: Map<number, Spot>;
  ground: Ground;
  narrow: boolean;
  loose: Loose;
  tower: { x: number; z: number; high: number };
  /** The lines that run from back to front. */
  across: [Point, Point][];
}

const SIDE = 12;
/** The small portrait of the lead. */
const LEAD = 24;
/** A portrait and the gap after it. */
const FACE = 50;
/** The portrait where there is little room, and its gap. */
const SMALL_FACE = 32;
const SMALL_GAP = 6;
/** About the longest word for what is the matter. */
const SAYS = 100 / 13;
const unitOf = (uiSize: number) => (58 * uiSize) / 13;
/** Blocks show again in the platform before them: what comes next keeps off that, and nearer to its own blocks. */
const MIRROR = 0.75;
/** The most a row of a wide map moves from the one behind it to fill the height. */
const MOST_SPREAD = 0.9;
/** About how wide a name is, rather too much than too little. */
const lengthOf = (text: string, uiSize: number) =>
  [...text].reduce((sum, letter) => sum + (letter > "\u2e7f" ? 1 : 0.58), 0) * small(uiSize);

/** No line runs behind a name: it ends before one at its right, and begins after one at its left. */
function keepOff({ label, blocks }: TaskPlace, ways: readonly [Flat, Flat][], centred: boolean) {
  const middle = blocks.x + blocks.width / 2;
  for (const [a, b] of ways) {
    const [back, front] = a[1] < b[1] ? [a, b] : [b, a];
    const at = label.y + label.height / 2;
    if (front[1] <= label.y || back[1] >= label.y + label.height) continue;
    const part = Math.min(1, Math.max(0, (at - back[1]) / (front[1] - back[1])));
    const x = back[0] + (front[0] - back[0]) * part;
    if (x <= label.x - 5 || x >= label.x + label.width + 5) continue;
    if (x > blocks.x + blocks.width) {
      const width = x - 6 - label.x;
      if (centred) label.x += label.width - width;
      label.width = centred ? 2 * width - label.width : width;
    } else if (x < blocks.x && x < middle) {
      const cut = x + 6 - label.x;
      label.x += cut;
      label.width -= centred ? 2 * cut : cut;
    }
  }
}

function wordsOf({ input, grid, spots, ground, narrow, loose, tower, across }: Words, project: Project) {
  const lines = lineHeights(input.uiSize);
  const [left] = project(ground.x0, lastOf(ground.tiers).top, lastOf(ground.tiers).z1);
  const tasks = [...spots.values()].map((spot): TaskPlace & { spot: Spot } => {
    const { job } = spot.cell;
    const { top } = ground.tiers[spot.cell.tier];
    const state = stateOf(job);
    const big = isBig(state);
    const [x0, x1] = [spot.x - spot.width / 2, spot.x + spot.width / 2];
    const blocks = boxOf(
      project,
      [x0, x1],
      [top, top + (state === "todo" ? 0.34 : BLOCK.high)],
      [spot.z - BLOCK.depth / 2, spot.z + BLOCK.depth / 2],
    );
    const height = headHeight(loose, lines, job.id, big);
    return {
      ...{ id: job.id, state, big, tall: loose.tall.has(job.id) },
      blocks,
      label: { x: 0, y: blocks.y - height - 4, width: 0, height },
      spot,
    };
  });
  const ways = across.map(([a, b]): [Flat, Flat] => [project(...a), project(...b)]);
  // each label takes the room up to the next one in its row
  const edge = (tier: Tier, x: number, z: number) => project(x, tier.top, z)[0];
  const middleOf = ({ blocks }: TaskPlace) => blocks.x + blocks.width / 2;
  /** Where the words of `a` end and those of `b`, right of it, begin. */
  const between = (a: TaskPlace & { spot: Spot }, b: TaskPlace & { spot: Spot }) => {
    if (b.big) return b.blocks.x - 23;
    const half = (middleOf(a) + middleOf(b)) / 2;
    return a.big
      ? Math.max(half, middleOf(b) - Math.min(50, lengthOf(b.spot.cell.job.title, input.uiSize) / 2) - 5)
      : half;
  };
  for (const place of tasks) {
    const { spot, label, blocks } = place;
    const tier = ground.tiers[spot.cell.tier];
    const row = tasks.filter((o) => o.spot.cell.tier === spot.cell.tier && o.spot.z === spot.z && o !== place);
    const after = row.filter((o) => o.spot.x > spot.x).sort((a, b) => a.spot.x - b.spot.x)[0];
    const before = row.filter((o) => o.spot.x < spot.x).sort((a, b) => b.spot.x - a.spot.x)[0];
    const middle = middleOf(place);
    if (narrow) {
      label.x = blocks.x;
      label.width = (after ? after.blocks.x - 10 : edge(tier, ground.x1, spot.z) - 6) - label.x;
    } else {
      const x0 = before ? between(before, place) + 5 : edge(tier, ground.x0, spot.z) + 2;
      const x1 = after ? between(place, after) - 5 : edge(tier, ground.x1, spot.z) - 2;
      // (done and to come stand in the middle over their blocks)
      const half = Math.min(middle - x0, x1 - middle, 120);
      label.x = place.big ? Math.max(x0, blocks.x - 18) : middle - half;
      label.width = place.big ? Math.min(x1 - label.x, 280) : 2 * half;
    }
    keepOff(place, ways, !narrow && !place.big);
  }
  const tiers = ground.tiers.map((tier, i): TierPlace => {
    const { name, jobs } = grid.tiers[i];
    const face = boxOf(project, [ground.x0, ground.x1], [FLOOR, tier.top], [tier.z1, tier.z1]);
    const hidden = jobs.filter((job) => !spots.has(job.id));
    const done = jobs.filter((job) => job.state === "done").length;
    const hiddenDone = hidden.filter((job) => job.state === "done").length;
    return {
      ...{ id: tier.id, name, done, total: jobs.length },
      ...{ hiddenDone, hiddenTodo: hidden.length - hiddenDone, hidden: hiddenOf(hidden) },
      label: {
        x: face.x + 10,
        y: face.y + 2,
        width: face.width - 20,
        height: lines.name,
      },
    };
  });
  const body = boxOf(
    project,
    [tower.x - TOWER.width / 2, tower.x + TOWER.width / 2],
    [FLOOR, FLOOR + tower.high],
    [tower.z - TOWER.depth / 2, tower.z + TOWER.depth / 2],
  );
  // (the lead stands below it once all is done: in a narrow map in the room of the third line)
  const rests = input.done >= input.total ? LEAD : 0;
  const goalHeight = lines.percent + lines.name * (narrow && rests ? 2 : 3) + lines.second + rests;
  const goal: Box = narrow
    ? {
        x: body.x + body.width + 16,
        y: body.y + body.height - goalHeight,
        width: edge(ground.tiers[0], ground.x1, ground.tiers[0].z0) - body.x - body.width - 16,
        height: goalHeight,
      }
    : { x: body.x + body.width / 2 - 92, y: body.y - goalHeight - 8, width: 184, height: goalHeight };
  const under = project(ground.x0, FLOOR, lastOf(ground.tiers).z1)[1];
  const rest = grid.left.length ? { x: left + 10, y: under + 8, width: 260, height: lines.name } : null;
  return { tasks, tiers, goal: { label: goal, tower: body }, rest };
}

function towerOf(input: CrystalInput, narrow: boolean) {
  const total = Math.max(1, input.total);
  const plates = Math.min(narrow ? MOST_PLATES.narrow : MOST_PLATES.wide, total);
  // (the last plate is there only when all of it is done)
  const share = Math.max(input.done ? 1 : 0, Math.round((input.done / total) * plates));
  const done = input.done >= total ? plates : Math.min(plates - 1, share);
  return { plates, done, high: TOWER.base + plates * TOWER.plate };
}

/** A line from one platform down to the next stops where the front of the platform has words. */
function withGaps(
  routes: readonly Route[],
  { tiers }: Ground,
  places: readonly TierPlace[],
  project: Project,
  ui: number,
) {
  const taken = places.map(({ name, done, total, hiddenDone, hiddenTodo, label }): Flat[] => {
    const more = lengthOf("12 more finished", ui) * (Number(hiddenDone > 0) + Number(hiddenTodo > 0));
    const end = label.x + label.width;
    if (!name) return more ? [[label.x, label.x + more]] : [];
    return [
      [label.x, Math.min(end, label.x + lengthOf(`${name} ${done}/${total}`, ui) + 10)],
      ...(more ? [[end - more, end] satisfies Flat] : []),
    ];
  });
  const behind = (a: Point, b: Point) => {
    const [back, front] = a[2] < b[2] ? [a, b] : [b, a];
    const i = tiers.findIndex((tier) => Math.abs(tier.z1 - back[2]) < 1e-6);
    if (i < 0 || front[2] <= back[2]) return false;
    const [x0, x1] = [project(...back)[0], project(...front)[0]].sort((p, q) => p - q);
    return taken[i].some(([from, to]) => x1 > from - 4 && x0 < to + 4);
  };
  return routes.flatMap((route) => {
    const parts: Point[][] = [[route.points[0]]];
    for (const [i, point] of route.points.slice(1).entries())
      if (behind(route.points[i], point)) parts.push([point]);
      else lastOf(parts).push(point);
    return parts
      .filter((points) => points.length > 1)
      .map((points, i) => ({ ...route, id: i ? `${route.id}-${i}` : route.id, points }));
  });
}

/** From the middle of the picture to its corner. */
function placing({ width, height }: { width: number; height: number }) {
  const move = (b: Box): Box => ({ ...b, x: b.x + width / 2, y: b.y + height / 2 });
  /** (letters between two pixels lose their dots) */
  const sharp = (b: Box): Box => {
    const at = move(b);
    return { ...at, x: Math.round(at.x), y: Math.round(at.y) };
  };
  return { move, sharp };
}

const quarter = (value: number) => Math.round(value * 4) / 4;

/** Names that need two lines and the height that is left are known only when everything stands: so it is laid again. */
export function crystalLayout(input: CrystalInput): CrystalLayout {
  const tall = new Set<number>();
  const first = arrange(input, { tall, stacked: false, spread: 0 });
  const stacked = first.tasks.some(({ big, label }) => big && label.width - FACE < SAYS * input.uiSize);
  const loose: Loose = { tall, stacked, spread: 0 };
  const face = stacked ? SMALL_FACE + SMALL_GAP : FACE;
  const titles = new Map(input.steps.map((job) => [job.id, job.title]));
  for (const { id, label, big } of first.tasks)
    if (lengthOf(titles.get(id)!, input.uiSize) > label.width - (big ? face : 0)) tall.add(id);
  const second = tall.size || stacked ? arrange(input, loose) : first;
  const rows = new Set(second.scene.tasks.map(({ z }) => z)).size;
  const left = (input.height - second.height) / unitOf(input.uiSize) / SIN;
  if (second.narrow || rows < 2 || left <= 0) return second;
  return arrange(input, { ...loose, spread: Math.min(MOST_SPREAD, left / (rows - 1)) });
}

function arrange(input: CrystalInput, loose: Loose): CrystalLayout {
  const { width, uiSize } = input;
  const narrow = width < NARROW;
  const base = unitOf(uiSize);
  const lines = lineHeights(uiSize);
  const room = Math.max(240, width - 2 * SIDE) / base;
  const sides = 2 * EDGE.side;
  // ---- how many stand side by side, and how far apart
  const beside = narrow
    ? room >= sides + 2 * BLOCK.width + 0.7
      ? 2
      : 1
    : Math.max(2, Math.floor((room - sides - BLOCK.width - 4.6) / 2.6) + 1);
  const grid = choose(input, narrow, beside);
  const spare = narrow ? room - 0.1 : room - 4.6;
  const colStep =
    grid.cols > 1
      ? Math.min(
          narrow ? Math.max(2.35, (room - sides) / 2) : 3.25,
          Math.max(2.35, quarter((spare - sides - BLOCK.width) / (grid.cols - 1) - 0.1)),
        )
      : 0;
  /** From the front of one row's words to the middle of its blocks. */
  const roomFor = (words: number) => (BLOCK.high * COS + (words + 12) / base) / SIN + BLOCK.depth / 2;
  // (a wide platform with few tasks still has room for its name)
  const inner = Math.max(
    (grid.cols - 1) * colStep + BLOCK.width,
    narrow ? room - sides - (grid.cols > 1 ? 0.35 : 0.1) : 3.4,
  );

  // ---- the platforms, from back to front
  const x1 = inner + sides;
  const tower = towerOf(input, narrow);
  const goalSize = tower.high;
  const count = grid.tiers.length;
  const lift = count > 1 ? Math.min(0.45, 0.9 / (count - 1)) : 0;
  // (narrow: behind the first platform stands the goal, and what is higher is also higher in the picture)
  let z = narrow ? TOWER.depth / 2 + 1.05 + ((0.5 + lift * (count - 1)) * COS) / SIN : 0;
  const rowsAt = grid.tiers.map((): number[] => []);
  const tiers = grid.tiers.map(({ rows }, i): Tier => {
    const z0 = z;
    let at = z0;
    for (let row = 0; row < rows; row++) {
      const here = grid.cells.filter((cell) => cell.tier === i && (narrow ? cell.col : cell.row) === row);
      const words = Math.max(
        ...here.map(({ job }) => roomFor(headHeight(loose, lines, job.id, isBig(stateOf(job))))),
        roomFor(lines.name),
      );
      // (the words of the first row may reach into the gap behind the platform, where there is one)
      at += row
        ? words + BLOCK.depth / 2 + MIRROR + loose.spread
        : Math.max(EDGE.back, words - (narrow ? (i ? -0.3 : -0.2) : 0.24));
      rowsAt[i].push(at);
    }
    const z1 = at + EDGE.front;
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
    const at = { x, z: rowsAt[cell.tier][row] };
    spots.set(cell.job.id, { cell, ...at, width: wide });
    scene.tasks.push({
      id: String(cell.job.id),
      ...at,
      y: tiers[cell.tier].top,
      w: wide,
      steps,
      done,
      state: stateOf(cell.job),
    });
  }
  const middle = (tiers[0].z0 + lastOf(tiers).z1) / 2;
  /** Halfway between the first row and the last: a single row leads straight to the goal. */
  const between = (Math.min(...rowsAt.flat()) + Math.max(...rowsAt.flat())) / 2;
  const goal = narrow ? { x: TOWER.width / 2, z: 0 } : { x: x1 + RAMP + 0.35 + 0.55 + TOWER.width / 2, z: between };
  scene.goal = { ...goal, plates: tower.plates, done: tower.done };
  const routes = narrow ? narrowRoutes(spots, grid, ground) : wideRoutes(spots, grid, ground, [goal.x, goal.z]);
  const rank: Record<Route["state"], number> = { now: 0, done: 1, todo: 2 };
  scene.routes = routes.sort((a, b) => rank[a.state] - rank[b.state]).slice(0, MOST_ROUTES);

  // ---- the camera looks at the middle of all there is to see, words included
  const across = scene.routes.flatMap(({ points }) =>
    points.slice(1).flatMap((b, i): [Point, Point][] => (points[i][2] === b[2] ? [] : [[points[i], b]])),
  );
  const words: Words = { input, grid, spots, ground, narrow, loose, across, tower: { ...goal, high: goalSize } };
  const depth = lastOf(tiers).z1 - tiers[0].z0 + goalSize;
  // (a ray of the picture ends after 120)
  const far = Math.min(Math.max(34, depth * (narrow ? 7 : 3.4)), 112 - Math.hypot(depth, x1) / 2);
  const target: Point = [x1 / 2, 0, middle];
  let px = base;
  const look = () => {
    const camera = cameraOf(target, far, px);
    const places = wordsOf(words, camera.project);
    const start = scene.routes
      .filter(({ id }) => id.startsWith("start-"))
      .map(({ points }) => camera.project(...points[0]));
    const all = [
      ...ground.tiers.flatMap((tier) => corners(boxOf(camera.project, [0, x1], [FLOOR, tier.top], [tier.z0, tier.z1]))),
      ...start.flatMap(([x, y]): Flat[] => [
        [x - 42, y - 26],
        [x + 8, y + 20],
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
  scene.routes = withGaps(scene.routes, ground, places.tiers, camera.project, uiSize);
  const size = { width: Math.ceil(box.width + 2 * SIDE), height: Math.ceil(box.height + 2 * SIDE) };
  const { move, sharp } = placing(size);
  const hiddenDone = grid.left.filter((job) => job.state === "done").length;
  return {
    narrow,
    stacked: loose.stacked,
    scene,
    camera: {
      position: camera.position,
      target: [...target],
      fov: (2 * Math.atan(size.height / 2 / (px * far)) * 180) / Math.PI,
      picture: size,
    },
    ...size,
    tasks: places.tasks.map(({ id, state, big, tall: two, blocks, label }) => ({
      ...{ id, state, big, tall: two },
      blocks: move(blocks),
      label: sharp(label),
    })),
    tiers: places.tiers.map((tier) => ({ ...tier, label: sharp(tier.label) })),
    goal: { label: sharp(places.goal.label), tower: move(places.goal.tower) },
    rest: places.rest && {
      done: hiddenDone,
      todo: grid.left.length - hiddenDone,
      hidden: hiddenOf(grid.left),
      label: sharp(places.rest),
    },
    needs: grid.needs,
  };
}
