// From tasks to a map: which state a step is in, what holds up the goal, and where everything stands. A step's row
// follows from its links alone, and what has a place keeps it: so a step that starts or finishes moves no other one.
import { PITCH } from "./camera";
import type { Job } from "./model";
import type { Point } from "./route";

export const GOAL = 0;
/** Finished steps that nothing unfinished comes directly after: they are one stone at the near end. */
export const PAST = -1;
/** With more steps than this every finished one is in that stone. */
const LARGE = 24;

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

  const next = new Map([...steps.keys()].map((id): [number, number[]] => [id, []]));
  for (const s of steps.values()) for (const id of s.waits) next.get(id)!.push(s.id);
  for (const s of steps.values()) if (!s.state && s.waits.some((id) => steps.get(id)!.state !== "done")) s.is = "wait";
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
  const longest = (list: Step[]) => {
    const by = list.map((s) => chain(s.id)).sort((a, b) => b.length - a.length);
    // (equal ones: nobody can say which of them it is)
    return by.length && (by.length === 1 || by[0].length > by[1].length) ? by[0] : [];
  };
  const holds = goal ? longest(stuck ?? first) : [];

  // (a question that belongs to no task is a place on the map, and no step of the work)
  const work = [...steps.keys()].filter((id) => id > 0);
  const total = work.length;
  const done = work.filter(finished).length;
  const old = work.filter(
    (id) => finished(id) && !as?.steps.has(id) && (total > LARGE || next.get(id)!.every(finished)),
  );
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
  const ends = goal && steps.size > 0;
  const ways: Way[] = [];
  const at = (id: number) => (id === GOAL ? holds.length : holds.indexOf(id));
  const way = (a: number, b: number) =>
    ways.push({
      ...{ key: `${a}>${b}`, a, b, full: steps.get(a)!.is === "done" },
      hot: holds.length > 0 && at(a) >= 0 && at(b) === at(a) + 1,
    });
  const all = [...steps.values()].every((s) => s.is === "done");
  for (const s of steps.values()) {
    for (const id of s.waits) way(id, s.id);
    // (finished ones do not go to the goal: its ring says it. Only when nothing is left there is one path)
    const last = all ? s.id === PAST || steps.size === 1 : s.is !== "done" && !next.get(s.id)!.length;
    const stays = as?.ways.some((w) => w.a === s.id && w.b === GOAL) && !next.get(s.id)?.length;
    if (ends && (stays || (last && !(as && s.id === PAST)))) way(s.id, GOAL);
  }
  return { steps, ways, holds, done, total, old: new Set(old.length > 1 ? old : []), open, goal: ends };
}

export interface Panel {
  w: number;
  h: number;
  /** The app's text size: 1 is its usual one. */
  text?: number;
  /** What the words at its edges take above and below the map. */
  top: number;
  low: number;
}
/** How much room the words of a step take when they are this wide, in pixels; undefined: it has none of its own. */
export type Need = (id: number, width: number) => { w: number; h: number } | undefined;
/** How wide those words are: never less, never more. They stand right of the plate, this far from it. */
const [NARROW, BROAD] = [112, 230];
export const BESIDE = 8;
/** Under the plate they stand this far beside the path. */
export const ASIDE = 12;
/** Free beside the map, in pixels. */
export const MARGIN = 14;
/** How much of a length into the depth is seen. */
const SEEN = Math.sin(PITCH);

/** How far up the floor somebody at a place of full size reaches, as the eye sees it. `row`: 0 the nearest, 1 the farthest, seen flatter. */
const tallAt = (row: number) => 180 / Math.tan(PITCH + 0.32 * (0.5 - row));

const FRONT = new Set<Is | undefined>(["run", "bad", "ask", "handed", "free"]);
const [LANE, SIDE] = [16, 18];
/** How far a path goes on straight ahead before it swings over, of its way to the next row. */
const SWING = 0.8;
/** How wide the floor is where people stand without a map. */
export const FLOOR = 420;
/** How much larger a step is that somebody is at, or can be. */
const LARGER = 1.3;
/** The map of a thread is laid out for this many pixels a unit at most: a short one is not a giant. */
export const LARGEST = 0.8;
/** A plate of the usual size is never seen larger than this. */
const ENOUGH = 0.72;
/** How large the plates are, the largest first that there is room for. */
const SIZES = [1, 0.9, 0.8, 0.7, 0.6];

