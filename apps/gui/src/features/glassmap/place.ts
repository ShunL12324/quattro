// Where everything stands, in the pixels of the panel. Both ways of drawing use these places: the plain one as they
// are, the glass one so that a card is seen exactly there.
import type { NodeId, Plan, Row } from "./plan";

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
export type Point = readonly [x: number, y: number];
export interface Line {
  key: string;
  past: boolean;
  seen: number;
  /** Where it begins, where it goes straight through between two cards, and where it ends. */
  through: Point[];
}
export interface Columns {
  count: number;
  /** How wide a card is, and how far it is to the next. */
  card: number;
  pitch: number;
  goal: number;
}

const MARGIN = 18;
const GAP = 12;
const CARD = { narrowest: 168, widest: 260, alone: 420 };
/** A folded line: how high its words stand, and the half of its height that lines keep away from. */
const FOLD = { top: 41, half: 17, width: 150 };
/** From the bottom of one row to the top of the next. */
const SPACE = {
  first: 28,
  done: 12,
  fold: 50,
  afterDone: 48,
  later: 55,
  laterLater: 40,
  goal: 64,
  toFold: 42,
  foldGoal: 53,
};
const FILES = { above: 20, height: 32, below: 24 };

export function columnsOf(width: number): Columns {
  const room = width - 2 * MARGIN;
  const count = Math.max(1, Math.min(3, Math.floor((room + GAP) / (CARD.narrowest + GAP))));
  const card = Math.min(count > 1 ? CARD.widest : CARD.alone, Math.floor((room - (count - 1) * GAP) / count));
  return { count, card, pitch: card + GAP, goal: Math.min(420, room) };
}

const spaceBefore = (row: Row, before: Row | undefined): number => {
  if (!before) return SPACE.first;
  if (row.kind === "fold") return SPACE.toFold;
  if (before.kind === "fold") return before.ids[0] === "done" ? SPACE.fold : SPACE.foldGoal;
  if (row.kind === "goal") return SPACE.goal;
  if (row.kind === "done") return SPACE.done;
  if (before.kind === "done") return SPACE.afterDone;
  return before.kind === "later" ? SPACE.laterLater : SPACE.later;
};

/** Wished places moved apart until every card has its room: as little as possible, to both sides alike. */
function apart(wished: readonly number[], pitch: number, low: number, high: number): number[] {
  const right = [...wished];
  right.forEach((_, i) => (right[i] = Math.max(right[i], i ? right[i - 1] + pitch : low)));
  const left = [...wished];
  for (let i = left.length - 1; i >= 0; i--)
    left[i] = Math.min(left[i], i < left.length - 1 ? left[i + 1] - pitch : high);
  const last = wished.length - 1;
  return wished.map((_, i) => Math.min(high - (last - i) * pitch, Math.max(low + i * pitch, (left[i] + right[i]) / 2)));
}

/** A row's cards below those that lead to them. */
function across(row: Row, plan: Plan, spots: Spots, columns: Columns, width: number): [NodeId, number][] {
  const even = row.ids.map((_, i) => width / 2 + (i - (row.ids.length - 1) / 2) * columns.pitch);
  if (row.kind === "open") return row.ids.map((id, i) => [id, even[i]]);
  const wished = row.ids.map((id, i): [NodeId, number] => {
    const over = plan.links.filter((l) => l.to === id && l.from !== "done").map((l) => spots.get(l.from)?.x);
    const known = over.filter((x) => x !== undefined);
    return [id, known.length ? known.reduce((a, b) => a + b, 0) / known.length : even[i]];
  });
  wished.sort((a, b) => a[1] - b[1]);
  const half = ((columns.count - 1) / 2) * columns.pitch;
  const xs = apart(
    wished.map(([, x]) => x),
    columns.pitch,
    width / 2 - half,
    width / 2 + half,
  );
  return wished.map(([id], i) => [id, xs[i]]);
}

export interface Placed {
  spots: Spots;
  height: number;
  /** Where the row with the files begins. */
  files: number;
}

/** `heightOf`: how high the words of a card are. */
export function placeOf(
  plan: Plan,
  columns: Columns,
  width: number,
  least: number,
  heightOf: (id: NodeId) => number,
  files: boolean,
): Placed {
  const spots = new Map<NodeId, Spot>();
  let y = 0;
  let before: Row | undefined;
  for (const row of plan.rows) {
    if (row.kind === "fold") {
      const [id] = row.ids;
      // (with the finished ones open below it, their line is only a headline)
      const open = id === "done" && plan.rows[1]?.kind === "done";
      const top = before ? y + SPACE.toFold : (open ? 20 : FOLD.top) - FOLD.half;
      spots.set(id, { x: width / 2, y: top, w: FOLD.width, h: FOLD.half * 2, seen: 1 });
      y = top + FOLD.half * 2 - (open ? 4 : 0);
    } else {
      const top = y + (before?.ids[0] === "done" && row.kind === "done" ? SPACE.done + 4 : spaceBefore(row, before));
      let high = 0;
      for (const [id, x] of row.kind === "goal"
        ? [["goal", width / 2] as const]
        : across(row, plan, spots, columns, width)) {
        const h = heightOf(id);
        spots.set(id, { x, y: top, w: id === "goal" ? columns.goal : columns.card, h, seen: 1 });
        high = Math.max(high, h);
      }
      y = top + high;
    }
    before = row;
  }
  const filesAt = y + FILES.above;
  const end = files ? filesAt + FILES.height + FILES.below : y + FILES.below + 12;
  return { spots, files: filesAt, height: Math.max(least, Math.ceil(end)) };
}

