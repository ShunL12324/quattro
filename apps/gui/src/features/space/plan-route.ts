// From tasks to a route: transitive reduction, ranks, blocking chain, and folding older finished steps.
import type { Job } from "./model";

export const GOAL = 0;
/** Finished steps that nothing unfinished comes directly after: they are one stone at the near end. */
export const PAST = -1;
/** With more steps than this every finished one is in that stone. */
export const LARGE = 24;

export type Is = "done" | "run" | "handed" | "wait" | "free" | "bad" | "ask";
export interface Step extends Job {
  is: Is;
  waits: number[];
  /** Its row by the links of all steps, also of those in the stone. */
  rank: number;
}
/**
 * How many of the points of a task are done, while somebody is at it. Nothing as long as it is none: many mark all of them
 * at the very end, and "0 of 5" would say that nothing happens.
 */
export const pointsOf = ({ is, checkpoints = [] }: Step) => {
  const done = checkpoints.filter((p) => p.done).length;
  return done && (is === "run" || is === "bad" || is === "ask") ? { done, total: checkpoints.length } : undefined;
};
export interface Way {
  key: string;
  a: number;
  b: number;
  /** What it comes from is finished. */
  full: boolean;
  /** It holds up the goal. */
  hot: boolean;
}
export interface Route {
  steps: Map<number, Step>;
  ways: Way[];
  /** The chain that holds up the goal. */
  holds: number[];
  done: number;
  total: number;
  /** The steps in the stone, or that go back into it. */
  old: Set<number>;
  open: boolean;
  goal: boolean;
  /** Somebody stands at the goal, and has to be seen whole. */
  met?: boolean;
}

function reduceAndRank(steps: Map<number, Step>) {
  // a link that others already say is left out: A to C, when there is A to B to C
  const before = new Map<number, Set<number>>();
  const waiting = new Set<number>();
  const reach = (id: number): Set<number> => {
    let all = before.get(id);
    if (!all) {
      before.set(id, new Set());
      const s = steps.get(id)!;
      // (two that wait for each other: the link that closes the circle does not count)
      s.waits = s.waits.filter((w) => !waiting.has(w));
      waiting.add(id);
      all = new Set(s.waits.flatMap((w) => [w, ...reach(w)]));
      waiting.delete(id);
      before.set(id, all);
    }
    return all;
  };
  for (const id of steps.keys()) reach(id);
  for (const s of steps.values())
    s.waits = s.waits.filter((w) => !s.waits.some((v) => v !== w && before.get(v)!.has(w)));
  const ranks = new Map<number, number>();
  const rank = (id: number): number => {
    if (!ranks.has(id)) ranks.set(id, Math.max(0, ...steps.get(id)!.waits.map((w) => rank(w) + 1)));
    return ranks.get(id)!;
  };
  for (const s of steps.values()) s.rank = rank(s.id);
}

function blockingChain(steps: Map<number, Step>, next: Map<number, number[]>, goal: boolean): number[] {
  if (!goal) return [];
  const finished = (id: number) => steps.get(id)!.is === "done";
  // the longest chain of unfinished steps from here to the goal, this one included
  const chains = new Map<number, number[]>();
  const chain = (id: number): number[] => {
    const had = chains.get(id);
    if (had) return had;
    const best = next
      .get(id)!
      .map(chain)
      .reduce((a, b) => (b.length > a.length ? b : a), []);
    const it = finished(id) ? best : [id, ...best];
    chains.set(id, it);
    return it;
  };
  const first = [...steps.values()].filter((s) => s.is !== "done" && s.waits.every(finished));
  // (what the boss can solve comes before what is blocked)
  const stuck = ["ask", "bad"].map((is) => [...steps.values()].filter((s) => s.is === is)).find((l) => l.length);
  const by = (stuck ?? first).map((s) => chain(s.id)).sort((a, b) => b.length - a.length);
  // (equal ones: nobody can say which of them it is)
  return by.length && (by.length === 1 || by[0].length > by[1].length) ? by[0] : [];
}