/** A step, the goal, or a lane: the place of a long path in a row it passes. */
export interface Node {
  /** NaN: a lane. */
  id: number;
  /** What it is remembered by. */
  key: string;
  k: number;
  w: number;
  d: number;
  /** Somebody is at it, or can be: the large plates. */
  big: boolean;
  lane: boolean;
  /** How wide its words are, in pixels; how far they reach over its plate into the depth; how much larger they look there. */
  wide: number;
  words: number;
  far: number;
  /** The words are under its plate instead, this deep. */
  under: number;
  x: number;
  z: number;
  /** What it takes left and right of its path. */
  l: number;
  r: number;
  up: Node[];
  down: Node[];
  i: number;
  want: number;
}
export interface Plan {
  nodes: Map<number, Node>;
  ways: Map<string, Point[]>;
  w: number;
  d: number;
  /** The near end of what there is to do now: a low panel shows from there to the goal. */
  front: number;
  low: boolean;
  /** How many rows had to become two. */
  split: number;
  /** How large its plates are, in units of the floor: 1 is the usual size. */
  air: number;
  /** What the next one keeps. */
  kept: Kept;
  /** How those at no step stand, when it has the panel to itself. */
  crew?: Crew;
}
/** People in lines, all of them whole and beside each other, in units of the floor. */
interface Crew {
  /** How many stand in one line. */
  cols: number;
  /** How far apart they and their lines are, and where the first line is. */
  gap: number;
  line: number;
  first: number;
  /** The middle of them. */
  x: number;
  /** How high they are. */
  size: number;
  /** The lines of words there is room for under each: none, their name, or also what they do. */
  words: 0 | 1 | 3;
}
interface Kept {
  x: Map<string, number>;
  /** The row of each step. */
  rank: Map<number, number>;
  /** By row: how deep it was with its words. */
  rows: Map<string, { deep: number; words: number; under: number; small: boolean; z: number }>;
  box: [number, number];
}

/**
 * The row of each step, from its links. What can be done now stands in one row, as far as what waits for it allows; and
 * whatever had a row keeps it, so that nothing moves when a step begins or ends.
 */
function ranked({ steps }: Route, was?: Map<number, number>) {
  const all = [...steps.values()].sort((a, b) => b.rank - a.rank);
  const front = Math.max(-1, ...all.filter((s) => FRONT.has(s.is)).map((s) => s.rank));
  const out = new Map<number, number>();
  for (const s of all) {
    const next = Math.min(...all.filter((o) => o.waits.includes(s.id)).map((o) => out.get(o.id)! - 1));
    const want = was?.get(s.id) ?? (FRONT.has(s.is) ? front : s.rank);
    out.set(s.id, Math.max(s.rank, Math.min(next, want)));
  }
  return out;
}

/**
 * Where everything stands. x is where the paths come in and go out: `l` and `r` are what a step takes left and right of
 * it (its words are at the right). z towards the viewer; the goal is the far end. `u`: units of the floor for one pixel,
 * at this `text` size.
 */
