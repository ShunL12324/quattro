// Layout of a thread's task map: time goes to the right, one column for each step of the plan.
// A task is a stretch of the path, and soft curves join the end of one task to the start of the next.
import { clampTransform, type ViewportSpace, type ViewportTransform } from "./canvas-viewport-math";
import type { Job } from "./model";

type MapZone = "done" | "now" | "next";

export interface MapNode {
  job: Job;
  zone: MapZone;
  /** Somebody is on it (or was stopped on it): it shows its state, its step and its person. */
  live: boolean;
  /** Height of the person above the path; 0 when nobody sits there. */
  figure: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** World height of the path itself: links leave and arrive here. */
  line: number;
}

interface MapLink {
  from: number;
  to: number;
  past: boolean;
  path: string;
}

export interface TaskMap {
  width: number;
  height: number;
  nodes: MapNode[];
  links: MapLink[];
  /** The one line that stands for finished work. `opens` when it can show or hide tasks. */
  done: { x: number; y: number; count: number; opens: boolean } | null;
  /** Place of the resting lead once everything is finished; `line` is where their feet are. */
  rest: { x: number; width: number; line: number } | null;
  /** Left edge of the column the map opens at. */
  from: number;
  /** The task that must be on screen when the map opens. */
  first: MapNode | null;
}

export interface TaskMapOptions {
  viewportWidth: number;
  /** All finished tasks are shown, not only those the open ones came from. */
  history: boolean;
  /** Height of a task's words below its path, at this width. */
  textHeight: (job: Job, live: boolean, width: number) => number;
}

interface Column {
  zone: MapZone;
  jobs: Job[];
  x: number;
  width: number;
}

/** One thing that takes height in a column: a task, or the free lane of a link that passes through. */
interface Item {
  key: string;
  above: number;
  below: number;
  wish: number;
  offset: number;
}

const WIDE_FROM = 480;
const TRACK_HEIGHT = 4;
export const REST_FIGURE = 72;
/** Share of the figure's size that is above the path. */
export const SEAT_RISE = 0.9;
/** The picture of a person is larger than their seat, so that hands and props are not cut. */
export const FIGURE_CANVAS = 1.3;
const MARGIN = 16;
const LINK_GAP = 5;
const HALF_GAP = 11;
const LANE_HALF = 10;
const LEVEL_WITHIN = 26;
const UNWISHED = 1e4;
const TOP = 10;
const TOP_WITH_LABEL = 38;
const SWAY = [0, 1, 0.3, 0.8];
const LIVE_ORDER: readonly Job["state"][] = ["ask", "bad", "question", "run", "handed"];
/** Finished tasks without links share at most this many columns. */
const LOOSE_COLUMNS = 8;
const LOOSE_PER_COLUMN = 5;

/** Tasks somebody is on, or was stopped on. A task nobody began yet lies ahead. */
function isLive(job: Pick<Job, "state">): boolean {
  return LIVE_ORDER.includes(job.state);
}

