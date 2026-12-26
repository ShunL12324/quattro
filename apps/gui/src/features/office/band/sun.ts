// The light over the office at a time of the day: where the sun stands, what the sky gives, and how much of the light
// comes from lamps and screens. Colours are linear.
type Three = readonly [number, number, number];

export interface Light {
  /** Towards the sun (or the moon), of length 1. */
  to: Three;
  sun: Three;
  /** From above, and back from the floor. */
  sky: Three;
  bounce: Three;
  /** How much the lamps and screens give, 0 to 1. */
  lamps: number;
}

/** By the hour; in between it goes from one to the next. */
const DAY: readonly (Light & { hour: number })[] = [
  {
    ...{ hour: 5.2, to: [-1.3, -1, 1.9], sun: [0.09, 0.12, 0.23] },
    ...{ sky: [0.085, 0.105, 0.19], bounce: [0.06, 0.07, 0.12], lamps: 1 },
  },
  {
    ...{ hour: 6.8, to: [-2.4, -0.7, 1.15], sun: [0.78, 0.42, 0.29] },
    ...{ sky: [0.25, 0.26, 0.36], bounce: [0.17, 0.16, 0.2], lamps: 0.55 },
  },
  {
    ...{ hour: 9, to: [-1.8, -1, 1.7], sun: [0.98, 0.82, 0.6] },
    ...{ sky: [0.36, 0.4, 0.48], bounce: [0.28, 0.28, 0.3], lamps: 0.16 },
  },
  {
    ...{ hour: 13, to: [-0.9, -0.9, 1.9], sun: [0.86, 0.83, 0.77] },
    ...{ sky: [0.42, 0.45, 0.5], bounce: [0.32, 0.32, 0.33], lamps: 0.1 },
  },
  {
    ...{ hour: 16, to: [1.6, -0.9, 1.6], sun: [0.98, 0.78, 0.54] },
    ...{ sky: [0.36, 0.38, 0.45], bounce: [0.29, 0.28, 0.28], lamps: 0.18 },
  },
  {
    ...{ hour: 18, to: [2.4, -0.45, 1.05], sun: [1.3, 0.6, 0.22] },
    ...{ sky: [0.27, 0.24, 0.32], bounce: [0.22, 0.17, 0.17], lamps: 0.5 },
  },
  {
    ...{ hour: 19.4, to: [2.1, -0.6, 1.3], sun: [0.26, 0.17, 0.27] },
    ...{ sky: [0.15, 0.15, 0.26], bounce: [0.1, 0.1, 0.15], lamps: 0.9 },
  },
  {
    ...{ hour: 21, to: [-1.3, -1, 1.9], sun: [0.09, 0.12, 0.23] },
    ...{ sky: [0.085, 0.105, 0.19], bounce: [0.06, 0.07, 0.12], lamps: 1 },
  },
];

const mix = (a: Three, b: Three, k: number): Three => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k,
];

/** `lift`: how much lighter the night is than it would be, for a light page. */
export function lightAt(hour: number, lift = 0): Light {
  let i = DAY.findIndex((d) => d.hour > hour);
  if (i < 1) i = 0;
  const [a, b] = i ? [DAY[i - 1], DAY[i]] : [DAY[0], DAY[0]];
  const k = i ? (hour - a.hour) / (b.hour - a.hour) : 0;
  const to = mix(a.to, b.to, k);
  const long = Math.hypot(...to);
  const lamps = a.lamps + (b.lamps - a.lamps) * k;
  const more = mix([0, 0, 0], [0.24, 0.27, 0.36], lift * lamps);
  const add = (c: Three): Three => [c[0] + more[0], c[1] + more[1], c[2] + more[2]];
  return {
    to: [to[0] / long, to[1] / long, to[2] / long],
    sun: mix(a.sun, b.sun, k),
    sky: add(mix(a.sky, b.sky, k)),
    bounce: add(mix(a.bounce, b.bounce, k)),
    lamps,
  };
}
export const hourOf = (d: Date) => d.getHours() + d.getMinutes() / 60;