function place(
  map: Route,
  need: Need,
  text: number,
  plate: number,
  W: number,
  u: number,
  spare: number,
  low: boolean,
  below: boolean,
  was?: Kept,
  rowsBefore = was?.rank,
): Plan {
  const { steps, ways: edges } = map;
  const px = u / text;
  // plates are measured in pixels: a map seen from further off does not make them smaller
  const big = Math.min(2.4, Math.max(1, u * 0.95));
  const air = plate * big;
  const blank = (id: number, key: string): Node => ({
    ...{
      id,
      key,
      k: 1,
      w: LANE,
      d: 0,
      big: false,
      lane: false,
      wide: 0,
      words: 0,
      far: 1,
      under: 0,
      x: 0,
      z: 0,
      l: 0,
      r: 0,
    },
    ...{ up: [], down: [], i: 0, want: 0 },
  });
  const make = (id: number): Node => {
    if (id === GOAL) {
      const k = 0.95 * plate * big;
      return { ...blank(id, "goal"), k, w: 104 * k, d: 104 * k };
    }
    const s = steps.get(id)!;
    const [front, done] = [FRONT.has(s.is), s.is === "done"];
    const k = plate * big * (front ? LARGER : done ? (id === PAST ? 0.42 : 0.3) : 0.7);
    return {
      ...blank(id, String(id)),
      k,
      w: 106 * k,
      d: 60 * k,
      big: front,
    };
  };
  const nodes = new Map<number, Node>();
  for (const id of steps.keys()) nodes.set(id, make(id));
  /** How far right of its middle the words under a step begin: beside the path that comes in there. */
  const side = (n: Node) => (steps.get(n.id)!.waits.length ? ASIDE * px : -n.w / 2);
  /** What a step takes from left to right, with its words. */
  const least = (n: Node, wide = NARROW * text) => {
    const words = n.lane || n.id === GOAL ? undefined : need(n.id, wide);
    if (!words) return n.w;
    return below ? n.w / 2 + Math.max(n.w / 2, side(n) + words.w * px * n.far) : n.w + (BESIDE + words.w) * px * n.far;
  };

  // a row for each length of the waits before a step; one whose steps are all in the stone is none
  const rank = ranked(map, rowsBefore);
  const ranks = [...new Set(rank.values())].sort((a, b) => a - b);
  const known = (key: string) => was?.x.get(key);
  const rows = ranks.map((r) =>
    [...steps.values()]
      .filter((s) => rank.get(s.id) === r)
      .sort((a, b) => (known(String(a.id)) ?? 1e9) - (known(String(b.id)) ?? 1e9))
      .map((s) => s.id),
  );
  const rowOf = new Map<number, number>();
  rows.forEach((ids, r) => ids.forEach((id) => rowOf.set(id, r)));
  // (what is further off is smaller, and its words are not)
  for (const [id, n] of nodes) {
    n.far = 0.96 + (0.3 * rowOf.get(id)!) / rows.length;
  }
  // a row wider than the panel becomes two: nothing in it waits for another one of it
  const names: string[] = [];
  const split = rows.flatMap((ids, r) => {
    const out: number[][] = [[]];
    let w = 0;
    for (const id of ids) {
      const add = least(nodes.get(id)!) + SIDE;
      if (w + add > W + SIDE && w) {
        out.push([]);
        w = 0;
      }
      out[out.length - 1].push(id);
      w += add;
    }
    out.forEach((_, i) => names.push(`${ranks[r]}.${i}`));
    return out;
  });
  split.forEach((ids, r) => ids.forEach((id) => rowOf.set(id, r)));
  if (map.goal) {
    nodes.set(GOAL, make(GOAL));
    rowOf.set(GOAL, split.length);
    split.push([GOAL]);
    names.push("goal");
  }
  const grid = split.map((ids) => ids.map((id) => nodes.get(id)!));
  // what goes out of a step over several rows keeps one lane in each, and forks as late as it can: so whatever lies on
  // one another comes from the same step and is finished or open alike
  const lanes = new Map<string, Node>();
  const lines = new Map<Way, Node[]>();
  for (const e of edges) {
    let from = nodes.get(e.a)!;
    const [start, end] = [rowOf.get(e.a)!, rowOf.get(e.b)!];
    const line = [from];
    lines.set(e, line);
    for (let r = start + 1; r <= end; r++) {
      let n = r === end ? nodes.get(e.b) : undefined;
      if (!n) {
        // (all that go to the goal go together)
        const key = `${e.b === GOAL ? "goal" : e.a}@${names[r]}`;
        n = lanes.get(key);
        if (!n) {
          n = { ...blank(NaN, key), lane: true };
          lanes.set(key, n);
          grid[r].push(n);
        }
      }
      if (!from.up.includes(n)) {
        from.up.push(n);
        n.down.push(from);
      }
      line.push(n);
      from = n;
    }
  }
  const full = 106 * air * LARGER;
  for (const r of grid) {
    // what a row has to spare goes to its words: the wider they are, the fewer lines
    const said = r.filter((n) => !n.lane && n.id !== GOAL && need(n.id, BROAD));
    const spare = Math.max(0, W + SIDE - r.reduce((a, n) => a + least(n) + SIDE, 0)) / (said.length || 1);
    for (const n of said) {
      n.wide = Math.min(BROAD * text, NARROW * text + spare / (px * n.far));
      const deep = ((need(n.id, n.wide)!.h + 4) * px * n.far) / SEEN;
      if (below) n.under = deep;
      else n.words = Math.max(0, deep - n.d);
    }
    const own = (n: Node) => least(n, n.wide || undefined);
    // (where the row has room for it, one still to come has the place it needs once somebody is at it)
    const grown = (n: Node) =>
      n.lane || n.id === GOAL || steps.get(n.id)!.is === "done" ? own(n) : Math.max(full, own(n));
    const roomy = r.reduce((a, n) => a + grown(n) + SIDE, 0) <= W + SIDE;
    for (const n of r) {
      n.l = (roomy && !n.wide && grown(n) > own(n) ? full : n.w) / 2;
      n.r = (roomy ? grown(n) : own(n)) - n.l;
    }
  }
  const mean = (list: Node[], k: "x" | "i") => list.reduce((a, n) => a + n[k], 0) / list.length;
  // what had a place keeps it; what is new stands near what it is joined to
  if (was)
    for (const r of grid) {
      for (const n of r) n.x = n.want = known(n.key) ?? NaN;
      for (const n of r) {
        const by = [...n.down, ...n.up].filter((o) => !Number.isNaN(known(o.key) ?? NaN));
        if (Number.isNaN(n.want)) n.want = by.length ? by.reduce((a, o) => a + known(o.key)!, 0) / by.length : W / 2;
      }
      r.sort((a, b) => a.want - b.want);
    }
  // order in the rows: near what they are joined to
  grid.forEach((r) => r.forEach((n, i) => (n.i = i - (r.length - 1) / 2)));
  const hot = edges.filter((e) => e.hot).map((e) => lines.get(e)!);
  const crossings = () => {
    let c = 0;
    for (const r of grid) {
      const lines = r.flatMap((n) => n.up.map((o) => [n.i, o.i]));
      for (let i = 0; i < lines.length; i++)
        for (let j = 0; j < i; j++) if ((lines[i][0] - lines[j][0]) * (lines[i][1] - lines[j][1]) < 0) c++;
    }
    // (the way that holds up the goal goes as straight as the others let it)
    for (const l of hot) for (let i = 1; i < l.length; i++) c += Math.abs(l[i].i - l[i - 1].i) * 0.4;
    return c;
  };
  let best = Infinity;
  let found = grid;
  let unchanged = 0;
  if (!was)
    for (let turn = 0; turn < 30; turn++) {
      const down = turn % 2 === 0;
      let changed = false;
      for (const r of down ? grid : [...grid].reverse()) {
        for (const n of r) {
          const by = down ? n.down : n.up;
          n.want = by.length ? mean(by, "i") : n.i;
        }
        r.sort((a, b) => a.want - b.want);
        r.forEach((n, i) => {
          const next = i - (r.length - 1) / 2;
          if (n.i !== next) changed = true;
          n.i = next;
        });
      }
      const c = crossings();
      if (c < best) [best, found] = [c, grid.map((r) => [...r])];
      // Zero is optimal. Two unchanged passes have tried both directions.
      unchanged = changed ? 0 : unchanged + 1;
      if (!best || unchanged === 2) break;
    }
  found.forEach((r, i) => (grid[i] = r));
  // (and that way takes the lanes that suit it best)
  const number = (r: Node[]) => r.forEach((n, i) => (n.i = i - (r.length - 1) / 2));
  grid.forEach(number);
  if (!was)
    for (const n of hot.flat().filter((n) => n.lane)) {
      const at = grid.findIndex((r) => r.includes(n));
      const others = grid[at].filter((o) => o !== n);
      const costs = grid[at].map((_, i) => {
        grid[at] = [...others.slice(0, i), n, ...others.slice(i)];
        number(grid[at]);
        return crossings();
      });
      const i = costs.indexOf(Math.min(...costs));
      grid[at] = [...others.slice(0, i), n, ...others.slice(i)];
      number(grid[at]);
    }
  const spread = (r: Node[]) => {
    // two passes, from the left and from the right, and the middle of both
    const gap = (a: Node, b: Node) => a.r + b.l + SIDE;
    const [left, right]: number[][] = [[], []];
    r.forEach((n, i) => (left[i] = i ? Math.max(n.want, left[i - 1] + gap(r[i - 1], n)) : n.want));
    for (let i = r.length - 1; i >= 0; i--)
      right[i] = i < r.length - 1 ? Math.min(r[i].want, right[i + 1] - gap(r[i], r[i + 1])) : r[i].want;
    r.forEach((n, i) => (n.x = (left[i] + right[i]) / 2));
    // inside the width there is; a row that needs more stands close together around the middle
    const need = r.reduce((a, n, i) => a + (i ? gap(r[i - 1], n) : n.l), 0) + r[r.length - 1].r;
    const half = Math.max(W, need) / 2;
    r.forEach((n, i) => (n.x = Math.max(n.x, i ? r[i - 1].x + gap(r[i - 1], n) : n.l - half)));
    for (let i = r.length - 1; i >= 0; i--)
      r[i].x = Math.min(r[i].x, i < r.length - 1 ? r[i + 1].x - gap(r[i], r[i + 1]) : half - r[i].r);
  };
  if (was) grid.forEach(spread);
  // Both directions must settle in each phase. The last 15 passes use both sets of links.
  const align = (start: number, end: number) => {
    let steady = 0;
    for (let turn = start; turn < end; turn++) {
      let changed = false;
      for (const r of turn % 2 ? [...grid].reverse() : grid) {
        for (const n of r) {
          const by = turn > 44 ? [...n.up, ...n.down] : turn % 2 ? n.up : n.down;
          // (a long path is to be straight before anything else)
          const straight = n.lane ? by.filter((o) => o.lane) : [];
          n.want = by.length ? mean(straight.length ? straight : by, "x") : n.x;
        }
        const prior = changed ? null : r.map((n) => n.x);
        spread(r);
        if (prior && r.some((n, i) => n.x !== prior[i])) changed = true;
      }
      steady = changed ? 0 : steady + 1;
      if (steady === 2) break;
    }
  };
  if (!was) {
    align(0, 45);
    align(45, 60);
  }
  // a lane over several rows is one straight line wherever all its rows have room for it
  const seen = new Set<Node>();
  for (const e of edges) {
    const own = lines.get(e)!.filter((n) => n.lane && !seen.has(n));
    for (const n of own) seen.add(n);
    if (!own.length) continue;
    let [a, b] = [-Infinity, Infinity];
    for (const r of grid)
      r.forEach((n, i) => {
        if (!own.includes(n)) return;
        if (i) a = Math.max(a, r[i - 1].x + r[i - 1].r + n.w / 2 + 3);
        if (i < r.length - 1) b = Math.min(b, r[i + 1].x - r[i + 1].l - n.w / 2 - 3);
      });
    if (a > b || (was && own.every((n) => known(n.key) !== undefined))) continue;
    const x = Math.max(a, Math.min(b, lines.get(e)![0].x));
    for (const n of own) n.x = x;
  }
  // no tiny bends: what stands nearly in line stands in line
  for (const r of grid)
    r.forEach((n, i) => {
      if (n.big || n.id === GOAL || known(n.key) !== undefined) return;
      const [a, b] = [r[i - 1], r[i + 1]];
      const fits = (x: number) => (!a || x - n.l >= a.x + a.r + 3) && (!b || x + n.r <= b.x - b.l - 3);
      const to = [...n.up, ...n.down].map((o) => o.x).filter((x) => Math.abs(x - n.x) < 26 && fits(x));
      if (to.length) n.x = to.sort((p, q) => Math.abs(p - n.x) - Math.abs(q - n.x))[0];
    });
  // the goal stands in the middle
  const goal = nodes.get(GOAL);
  if (goal && known(goal.key) === undefined) {
    const every = grid.flat();
    goal.x = (Math.min(...every.map((n) => n.x - n.l)) + Math.max(...every.map((n) => n.x + n.r))) / 2;
  }
  // the rows, from the viewer to the goal
  // (a row stays as deep as it was: what finishes in it moves nothing)
  const kept: Kept = { x: new Map(), rank, rows: new Map(), box: [0, 0] };
  const deep = grid.map((r) => Math.max(0, ...r.map((n) => n.d)));
  const words = grid.map((r) => Math.max(0, ...r.map((n) => n.words)));
  const under = grid.map((r) => Math.max(0, ...r.map((n) => n.under)));
  const small = grid.map((r) => r.every((n) => n.lane || (!n.big && n.id !== GOAL)));
  grid.forEach((r, i) => {
    const old = was?.rows.get(names[i]);
    if (old) {
      deep[i] = Math.max(deep[i], old.deep);
      words[i] = Math.max(words[i], old.words);
      under[i] = Math.max(under[i], old.under);
      small[i] &&= old.small;
    }
    for (const n of r) kept.x.set(n.key, n.x);
  });
  // (who stands at a step is not to hide where its path goes on)
  const stood = grid.map((r) => r.some((n) => n.big));
  const share = grid.slice(1).map((_, i) => (small[i] && small[i + 1] ? 0.25 : 1));
  const parts = share.reduce((a, b) => a + b, 0);
  let z = 0;
  grid.forEach((r, i) => {
    if (i) {
      // (a path that goes far to the side needs some way for it)
      const far = Math.max(0, ...grid[i - 1].flatMap((n) => n.up.map((o) => Math.abs(o.x - n.x))));
      const usual =
        (small[i] && small[i - 1] ? 40 : stood[i - 1] ? 130 : 64) * air +
        Math.min(70 * air, far * 0.3) +
        Math.min(90 * u, (spare * share[i - 1]) / parts);
      // (the words at a step reach over its plate, up to where its paths turn to the side)
      const over = words[i - 1] && words[i - 1] + 36 * air;
      // (and a figure needs its whole height, hat included, before what lies behind it)
      const tall = Math.max(
        0,
        ...grid[i - 1].map((n) =>
          n.big && r.some((o) => !o.lane && o.x - o.l < n.x + 45 * n.k && o.x + o.r > n.x - 45 * n.k)
            ? tallAt((i - 1) / (grid.length - 1)) * n.k ** 0.8 - deep[i - 1] / 2
            : 0,
        ),
      );
      const free = Math.max(usual, over, tall);
      const solid = deep[i - 1] / 2 + deep[i] / 2 + under[i];
      // (rows that were neighbours stay as far apart as they were, as long as there is any room between them)
      const [old, next] = [was?.rows.get(names[i - 1])?.z, was?.rows.get(names[i])?.z];
      const had = old !== undefined && next !== undefined ? old - next : 0;
      z -= had >= solid + Math.max(24 * air, over) ? had : solid + free;
    }
    kept.rows.set(names[i], { deep: deep[i], words: words[i], under: under[i], small: small[i], z });
    for (const n of r) n.z = z;
  });
  const ways = new Map<string, Point[]>();
  // (of those that share a lane to the goal one is drawn to the end, the others up to it)
  const taken = new Set<Node>();
  for (const e of [...edges].sort((a, b) => (b.hot ? 1 : 0) - (a.hot ? 1 : 0) || rowOf.get(a.a)! - rowOf.get(b.a)!)) {
    const line = lines.get(e)!;
    const joins = e.b === GOAL && !e.hot ? line.findIndex((n) => taken.has(n)) : -1;
    if (e.b === GOAL) for (const n of line) if (n.lane) taken.add(n);
    const p: Point[] = [[line[0].x, line[0].z - line[0].d / 2 - 2]];
    for (let i = 1; i < line.length; i++) {
      const b = line[i];
      const row = rowOf.get(e.a)! + i;
      const { x } = b;
      const [x0] = p[p.length - 1];
      // between two rows it swings over; beside plates and words it is straight
      // (only where there are words on its way over: without them it takes all the room for a soft bend)
      const [low, high] = [Math.min(x0, x) - LANE, Math.max(x0, x) + LANE];
      const said = grid[row - 1].filter((n) => n.words && n.x + n.r > low && n.x + n.w / 2 < high);
      const z0 = grid[row - 1][0].z - deep[row - 1] / 2 - Math.max(0, ...said.map((n) => n.words));
      const z1 = grid[row][0].z + deep[row] / 2 + under[row];
      if (Math.abs(x - x0) > 1)
        for (let j = 0; j <= 14; j++) {
          const t = j / 14;
          const away = 3 * t * (1 - t) * ((1 - t) * SWING + t * (1 - SWING)) + t ** 3;
          p.push([x0 + (x - x0) * t * t * (3 - 2 * t), z0 + (z1 - z0) * away]);
        }
      if (i === joins) {
        // (straight ahead: up to where the other one is)
        if (Math.abs(x - x0) <= 1) p.push([x, z1]);
        break;
      }
      if (i === line.length - 1) p.push([x, b.z + b.d / 2 + (b.id === GOAL ? 8 : 4)]);
    }
    ways.set(e.key, p);
  }
  const every = grid.flat();
  if (!every.length) return { nodes, ways, w: FLOOR, d: 160, front: 80, split: 0, low, kept, air };
  const x0 = Math.min(...every.map((n) => n.x - n.l), was?.box[0] ?? Infinity);
  const x1 = Math.max(...every.map((n) => n.x + n.r), was?.box[1] ?? -Infinity);
  kept.box = [x0, x1];
  // (whoever stands at the goal is taller than it is deep)
  const top = map.met ? tallAt(0.5) * nodes.get(GOAL)!.k ** 0.8 - deep[deep.length - 1] / 2 : 0;
  const over = map.goal ? Math.max(45 * air, top) : Math.max(words[words.length - 1], 60 * air);
  const [z0, z1] = [z - deep[deep.length - 1] / 2 - over, deep[0] / 2 + under[0]];
  // where the work is: a low panel shows from there to the goal
  const first = grid.findIndex((r) => r.some((n) => FRONT.has(steps.get(n.id)?.is) && n.id !== GOAL));
  const front = first > 0 ? grid[first][0].z + deep[first] / 2 + under[first] + 18 : z1;
  const [cx, cz] = [(x0 + x1) / 2, (z0 + z1) / 2];
  // (width to spare goes between the plates)
  const wider = Math.max(1, Math.min(1.45, W / (x1 - x0)));
  for (const n of nodes.values()) {
    n.x = (n.x - cx) * wider;
    n.z -= cz;
  }
  for (const p of ways.values()) for (const c of p) [c[0], c[1]] = [(c[0] - cx) * wider, c[1] - cz];
  return {
    nodes,
    ways,
    // (a few loose tasks do not fill the panel)
    w: Math.max((x1 - x0) * wider, map.goal ? 0 : 420 * big),
    d: Math.max(z1 - z0, map.goal ? 0 : 300 * big),
    split: split.length - rows.length - (map.goal ? 1 : 0),
    low,
    kept,
    air,
    front: Math.max(z0 + 80, front - cz),
  };
}

