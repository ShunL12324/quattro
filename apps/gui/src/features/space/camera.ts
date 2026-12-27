// The eye of the space: one camera that flies over the floor. Where it looks is a point there and a scale (the
// logarithm of the pixels for one unit at that point).
import { PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from "three";

const FOV = 28;
/** How steeply it looks down: a map is read like a plan. */
export const PITCH = 0.62;
const TAN = Math.tan((FOV * Math.PI) / 360);

export const clamp = (x: number, low: number, high: number) => Math.max(low, Math.min(high, x));
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const smooth = (a: number, b: number, x: number) => {
  const k = clamp((x - a) / (b - a), 0, 1);
  return k * k * (3 - 2 * k);
};

export interface View {
  x: number;
  z: number;
  s: number;
}
/** Left, top, right, bottom. */
export type Box = [number, number, number, number];
export interface Zoned {
  x: number;
  z: number;
  w: number;
  d: number;
}
export const boxOf = (points: [number, number][]): Box => {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
};
export const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

/** Points along the round edge of a zone. */
export const rim = (h: Zoned, n: number): [number, number][] =>
  Array.from({ length: n }, (_, i) => {
    const [c, s] = [Math.cos((i / n) * 2 * Math.PI), Math.sin((i / n) * 2 * Math.PI)];
    const q = Math.max(Math.abs(c), Math.abs(s), 0.74 * (Math.abs(c) + Math.abs(s)));
    return [h.x + ((c / q) * h.w) / 2, h.z + ((s / q) * h.d) / 2];
  });

/** How much of a thread, or of a picture smaller than it, stays in sight: when let go, and on the way while it is held. */
export const [RESTING, PASSING] = [0.6, 0.2];
/** How far the floor goes on under the middle of the picture, for its height at scale 0: near the eye it is short. */
const NEAR = (Math.cos(PITCH) - Math.sin(PITCH) / Math.tan(PITCH + Math.atan(TAN))) / 2 / TAN;
/** The nearest place to look at from where so much of one of the zones is in the picture. */
export function within({ x, z, s }: View, zones: Zoned[], size: { w: number; h: number }, seen: number) {
  // (what is near is also larger: less of it goes in beside one another)
  const [w, d] = [(0.75 * size.w) / Math.exp(s), (2 * NEAR * size.h) / Math.exp(s)];
  const to = (at: number, middle: number, long: number, sight: number) => {
    const reach = (long + sight) / 2 - seen * Math.min(long, sight);
    return clamp(at, middle - reach, middle + reach);
  };
  const spots = zones.map((h) => ({ x: to(x, h.x, h.w, w), z: to(z, h.z, h.d, d) }));
  const off = (p: { x: number; z: number }) => Math.hypot(p.x - x, p.z - z);
  return spots.reduce((a, b) => (off(b) < off(a) ? b : a), spots[0] ?? { x, z });
}
/** From a point between the zones, how far it is to a place well inside the nearest one; from a point in one, nothing. */
export function toZone({ x, z }: { x: number; z: number }, zones: Zoned[]): [number, number] {
  const to = (at: number, middle: number, long: number, part: number) =>
    clamp(at, middle - (part * long) / 2, middle + (part * long) / 2) - at;
  const ways = zones.map((h) => ({ h, off: Math.hypot(to(x, h.x, h.w, 1), to(z, h.z, h.d, 1)) }));
  if (!ways.length || ways.some(({ off }) => !off)) return [0, 0];
  const { h } = ways.reduce((a, b) => (b.off < a.off ? b : a));
  return [to(x, h.x, h.w, 0.5), to(z, h.z, h.d, 0.5)];
}
/** Drawn past its end it follows less and less, and never further than `most`. */
export function give(x: number, z: number, most: number): [number, number] {
  const k = most / (most + Math.hypot(x, z));
  return [x * k, z * k];
}

export class Eye {
  readonly cam = new PerspectiveCamera(FOV, 1, 10, 9000);
  /** How far it is from the point it looks at. */
  far = 1;
  private ray = new Raycaster();
  private ground = new Plane(new Vector3(0, 1, 0), 0);
  private v = new Vector3();
  constructor(private size: { w: number; h: number }) {}
  look({ x, z, s }: View) {
    const d = (this.far = this.size.h / 2 / TAN / Math.exp(s));
    const c = this.cam;
    c.near = d / 20;
    c.far = d * 12;
    c.aspect = this.size.w / this.size.h;
    c.position.set(x, Math.sin(PITCH) * d, z + Math.cos(PITCH) * d);
    c.lookAt(x, 0, z);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
  }
  /** Where on the screen a point of the space is. */
  at(x: number, y: number, z: number): [number, number] {
    this.v.set(x, y, z).project(this.cam);
    return [((this.v.x + 1) / 2) * this.size.w, ((1 - this.v.y) / 2) * this.size.h];
  }
  behind(x: number, y: number, z: number) {
    return this.v.set(x, y, z).applyMatrix4(this.cam.matrixWorldInverse).z > 0;
  }
  /** The point of the floor under a point of the screen. */
  floor(x: number, y: number): Vector3 | null {
    this.ray.setFromCamera(new Vector2((x / this.size.w) * 2 - 1, 1 - (y / this.size.h) * 2), this.cam);
    return this.ray.ray.intersectPlane(this.ground, new Vector3());
  }
}

export interface Fitted extends View {
  /** How much of the height is used. */
  fill: number;
}
/**
 * The view that shows these zones as large as they fit between the margins: left, top, right, bottom. `probe` is an eye
 * to try with.
 */
export function fit(probe: Eye, zones: Zoned[], size: { w: number; h: number }, max: number, edge: Box): Fitted {
  const [left, top, right, low] = edge;
  const corners = zones.flatMap(({ x, z, w, d }) =>
    [-1, 1].flatMap((i) => [-1, 1].map((j): [number, number] => [x + (i * w) / 2, z + (j * d) / 2])),
  );
  const [x0, z0, x1, z1] = boxOf(corners);
  let [near, far] = [max, -4];
  let best: Fitted | undefined;
  for (let i = 0; i < 18; i++) {
    const s = i ? (near + far) / 2 : max;
    const view = { x: (x0 + x1) / 2, z: (z0 + z1) / 2, s };
    let box: Box = [0, 0, 0, 0];
    let behind = false;
    for (let j = 0; j < 5; j++) {
      probe.look(view);
      // (what lies behind the eye has no place on the screen: too near)
      behind = corners.some(([x, z]) => probe.behind(x, 0, z));
      if (behind) break;
      box = boxOf(corners.map(([x, z]) => probe.at(x, 0, z)));
      const p = probe.floor((box[0] + box[2] + right - left) / 2, (box[1] + box[3] + low - top) / 2);
      if (!p) break;
      view.x += (p.x - view.x) * 0.9;
      view.z += (p.z - view.z) * 0.9;
    }
    const tall = size.h - top - low;
    const fits = !behind && box[2] - box[0] <= size.w - left - right && box[3] - box[1] <= tall;
    if (fits || !best) best = { ...view, fill: (box[3] - box[1]) / tall };
    if (fits && !i) break;
    if (fits) far = s;
    else near = s;
  }
  return best!;
}
