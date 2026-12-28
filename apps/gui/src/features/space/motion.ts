// One kind of movement for everything in the space: it starts softly, ends softly, never overshoots, and can be sent
// elsewhere on the way. Once everything has arrived nothing asks for another picture.
import { reduced } from "../../design/motion";
import type { Pace } from "./figures";

let clock = 0;
let step = 0;
let busy = false;
let figure: Pace = false;
let cut = false;
// (asked once per picture: it reads the page, and every spring wants to know)
let off = reduced();
const speeds = new WeakMap<object, Record<string, number>>();
const rank = (p: Pace) => (p === "fast" ? 3 : p === "work" ? 2 : p === "slow" ? 1 : 0);

export const time = () => clock;
export const moving = () => busy;
export const figurePace = (): Pace => figure;
/** Something in the layout or camera moves that is not a spring: keep drawing everything. */
export const stir = () => void (busy = true);
/** In-place figure movement requests a redraw cadence (`fast`, `work`, or `slow`). */
export const pace = (p: Pace) => {
  if (rank(p) > rank(figure)) figure = p;
};
/** Without movement everything is at its end at once. */
export const still = () => cut || off;
/** Still waiting for its moment; without movement nothing waits. */
export const before = (t: number) => !still() && clock < t;

export function tick(seconds: number) {
  step = seconds;
  clock += seconds;
  off = reduced();
  busy = false;
  figure = false;
}
/** Runs `f` without the way there. */
export function instantly(f: () => void) {
  const was = cut;
  cut = true;
  try {
    f();
  } finally {
    cut = was;
  }
}

type Keys<T> = { [K in keyof T]-?: T[K] extends number | undefined ? K : never }[keyof T] & string;
/** Puts `o[k]` there, at rest. */
export function put<T extends object>(o: T, k: Keys<T>, to: number) {
  (o as Record<string, number>)[k] = to;
  const v = speeds.get(o);
  if (v) v[k] = 0;
}
/** Brings `o[k]` nearer to its end, about 95 % of the way in 2.4 × `t` seconds. `from`: it waits for this moment. */
export function ease<T extends object>(o: T, k: Keys<T>, to: number, t = 0.16, from = 0): number {
  const at = o as Record<string, number | undefined>;
  const v = speeds.get(o) ?? {};
  speeds.set(o, v);
  const now = at[k];
  if (still() || now === undefined || Number.isNaN(now)) {
    v[k] = 0;
    return (at[k] = to);
  }
  if (clock < from) busy = true;
  if (now === to && !v[k]) return to;
  const w = 2 / t;
  const x = w * step;
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const c = now - to;
  const m = ((v[k] ?? 0) + w * c) * step;
  v[k] = ((v[k] ?? 0) - w * m) * e;
  const next = to + (c + m) * e;
  if (Math.abs(next - to) < 0.004 && Math.abs(v[k]) < 0.04) {
    v[k] = 0;
    return (at[k] = to);
  }
  busy = true;
  return (at[k] = next);
}