/** How wide somebody is for their height, with what they hold, and what the far lines need more than the near ones. */
const [WIDE, AWAY] = [1.15, 1.1];
/** How high a figure is at most, how high at least with so many lines of words under it, and how wide a name is at least. */
const TALL = 108 * LARGEST;
const LEAST = { 3: 60, 1: 34, 0: 0 };
const [NAME, UNDER] = [40, { 3: 54, 1: 20, 0: 0 }];

/** So many people in lines, as large as all of them have room for in `w` x `h` pixels. */
function lined(n: number, w: number, h: number, text: number) {
  const ways = ([3, 1, 0] as const).map((words) => {
    const under = UNDER[words] * text;
    const all = Array.from({ length: n }, (_, i) => {
      const lines = Math.ceil(n / (i + 1));
      const gap = Math.min(150 * LARGEST, w / (i + 1));
      const tall = Math.min(TALL, gap / WIDE, (h / lines - under) / AWAY);
      return { words, cols: i + 1, lines, gap, tall, line: tall * AWAY + under };
    }).filter(({ gap }) => !words || gap >= NAME * text);
    // (as few lines as they are that large in)
    return all.sort((a, b) => b.tall - a.tall || a.lines - b.lines)[0];
  });
  const best = ways.find((way) => way && way.tall >= LEAST[way.words])!;
  /** The same in units of the floor, seen at `s` pixels each. Its far end is at `z`. */
  const at = (s: number, x: number, z: number): Crew => ({
    ...{ cols: best.cols, words: best.words, gap: best.gap / s, size: best.tall / s, x },
    ...{ line: best.line / (s * SEEN), first: z + (best.tall * AWAY) / (s * SEEN) },
  });
  return { w: best.cols * best.gap, h: best.lines * best.line, at };
}