/** Lines at one edge of a card stand next to each other in the order of where they come from, or go to. */
function spread(ids: readonly NodeId[], spots: Spots, own: Spot, id: NodeId): Map<NodeId, number> {
  if (id === "done" || id === "later") return new Map();
  const inOrder = [...ids].sort((a, b) => spots.get(a)!.x - spots.get(b)!.x);
  const step = Math.min(id === "goal" ? 120 : 40, (own.w - 56) / Math.max(1, inOrder.length - 1));
  return new Map(inOrder.map((one, i) => [one, (i - (inOrder.length - 1) / 2) * step]));
}

/** The free place in a row that is nearest to `x`. */
function gapAt(row: readonly Spot[], x: number, width: number): number {
  const edge = 7;
  const cards = [...row].sort((a, b) => a.x - b.x);
  let best = x;
  let far = Infinity;
  let from = edge;
  for (const card of [...cards, { x: width, w: 2 * edge } as Spot]) {
    const until = card.x - card.w / 2 - edge;
    // (two cards side by side leave one place: its middle)
    const near = until < from ? (until + from) / 2 : Math.min(until, Math.max(from, x));
    if (until - from > -2 * edge && Math.abs(near - x) < far) {
      far = Math.abs(near - x);
      best = near;
    }
    from = card.x + card.w / 2 + edge;
  }
  return best;
}

export function linesOf(plan: Plan, spots: Spots, width: number): Line[] {
  const rowOf = new Map(plan.rows.flatMap((row, i) => row.ids.map((id) => [id, i] as const)));
  const out = new Map<NodeId, NodeId[]>();
  const into = new Map<NodeId, NodeId[]>();
  for (const { from, to } of plan.links) {
    out.set(from, [...(out.get(from) ?? []), to]);
    into.set(to, [...(into.get(to) ?? []), from]);
  }
  const shift = (of: Map<NodeId, NodeId[]>, id: NodeId, other: NodeId) =>
    spread(of.get(id)!, spots, spots.get(id)!, id).get(other) ?? 0;
  return plan.links.map(({ from, to, past }) => {
    const a = spots.get(from)!;
    const b = spots.get(to)!;
    const start: Point = [a.x + shift(out, from, to), a.y + a.h];
    const end: Point = [b.x + shift(into, to, from), b.y];
    const through: Point[] = [start];
    for (let r = rowOf.get(from)! + 1; r < rowOf.get(to)!; r++) {
      const row = plan.rows[r].ids.map((id) => spots.get(id)!);
      const top = Math.min(...row.map((s) => s.y));
      const bottom = Math.max(...row.map((s) => s.y + s.h));
      const middle = (top + bottom) / 2;
      const wished = start[0] + ((end[0] - start[0]) * (middle - start[1])) / Math.max(1, end[1] - start[1]);
      const at = through[through.length - 1][0];
      // (straight on as long as nothing is in the way)
      const x = gapAt(row, at, width) === at ? at : gapAt(row, wished, width);
      through.push([x, top - 4], [x, bottom + 4]);
    }
    through.push(end);
    return { key: `${from}>${to}`, past, seen: Math.min(a.seen, b.seen), through };
  });
}

/** The four points of each piece of a line: it leaves and arrives upright. */
export function curves({ through }: Line): [Point, Point, Point, Point][] {
  return through.slice(1).map((b, i) => {
    const a = through[i];
    const pull = Math.max(4, (b[1] - a[1]) * 0.6);
    return a[0] === b[0]
      ? [a, [a[0], a[1] + (b[1] - a[1]) / 3], [a[0], a[1] + ((b[1] - a[1]) * 2) / 3], b]
      : [a, [a[0], a[1] + pull], [b[0], b[1] - pull], b];
  });
}

const near = (n: number) => Math.round(n * 10) / 10;
export const pathOf = (line: Line): string =>
  curves(line)
    .map(([a, b, c, d], i) => `${i ? "" : `M${near(a[0])} ${near(a[1])}`}C${[b, c, d].flat().map(near).join(" ")}`)
    .join("");

/** On the way from one picture to the next, `k` from 0 to 1. Who has no place in one of them comes out of the folded line. */
export function between(from: Spots, to: Spots, k: number, homeOf: (id: NodeId) => NodeId): Spots {
  const mix = (a: number, b: number) => a + (b - a) * k;
  const spots = new Map<NodeId, Spot>();
  for (const id of new Set([...from.keys(), ...to.keys()])) {
    const home = (spots: Spots): Spot | undefined => spots.get(id) ?? spots.get(homeOf(id));
    const a = home(from) ?? to.get(id)!;
    const b = home(to) ?? a;
    // (it comes late and goes early: on the way they would lie on top of each other)
    const seen = mix(from.get(id)?.seen ?? -0.6, to.get(id)?.seen ?? -0.6);
    spots.set(id, {
      x: mix(a.x, b.x),
      y: mix(a.y, b.y),
      w: mix(from.get(id)?.w ?? to.get(id)!.w, to.get(id)?.w ?? from.get(id)!.w),
      h: mix(from.get(id)?.h ?? to.get(id)!.h, to.get(id)?.h ?? from.get(id)!.h),
      seen: Math.max(0, seen),
    });
  }
  return spots;
}
