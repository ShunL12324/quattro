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
}

/**
 * The states, the links in use, and the chain that holds up the goal. `steps` is what is drawn: with the older finished
 * ones folded into one, unless `open`; `total` and `done` count them all.
 */
export function routeOf(jobs: Job[], goal: boolean, open = false): Route {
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
  const old = work.filter((id) => finished(id) && (total > LARGE || next.get(id)!.every(finished)));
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
    if (ends && last) way(s.id, GOAL);
  }
  return { steps, ways, holds, done, total, old: new Set(old.length > 1 ? old : []), open, goal: ends };
}

/** What a panel leaves for the map, in pixels: beside it, and above and below it (the head is above). */
export const room = ({ h, text = 1 }: Panel) => ({ side: 12, top: (h < 420 ? 66 : 96) * text, low: h < 420 ? 8 : 16 });
export interface Panel {
  w: number;
  h: number;
  /** The app's text size: 1 is its usual one. */
  text?: number;
}
/** How much of a length into the depth is seen. */
const SEEN = Math.sin(PITCH);

const FRONT = new Set<Is | undefined>(["run", "bad", "ask", "handed", "free"]);
const [LANE, SIDE, TRACK] = [16, 8, 18];
// What gives way, the further the less room there is: names of finished steps, the size of the plates, and only then the
// names of waiting steps, those furthest from the front first.
interface Level {
  done: boolean;
  /** Waiting steps are named up to this far from the front. */
  waits: number;
  size: number;
  few?: boolean;
}
const LEVELS: Level[] = [
  { done: true, waits: 99, size: 1 },
  { done: false, waits: 99, size: 1 },
  { done: false, waits: 99, size: 0.8 },
  { done: false, waits: 2, size: 0.8 },
  { done: false, waits: 1, size: 0.8 },
  { done: false, waits: 0, size: 0.8 },
  { done: false, waits: 0, size: 0.8, few: true },
];

