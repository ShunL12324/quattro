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
/** From the first point to the last one, drawn towards the two between them. */
export type Curve = readonly [Point, Point, Point, Point];
export interface Line {
  key: string;
  past: boolean;
  seen: number;
  pieces: Curve[];
}
export interface Columns {
  count: number;
  /** How wide a card is, and how far it is to the next. */
  card: number;
  pitch: number;
  goal: number;
}

const MARGIN = 18;
/** In one column lines go down beside the cards: they get a little room there. */
const ALONE_MARGIN = 23;
/** How far a line keeps from the edge of the panel and from cards it goes past, and with a single column. */
const EDGE = 7;
const ALONE_EDGE = 14;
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
export const FILES = { above: 20, height: 32, below: 24 };

export function columnsOf(width: number): Columns {
  const room = width - 2 * MARGIN;
  const count = Math.max(1, Math.min(3, Math.floor((room + GAP) / (CARD.narrowest + GAP))));
  const card =
    count > 1
      ? Math.min(CARD.widest, Math.floor((room - (count - 1) * GAP) / count))
      : Math.min(CARD.alone, width - 2 * ALONE_MARGIN);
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

/** What has not begun stands below what leads to it; the other rows are even. */
function across(row: Row, plan: Plan, spots: Spots, columns: Columns, width: number): [NodeId, number][] {
  const even = row.ids.map((_, i) => width / 2 + (i - (row.ids.length - 1) / 2) * columns.pitch);
  if (row.kind !== "later") return row.ids.map((id, i) => [id, even[i]]);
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
function gapAt(row: readonly Spot[], x: number, width: number, edge: number): number {
  const cards = [...row].sort((a, b) => a.x - b.x);
  let best = x;
  let far = Infinity;
  let from = EDGE;
  for (const card of [...cards, { x: width, w: 0 } as Spot]) {
    const until = card.x - card.w / 2 - (card.w ? edge : EDGE);
    // (two cards side by side leave one place: its middle)
    const near = until < from ? (until + from) / 2 : Math.min(until, Math.max(from, x));
    if (until - from > -2 * EDGE && Math.abs(near - x) < far) {
      far = Math.abs(near - x);
      best = near;
    }
    from = card.x + card.w / 2 + edge;
  }
  return best;
}

/** One curve that leaves and arrives upright. */
const swing = (a: Point, b: Point): Curve => {
  const pull = Math.max(4, (b[1] - a[1]) * 0.6);
  return [a, [a[0], a[1] + pull], [b[0], b[1] - pull], b];
};
/** Through these points without a corner, upright only at both ends. */
function flowing(points: readonly Point[]): Curve[] {
  const slope = points.map((p, i) => {
    const a = points[i - 1];
    const b = points[i + 1];
    // (at a turning point it is upright)
    if (!a || !b || (p[0] - a[0]) * (b[0] - p[0]) <= 0) return 0;
    return (b[0] - a[0]) / (b[1] - a[1]);
  });
  return points.slice(1).map((b, i) => {
    const a = points[i];
    const pull = (b[1] - a[1]) * 0.42;
    return [a, [a[0] + slope[i] * pull, a[1] + pull], [b[0] - slope[i + 1] * pull, b[1] - pull], b];
  });
}

const SAMPLES = 24;
export function pointOn([a, b, c, d]: Curve, t: number): Point {
  const [ka, kb, kc, kd] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
  return [ka * a[0] + kb * b[0] + kc * c[0] + kd * d[0], ka * a[1] + kb * b[1] + kc * c[1] + kd * d[1]];
}
const isFree = (pieces: readonly Curve[], cards: readonly Spot[], edge: number): boolean =>
  pieces.every((piece) =>
    Array.from({ length: SAMPLES + 1 }, (_, i) => pointOn(piece, i / SAMPLES)).every(([x, y]) =>
      cards.every((c) => Math.abs(x - c.x) > c.w / 2 + edge || y < c.y - edge || y > c.y + c.h + edge),
    ),
  );

/** From one card to another past those between them: one long curve if it can be, and bent only as much as it has to. */
function wayOf(start: Point, end: Point, rows: readonly (readonly Spot[])[], width: number): Curve[] {
  const cards = rows.flat();
  const edge = cards.length && cards.every((c) => c.x === width / 2) ? ALONE_EDGE : EDGE;
  const whole = [swing(start, end)];
  if (isFree(whole, cards, edge)) return whole;
  const tight: Point[] = [start];
  const loose: Point[] = [start];
  for (const row of rows) {
    const top = Math.min(...row.map((s) => s.y));
    const bottom = Math.max(...row.map((s) => s.y + s.h));
    const at = tight[tight.length - 1];
    if (top <= start[1]) {
      // (its own row: some card beside it is longer)
      if (bottom > start[1] + 8) tight.push([start[0], bottom + 4]);
      continue;
    }
    if (bottom >= end[1]) continue;
    const middle = (top + bottom) / 2;
    const wished = start[0] + ((end[0] - start[0]) * (middle - start[1])) / Math.max(1, end[1] - start[1]);
    // (straight on as long as nothing is in the way)
    const x = gapAt(row, at[0], width, edge) === at[0] ? at[0] : gapAt(row, wished, width, edge);
    tight.push([x, top - 4], [x, bottom + 4]);
    loose.push([gapAt(row, wished, width, edge), middle]);
  }
  const flow = flowing([...loose, end]);
  if (loose.length > 1 && isFree(flow, cards, edge - 2)) return flow;
  return [...tight, end].slice(1).map((b, i) => swing(tight[i], b));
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
    const rows = plan.rows
      .slice(rowOf.get(from), rowOf.get(to)! + 1)
      .map((row) => row.ids.filter((id) => id !== from && id !== to).map((id) => spots.get(id)!))
      .filter((row) => row.length);
    return {
      key: `${from}>${to}`,
      past,
      seen: Math.min(a.seen, b.seen),
      pieces: wayOf(start, end, rows, width),
    };
  });
}

const near = (n: number) => Math.round(n * 10) / 10;
export const pathOf = (line: Line): string =>
  line.pieces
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
