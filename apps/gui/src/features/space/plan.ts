// From tasks to a map: which state a step is in, what holds up the goal, and where everything stands. A step's row
// follows from its links alone, and what has a place keeps it: so a step that starts or finishes moves no other one.
import {
  BROAD,
  type Crew,
  FLOOR,
  type Kept,
  LARGEST,
  MARGIN,
  type Need,
  type Node,
  type Panel,
  place,
  type Plan,
  ranked,
  SEEN,
  tallAt,
} from "./plan-place";
import { GOAL, LARGE, PAST, type Route } from "./plan-route";
import type { Point } from "./route";

export { ASIDE, BESIDE, FLOOR, LARGEST, MARGIN, type Need, type Node, type Panel, type Plan } from "./plan-place";
export { GOAL, type Is, PAST, pointsOf, type Route, routeOf, type Step, type Way } from "./plan-route";

/** A plate of the usual size is never seen larger than this. */
const ENOUGH = 0.72;
/** How large the plates are, the largest first that there is room for. */
const SIZES = [1, 0.9, 0.8, 0.7, 0.6];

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

type Measurements = Map<number, ReturnType<Need>>[];
type SavedFit = Omit<Before, "plan" | "alone">;
const fits = new Map<string, SavedFit & { measured: Measurements }>();

function matches(measured: Measurements, ids: number[], need: Need) {
  for (const [i, widths] of measured.entries())
    for (const [width, old] of widths) {
      const next = need(ids[i], width);
      if (old?.w !== next?.w || old?.h !== next?.h) return false;
    }
  return true;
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

function fitMap(map: Route, need: Need, size: Panel, last?: Before, saved?: SavedFit): Before {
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
    rowsBefore?: Map<number, number>,
  ) =>
    place(map, bare ? none : need, {
      text: size.text ?? 1,
      plate,
      width: w / s,
      u: (1.06 * (size.text ?? 1)) / s,
      spare,
      low,
      below,
      was,
      rowsBefore: rowsBefore ?? was?.rank,
    });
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
