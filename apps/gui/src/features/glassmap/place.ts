// Where everything stands on the map, in its own pixels: it is as large as it has to be, and the panel shows a part of it.
// Both ways of drawing use these places.
import type { NodeId, Plan } from "./plan";

/** A card by its middle from the left, its top, and its size. */
export interface Spot {
  x: number;
  y: number;
  w: number;
  h: number;
  /** How much of it is there: 1, and on its way in or out less. */
  seen: number;
}
export type Spots = ReadonlyMap<NodeId, Spot>;

export const CARD_WIDTH = 210;
/** Between two cards side by side, and from one to the next below it. */
const GAP = { side: 42, down: 64, done: 46 };
/** A card stands up to so much lower than its place in a table, and so much to one side: not too straight. */
const LOOSE = { down: 28, side: 17 };
const MARGIN = 26;
/** The folded line: where its middle is, and the half of its height that lines keep away from. */
const FOLD = { y: 38, half: 17, width: 190 };
const TOP = 30;
/** From the lowest card to the goal; on a wide map its lines have a long way to the side. */
const TO_GOAL = { least: 62, most: 112 };

/** Always the same for the same task. */
const looseOf = (id: number): { down: number; side: number } => {
  const n = Math.imul(id, 2654435761) >>> 0;
  return { down: n % (LOOSE.down + 1), side: ((n >>> 9) % (2 * LOOSE.side + 1)) - LOOSE.side };
};

/** Wished places moved apart until every card has its room: as little as possible, to both sides alike. */
function apart(wished: readonly number[], pitch: number): number[] {
  const right = [...wished];
  for (let i = 1; i < right.length; i++) right[i] = Math.max(right[i], right[i - 1] + pitch);
  const left = [...wished];
  for (let i = left.length - 2; i >= 0; i--) left[i] = Math.min(left[i], left[i + 1] - pitch);
  return wished.map((_, i) => (left[i] + right[i]) / 2);
}

/** Every card below the middle of what it follows, and above the middle of what follows it. */
function across(plan: Plan): Map<number, number> {
  const pitch = CARD_WIDTH + GAP.side;
  const xs = new Map<number, number>();
  const into = new Map<number, number[]>();
  const out = new Map<number, number[]>();
  for (const { from, to } of plan.links) {
    if (typeof from !== "number" || typeof to !== "number") continue;
    into.set(to, [...(into.get(to) ?? []), from]);
    out.set(from, [...(out.get(from) ?? []), to]);
  }
  const middle = (ids: readonly number[] | undefined) => {
    const known = (ids ?? []).map((id) => xs.get(id)).filter((x) => x !== undefined);
    return known.length ? known.reduce((a, b) => a + b, 0) / known.length : undefined;
  };
  const settle = (ids: readonly number[], wish: (id: number) => number | undefined) => {
    const wished = ids
      .map((id, i): [number, number] => [id, wish(id) ?? xs.get(id) ?? (i - (ids.length - 1) / 2) * pitch])
      .sort((a, b) => a[1] - b[1]);
    const placed = apart(
      wished.map(([, x]) => x),
      pitch,
    );
    wished.forEach(([id], i) => xs.set(id, placed[i]));
  };
  for (const { ids } of plan.ranks) settle(ids, (id) => middle(into.get(id)));
  for (let turn = 0; turn < 3; turn++) {
    for (const { ids } of [...plan.ranks].reverse()) settle(ids, (id) => middle(out.get(id)));
    for (const { ids } of plan.ranks) settle(ids, (id) => middle(into.get(id)));
  }
  // (a little to one side, as far as the neighbours leave room)
  for (const { ids } of plan.ranks) {
    const row = [...ids].sort((a, b) => xs.get(a)! - xs.get(b)!);
    const moved = row.map((id) => xs.get(id)! + looseOf(id).side);
    apart(moved, pitch).forEach((x, i) => xs.set(row[i], x));
  }
  return xs;
}