/** A step, the goal, or a lane: the place of a long path in a row it passes. */
export interface Node {
  /** NaN: a lane. */
  id: number;
  /** What it is remembered by. */
  key: string;
  k: number;
  w: number;
  d: number;
  named: boolean;
  big: boolean;
  lane: boolean;
  /** How deep its words are, and how much larger they look there. */
  words: number;
  far: number;
  x: number;
  z: number;
  /** What it takes left and right of its path. */
  l: number;
  r: number;
  up: Node[];
  down: Node[];
  i: number;
  want: number;
  /** How far its words may go on. */
  wide: number;
  port: Map<Node, number>;
  text: number;
  turn?: number;
}
export interface Plan {
  nodes: Map<number, Node>;
  ways: Map<string, Point[]>;
  few: boolean;
  w: number;
  d: number;
  /** The near end of what there is to do now: a low panel shows from there to the goal. */
  front: number;
  low: boolean;
  /** How many rows had to become two. */
  split: number;
  /** What the next one keeps. */
  kept: Kept;
}
interface Kept {
  x: Map<string, number>;
  /** The row of each step. */
  rank: Map<number, number>;
  /** By row: how deep it was with its words, and how many turns lay before it. */
  rows: Map<string, { deep: number; words: number; small: boolean; most: number }>;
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
 * it (its words are at the right). z towards the viewer; the goal is the far end. `u`: units of the floor for one pixel.
 */
function place(
  map: Route,
  need: Map<number, number>,
  L: Level,
  W: number,
  u: number,
  spare: number,
  low: boolean,
  was?: Kept,
  rowsBefore = was?.rank,
): Plan {
  const { steps, ways: edges } = map;
  // how far a waiting step is from the front
  const off = (s: Step): number => (s.is === "wait" ? 1 + Math.max(0, ...s.waits.map((id) => off(steps.get(id)!))) : 0);
  const line = (15 * u) / SEEN;
  // plates are measured in pixels: a map seen from further off does not make them smaller
  const big = Math.min(2.4, Math.max(1, u * 0.95));
  const blank = (id: number, key: string): Node => ({
    ...{
      id,
      key,
      k: 1,
      w: LANE,
      d: 0,
      named: false,
      big: false,
      lane: false,
      words: 0,
      far: 1,
      x: 0,
      z: 0,
      l: 0,
      r: 0,
    },
    ...{ up: [], down: [], i: 0, want: 0, wide: 0, port: new Map<Node, number>(), text: 0 },
  });
  const make = (id: number): Node => {
    if (id === GOAL) {
      const k = (L.few ? 0.6 : 0.8) * big;
      return { ...blank(id, "goal"), k, w: 104 * k, d: 104 * k, named: true };
    }
    const s = steps.get(id)!;
    const [front, done] = [FRONT.has(s.is), s.is === "done"];
    const named = id === PAST || (done ? L.done : off(s) + (s.is === "free" ? 1 : 0) <= L.waits);
    const k = done
      ? (id === PAST ? 0.55 : named ? 0.46 : 0.34) * Math.sqrt(big)
      : named
        ? L.size * big * (front ? 1 : 0.8)
        : 0.34 * Math.sqrt(big);
    const lines = !named || done ? 0 : need.has(id) ? (L.few && s.is === "run" ? 3 : 4) : 2;
    return {
      ...blank(id, String(id)),
      k,
      w: 106 * k,
      d: 60 * k,
      named,
      big: named && !done,
      // (the words of a finished one stand beside it)
      words: lines ? lines * line + 20 * u : named ? Math.max(0, 1.1 * line - 60 * k) : 0,
    };
  };
  const nodes = new Map<number, Node>();
  for (const id of steps.keys()) nodes.set(id, make(id));
  const least = (n: Node) => {
    if (n.id === PAST) return n.w + 76 * u;
    if (!n.big) return n.named ? 112 : n.w + 2;
    const s = steps.get(n.id)!;
    // (the words stand right of where the paths come in)
    const beside = Math.min(8.5 * (s.waits.length - 1), 22 * n.k);
    const words = need.get(n.id);
    return Math.min(W, Math.max(n.w, 19 * n.k + (words ? words + 16 : 86) * u * n.far + Math.max(0, beside)));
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
    n.words *= n.far;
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
        // (to the goal those of one row go together)
        const key = `${e.b === GOAL ? `goal ${names[start]}` : e.a}@${names[r]}`;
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
  // what a row has to spare goes to its words
  for (const r of grid) {
    const named = r.filter((n) => n.named && n.id !== GOAL);
    const used = r.reduce((a, n) => a + (n.lane ? LANE : least(n)) + SIDE, -SIDE);
    const more = named.length ? Math.max(0, Math.min(map.goal ? 60 : 0, (W - used) / named.length)) : 0;
    for (const n of r) {
      n.l = n.big ? n.w / 2 - 34 * n.k : n.w / 2;
      n.r =
        n.id === PAST
          ? least(n) - n.l
          : n.named && n.id !== GOAL
            ? Math.max(n.big ? n.w / 2 + 34 * n.k : 0, least(n) + more - n.l)
            : n.w / 2;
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
  const crossings = () => {
    let c = 0;
    for (const r of grid) {
      const lines = r.flatMap((n) => n.up.map((o) => [n.i, o.i]));
      for (let i = 0; i < lines.length; i++)
        for (let j = 0; j < i; j++) if ((lines[i][0] - lines[j][0]) * (lines[i][1] - lines[j][1]) < 0) c++;
    }
    return c;
  };
  let best = Infinity;
  let found = grid;
  for (let turn = 0; !was && turn < 30; turn++) {
    const down = turn % 2 === 0;
    for (const r of down ? grid : [...grid].reverse()) {
      for (const n of r) {
        const by = down ? n.down : n.up;
        n.want = by.length ? mean(by, "i") : n.i;
      }
      r.sort((a, b) => a.want - b.want);
      r.forEach((n, i) => (n.i = i - (r.length - 1) / 2));
    }
    const c = crossings();
    if (c < best) [best, found] = [c, grid.map((r) => [...r])];
  }
  found.forEach((r, i) => (grid[i] = r));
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
  for (let turn = 0; !was && turn < 60; turn++)
    for (const r of turn % 2 ? [...grid].reverse() : grid) {
      for (const n of r) {
        const by = turn > 44 ? [...n.up, ...n.down] : turn % 2 ? n.up : n.down;
        // (a long path is to be straight before anything else)
        const straight = n.lane ? by.filter((o) => o.lane) : [];
        n.want = by.length ? mean(straight.length ? straight : by, "x") : n.x;
      }
      spread(r);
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
  // words go on to whatever is next in their row
  for (const r of grid)
    r.forEach((n, i) => {
      const next = r[i + 1];
      n.wide = (next ? next.x - next.l - 6 : Math.max(W / 2, n.x + n.r)) - n.x;
    });
  // where the paths come in, side by side; one that comes straight stays straight
  for (const r of grid)
    for (const n of r) {
      const from = [...n.down].sort((a, b) => a.x - b.x);
      const wide = n.id === GOAL ? 56 * n.k : n.big ? 44 * n.k : n.w * 0.7;
      const step = from.length > 1 ? Math.min(17, wide / (from.length - 1)) : 0;
      const same = from.findIndex((o) => Math.abs(o.x - n.x) < 4);
      const mid = same < 0 || n.id === GOAL || !n.big ? (from.length - 1) / 2 : same;
      n.port = new Map(from.map((o, i): [Node, number] => [o, n.lane ? n.x : n.x + (i - mid) * step]));
      n.text = Math.max(0, ...from.map((_, i) => (i - mid) * step));
    }
  // the turns of each gap: every one that lies beside or over another gets a height of its own
  const turns = grid.slice(0, -1).map((r) => {
    // (those that go on in the same lane turn together)
    const groups = new Map<Node, { ns: Node[]; f: number[]; t: number[] }>();
    for (const n of r) {
      const t = n.up.map((o) => o.port.get(n)!);
      if (!t.some((x) => Math.abs(x - n.x) > 1)) continue;
      const key = n.up.length === 1 && n.up[0].lane ? n.up[0] : n;
      const g = groups.get(key) ?? { ns: [], f: [], t };
      groups.set(key, g);
      g.ns.push(n);
      g.f.push(n.x);
    }
    const all = [...groups.values()].map((g) => ({
      ...g,
      h: 0,
      a: Math.min(...g.f, ...g.t),
      b: Math.max(...g.f, ...g.t),
    }));
    type Turn = (typeof all)[number];
    const inside = (x: number, o: Turn) => x > o.a + 2 && x < o.b - 2;
    // what it costs when `p` turns before `q`
    const cost = (p: Turn, q: Turn) =>
      q.f.filter((x) => inside(x, p)).length +
      p.t.filter((x) => inside(x, q)).length +
      (p.t.some((x) => q.f.some((f) => Math.abs(x - f) < 12)) ? 20 : 0);
    let turned = true;
    all.sort((p, q) => cost(p, q) - cost(q, p));
    for (let i = 0; turned && i < 20; i++) {
      turned = false;
      for (let j = 1; j < all.length; j++)
        if (cost(all[j - 1], all[j]) > cost(all[j], all[j - 1])) {
          [all[j - 1], all[j]] = [all[j], all[j - 1]];
          turned = true;
        }
    }
    let most = 0;
    all.forEach((q, i) => {
      q.h = 1 + Math.max(0, ...all.slice(0, i).map((p) => (p.a < q.b + 14 && q.a < p.b + 14 ? p.h : 0)));
      most = Math.max(most, q.h);
    });
    return { all, most };
  });
  // the rows, from the viewer to the goal
  // (a row stays as deep as it was: what finishes in it moves nothing)
  const kept: Kept = { x: new Map(), rank, rows: new Map(), box: [0, 0] };
  const deep = grid.map((r) => Math.max(0, ...r.map((n) => n.d)));
  const words = grid.map((r) => Math.max(0, ...r.map((n) => n.words)));
  const small = grid.map((r) => r.every((n) => n.lane || !n.named));
  grid.forEach((r, i) => {
    const old = was?.rows.get(names[i]);
    if (old) {
      deep[i] = Math.max(deep[i], old.deep);
      words[i] = Math.max(words[i], old.words);
      small[i] &&= old.small;
      if (i) turns[i - 1].most = Math.max(turns[i - 1].most, old.most);
    }
    kept.rows.set(names[i], { deep: deep[i], words: words[i], small: small[i], most: i ? turns[i - 1].most : 0 });
    for (const n of r) kept.x.set(n.key, n.x);
  });
  const share = turns.map((_, i) => (small[i] && small[i + 1] ? 0.25 : 1));
  const parts = share.reduce((a, b) => a + b, 0);
  let z = 0;
  grid.forEach((r, i) => {
    if (i) {
      const { most, all } = turns[i - 1];
      const free = (small[i] && small[i - 1] ? 8 : 16) + Math.min(70 * u, (spare * share[i - 1]) / parts);
      const back = z - deep[i - 1] / 2;
      z = back - most * TRACK - free - words[i] - deep[i] / 2;
      // (the turns are in the middle of what is free of words)
      for (const q of all) for (const n of q.ns) n.turn = back - free / 2 - (q.h - 0.5) * TRACK;
    }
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
      const [a, b] = [line[i - 1], line[i]];
      const x = b.port.get(a)!;
      const at = b.lane ? b.x : x;
      if (Math.abs(at - p[p.length - 1][0]) > 1) p.push([p[p.length - 1][0], a.turn!], [at, a.turn!]);
      if (i === joins) {
        p.push([at, (a.turn ?? b.z + 24) - 24]);
        break;
      }
      if (i === line.length - 1) p.push([at, b.z + b.d / 2 + (b.id === GOAL ? 8 : 4)]);
    }
    ways.set(e.key, p);
  }
  const every = grid.flat();
  if (!every.length) return { nodes, ways, few: false, w: 160, d: 80, front: 40, split: 0, low, kept };
  const x0 = Math.min(...every.map((n) => n.x - n.l), was?.box[0] ?? Infinity);
  const x1 = Math.max(...every.map((n) => n.x + n.r), was?.box[1] ?? -Infinity);
  kept.box = [x0, x1];
  const [z0, z1] = [z - deep[deep.length - 1] / 2, deep[0] / 2 + words[0]];
  // where the work is: a low panel shows from there to the goal
  const first = grid.findIndex((r) => r.some((n) => FRONT.has(steps.get(n.id)?.is) && n.id !== GOAL));
  const front = first > 0 ? grid[first][0].z + deep[first] / 2 + words[first] + 18 : z1;
  const [cx, cz] = [(x0 + x1) / 2, (z0 + z1) / 2];
  for (const n of nodes.values()) {
    n.x -= cx;
    n.z -= cz;
  }
  for (const p of ways.values()) for (const c of p) [c[0], c[1]] = [c[0] - cx, c[1] - cz];
  return {
    nodes,
    ways,
    few: !!L.few,
    w: x1 - x0,
    d: z1 - z0,
    split: split.length - rows.length - (map.goal ? 1 : 0),
    low,
    kept,
    front: Math.max(z0 + 80, front - cz),
  };
}

/** How a thread's map was laid out: the next one starts from it. */
export interface Before {
  plan: Plan;
  L: Level;
  /** Pixels for one unit of the floor. */
  s: number;
  spare: number;
}

/**
 * Of all levels and scales that fit the panel the one that keeps most: names, rows in one piece, size. As long as what
 * is there still fits the way it was laid out `before`, it stays that way. `need`: pixels for the names that are to be
 * whole, in two lines.
 */
export function arrange(map: Route, need: Map<number, number>, size: Panel, before?: Before): Before {
  const R = room(size);
  const [w, h] = [size.w - 2 * R.side, size.h - R.top - R.low];
  const low = size.h < 420;
  const long = (at: Plan) => (low ? at.front + at.d / 2 : at.d);
  // (the near end is seen larger than the middle)
  const scale = (at: Plan) => Math.min(w / (at.w * 1.04), h / (long(at) * SEEN * 1.08), 1.25);
  const lay = (L: Level, s: number, spare = 0, was?: Kept, rank?: Map<number, number>) =>
    place(map, need, L, w / s, (1.06 * (size.text ?? 1)) / s, spare, low, was, rank ?? was?.rank);
  // (a panel with height to spare gives it to the paths)
  const more = (at: Plan, s: number) => {
    const spare = h / (s * SEEN * 1.08) - long(at);
    return spare > 10 && map.goal ? spare : 0;
  };
  if (before) {
    const { L, s, plan } = before;
    let { spare } = before;
    let at = lay(L, s, spare, plan.kept);
    if (scale(at) < Math.min(s, scale(plan)) * 0.98 && spare) {
      spare = more(lay(L, s, 0, plan.kept), s);
      at = lay(L, s, spare, plan.kept);
    }
    // (much more room than it takes, or less, is a new layout; what is where in its rows stays known)
    if (at.split <= plan.split && scale(at) > s * 0.93 && scale(at) < s * 1.5) return { plan: at, L, s, spare };
  }
  const was = before?.plan.kept;
  const search = (rank?: Map<number, number>) => {
    let best: { at: Plan; s: number; got: number; L: Level; cost: number } | undefined;
    LEVELS.forEach((L, i) => {
      // (names of finished steps are for short maps)
      if (L.done && map.steps.size > 12) return;
      for (let s = 1.1; s > 0.2; s *= 0.9) {
        if (best && i + 2 * (1 - s) >= best.cost) break;
        const at = lay(L, s, 0, undefined, rank);
        const got = scale(at);
        // (what does not fit at this scale is seen smaller than it was meant to be)
        const cost = i + 2 * at.split + 2 * (1 - s) + 30 * Math.max(0, 0.97 - got / s);
        if (!best || cost < best.cost) best = { at, s, got, L, cost };
      }
    });
    return best!;
  };
  // (the rows it had stay, unless other ones are much better)
  const fresh = search();
  const same = was && search(was.rank);
  const { L, s, got, at } = same && same.cost < fresh.cost + 2 ? same : fresh;
  // the same order and as near as can be to where it was, at the new scale
  const k = before ? before.s / s : 1;
  const kept = was && {
    x: new Map([...was.x].map(([id, x]) => [id, x * k])),
    rank: at.kept.rank,
    rows: new Map(),
    box: at.kept.box,
  };
  const spare = more(at, Math.min(s, got));
  const plan = kept || spare ? lay(L, s, spare, kept) : at;
  return { plan, L, s, spare };
}