function foldPast(steps: Map<number, Step>, old: number[], goal: boolean, open: boolean) {
  const finished = (id: number) => steps.get(id)!.is === "done";
  if (old.length > 1) {
    const hid = new Set(open ? [] : old);
    for (const s of steps.values()) {
      const kept = s.waits.filter((id) => !hid.has(id));
      // (from the stone starts what waited only for steps in it; opened, the first ones of them do)
      const starts = open ? finished(s.id) : s.waits.length > 0;
      s.waits = kept.length || !starts ? kept : [PAST];
    }
    for (const id of hid) steps.delete(id);
    steps.set(PAST, {
      id: PAST,
      title: "",
      who: "",
      state: "done",
      is: "done",
      says: String(old.length),
      after: [],
      waits: [],
      rank: -1,
    });
  }
  // (finished work that nothing came after: what goes on from the beginning goes on from there)
  const there = [...steps.values()];
  const over = goal && !open && there.find((s) => s.is === "done" && !there.some((o) => o.waits.includes(s.id)));
  // A prerequisite may have been reopened. Putting its finished successor
  // before the first row would create a cycle and leave the room undrawable.
  if (over && !over.waits.length && there.filter((s) => s.is === "done").length === 1) {
    over.rank = -1;
    for (const s of there) if (s !== over && !s.waits.length) s.waits = [over.id];
  }
}

function buildRouteWays(
  steps: Map<number, Step>,
  next: Map<number, number[]>,
  holds: number[],
  ends: boolean,
  as?: Route,
): Way[] {
  const ways: Way[] = [];
  const at = (id: number) => (id === GOAL ? holds.length : holds.indexOf(id));
  const pushWay = (a: number, b: number) =>
    ways.push({
      ...{ key: `${a}>${b}`, a, b, full: steps.get(a)!.is === "done" },
      hot: holds.length > 0 && at(a) >= 0 && at(b) === at(a) + 1,
    });
  const all = [...steps.values()].every((s) => s.is === "done");
  for (const s of steps.values()) {
    for (const id of s.waits) pushWay(id, s.id);
    // (finished ones do not go to the goal: its ring says it. Only when nothing is left there is one path)
    const last = all ? s.id === PAST || steps.size === 1 : s.is !== "done" && !next.get(s.id)!.length;
    const stays = as?.ways.some((w) => w.a === s.id && w.b === GOAL) && !next.get(s.id)?.length;
    if (ends && (stays || (last && !(as && s.id === PAST)))) pushWay(s.id, GOAL);
  }
  return ways;
}

/**
 * The states, the links in use, and the chain that holds up the goal. `steps` is what is drawn: with the older finished
 * ones folded into one, unless `open`; `total` and `done` count them all. `as`: what was drawn when something was
 * finished: that still stands, with its way to the goal, for as long as somebody is on it.
 */
export function routeOf(jobs: Job[], goal: boolean, open = false, as?: Route): Route {
  const known = new Set(jobs.map((s) => s.id));
  const steps = new Map(
    jobs.map((s): [number, Step] => [
      s.id,
      { ...s, is: s.state || "free", waits: s.after.filter((id) => known.has(id) && id !== s.id), rank: 0 },
    ]),
  );
  reduceAndRank(steps);

  const next = new Map([...steps.keys()].map((id): [number, number[]] => [id, []]));
  for (const s of steps.values()) for (const id of s.waits) next.get(id)!.push(s.id);
  for (const s of steps.values()) if (!s.state && s.waits.some((id) => steps.get(id)!.state !== "done")) s.is = "wait";

  const holds = blockingChain(steps, next, goal);
  // (a question that belongs to no task is a place on the map, and no step of the work)
  const work = [...steps.keys()].filter((id) => id > 0);
  const total = work.length;
  const finished = (id: number) => steps.get(id)!.is === "done";
  const done = work.filter(finished).length;
  const old = work.filter(
    (id) => finished(id) && !as?.steps.has(id) && (total > LARGE || next.get(id)!.every(finished)),
  );
  foldPast(steps, old, goal, open);

  const ends = goal && steps.size > 0;
  const ways = buildRouteWays(steps, next, holds, ends, as);
  return { steps, ways, holds, done, total, old: new Set(old.length > 1 ? old : []), open, goal: ends };
}