/** A floor that has the panel to itself, with `n` people who are at no step: before its map or beside it, if it has one. */
export function crewed(map: Route, need: Need, size: Panel, n: number, last?: Before): Before {
  const text = size.text ?? 1;
  const [w, h] = [(size.w - 2 * MARGIN) / 1.04, (size.h - size.top - size.low) / 1.08];
  if (!map.steps.size) {
    const got = arrange(map, need, size, last);
    const crew = lined(n, w, h, text);
    const d = crew.h / (LARGEST * SEEN);
    const wide = Math.max(Math.min(FLOOR, w / LARGEST), crew.w / LARGEST);
    return { ...got, plan: { ...got.plan, w: wide, d, front: d / 2, crew: crew.at(LARGEST, 0, -d / 2) } };
  }
  // they have half of it at most, and the map all that they leave
  const beside = w > 1.6 * h;
  const crew = beside ? lined(n, w / 2, h, text) : lined(n, w, h / 2, text);
  const [mw, mh] = beside ? [w - crew.w - 2 * MARGIN, h] : [w, h - crew.h];
  const left = { ...size, w: mw * 1.04 + 2 * MARGIN, h: mh * 1.08 + size.top + size.low };
  const got = arrange(map, need, left, last);
  const { plan } = got;
  const all = [...plan.nodes.values()];
  const [x0, x1] = [Math.min(...all.map((o) => o.x - o.l)), Math.max(...all.map((o) => o.x + o.r))];
  // (whoever is at a step is whole too)
  const far = (o: Node) => Math.max(o.d / 2 + o.words, o.big ? tallAt(0.5) * o.k ** 0.8 : 0);
  const [z0, z1] = [Math.min(...all.map((o) => o.z - far(o))), Math.max(...all.map((o) => o.z + o.d / 2 + o.under))];
  const s = Math.min(mw / (x1 - x0), mh / ((z1 - z0) * SEEN), LARGEST);
  const [cw, cd, gap] = [crew.w / s, crew.h / (s * SEEN), (2 * MARGIN) / s];
  const wide = beside ? x1 - x0 + gap + cw : Math.max(x1 - x0, cw);
  const d = beside ? Math.max(z1 - z0, cd) : z1 - z0 + cd;
  const dx = beside ? -wide / 2 - x0 : -(x0 + x1) / 2;
  const dz = beside ? -(z0 + z1) / 2 : -d / 2 - z0;
  return {
    ...got,
    alone: plan,
    plan: {
      ...plan,
      nodes: new Map([...plan.nodes].map(([id, o]) => [id, { ...o, x: o.x + dx, z: o.z + dz }])),
      ways: new Map([...plan.ways].map(([key, way]) => [key, way.map(([x, z]): Point => [x + dx, z + dz])])),
      ...{ w: wide, d, front: d / 2 },
      crew: beside ? crew.at(s, (wide - cw) / 2, -cd / 2) : crew.at(s, 0, d / 2 - cd),
    },
  };
}

