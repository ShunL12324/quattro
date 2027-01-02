// Which tasks the crystal map draws, and on which platform, column and row each one stands.
import type { Job } from "../../work/model";
import { checkpointCount } from "../flat-plan-helpers";
import { distances, isLive, type Needs, reduced, type TreeId, without, withoutRings } from "../task-graph";
import type { MapState } from "./contract";
import { lastOf } from "./measures";

const MOST_STEPS = 8;
const MOST = 24;
/** A narrow map is long: it shows fewer, so that the way through it stays short. */
const MOST_NARROW = 14;
const MOST_TIERS = 6;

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
  const far = levels(open);
  const weight = (job: Job): number => {
    const urgent = URGENT[job.state];
    if (urgent !== undefined) return urgent;
    if (job.state === "") return ready(job) ? 3 : 5 + far(job.id);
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

export interface Cell {
  job: Job;
  tier: number;
  col: number;
  row: number;
}
export interface Grid {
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

const partOf = (job: Job) => job.partId ?? job.part ?? "";
const urgencyOf = (job: Job) => URGENT[job.state] ?? 3;

function groupsOf(steps: readonly Job[], drawn: ReadonlySet<number>, level: (id: TreeId) => number, narrow: boolean) {
  const parts = new Map<number | string, Job[]>();
  for (const job of steps) {
    const part = partOf(job);
    if (!parts.has(part)) parts.set(part, []);
    parts.get(part)!.push(job);
  }
  const groups = [...parts.values()].map((jobs) => {
    const seen = jobs.filter((job) => drawn.has(job.id));
    return {
      name: jobs[0].part ?? "",
      jobs,
      seen,
      // (a question or a failure is never left out for a platform with more on it)
      urgent: Math.min(...seen.map(urgencyOf)),
      first: Math.min(...seen.map((job) => level(job.id))),
      last: Math.max(...seen.map((job) => level(job.id))),
    };
  });
  const shown = groups
    .filter(({ seen }) => seen.length > 0)
    .sort((a, b) => a.urgent - b.urgent || b.seen.length - a.seen.length)
    .slice(0, MOST_TIERS);
  const kept = new Set(shown);
  return {
    shown: groups
      .filter((group) => kept.has(group))
      .sort((a, b) =>
        narrow && Math.min(a.urgent, b.urgent) < 3 ? a.urgent - b.urgent : a.first - b.first || a.last - b.last,
      ),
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
  const { shown, left } = groupsOf(steps, drawn, level, narrow);
  const placed = new Map<TreeId, Cell>();
  const rowsMost = narrow ? across : shown.length > 2 ? 2 : shown.length === 2 ? 3 : 4;
  // (wide: every level begins at the same column on all platforms)
  const widths = new Map<number, number>();
  const levelsOf = (jobs: Job[]) => {
    const by = new Map<number, Job[]>();
    // (narrow: what is going on comes before all levels)
    const at = (job: Job) => (narrow && isLive(job) ? -1 : level(job.id));
    for (const job of jobs) by.set(at(job), [...(by.get(at(job)) ?? []), job]);
    for (const [key, list] of by) list.sort(key < 0 ? (a, b) => urgencyOf(a) - urgencyOf(b) : byProgress);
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
        const before = needs
          .get(job.id)!
          .map((id) => placed.get(id))
          .filter((cell) => cell?.tier === tier);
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

/** A narrow map shows first what is going on, in all its platforms: no finished task stands before that, and no coming
 *  one between two platforms that are at work. With nothing going on, one row of finished ones shows the way there. */
function forNarrow(steps: readonly Job[], order: readonly Job[], across: number): Job[] {
  if (order.every((job) => job.state === "done")) return [...order];
  const urgent = new Map<number | string, number>();
  for (const job of steps)
    if (isLive(job)) urgent.set(partOf(job), Math.min(urgencyOf(job), urgent.get(partOf(job)) ?? 3));
  if (!urgent.size) {
    const kept = new Set(order.filter((job) => job.state === "done").slice(0, across));
    return order.filter((job) => job.state !== "done" || kept.has(job));
  }
  const most = Math.max(...urgent.values());
  const last = lastOf([...urgent].filter(([, at]) => at === most))[0];
  return order.filter((job) => isLive(job) || (job.state === "" && (partOf(job) === last || !urgent.has(partOf(job)))));
}

/** As many of the tasks as there is room for, those that matter first. */
export function choose(input: CrystalInput, narrow: boolean, across: number): Grid {
  const { steps } = input;
  const all = withoutRings(new Map<TreeId, TreeId[]>(steps.map((job) => [job.id, job.after])));
  const weighed = byWeight(steps, all);
  const order = narrow ? forNarrow(steps, weighed, across) : weighed;
  const live = steps.filter((job) => isLive(job)).length;
  const least = Math.max(1, Math.min(live, MOST));
  for (let count = Math.min(order.length, narrow ? MOST_NARROW : MOST); ; count--) {
    const drawn = new Set(order.slice(0, Math.max(count, Math.min(least, count))).map((job) => job.id));
    const grid = gridOf(steps, all, drawn, narrow, across);
    if (narrow || grid.cols <= across || count <= least) return grid;
  }
}
