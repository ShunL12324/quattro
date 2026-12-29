// The map of a thread: its road at reading size, with room for the words of every task and for the people at work.
import { clampTransform, type ViewportSpace, type ViewportTransform } from "./canvas-viewport-math";
import type { Job } from "./model";
import { type Finished, isLive, layRoad, type Road, type RoadSize, standRoad, type Stop } from "./road-layout";

interface Box {
  /** Where the road runs; words and pictures stand from there to the right. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MapNode extends Box {
  job: Job;
  /** Somebody is on it, or was stopped on it. */
  live: boolean;
  /** How large the person on it is; 0 when nobody sits there. */
  figure: number;
}

export interface TaskMap {
  width: number;
  height: number;
  nodes: MapNode[];
  links: { from: Stop; to: Stop; past: boolean; path: string }[];
  /** How much of a task is done, on the road below it. */
  parts: { job: Job; path: string }[];
  /** The stop for all finished work; `null` when each finished task is one. */
  fold: (Box & { count: number }) | null;
  end: Box | null;
  /** Where the lead rests once nothing is left to do. */
  rest: { x: number; y: number; width: number } | null;
  /** How far down the work of now begins. */
  now: number;
}

export interface MapWords {
  /** The height of a task's words when they are this wide. */
  task: (job: Job, live: boolean, width: number) => number;
  fold: number;
  end: number;
}

export interface TaskMapOptions {
  viewportHeight: number;
  /** Shows the finished tasks also when they do not fit. */
  history: boolean;
  words: MapWords;
}

export const REST_FIGURE = 72;
/** A person's place is this much of their size high. */
export const SEAT_RISE = 0.9;
/** The picture of a person is larger than their place, for hands and props. */
export const FIGURE_CANVAS = 1.3;
/** Of a person's size: how far down their place begins, and how high their task is at least. */
export const SEAT_TOP = 0.18;
const SEAT_FLOOR = 1.35;

const MAX_WIDTH = 760;
/** What stands beside the road keeps this far from it: words, and words beside a person (from half their size on). */
export const WORDS_BESIDE = 18;
export const WORDS_BESIDE_SEAT = 8;
const PERSON = { alone: 60, several: 48 };
const SIGN = 12;
/** Words keep this far from the person at the next task. */
const BEFORE_SEAT = 8;
const REST_BELOW = 6;
const REST_HEIGHT = 124;
const REST_MARGIN = 20;
const STOP = { least: 18, middle: 9 };
const SEAT_MIDDLE = 0.55;
/** From where on, below a task, the line shows how much of it is done. */
const PART = { share: 0.1, below: 26 };
const ROAD = { top: 6, straight: 12, turn: 24, track: 16, corner: 14 };
const BOTTOM = 12;
const HOME_SCALE = 0.88;
/** Fewer finished tasks are never put into one stop. */
const FOLD_FROM = 3;

/** Every way the road can show finished work, each laid out when it is first asked for. */
export type TaskRoads = (finished: Finished) => Road;

export function taskRoads(
  jobs: readonly Job[],
  viewportWidth: number,
): TaskRoads & { jobs: readonly Job[]; width: number } {
  const width = Math.min(MAX_WIDTH, viewportWidth);
  const laid = new Map<Finished, Road>();
  const roads = (finished: Finished) => {
    const road = laid.get(finished) ?? layRoad(jobs, width, finished);
    laid.set(finished, road);
    return road;
  };
  return Object.assign(roads, { jobs, width });
}

const isSeated = (job: Job) => isLive(job) && (job.state !== "handed" || Boolean(job.member)) && Boolean(job.who);

