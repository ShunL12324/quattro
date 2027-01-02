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

/** Where the panel can be. A map that is narrower stands in the middle. */
export function boundsOf({ width, height, map, held }: Room): { x: Range; y: Range } {
  const spare = map.width - width;
  return {
    x: spare > 0 ? [0, spare] : [spare / 2, spare / 2],
    y: [0, Math.max(0, map.end + held - height)],
  };
}

/** Where the map ends in the view: below it is the goal. */
export const bottomOf = ({ height, map, held }: Room, at: Point2): number => Math.min(map.end - at.y, height - held);

export const goalAt = (room: Room, at: Point2): Spot => ({
  x: room.width / 2,
  y: bottomOf(room, at),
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
export function isInSight(spot: Spot, room: Room, at: Point2): boolean {
  const low = bottomOf(room, at);
  const wide = Math.min(room.width, spot.x + spot.w / 2 - at.x) - Math.max(0, spot.x - spot.w / 2 - at.x);
  const high = Math.min(low, spot.y + spot.h - at.y) - Math.max(0, spot.y - at.y);
  return wide >= Math.min(ENOUGH, spot.w) && high >= Math.min(ENOUGH, spot.h);
}

/** With its edges, and with nothing of it fading. */
export function isWhole({ x, y, w, h }: Spot, room: Room, at: Point2): boolean {
  const [left, top, low] = [x - w / 2 - at.x, y - at.y, bottomOf(room, at)];
  return left >= 0 && left + w <= room.width && top >= 0 && (top + h <= low || top <= FADING);
}

export type Side = "left" | "top" | "right" | "bottom";
export interface Far {
  count: number;
  nearest: NodeId;
  /** The edge next to it, and how far along that edge. */
  side: Side;
  along: number;
}

/** Which of these cards are out of sight, and where the nearest of them is. */
export function farOf(ids: readonly NodeId[], spots: Spots, room: Room, at: Point2): Far | null {
  const low = bottomOf(room, at);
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
    const across = Math.abs(dx) > Math.abs(dy) || (dx === dy && Math.abs(x - room.width / 2) * low > Math.abs(y - low / 2) * room.width);
    const side: Side = across ? (x < room.width / 2 ? "left" : "right") : y < low / 2 ? "top" : "bottom";
    found = { count, nearest: id, side, along: across ? y : x };
  }
  return found && { ...found, count };
}
