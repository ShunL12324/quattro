// Where everything stands on the map, in its own pixels: it is as large as it has to be, and the panel shows a part of it.
// Both ways of drawing use these places.
import { mouthOf } from "./lines";
import type { NodeId, Plan, Rank } from "./plan";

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
/** The last card: a little wider. */
export const GOAL_WIDTH = 264;
/** Between two cards side by side, and from one to the next below it. */
const GAP = { side: 42, down: 64, done: 46 };
/** A card stands up to so much lower than its place in a table, and so much to one side: not too straight. */
const LOOSE = { down: 28, side: 17 };
const MARGIN = 26;
/** The folded line: where its middle is, and the half of its height that lines keep away from. */
const FOLD = { y: 38, half: 17, width: 190 };
const TOP = 30;
/** On a wide map the lines to the goal have a long way to the side: so much further down it stands at most. */
const TO_GOAL = 90;
/** The further to the side a line has to go, the more room it gets to go down. */
const WIDER = { share: 0.06, most: 40 };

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
  const settle = (ids: readonly number[], of: Map<number, number[]>) => {
    const wished = ids
      .map((id, i): [number, number] => [id, middle(of.get(id)) ?? xs.get(id) ?? (i - (ids.length - 1) / 2) * pitch])
      .sort((a, b) => a[1] - b[1]);
    const placed = apart(
      wished.map(([, x]) => x),
      pitch,
    );
    wished.forEach(([id], i) => xs.set(id, placed[i]));
  };
  // (what is finished finds its place above the rest, which stays as it was while nobody had unfolded it)
  for (const kind of ["open", "done"] satisfies Rank["kind"][]) {
    const ranks = plan.ranks.filter((rank) => rank.kind === kind);
    const upwards = [...ranks].reverse();
    if (kind === "done") for (const { ids } of upwards) settle(ids, out);
    else for (const { ids } of ranks) settle(ids, into);
    for (let turn = 0; turn < 3; turn++) {
      for (const { ids } of kind === "done" ? ranks : upwards) settle(ids, kind === "done" ? into : out);
      for (const { ids } of kind === "done" ? upwards : ranks) settle(ids, kind === "done" ? out : into);
    }
  }
  // (a little to one side, as far as the neighbours leave room)
  for (const { ids } of plan.ranks) {
    const row = [...ids].sort((a, b) => xs.get(a)! - xs.get(b)!);
    const moved = row.map((id) => xs.get(id)! + looseOf(id).side);
    apart(moved, pitch).forEach((x, i) => xs.set(row[i], x));
  }
  return xs;
}

/** The size of the map. */
export interface Frame {
  width: number;
  end: number;
}
export interface Placed {
  spots: Spots;
  frame: Frame;
}

/** When the whole map is lower than the panel, its lines get longer, each by so much at most. */
const LONGER = 110;

/** `heightOf`: how high the words of a card are; `free`: how much of the map the panel can show at once. */
export function placeOf(plan: Plan, goal: boolean, heightOf: (id: NodeId) => number, free: number): Placed {
  const least = placedWith(plan, goal, heightOf, 0);
  const more = Math.min(LONGER, Math.floor((free - least.frame.end) / (plan.ranks.length + 1)));
  return goal && more > 0 ? placedWith(plan, goal, heightOf, more) : least;
}

function placedWith(plan: Plan, goal: boolean, heightOf: (id: NodeId) => number, more: number): Placed {
  const xs = across(plan);
  const most = Math.max(0, ...xs.values());
  const reach = Math.round(most - Math.min(0, ...xs.values())) + CARD_WIDTH;
  const width = Math.max(reach, goal ? GOAL_WIDTH : 0) + 2 * MARGIN;
  const least = Math.min(0, ...xs.values()) - Math.round((width - 2 * MARGIN - reach) / 2);
  const spots = new Map<NodeId, Spot>();
  const first = plan.ranks[0]?.ids.map((id) => xs.get(id)!) ?? [0];
  const wide = Math.max(...first) - Math.min(...first);
  const begin = plan.done ? FOLD.y + FOLD.half + GAP.done + more + Math.min(44, wide * 0.08) : TOP + more / 2;
  const parents = new Map<NodeId, NodeId[]>();
  for (const { from, to } of plan.links) parents.set(to, [...(parents.get(to) ?? []), from]);
  // (nobody stands above anybody who came before)
  let floor = begin;
  for (const { ids, kind } of plan.ranks) {
    const down = (kind === "done" ? GAP.done : GAP.down) + more;
    const tops = ids.map((id) => {
      const x = Math.round(xs.get(id)! - least + MARGIN + CARD_WIDTH / 2);
      const over = [...spots].filter(
        ([other, s]) => parents.get(id)?.includes(other) || Math.abs(s.x - x) < CARD_WIDTH + GAP.side - 1,
      );
      const far = Math.max(
        0,
        ...over.filter(([other]) => parents.get(id)?.includes(other)).map(([, s]) => Math.abs(s.x - x)),
      );
      const room = down + Math.min(WIDER.most, far * WIDER.share);
      const top = Math.round(Math.max(floor, ...over.map(([, s]) => s.y + s.h + room)) + looseOf(id).down);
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
  const last = parents.get("goal") ?? [];
  if (!goal) return { spots, frame: { width, end: low + MARGIN } };
  // (the last card: what nobody waits for runs into it)
  const aside = last.map((id) => spots.get(id)!.x);
  const wider = last.length ? Math.max(...aside) - Math.min(...aside) : 0;
  const y = last.length ? Math.round(low + GAP.down + more + Math.min(TO_GOAL, wider * 0.13)) : TOP;
  const edge = MARGIN + GOAL_WIDTH / 2;
  const x = last.length ? mouthOf(plan, spots, y, edge, width - edge) : width / 2;
  const spot = { x: Math.round(x), y, w: GOAL_WIDTH, h: heightOf("goal"), seen: 1 };
  spots.set("goal", spot);
  return { spots, frame: { width, end: spot.y + spot.h + MARGIN } };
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
  const [f, g] = [was.frame, next.frame];
  const frame = { width: mix(f.width, g.width), end: mix(f.end, g.end) };
  return { spots, frame };
}