function mapOf(roads: ReturnType<typeof taskRoads>, finished: Finished, words: MapWords): TaskMap {
  const { jobs, width } = roads;
  const road = roads(finished);
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const person = jobs.filter(isLive).length === 1 ? PERSON.alone : PERSON.several;
  const figure = (stop: Stop) => (typeof stop === "number" && isSeated(byId.get(stop)!) ? person : 0);
  // (words end before the next person, and sooner before one who asks: that one holds a sign out to the left)
  const asks = (stop?: Stop) =>
    typeof stop === "number" && figure(stop) > 0 && ["ask", "question"].includes(byId.get(stop)!.state);
  const nextTo = (stop: Stop) => {
    const row = road.steps.find((stops) => stops.includes(stop))!;
    const right = row.filter((other) => road.x.get(other)! > road.x.get(stop)!);
    return right.sort((a, b) => road.x.get(a)! - road.x.get(b)!)[0];
  };
  const room = (stop: Stop) => {
    const next = nextTo(stop);
    const seat = next === undefined ? 0 : figure(next);
    if (!seat) return road.room.get(stop)!;
    const free = road.x.get(next)! - road.x.get(stop)! - seat / 2 - (asks(next) ? SIGN : 0) - BEFORE_SEAT;
    return Math.min(road.room.get(stop)!, free);
  };
  const height = (stop: Stop) => {
    if (typeof stop !== "number") return Math.max(STOP.least, words[stop]);
    const job = byId.get(stop)!;
    const size = figure(stop);
    const beside = size ? size / 2 + WORDS_BESIDE_SEAT : WORDS_BESIDE;
    return Math.max(size ? size * SEAT_FLOOR : STOP.least, words.task(job, isLive(job), room(stop) - beside));
  };
  const heights = new Map(road.steps.flat().map((stop) => [stop, Math.ceil(height(stop))]));
  const size: RoadSize = {
    ...ROAD,
    height: (stop) => heights.get(stop)!,
    middle: (stop) => figure(stop) * SEAT_MIDDLE || STOP.middle,
  };
  const { steps, y, links, height: bottom } = standRoad(road, size);
  const box = (stop: Stop): Box => ({
    ...{ x: road.x.get(stop)!, y: y.get(stop)! },
    ...{ width: room(stop), height: heights.get(stop)! },
  });
  const isPast = (stop: Stop) => stop === "fold" || (typeof stop === "number" && byId.get(stop)!.state === "done");

  const nodes: MapNode[] = [];
  const parts: TaskMap["parts"] = [];
  road.steps.forEach((row, i) => {
    for (const stop of row) {
      if (typeof stop !== "number") continue;
      const job = byId.get(stop)!;
      const node = { job, live: isLive(job), figure: figure(stop), ...box(stop) };
      nodes.push(node);
      const checks = job.checkpoints ?? [];
      const share = checks.filter((c) => c.done).length / checks.length;
      const from = node.y + node.height * PART.share + PART.below;
      const to = from + (steps[i].bottom - from) * share;
      if (node.live && to > from) parts.push({ job, path: `M${node.x} ${from.toFixed(1)}V${to.toFixed(1)}` });
    }
  });

  const count = jobs.filter((job) => job.state === "done").length;
  const over = count === jobs.length;
  const has = (stop: Stop) => road.steps.some((row) => row.includes(stop));
  const first = road.steps.findIndex((row) => row.some((s) => typeof s === "number" && isLive(byId.get(s)!)));
  const now = finished === "opened" ? road.steps.findIndex((row) => row.includes("fold")) : first - 1;
  return {
    width,
    height: bottom + BOTTOM + (over ? REST_BELOW + REST_HEIGHT : 0),
    nodes,
    // (the walked lines lie above the others)
    links: links.map((link) => ({ ...link, past: isPast(link.from) })).sort((a, b) => Number(a.past) - Number(b.past)),
    parts,
    fold: has("fold") ? { ...box("fold"), count } : null,
    end: box("end"),
    rest: over ? { x: REST_MARGIN, y: bottom + BOTTOM + REST_BELOW, width: width - REST_MARGIN * 2 } : null,
    now: steps[Math.max(0, now)].y,
  };
}

const EMPTY: TaskMap = {
  ...{ width: 0, height: 0, nodes: [], links: [], parts: [] },
  ...{ fold: null, end: null, rest: null, now: 0 },
};

/** The whole road when it fits; else its finished work is one stop, which shows the tasks when asked. */
export function buildTaskMap(roads: ReturnType<typeof taskRoads>, options: TaskMapOptions): TaskMap {
  const { jobs } = roads;
  if (jobs.length === 0) return EMPTY;
  const { viewportHeight, history, words } = options;
  const whole = mapOf(roads, "all", words);
  if (jobs.filter((job) => job.state === "done").length < FOLD_FROM) return whole;
  if (whole.height <= viewportHeight) return whole;
  return mapOf(roads, history ? "opened" : "folded", words);
}

/** Opens at reading size: all of it when it fits, else with the people in sight. */
export function homeTransform(map: TaskMap, space: ViewportSpace): ViewportTransform {
  const { viewport, bottomInset = 0 } = space;
  if (map.height <= 0) return clampTransform({ x: 0, y: 0, scale: 1 }, space);
  const room = Math.max(1, viewport.height - bottomInset);
  const scale = Math.max(HOME_SCALE, Math.min(1, room / map.height));
  const height = map.height * scale;
  const y =
    height <= room + 1 ? Math.min(28, (room - height) / 2) : Math.max(room - height, Math.min(0, 36 - map.now * scale));
  return clampTransform({ x: (viewport.width - map.width * scale) / 2, y, scale }, space);
}