/** How a thread's map was laid out: the next one starts from it. */
export interface Before {
  plan: Plan;
  /** The same map as it was before people at no step were put beside it. */
  alone?: Plan;
  plate: number;
  /** The words of its steps are under their plates. */
  below: boolean;
  /** They have no room of their own: a very low panel has figures side by side instead. */
  bare: boolean;
  /** Pixels for one unit of the floor. */
  s: number;
  spare: number;
}

/**
 * Of all sizes and scales that fit the panel the one with the largest plates and with rows in one piece. As long as what
 * is there still fits the way it was laid out `before`, it stays that way. `need`: the room
 * for the words by the steps that have some.
 */
export function arrange(map: Route, need: Need, size: Panel, last?: Before): Before {
  // Reopening a project gives every room a fresh map. Remember which scale
  // won the search for the same graph and measured labels. Always build the
  // winning layout with this room's own IDs and paths.
  if (last || map.steps.size > LARGE) return fitMap(map, need, size, last);
  const ids = [...map.steps.keys()];
  const index = (id: number) => ids.indexOf(id);
  const measured = ids.map(() => new Map<number, ReturnType<Need>>());
  const measure: Need = (id, width) => {
    const widths = measured[index(id)];
    if (!widths.has(width)) widths.set(width, need(id, width));
    return widths.get(width);
  };
  const steps = [...map.steps.values()].map(({ id, is, rank, waits }) => [
    id === PAST,
    is,
    rank,
    waits.map(index),
    measure(id, BROAD),
  ]);
  const links = map.ways.map(({ a, b, hot }) => [index(a), index(b), hot]);
  const key = JSON.stringify([size, map.goal, map.met, steps, links]);
  const saved = fits.get(key);
  if (saved && matches(saved.measured, ids, measure)) return fitMap(map, measure, size, undefined, saved);
  const fit = fitMap(map, measure, size);
  if (!saved && fits.size >= 32) fits.delete(fits.keys().next().value!);
  const { s, plate, below, bare, spare } = fit;
  fits.set(key, { measured, s, plate, below, bare, spare });
  return fit;
}

