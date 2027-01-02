// The lines between the cards: long soft curves that go round every card in their way.
import type { Frame, Spot, Spots } from "./place";
import type { NodeId, Plan } from "./plan";

export type Point = readonly [x: number, y: number];
/** From the first point to the last one, drawn towards the two between them. */
export type Curve = readonly [Point, Point, Point, Point];
export interface Line {
  key: string;
  past: boolean;
  seen: number;
  /** It goes to the goal, which does not move with the map, or is the last part that all of those share. */
  goal?: "to" | "last";
  pieces: Curve[];
}

/** How far a line keeps from the cards it goes past, and above and below them. */
const EDGE = 15;
const ROUND = 8;
const SAMPLES = 24;

/** One curve that leaves and arrives upright. */
const swing = (a: Point, b: Point): Curve => {
  const pull = Math.max(4, (b[1] - a[1]) * 0.55);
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

export function pointOn([a, b, c, d]: Curve, t: number): Point {
  const [ka, kb, kc, kd] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
  return [ka * a[0] + kb * b[0] + kc * c[0] + kd * d[0], ka * a[1] + kb * b[1] + kc * c[1] + kd * d[1]];
}

const isFree = (pieces: readonly Curve[], cards: readonly Spot[], edge: number): boolean =>
  pieces.every((piece) => {
    for (let i = 0; i <= SAMPLES; i++) {
      const [x, y] = pointOn(piece, i / SAMPLES);
      for (const c of cards)
        if (Math.abs(x - c.x) < c.w / 2 + edge && y > c.y - ROUND / 2 && y < c.y + c.h + ROUND / 2) return false;
    }
    return true;
  });

/** The corners of the cards in the way that the shortest way from `start` to `end` goes past, always downwards. */
function past(start: Point, end: Point, cards: readonly Spot[]): Point[] {
  const corners = cards.flatMap((c) =>
    [c.x - c.w / 2 - EDGE, c.x + c.w / 2 + EDGE].flatMap((x): Point[] => [
      [x, c.y - ROUND],
      [x, c.y + c.h + ROUND],
    ]),
  );
  const points = [start, ...corners.filter(([, y]) => y > start[1] && y < end[1]), end].sort((a, b) => a[1] - b[1]);
  const best = points.map(() => ({ cost: Infinity, from: -1 }));
  best[points.indexOf(start)] = { cost: 0, from: -1 };
  points.forEach((a, i) => {
    if (best[i].cost === Infinity) return;
    for (let j = i + 1; j < points.length; j++) {
      const b = points[j];
      const [dx, dy] = [Math.abs(b[0] - a[0]), b[1] - a[1]];
      if (dy <= 0) continue;
      // (long soft ones rather than steep ones and many)
      const cost = best[i].cost + Math.hypot(dx, dy) + dx * 0.5 + (dx * dx) / dy + 24;
      if (cost < best[j].cost && isFree([swing(a, b)], cards, EDGE - 3)) best[j] = { cost, from: i };
    }
  });
  const way: Point[] = [];
  let at = points.indexOf(end);
  if (best[at].from < 0) return [start, end];
  for (; at >= 0; at = best[at].from) way.unshift(points[at]);
  return way;
}

/** From one card to another past those between them: one long curve if it can be, and bent only as much as it has to. */
function wayOf(start: Point, end: Point, others: readonly Spot[]): Curve[] {
  const cards = others.filter((c) => c.y < end[1] && c.y + c.h > start[1]);
  const whole = [swing(start, end)];
  if (isFree(whole, cards, EDGE - 5)) return whole;
  const way = past(start, end, cards);
  // (one point for each card it goes past is enough for a soft curve)
  const loose = way.filter((p, i) => !i || i === way.length - 1 || p[0] !== way[i - 1][0] || p[0] !== way[i + 1]?.[0]);
  const middles: Point[] = [];
  loose.forEach((p, i) => {
    const before = loose[i - 1];
    if (i > 1 && i < loose.length - 1 && before[0] === p[0])
      middles[middles.length - 1] = [p[0], (before[1] + p[1]) / 2];
    else middles.push(p);
  });
  for (const points of [middles, loose]) {
    const flow = flowing(points);
    if (isFree(flow, cards, EDGE - 6)) return flow;
  }
  return way.slice(1).map((b, i) => swing(way[i], b));
}

/** Lines that go to the same place come together so far above it. */
const TOGETHER = 20;
/** Where a line is at each of these heights, from the top to the bottom. */
function crossedAt(pieces: readonly Curve[], heights: readonly number[]): (number | undefined)[] {
  const points = pieces.flatMap((piece) => Array.from({ length: SAMPLES + 1 }, (_, i) => pointOn(piece, i / SAMPLES)));
  let i = 1;
  return heights.map((y) => {
    if (y < points[0][1] || y > points[points.length - 1][1]) return undefined;
    while (i < points.length - 1 && points[i][1] < y) i++;
    const [a, b] = [points[i - 1], points[i]];
    return a[0] + (b[0] - a[0]) * Math.min(1, (y - a[1]) / Math.max(0.01, b[1] - a[1]));
  });
}

/** Lines closer together than this are seen as one. */
const ONE = 4;
/** How often these lines change sides with each other, and with the `others`. */
export function crossings(ways: readonly (readonly Curve[])[], others: readonly (readonly Curve[])[] = []): number {
  const ends = ways.flatMap((way) => [way[0][0][1], way[way.length - 1][3][1]]);
  const [top, low] = [Math.min(...ends), Math.max(...ends)];
  const heights = Array.from({ length: Math.ceil((low - top) / 6) }, (_, i) => top + i * 6);
  const all = [...ways, ...others].map((way) => crossedAt(way, heights));
  let count = 0;
  ways.forEach((_, i) => {
    const a = all[i];
    for (const b of all.slice(i + 1)) {
      let side = 0;
      heights.forEach((_, k) => {
        const away = (a[k] ?? NaN) - (b[k] ?? NaN);
        if (!(Math.abs(away) > ONE)) return;
        if (side && Math.sign(away) !== side) count++;
        side = Math.sign(away);
      });
    }
  });
  return count;
}

/** Lines that go past the same corner to the same place are one from there on: only the first of them goes all the way. */
function joined(ways: readonly Curve[][]): Curve[][] {
  const begun = new Map<string, Curve>();
  return ways.map((way) => {
    const at = way.findIndex((piece, i) => i > 0 && begun.has(String(piece[0])));
    const own = at < 0 ? way : way.slice(0, at);
    own.slice(1).forEach((piece) => begun.set(String(piece[0]), piece));
    if (at < 0) return own;
    const [corner, next] = begun.get(String(way[at][0]))!;
    const [a, b, c] = own[at - 1];
    const slope = (next[0] - corner[0]) / Math.max(1, next[1] - corner[1]);
    const arrives: Curve = [a, b, [corner[0] - slope * (corner[1] - c[1]), c[1]], corner];
    return [...own.slice(0, -1), arrives];
  });
}

type Links = Plan["links"];
/** By the card they go to. */
function linksInto(plan: Plan): Map<NodeId, Links[number][]> {
  const into = new Map<NodeId, Links[number][]>();
  for (const link of plan.links) into.set(link.to, [...(into.get(link.to) ?? []), link]);
  return into;
}

/** All lines that go to the same card or to the goal, as far as the point where they meet. */
function waysTo(meet: Point, links: readonly Links[number][], spots: Spots): Curve[][] {
  const cards = [...spots].filter(([, s]) => s.seen > 0);
  return joined(
    links.map(({ from, to }) => {
      const a = spots.get(from)!;
      const others = cards.filter(([id]) => id !== from && id !== to).map(([, s]) => s);
      return wayOf([a.x, a.y + a.h], meet, others);
    }),
  );
}
/** Above a card, if there is more than one of them. */
const meetAbove = ({ x, y }: Spot, links: readonly unknown[]): Point => [x, links.length > 1 ? y - TOGETHER : y];

/** Where the lines to the goal come together: as near below the middle of where they come from as they can get there
 *  without crossing others, and without many bends. */
export function mouthOf(plan: Plan, spots: Spots, end: number): number {
  const into = linksInto(plan);
  const last = into.get("goal") ?? [];
  const xs = last.map(({ from }) => spots.get(from)!.x);
  if (!xs.length) return 0;
  const middle = xs.reduce((sum, x) => sum + x, 0) / xs.length;
  const others = [...into].flatMap(([to, links]) =>
    to === "goal" ? [] : waysTo(meetAbove(spots.get(to)!, links), links, spots),
  );
  let best = middle;
  let least = Infinity;
  for (const x of new Set([middle, ...xs, ...xs.map((x) => (x + middle) / 2)].map(Math.round))) {
    const away = xs.reduce((sum, from) => sum + Math.abs(from - x), 0) / xs.length + Math.abs(x - middle);
    if (away >= least) continue;
    const ways = waysTo([x, end], last, spots);
    const cost = away + 900 * crossings(ways, others) + 120 * ways.reduce((sum, way) => sum + way.length - 1, 0);
    if (cost >= least) continue;
    least = cost;
    best = x;
  }
  return best;
}

/** Every line leaves its card in the middle; those that go to the same one come together before they reach it. */
export function linesOf(plan: Plan, spots: Spots, { mouth, join, end }: Frame): Line[] {
  const lines: Line[] = [];
  for (const [to, links] of linksInto(plan)) {
    const goal = to === "goal";
    const b = goal ? undefined : spots.get(to)!;
    const stop: Point = b ? [b.x, b.y] : [mouth, end];
    const meet: Point = b ? meetAbove(b, links) : [mouth, join];
    waysTo(meet, links, spots).forEach((pieces, i) => {
      const { from, past } = links[i];
      const seen = Math.min(spots.get(from)!.seen, b?.seen ?? 1);
      const arrives = pieces[pieces.length - 1][3] === meet;
      lines.push({ key: `${from}>${to}`, past, seen, goal: goal && arrives ? "to" : undefined, pieces });
    });
    if (meet[1] === stop[1]) continue;
    const seen = Math.min(b?.seen ?? 1, Math.max(...links.map(({ from }) => spots.get(from)!.seen)));
    const gone = links.every((l) => l.past);
    lines.push({ key: `>${to}`, past: gone, seen, goal: goal ? "last" : undefined, pieces: [swing(meet, stop)] });
  }
  return lines;
}

/** Where the goal can be reached: between these two places of the map, and so far below its end. */
export interface GoalReach {
  left: number;
  right: number;
  down: number;
}
/** So far to the side only the last part goes that all lines share. */
const ALONE = 34;

/** The line as it is while the goal is there. */
export function toGoal(line: Line, { left, right, down }: GoalReach): Line {
  const last = line.pieces[line.pieces.length - 1];
  const [a, b, c, d] = last;
  const aside = Math.min(right, Math.max(left, d[0])) - d[0];
  if (!line.goal || (!aside && !down)) return line;
  const before = aside - Math.min(ALONE, Math.max(-ALONE, aside));
  const start: Point = line.goal === "last" ? [a[0] + before, a[1] + down] : a;
  const stop: Point = [d[0] + (line.goal === "last" ? aside : before), d[1] + down];
  // (it leaves as it did, or it would swing out to the side; only its end gets longer)
  const longer = (stop[1] - start[1]) / (d[1] - a[1]);
  const first = b[0] === a[0] ? longer : 1;
  const moved: Curve = [
    start,
    [start[0] + (b[0] - a[0]), start[1] + (b[1] - a[1]) * first],
    [stop[0] + (c[0] - d[0]), stop[1] + (c[1] - d[1]) * longer],
    stop,
  ];
  return { ...line, pieces: [...line.pieces.slice(0, -1), moved] };
}

/** The line on a map that is seen so much larger. */
export const larger = (line: Line, zoom: number): Line => ({
  ...line,
  pieces: line.pieces.map((points) => points.map(([x, y]) => [x * zoom, y * zoom]) as unknown as Curve),
});

const near = (n: number) => Math.round(n * 10) / 10;
export const pathOf = (line: Line): string =>
  line.pieces
    .map(([a, b, c, d], i) => `${i ? "" : `M${near(a[0])} ${near(a[1])}`}C${[b, c, d].flat().map(near).join(" ")}`)
    .join("");