/** The size of the map; at its end the last lines meet the goal. */
export interface Frame {
  width: number;
  end: number;
}
export interface Placed {
  spots: Spots;
  frame: Frame;
}

/** `heightOf`: how high the words of a card are. */
export function placeOf(plan: Plan, goal: boolean, heightOf: (id: NodeId) => number): Placed {
  const xs = across(plan);
  const least = Math.min(0, ...xs.values());
  const most = Math.max(0, ...xs.values());
  const width = Math.round(most - least) + CARD_WIDTH + 2 * MARGIN;
  const spots = new Map<NodeId, Spot>();
  const first = plan.ranks[0]?.ids.map((id) => xs.get(id)!) ?? [0];
  const wide = Math.max(...first) - Math.min(...first);
  const begin = plan.done ? FOLD.y + FOLD.half + GAP.done + Math.min(44, wide * 0.08) : TOP;
  const parents = new Map<NodeId, NodeId[]>();
  for (const { from, to } of plan.links) parents.set(to, [...(parents.get(to) ?? []), from]);
  // (nobody stands above anybody who came before)
  let floor = begin;
  for (const { ids, kind } of plan.ranks) {
    const down = kind === "done" ? GAP.done : GAP.down;
    const tops = ids.map((id) => {
      const x = Math.round(xs.get(id)! - least + MARGIN + CARD_WIDTH / 2);
      const over = [...spots].filter(
        ([other, s]) => parents.get(id)?.includes(other) || Math.abs(s.x - x) < CARD_WIDTH + GAP.side - 1,
      );
      const top = Math.max(floor, ...over.map(([, s]) => s.y + s.h + down)) + looseOf(id).down;
      return [id, { x, y: top, w: CARD_WIDTH, h: heightOf(id), seen: 1 }] as const;
    });
    for (const [id, spot] of tops) spots.set(id, spot);
    floor = Math.max(floor, ...tops.map(([, s]) => s.y)) + down / 2;
  }
  if (plan.done) {
    const x = Math.round((Math.min(...first) + Math.max(...first)) / 2 - least + MARGIN + CARD_WIDTH / 2);
    spots.set("done", { x, y: FOLD.y - FOLD.half, w: FOLD.width, h: FOLD.half * 2, seen: 1 });
  }
  const low = Math.max(0, ...[...spots.values()].map((s) => s.y + s.h));
  return { spots, frame: { width, end: Math.round(low + (goal ? Math.min(TO_GOAL.most, Math.max(TO_GOAL.least, width * 0.09)) : MARGIN)) } };
}

/** On the way from one picture to the next, `k` from 0 to 1. Who has no place in one of them comes out of the folded line,
 *  or is just there. */
export function between(was: Placed, next: Placed, k: number, folds: (id: NodeId) => boolean): Placed {
  const [from, to] = [was.spots, next.spots];
  const mix = (a: number, b: number) => a + (b - a) * k;
  const spots = new Map<NodeId, Spot>();
  for (const id of new Set([...from.keys(), ...to.keys()])) {
    const home = (spots: Spots): Spot | undefined => spots.get(id) ?? (folds(id) ? spots.get("done") : undefined);
    const a = home(from) ?? to.get(id)!;
    const b = home(to) ?? a;
    const own = { from: from.get(id) ?? to.get(id)!, to: to.get(id) ?? from.get(id)! };
    // (it comes late and goes early: on the way they would lie on top of each other)
    const seen = mix(from.get(id)?.seen ?? -0.6, to.get(id)?.seen ?? -0.6);
    spots.set(id, {
      x: mix(a.x, b.x),
      y: mix(a.y, b.y),
      w: mix(own.from.w, own.to.w),
      h: mix(own.from.h, own.to.h),
      seen: Math.max(0, seen),
    });
  }
  const frame = { width: mix(was.frame.width, next.frame.width), end: mix(was.frame.end, next.frame.end) };
  return { spots, frame };
}