function lastOf(columns: readonly Column[], zone: MapZone): Column | undefined {
  return columns.filter((c) => c.zone === zone).pop();
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function group<K, V>(map: Map<K, Set<V>>, key: K, value: V) {
  const set = map.get(key);
  if (set) set.add(value);
  else map.set(key, new Set([value]));
}

/** Longest way from a start of the list to each task. Old plans may hold circles: they are cut where they close. */
function depths(jobs: readonly Job[], near: (job: Job) => readonly Job[], least: (job: Job) => number) {
  const inside = new Set(jobs);
  const depth = new Map<Job, number>();
  const visit = (job: Job): number => {
    const known = depth.get(job);
    if (known !== undefined) return known;
    depth.set(job, 0);
    let value = least(job);
    for (const other of near(job)) if (inside.has(other)) value = Math.max(value, visit(other) + 1);
    depth.set(job, value);
    return value;
  };
  for (const job of jobs) visit(job);
  return depth;
}

function byDepth(jobs: readonly Job[], depth: ReadonlyMap<Job, number>): Job[][] {
  const columns: Job[][] = [];
  for (const job of jobs) (columns[depth.get(job)!] ??= []).push(job);
  // A cut circle can leave a depth without tasks.
  return columns.filter(Boolean);
}

class Plan {
  readonly byId: ReadonlyMap<number, Job>;
  private readonly next = new Map<number, Job[]>();
  private readonly before = new Map<number, ReadonlySet<number>>();

  constructor(readonly jobs: readonly Job[]) {
    this.byId = new Map(jobs.map((job) => [job.id, job]));
    for (const job of jobs) {
      for (const id of new Set(job.after)) {
        const list = this.next.get(id);
        if (list) list.push(job);
        else this.next.set(id, [job]);
      }
    }
  }

  parents(job: Job): Job[] {
    return [...new Set(job.after)].flatMap((id) => (id !== job.id && this.byId.get(id)) || []);
  }

  children(job: Job): Job[] {
    return (this.next.get(job.id) ?? []).filter((child) => child !== job);
  }

  /** All tasks that come before this one, by any way. */
  ancestors(job: Job): ReadonlySet<number> {
    const known = this.before.get(job.id);
    if (known) return known;
    const seen = new Set<number>();
    const queue = [job];
    for (const at of queue) {
      for (const parent of this.parents(at)) {
        if (seen.has(parent.id)) continue;
        seen.add(parent.id);
        queue.push(parent);
      }
    }
    this.before.set(job.id, seen);
    return seen;
  }
}

function openColumns(plan: Plan, open: readonly Job[]): Job[][] {
  const anyLive = open.some(isLive);
  const depth = depths(
    open,
    (job) => plan.parents(job),
    (job) => (anyLive && !isLive(job) ? 1 : 0),
  );
  const columns = byDepth(open, depth);
  for (const column of columns) {
    column.sort((a, b) => LIVE_ORDER.indexOf(a.state) - LIVE_ORDER.indexOf(b.state) || a.id - b.id);
  }
  return columns;
}

/** Finished tasks end just before the work of now, so their steps are counted from the right. */
function doneColumns(plan: Plan, done: readonly Job[]): Job[][] {
  const linked = done.filter((job) => plan.parents(job).length > 0 || plan.children(job).length > 0);
  const loose = done.filter((job) => !linked.includes(job));
  const columns = byDepth(
    linked,
    depths(
      linked,
      (job) => plan.children(job),
      () => 0,
    ),
  );
  for (const job of loose) {
    const shortest = columns.slice(0, LOOSE_COLUMNS).sort((a, b) => a.length - b.length)[0];
    if (shortest && (columns.length >= LOOSE_COLUMNS || shortest.length < LOOSE_PER_COLUMN)) shortest.push(job);
    else columns.push([job]);
  }
  return columns.reverse();
}

/** Heights as near as possible to the wished ones, in this order and without touching. */
function settle(items: readonly Item[]): number[] {
  const blocks: { at: number; items: Item[] }[] = [];
  let offset = 0;
  items.forEach((item, i) => {
    if (i > 0) offset += items[i - 1].below + item.above;
    item.offset = offset;
    blocks.push({ at: item.wish - offset, items: [item] });
    while (blocks.length > 1 && blocks[blocks.length - 2].at > blocks[blocks.length - 1].at) {
      const lower = blocks.pop()!;
      const upper = blocks[blocks.length - 1];
      const count = upper.items.length + lower.items.length;
      upper.at = (upper.at * upper.items.length + lower.at * lower.items.length) / count;
      upper.items.push(...lower.items);
    }
  });
  return blocks.flatMap((block) => block.items.map((item) => block.at + item.offset));
}

interface Stops {
  links: [from: Job, to: Job][];
  /** The task itself at both ends of a link, and the lane it keeps in each column between. */
  stop: (from: Job, to: Job, column: number) => string;
  lanes: Map<number, Set<string>>;
  before: Map<string, Set<string>>;
  after: Map<string, Set<string>>;
}

function findStops(plan: Plan, column: ReadonlyMap<number, number>): Stops {
  const stop: Stops["stop"] = (from, to, i) =>
    i === column.get(from.id) ? `${from.id}` : i === column.get(to.id) ? `${to.id}` : `${i}:${to.id}`;
  const stops: Stops = { links: [], stop, lanes: new Map(), before: new Map(), after: new Map() };
  for (const to of plan.jobs) {
    const end = column.get(to.id);
    if (end === undefined) continue;
    const parents = plan.parents(to);
    for (const from of parents) {
      const start = column.get(from.id);
      if (start === undefined || start >= end) continue;
      // A link that a longer way says already is left out.
      if (parents.some((other) => other !== from && plan.ancestors(other).has(from.id))) continue;
      stops.links.push([from, to]);
      for (let i = start; i < end; i++) {
        const here = stop(from, to, i);
        const there = stop(from, to, i + 1);
        group(stops.after, here, there);
        group(stops.before, there, here);
        if (i > start) group(stops.lanes, i, here);
      }
    }
  }
  return stops;
}

/** Puts each column as level as possible with what it is linked to, from the column of now to both sides. */
function placeLines(
  columns: readonly Column[],
  base: number,
  stops: Stops,
  size: (job: Job) => { above: number; below: number },
): Map<string, number> {
  const line = new Map<string, number>();
  const lay = (i: number, side: ReadonlyMap<string, ReadonlySet<string>> | null) => {
    const items: Item[] = [
      ...columns[i].jobs.map((job) => ({ key: `${job.id}`, ...size(job), wish: 0, offset: 0 })),
      ...[...(stops.lanes.get(i) ?? [])].map((key) => ({
        key,
        above: LANE_HALF,
        below: LANE_HALF,
        wish: 0,
        offset: 0,
      })),
    ];
    items.forEach((item, n) => {
      const near = [...(side?.get(item.key) ?? [])].flatMap((key) => line.get(key) ?? []);
      if (!near.length) {
        item.wish = side ? UNWISHED + n : n;
        return;
      }
      const middle = mean(near);
      item.wish = near.find((v) => Math.abs(v - middle) < LEVEL_WITHIN) ?? middle;
    });
    items.sort((a, b) => a.wish - b.wish);
    let floor = 0;
    for (const item of items) {
      if (!side || item.wish >= UNWISHED) floor = item.wish = floor + item.above + item.below;
      else floor = Math.max(floor, item.wish);
    }
    const settled = settle(items);
    items.forEach((item, n) => line.set(item.key, settled[n]));
  };
  if (!columns.length) return line;
  lay(base, null);
  for (let i = base + 1; i < columns.length; i++) lay(i, stops.before);
  for (let i = base - 1; i >= 0; i--) lay(i, stops.after);
  return line;
}

/** One soft curve from the end of a task to the start of the next, level at both, so lines to one task flow together. */
function drawLinks(
  stops: Stops,
  columns: readonly Column[],
  column: ReadonlyMap<number, number>,
  nodes: ReadonlyMap<number, MapNode>,
  line: ReadonlyMap<string, number>,
): MapLink[] {
  const n = (v: number) => Math.round(v * 10) / 10;
  return stops.links.map(([from, to]) => {
    const a = nodes.get(from.id)!;
    const b = nodes.get(to.id)!;
    const end = column.get(to.id)!;
    let x = a.x + a.width + LINK_GAP;
    let y = a.line;
    let path = `M${n(x)} ${n(y)}`;
    for (let i = column.get(from.id)! + 1; i <= end; i++) {
      const nextX = i === end ? b.x - LINK_GAP : columns[i].x;
      const nextY = i === end ? b.line : line.get(stops.stop(from, to, i))!;
      const bend = (nextX - x) * 0.55;
      path += `C${n(x + bend)} ${n(y)} ${n(nextX - bend)} ${n(nextY)} ${n(nextX)} ${n(nextY)}`;
      x = nextX;
      y = nextY;
      if (i < end) {
        x = columns[i].x + columns[i].width;
        path += `L${n(x)} ${n(y)}`;
      }
    }
    return { from: from.id, to: to.id, past: from.state === "done", path };
  });
}

interface Shown {
  columns: Column[];
  doneCount: number;
  shownDone: number;
  openWork: boolean;
  figure: number;
}

function chooseColumns(plan: Plan, { viewportWidth, history }: TaskMapOptions): Shown {
  const wide = viewportWidth > WIDE_FROM;
  const done = plan.jobs.filter((job) => job.state === "done");
  const open = plan.jobs.filter((job) => job.state !== "done");
  const openWork = open.length > 0;
  const live = open.filter(isLive).length;
  const ahead = openColumns(plan, open);
  const later = ahead.length - (live > 0 ? 1 : 0);
  // A small plan has room for the finished tasks its open ones came from.
  const near = done.filter((job) => plan.children(job).some((child) => child.state !== "done"));
  const small = later < 2 && near.length < 4;
  const shown = !openWork || history ? done : small ? near : [];

  const three = !history && small && near.length > 0 && later > 0;
  const alone = open.length + near.length === 1;
  const nowWidth = !openWork ? 200 : wide ? 196 : alone ? 210 : three ? 140 : 158;
  const sideWidth = wide ? 124 : 86;
  const gap = wide ? 60 : 40;

  const columns: Column[] = [];
  let x = MARGIN;
  const add = (zone: MapZone, jobs: Job[], width: number) => {
    columns.push({ zone, jobs, x, width });
    x += width + gap;
  };
  for (const jobs of doneColumns(plan, shown)) add("done", jobs, sideWidth);
  for (const jobs of ahead) {
    const now = jobs.some(isLive);
    add(now ? "now" : "next", jobs, now ? nowWidth : sideWidth);
  }
  // Without open work this column belongs to the resting lead.
  if (!openWork && plan.jobs.length > 0) add("now", [], nowWidth);
  return { columns, doneCount: done.length, shownDone: shown.length, openWork, figure: live === 1 ? 60 : 48 };
}

/** Neighbours in a column sit a little to the left and right of each other, so that nothing stands in a row. */
function sway(columns: readonly Column[], nodes: ReadonlyMap<number, MapNode>, step: number) {
  for (const { jobs } of columns) {
    if (jobs.length < 2) continue;
    [...jobs]
      .map((job) => nodes.get(job.id)!)
      .sort((a, b) => a.line - b.line)
      .forEach((node, i) => (node.x += step * SWAY[i % SWAY.length]));
  }
}

const rise = (node: MapNode) => node.figure * SEAT_RISE + TRACK_HEIGHT / 2;

function makeNodes(columns: readonly Column[], figure: number, options: TaskMapOptions) {
  const nodes = new Map<number, MapNode>();
  for (const { jobs, x, width, zone } of columns) {
    for (const job of jobs) {
      const live = isLive(job);
      const seated = live && (job.state !== "handed" || job.member) && Boolean(job.who) ? figure : 0;
      const height = seated * SEAT_RISE + TRACK_HEIGHT + options.textHeight(job, live, width);
      nodes.set(job.id, { job, zone, live, figure: seated, x, y: 0, width, height, line: 0 });
    }
  }
  return nodes;
}

/** Where the path ends for the lead once everything is finished: at the middle of the last tasks. */
function findRestLine(columns: readonly Column[], line: ReadonlyMap<string, number>, top: number): number {
  const last = lastOf(columns, "done")?.jobs ?? [];
  const middle = last.length ? mean(last.map((job) => line.get(`${job.id}`)!)) : 0;
  return Math.max(top + 60, middle);
}

/** The column the others are placed from: the first open one, or the fullest once all is finished. */
function baseColumn(columns: readonly Column[], openWork: boolean): number {
  if (openWork) return columns.findIndex((c) => c.zone !== "done");
  return columns.reduce((best, c, i) => (c.jobs.length > columns[best].jobs.length ? i : best), 0);
}

/** What the camera opens on: the open work, or the last finished column when the finished work was opened. */
function opening(columns: readonly Column[], nodes: ReadonlyMap<number, MapNode>, history: boolean) {
  const now = columns.find((c) => c.zone === "now") ?? columns.find((c) => c.zone === "next");
  const lastDone = history ? lastOf(columns, "done") : undefined;
  return { from: (lastDone ?? now)?.x ?? 0, first: now?.jobs.length ? nodes.get(now.jobs[0].id)! : null };
}

export function buildTaskMap(jobs: readonly Job[], options: TaskMapOptions): TaskMap {
  const plan = new Plan([...jobs].sort((a, b) => a.id - b.id));
  const { columns, doneCount, shownDone, openWork, figure } = chooseColumns(plan, options);
  const column = new Map(columns.flatMap((c, i) => c.jobs.map((job) => [job.id, i] as const)));

  const nodes = makeNodes(columns, figure, options);

  const stops = findStops(plan, column);
  const line = placeLines(columns, baseColumn(columns, openWork), stops, (job) => {
    const node = nodes.get(job.id)!;
    return { above: rise(node) + HALF_GAP, below: node.height - rise(node) + HALF_GAP };
  });

  const more = doneCount > shownDone || options.history;
  const labelled = doneCount > 0 && (more || !openWork);
  let top = nodes.size ? Math.min(...[...nodes.values()].map((node) => line.get(`${node.job.id}`)! - rise(node))) : 0;
  let restLine: number | null = null;
  if (!openWork && columns.length > 0) {
    restLine = findRestLine(columns, line, top);
    top = Math.min(top, restLine - 60);
  }
  const shift = (labelled ? TOP_WITH_LABEL : TOP) - top;
  for (const [key, y] of line) line.set(key, y + shift);
  if (restLine !== null) restLine += shift;

  for (const node of nodes.values()) {
    node.line = line.get(`${node.job.id}`)!;
    node.y = node.line - rise(node);
  }
  sway(columns, nodes, options.viewportWidth > WIDE_FROM ? 24 : 12);

  let bottom = restLine === null ? 0 : restLine + 76;
  for (const node of nodes.values()) bottom = Math.max(bottom, node.y + node.height);
  const end = columns[columns.length - 1];
  const lastDone = lastOf(columns, "done");
  return {
    width: end ? end.x + end.width + MARGIN : 0,
    height: columns.length ? bottom + 14 : 0,
    nodes: [...nodes.values()],
    links: drawLinks(stops, columns, column, nodes, line),
    done: labelled ? { x: (lastDone ?? columns[0]).x, y: 4, count: doneCount, opens: openWork } : null,
    rest: restLine !== null && end ? { x: end.x, width: end.width, line: restLine } : null,
    ...opening(columns, nodes, options.history && openWork),
  };
}

const OPEN_MIN_SCALE = 0.86;
const OPEN_LEFT = 12;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Where the map opens: at the work of now, as large as it can be read well, with what comes next in sight. */
export function homeTransform(map: TaskMap, space: ViewportSpace): ViewportTransform {
  const { width: w, height: h } = space.viewport;
  if (!(w > 0 && h > 0 && map.width > 0 && map.height > 0)) return { x: 0, y: 0, scale: 1 };
  const all = Math.min(w / map.width, h / map.height);
  const scale = clamp(all < OPEN_MIN_SCALE ? w / (map.width - (map.rest ? 0 : map.from)) : all, OPEN_MIN_SCALE, 1);
  const width = map.width * scale;
  const height = map.height * scale;

  let x = (w - width) / 2;
  if (width > w + 1) x = map.rest ? w - width : clamp((OPEN_LEFT - map.from) * scale, w - width, 0);
  let y = (h - height) / 2.4;
  if (height > h + 1) {
    const { rest, first } = map;
    y = 0;
    if (rest) y = clamp(h / 2 - rest.line * scale, h - height, 0);
    else if (first && (first.y + first.height) * scale > h) {
      y = clamp(h / 2 - (first.y + first.height / 2) * scale, h - height, 0);
    }
  }
  return clampTransform({ x, y, scale }, space);
}
