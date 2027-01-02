// The light of the two themes, as numbers.
import type { Tint } from "./scene";

type Rgb = readonly [number, number, number];
export interface Look {
  /** The table, and how much brighter it is in the middle of the light. */
  table: Rgb;
  pool: Rgb;
  /** How dark a card's shadow is. */
  shade: number;
  /** What the glass takes away of the light on its way through, by its tint. */
  absorb: Record<Tint, Rgb>;
  /** How strong the lamps are in its surface, and a light of its own. */
  shine: number;
  body: Record<Tint, number>;
  /** How much brighter its edge is than the rest of it. */
  edge: number;
  /** An empty groove: how much of the light is left in it. */
  groove: number;
  /** A full groove beside the steps and in the goal, and the one being worked on by tint. */
  full: string;
  goal: string;
  now: Record<Tint, string>;
  /** How much of a full one the one being worked on is, when nothing is wrong. */
  begun: number;
  /** The same under the light that comes and goes (.gm-breath). */
  breathes: number;
  /** How much light a full groove gives, and how much of it is around it. */
  glow: readonly [number, number];
  line: string;
  past: string;
  /** The holes: their bottom in the shadow and in the light. */
  hole: readonly [Rgb, Rgb];
  /** How bright the people are: from the sun, from the lamp at their side, and from the room. */
  people: readonly [number, number, number];
}

export const NIGHT: Look = {
  table: [0.0135, 0.0137, 0.0143],
  pool: [0.04, 0.0396, 0.039],
  shade: 1,
  absorb: {
    clear: [0.0085, 0.0052, 0.0045],
    later: [0.0085, 0.0052, 0.0045],
    waiting: [0.002, 0.007, 0.016],
    failed: [0.002, 0.014, 0.013],
  },
  shine: 1,
  body: { clear: 1, later: 1, waiting: 1, failed: 1 },
  edge: 0,
  groove: 0.42,
  full: "#8cc4f2",
  goal: "#e9edf2",
  now: { clear: "#8cc4f2", later: "#8cc4f2", waiting: "#ffc978", failed: "#ff7d72" },
  begun: 0.26,
  breathes: 0.2,
  glow: [1, 0.11],
  line: "#757a88",
  past: "#a9b2bf",
  hole: [
    [0.03, 0.031, 0.034],
    [0.105, 0.108, 0.115],
  ],
  people: [1.6, 0.9, 1],
};

export const DAY: Look = {
  table: [0.62, 0.625, 0.635],
  pool: [0.42, 0.42, 0.415],
  shade: 0.62,
  absorb: {
    clear: [0.006, 0.004, 0.003],
    later: [0.006, 0.004, 0.003],
    waiting: [0.002, 0.014, 0.05],
    failed: [0.002, 0.034, 0.03],
  },
  shine: 0.8,
  body: { clear: 36, later: 12, waiting: 30, failed: 30 },
  edge: 0.9,
  groove: 0.62,
  full: "#a4cdf4",
  goal: "#7d8592",
  now: { clear: "#2272cf", later: "#2272cf", waiting: "#e0861a", failed: "#d2483f" },
  begun: 0.95,
  breathes: 0.3,
  glow: [0.86, 0.02],
  line: "#8d949e",
  past: "#a7adb6",
  hole: [
    [0.3, 0.305, 0.315],
    [0.52, 0.525, 0.535],
  ],
  people: [1.7, 0.8, 0.95],
};
