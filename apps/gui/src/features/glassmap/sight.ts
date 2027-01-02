// What is seen of the map from where the panel stands on it: pure sums, without the page.
import { FADING } from "./measures";
import type { Frame, Spot, Spots } from "./place";
import type { NodeId } from "./plan";

export interface Point2 {
  x: number;
  y: number;
}
/** The panel, the map in it, and what stays in sight below the map: the goal and the row with the files. */
export interface Room {
  width: number;
  height: number;
  /** How wide the map is, and where it ends (place.ts). */
  map: Frame;
  /** The goal, and the height of it with the files. */
  goal: { w: number; h: number };
  held: number;
}
export type Range = readonly [least: number, most: number];

/** The same room with a map that is seen so much larger. */
export const roomAt = (room: Room, zoom: number): Room => {
  const { width, mouth, join, end } = room.map;
  return { ...room, map: { width: width * zoom, mouth: mouth * zoom, join: join * zoom, end: end * zoom } };
};
export const spotAt = ({ x, y, w, h, seen }: Spot, zoom: number): Spot => ({
  x: x * zoom,
  y: y * zoom,
  w: w * zoom,
  h: h * zoom,
  seen,
});

/** How close somebody can come, and how far they can go: until the whole map is in sight, and always a little. */
const CLOSEST = 1.5;
const FURTHEST = { least: 0.2, most: 0.8 };
export function zoomsOf({ width, height, map, held }: Room): Range {
  const whole = Math.min(width / map.width, (height - held) / Math.max(1, map.end));
  return [Math.min(FURTHEST.most, Math.max(FURTHEST.least, whole)), CLOSEST];
}

/** So much of what is free stays above a map that is lower than the panel; its last lines are longer by the rest. */
const ABOVE = { goal: 0.75, alone: 0.5 };
/** Where the panel can be. A map that is smaller stands more or less in the middle. */
export function boundsOf(room: Room): { x: Range; y: Range } {
  const [aside, down] = [room.map.width - room.width, room.map.end - bottomOf(room)];
  const low = down * (room.goal.h ? ABOVE.goal : ABOVE.alone);
  return { x: aside > 0 ? [0, aside] : [aside / 2, aside / 2], y: down > 0 ? [0, down] : [low, low] };
}

/** Down to here the map is seen: below it is the goal. */
export const bottomOf = ({ height, held }: Room): number => height - held;

export const goalAt = (room: Room): Spot => ({
  x: room.width / 2,
  y: bottomOf(room),
  w: room.goal.w,
  h: room.goal.h,
  seen: 1,
});

export type Edges = [left: number, top: number, right: number, bottom: number];
/** How strongly the map fades at each edge: as soon as there is more beyond it. */
export function edgesAt(room: Room, at: Point2): Edges {
  const { x, y } = boundsOf(room);
  return [at.x - x[0], at.y - y[0], x[1] - at.x, y[1] - at.y].map((more) =>
    Math.min(1, Math.max(0, more / FADING)),
  ) as Edges;
}

/** From where a card is seen well: in the middle, and a little above it. */
export const pointTo = ({ width, height, held }: Room, { x, y, h }: Spot): Point2 => ({
  x: x - width / 2,
  y: y + h / 2 - Math.max(h / 2 + 2 * FADING, (height - held) * 0.42),
});

/** So much of a card, or of itself if it is smaller, has to be seen before it counts as in sight. */
const ENOUGH = 56;
/** What sums of places may be off. */
const OFF = 1;
export function isInSight(spot: Spot, room: Room, at: Point2): boolean {
  const low = bottomOf(room);
  const wide = Math.min(room.width, spot.x + spot.w / 2 - at.x) - Math.max(0, spot.x - spot.w / 2 - at.x);
  const high = Math.min(low, spot.y + spot.h - at.y) - Math.max(0, spot.y - at.y);
  return wide >= Math.min(ENOUGH, spot.w) - OFF && high >= Math.min(ENOUGH, spot.h) - OFF;
}

/** With its edges, and with nothing of it fading. */
export function isWhole({ x, y, w, h }: Spot, room: Room, at: Point2): boolean {
  const [left, top, low] = [x - w / 2 - at.x, y - at.y, bottomOf(room)];
  return left >= 0 && left + w <= room.width && top >= 0 && (top + h <= low || top <= 2 * FADING);
}

type Side = "left" | "top" | "right" | "bottom";
export interface Far {
  count: number;
  nearest: NodeId;
  /** The edge next to it, and how far along that edge. */
  side: Side;
  along: number;
}

/** Which of these cards are out of sight, and where the nearest of them is. */
export function farOf(ids: readonly NodeId[], spots: Spots, room: Room, at: Point2): Far | null {
  const low = bottomOf(room);
  let found: Far | null = null;
  let least = Infinity;
  let count = 0;
  for (const id of ids) {
    const spot = spots.get(id);
    if (!spot || isInSight(spot, room, at)) continue;
    count++;
    const [x, y] = [spot.x - at.x, spot.y + spot.h / 2 - at.y];
    const [dx, dy] = [x - Math.min(room.width, Math.max(0, x)), y - Math.min(low, Math.max(0, y))];
    const far = Math.hypot(dx, dy);
    if (far >= least) continue;
    least = far;
    const across =
      Math.abs(dx) > Math.abs(dy) ||
      (dx === dy && Math.abs(x - room.width / 2) * low > Math.abs(y - low / 2) * room.width);
    const side: Side = across ? (x < room.width / 2 ? "left" : "right") : y < low / 2 ? "top" : "bottom";
    found = { count, nearest: id, side, along: across ? y : x };
  }
  return found && { ...found, count };
}

/** How much room the line takes that tells of them. */
const HINT = { long: 144, high: 26, edge: 6 };
/** Where along its edge it covers no card, next to where it points; if there is no such place it stays. */
export function clearOf({ side, along }: Far, spots: Spots, room: Room, at: Point2): number {
  const upright = side === "left" || side === "right";
  const low = bottomOf(room);
  const [half, end] = upright ? [HINT.high / 2, low] : [HINT.long / 2, room.width];
  const keep = (n: number) => Math.min(end - half - HINT.edge, Math.max(half + HINT.edge, n));
  const [from, to] = upright ? [0, HINT.long + HINT.edge] : [0, HINT.high + HINT.edge];
  const deep = side === "right" ? room.width : side === "bottom" ? low : 0;
  const isClear = (n: number) =>
    [...spots.values()].every((s) => {
      const [left, top] = [s.x - s.w / 2 - at.x, s.y - at.y];
      const [a, b, c, d] = upright ? [top, top + s.h, left, left + s.w] : [left, left + s.w, top, top + s.h];
      const [near, far] = deep ? [deep - to, deep - from] : [from, to];
      return b < n - half || a > n + half || d < near || c > far;
    });
  const first = keep(along);
  for (let by = 0; by < end; by += 8)
    for (const n of [first + by, first - by]) if (n === keep(n) && isClear(n)) return n;
  return first;
}
