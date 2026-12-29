// The map of a thread as it is seen among the others: the road from inside the thread, only small. Names are left out at
// this size, and a head stands for whoever sits at a task.
import type { Job } from "./model";
import { isLive, layRoad, type Road, standRoad, type Stop } from "./road-layout";

export interface MiniStop {
  x: number;
  y: number;
  /** The task there; `null` for the finished work in one stop, and for the end. */
  job: Job | null;
  /** How many finished tasks the stop stands for; 0 for any other. */
  folded: number;
  /** Somebody sits there. */
  seated: boolean;
}

export interface MiniMap {
  width: number;
  height: number;
  stops: MiniStop[];
  links: { path: string; past: boolean }[];
}

/** The map inside a thread is never wider than this. */
const FULL_WIDTH = 760;
/** More finished tasks than this are one stop. */
const FOLD_OVER = 4;
const LEFT = 13;
const ROW = { live: 30, still: 10 };
const ROAD = { top: 0, straight: 4, turn: 9, track: 5, corner: 6 };

/** Who is at work, asks, is stuck, or handed in and still there, sits at the task. */
export const isSeated = (job: Job) =>
  isLive(job) && (job.state !== "handed" || Boolean(job.member)) && Boolean(job.who);

/** The road as wide as it is inside the thread, brought down to `width`. */
function narrowed(road: Road, share: number): Road {
  const first = Math.min(...road.x.values());
  const to = (x: number) => LEFT + (x - first) * share;
  return {
    ...road,
    x: new Map([...road.x].map(([stop, x]) => [stop, to(x)])),
    way: (from, end) => road.way(from, end).map(({ x, track }) => ({ x: to(x), track })),
  };
}

export function buildMiniMap(jobs: readonly Job[], fullWidth: number, width: number): MiniMap {
  const full = Math.min(FULL_WIDTH, fullWidth);
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const done = jobs.filter((job) => job.state === "done").length;
  const road = narrowed(layRoad(jobs, full, done > FOLD_OVER ? "folded" : "all"), width / full);
  // (dots and heads of one step stand in one line)
  const rows = new Map<Stop, number>();
  for (const step of road.steps) {
    const live = step.some((stop) => typeof stop === "number" && isLive(byId.get(stop)!));
    for (const stop of step) rows.set(stop, live ? ROW.live : ROW.still);
  }
  const standing = standRoad(road, {
    ...ROAD,
    height: (stop) => rows.get(stop)!,
    middle: (stop) => rows.get(stop)! / 2,
  });
  const isPast = (stop: Stop) => stop === "fold" || (typeof stop === "number" && byId.get(stop)!.state === "done");
  return {
    width,
    height: standing.height,
    stops: road.steps.flat().map((stop) => {
      const job = typeof stop === "number" ? byId.get(stop)! : null;
      return {
        x: road.x.get(stop)!,
        y: standing.y.get(stop)! + rows.get(stop)! / 2,
        job,
        folded: stop === "fold" ? done : 0,
        seated: job !== null && isSeated(job),
      };
    }),
    // the way already gone lies on top
    links: standing.links
      .map(({ from, path }) => ({ path, past: isPast(from) }))
      .sort((a, b) => Number(a.past) - Number(b.past)),
  };
}

/** Side by side: each goes, in order, where the most room is left. */
export function inColumns<T>(items: readonly T[], count: number, height: (item: T) => number): T[][] {
  const columns = Array.from({ length: count }, () => ({ items: [] as T[], height: 0 }));
  for (const item of items) {
    const least = columns.reduce((a, b) => (b.height < a.height ? b : a));
    least.items.push(item);
    least.height += height(item);
  }
  return columns.map((column) => column.items);
}
