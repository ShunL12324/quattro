// A card under the pointer comes a little closer and turns towards it. Words and glass take the same pose from here.
import type { Lens } from "./lens";
import { CARD_Z } from "./measures";
import type { Spot } from "./place";

/** How far a card has come up, 0 to 1; how far it is turned to the right and up, as angles; and how much its edge is lit. */
export interface Pose {
  lift: number;
  x: number;
  y: number;
  lit: number;
}
export const FLAT: Pose = { lift: 0, x: 0, y: 0, lit: 0 };
/** So much closer to the eye. */
const LIFT = 12;
/** So far it is turned when the pointer is at its edge. */
const TILT = (3.6 * Math.PI) / 180;
/** How quickly it follows: it is there, or at rest again, after about 200 ms. */
const SWIFT = 0.024;

const KEYS = ["lift", "x", "y", "lit"] as const;
/** When nobody can see the rest of the way any more. */
const THERE = { lift: 0.01, x: 2e-4, y: 2e-4, lit: 0.02 };

export class Hover {
  /** Nothing rises or turns: only the edge is lit. */
  plain = false;
  private id: string | null = null;
  private aim = FLAT;
  private all = new Map<string, { pose: Pose; speed: Pose }>();

  /** The pointer is over this card, so far from its middle: -1 to 1, to the right and up. True: something will move. */
  point(id: string, x: number, y: number): boolean {
    const aim = this.plain ? { ...FLAT, lit: 1 } : { lift: 1, x: x * TILT, y: y * TILT, lit: 1 };
    if (id === this.id && KEYS.every((k) => aim[k] === this.aim[k])) return false;
    this.id = id;
    this.aim = aim;
    if (!this.all.has(id)) this.all.set(id, { pose: FLAT, speed: FLAT });
    return true;
  }

  leave(): boolean {
    if (this.id === null) return false;
    this.id = null;
    return true;
  }

  poseOf = (id: string): Pose => this.all.get(id)?.pose ?? FLAT;

  get moves(): boolean {
    return [...this.all].some(([id, { pose, speed }]) => !isThere(pose, this.aimOf(id), speed));
  }

  private aimOf(id: string): Pose {
    return id === this.id ? this.aim : FLAT;
  }

  /** So many ms later. True: some card looks different. */
  step(ms: number): boolean {
    let moved = false;
    for (const [id, one] of this.all) {
      const aim = this.aimOf(id);
      if (one.pose !== aim) {
        moved = true;
        // (softly in and out: a spring that never goes too far)
        const [pose, speed] = [{ ...one.pose }, { ...one.speed }];
        const e = Math.exp(-SWIFT * ms);
        for (const k of KEYS) {
          const away = one.pose[k] - aim[k];
          const push = one.speed[k] + SWIFT * away;
          pose[k] = aim[k] + (away + push * ms) * e;
          speed[k] = (one.speed[k] - SWIFT * push * ms) * e;
        }
        const there = this.plain || isThere(pose, aim, speed);
        one.pose = there ? aim : pose;
        one.speed = there ? FLAT : speed;
      }
      if (one.pose === FLAT && id !== this.id) this.all.delete(id);
    }
    return moved;
  }
}

const isThere = (pose: Pose, aim: Pose, speed: Pose): boolean =>
  pose === aim || KEYS.every((k) => Math.abs(pose[k] - aim[k]) < THERE[k] && Math.abs(speed[k]) * 40 < THERE[k]);

// ---- Where that is

/** Where a card of glass is, in the space of the table. */
export interface Place {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  /** How wide it has to be at its middle to be seen one pixel wide. */
  k: number;
}

/** At rest, so that it is seen exactly in its spot of the page. */
export function placeAt({ x, y, w, h }: Spot, lens: Lens, zoom: number): Place {
  const z = CARD_Z * zoom;
  const [middle] = lens.at(x, y + h / 2, z);
  const [top, low] = [lens.up(y, z), lens.up(y + h, z)];
  const k = lens.scale(y + h / 2, z);
  return { x: middle, y: (top + low) / 2, z, w: w * k, h: top - low, k };
}

/** Where its middle is when it has come up: straight towards the eye, so that it does not leave its place on the page. */
export function raised({ x, y, z }: Place, lens: Lens, pose: Pose, zoom: number): [x: number, y: number, z: number] {
  if (!pose.lift) return [x, y, z];
  const high = z + pose.lift * LIFT * zoom;
  return [...lens.at(...lens.seen(x, y, z), high), high];
}

/** The turn of a card, row by row. */
export type Turn = readonly [number, number, number, number, number, number, number, number, number];
export function turnOf({ x, y }: Pose): Turn {
  const [c, s, d, t] = [Math.cos(x), Math.sin(x), Math.cos(-y), Math.sin(-y)];
  return [c, s * t, s * d, 0, d, -t, -s, c * t, c * d];
}
export const turned = (m: Turn, a: number, b: number, c: number): [number, number, number] => [
  m[0] * a + m[1] * b + m[2] * c,
  m[3] * a + m[4] * b + m[5] * c,
  m[6] * a + m[7] * b + m[8] * c,
];

/** What the pose does to everything in the card, as the browser wants it: `matrix(...)` from the card's corner, in its own
 *  pixels. So small a turn has no perspective that could be seen, and without it the words stay sharp. */
export function matrixOf(spot: Spot, lens: Lens, zoom: number, pose: Pose): string {
  const at = placeAt(spot, lens, zoom);
  const turn = turnOf(pose);
  const [mx, my, mz] = raised(at, lens, pose, zoom);
  const rest = (a: number, b: number) => lens.seen(at.x + a, at.y + b, at.z);
  const now = (a: number, b: number) => {
    const [x, y, z] = turned(turn, a, b, 0);
    return lens.seen(mx + x, my + y, mz + z);
  };
  const ends = [
    [at.w / 2, 0],
    [-at.w / 2, 0],
    [0, at.h / 2],
    [0, -at.h / 2],
  ] as const;
  const [r, l, t, b] = ends.map(([x, y]) => rest(x, y));
  const [r1, l1, t1, b1] = ends.map(([x, y]) => now(x, y));
  const along = (i: 0 | 1) => [r[i] - l[i], t[i] - b[i]] as const;
  const moved = (i: 0 | 1) => [r1[i] - l1[i], t1[i] - b1[i]] as const;
  const [[a, c], [e, f]] = [along(0), along(1)];
  const det = a * f - c * e;
  const row = (i: 0 | 1) => {
    const [p, q] = moved(i);
    return [(p * f - q * e) / det, (q * a - p * c) / det] as const;
  };
  const [[m11, m12], [m21, m22]] = [row(0), row(1)];
  const mid = (i: 0 | 1) => (r[i] + l[i] + t[i] + b[i]) / 4;
  const mid1 = (i: 0 | 1) => (r1[i] + l1[i] + t1[i] + b1[i]) / 4;
  const [dx, dy] = [spot.x - spot.w / 2 - mid(0), spot.y - mid(1)];
  const shift = (i: 0 | 1, own: number, m: readonly [number, number]) => (mid1(i) + m[0] * dx + m[1] * dy - own) / zoom;
  const tx = shift(0, spot.x - spot.w / 2, [m11, m12]);
  const ty = shift(1, spot.y, [m21, m22]);
  return `matrix(${[m11, m21, m12, m22, tx, ty].map((n) => n.toFixed(5)).join(",")})`;
}