type Measurements = Map<number, ReturnType<Need>>[];
const fits = new Map<string, Omit<Before, "plan" | "alone"> & { measured: Measurements }>();
function matches(measured: Measurements, ids: number[], need: Need) {
  for (const [i, widths] of measured.entries())
    for (const [width, old] of widths) {
      const next = need(ids[i], width);
      if (old?.w !== next?.w || old?.h !== next?.h) return false;
    }
  return true;
}

function fitMap(map: Route, need: Need, size: Panel, last?: Before, saved?: Omit<Before, "plan" | "alone">): Before {
  // (steps that are gone, not just finished, leave a hole: what is left is laid out as if it were new)
  // (so is what comes back out of the stone when a finished one is opened again: it had no place)
  const here = (id: number) => id === GOAL || (id === PAST && map.old.size > 0) || map.steps.has(id) || map.old.has(id);
  const before =
    last && [...last.plan.nodes.keys()].every(here) ? { ...last, plan: last.alone ?? last.plan } : undefined;
  const [w, h] = [size.w - 2 * MARGIN, size.h - size.top - size.low];
  const low = size.h < 420;
  const long = (at: Plan) => (low ? at.front + at.d / 2 : at.d);
  // (the near end is seen larger than the middle)
  const scale = (at: Plan) => Math.min(w / (at.w * 1.04), h / (long(at) * SEEN * 1.08), LARGEST);
  const none: Need = () => undefined;
  const lay = (
    [plate, below, bare]: readonly [number, boolean, boolean],
    s: number,
    spare = 0,
    was?: Kept,
    rank?: Map<number, number>,
  ) =>
    place(
      map,
      bare ? none : need,
      size.text ?? 1,
      plate,
      w / s,
      (1.06 * (size.text ?? 1)) / s,
      spare,
      low,
      below,
      was,
      rank ?? was?.rank,
    );
  if (saved) {
    const { plate, below, bare, s, spare } = saved;
    return { plan: lay([plate, below, bare], s, spare), plate, below, bare, s, spare };
  }
  // (a panel with height to spare gives it to the paths)
  const more = (at: Plan, s: number) => {
    const spare = h / (s * SEEN * 1.08) - long(at);
    return spare > 10 && map.goal ? spare : 0;
  };
  if (before) {
    const { plate, below, bare, s, plan } = before;
    const way = [plate, below, bare] as const;
    const got = Math.min(s, scale(plan));
    let { spare } = before;
    let at = lay(way, s, spare, plan.kept);
    if (scale(at) < got * 0.98 && spare) {
      spare = more(lay(way, s, 0, plan.kept), s);
      at = lay(way, s, spare, plan.kept);
    }
    // (much more room than it takes, or less, is a new layout; what is where in its rows stays known)
    if (at.split <= plan.split && scale(at) > got * 0.93 && (scale(at) < s * 1.5 || at.air * s > 0.8 * ENOUGH))
      return { plan: at, plate, below, bare, s, spare };
  }
  const was = before?.plan.kept;
  const search = (rank?: Map<number, number>) => {
    let best: { at: Plan; s: number; got: number; way: readonly [number, boolean, boolean]; cost: number } | undefined;
    for (const way of SIZES.flatMap((k) => [
      [k, false, false] as const,
      [k, true, false] as const,
      ...(h < 200 ? [[k, false, true] as const] : []),
    ]))
      for (let s = 1.1; s > 0.3; s *= 0.86) {
        const at = lay(way, s, 0, undefined, rank);
        const got = scale(at);
        // (what does not fit at this scale is seen smaller than it was meant to be)
        const seen = at.air * Math.min(s, got);
        const cost =
          6 * Math.abs(ENOUGH - seen) +
          2 * at.split +
          30 * Math.max(0, 0.97 - got / s) +
          (way[1] ? 0.2 : 0) +
          (way[2] ? 0.8 : 0);
        if (!best || cost < best.cost - 0.01) best = { at, s, got, way, cost };
      }
    return best!;
  };
  // (the rows it had stay, unless other ones are much better)
  const fresh = search();
  const same =
    was && [...ranked(map, was.rank)].some(([id, row]) => fresh.at.kept.rank.get(id) !== row) && search(was.rank);
  const { way, s, got, at } = same && same.cost < fresh.cost + 2 ? same : fresh;
  // the same order and as near as can be to where it was, at the new scale
  const k = before ? before.s / s : 1;
  const kept = was && {
    x: new Map([...was.x].map(([id, x]) => [id, x * k])),
    rank: at.kept.rank,
    rows: new Map(),
    box: at.kept.box,
  };
  const spare = more(at, Math.min(s, got));
  const plan = kept || spare ? lay(way, s, spare, kept) : at;
  const [plate, below, bare] = way;
  return { plan, plate, below, bare, s, spare };
}
