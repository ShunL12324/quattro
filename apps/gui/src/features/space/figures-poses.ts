// The poses and ongoing motions of the people in the 3D view: what each state looks like and how it moves while active.
import type { Joint } from "./figures-made";

/**
 * What somebody does. `ask` waits for the boss, `stuck` cannot go on, `wait` waits for somebody else, `hand` has handed
 * in, `cheer` has just finished (once, then `stand`), `walk` is on the way to another place.
 */
export type Act = "write" | "read" | "run" | "ask" | "stuck" | "wait" | "hand" | "cheer" | "sleep" | "stand" | "walk";

/** How often another picture is needed: `fast` for transitions/walks/cheers, `work` for active work, `slow` for quiet loops. */
export type Pace = false | "slow" | "work" | "fast";

const rank = (p: Pace) => (p === "fast" ? 3 : p === "work" ? 2 : p === "slow" ? 1 : 0);
export const faster = (a: Pace, b: Pace): Pace => (rank(b) > rank(a) ? b : a);
export const soft = (k: number) => k * k * (3 - 2 * k);

// ---- a pose is a row of numbers, so one goes over into another by mixing them
export const PARTS = [
  ...["up", "flat", "lean", "side", "turn", "nod", "look", "tilt"],
  ...["ax", "ay", "az", "bx", "by", "bz", "legA", "legB"],
  ...["ex", "ey"],
  ...["laptop", "book", "gear", "sign", "mark", "folder", "glass", "zed"],
] as const;
export type Part = (typeof PARTS)[number];
export type Pose = Record<Part, number>;
export const HELD = new Set<Part>(["laptop", "book", "gear", "sign", "mark", "folder", "glass", "zed"]);
export type Held = "laptop" | "book" | "gear" | "sign" | "mark" | "folder" | "glass" | "zed";

export const REST: Pose = {
  ...{ up: 0, flat: 0, lean: 0, side: 0, turn: 0.25, nod: 0, look: 0, tilt: 0 },
  ...{ ax: 0.22, ay: 0.05, az: 0.05, bx: -0.22, by: 0.05, bz: 0.05, legA: 0, legB: 0, ex: 0, ey: 0 },
  ...{ laptop: 0, book: 0, gear: 0, sign: 0, mark: 0, folder: 0, glass: 0, zed: 0 },
};
/** Sitting on the ground with the legs forward. */
export const SIT = { up: -0.075, legA: -1.45, legB: -1.45 };

/** What tells the most is a little larger than life: it has to be read from far. */
export const LARGER: Partial<Record<Joint, number>> = {
  laptop: 1.12,
  sign: 1.18,
  mark: 1.3,
  glass: 1.35,
  book: 1.2,
  zed: 1.35,
  zed2: 1.35,
};
/** Somebody waves heartily this long when asking, then settles into a gentle continuous beckon. */
export const WAVE = 2.4;
export const CHEER = 1.9;
/** One calm breath of a sleeper, in seconds; varied slightly per person so sleepers drift apart. */
export const BREATH = 4.2;
/** One Z rising from a sleeper and shrinking away, in seconds. */
export const DRIFT = 3.6;

export type Face = "eyes" | "glad" | "shut" | "worried";
export interface Doing {
  pose: Partial<Pose>;
  face: Face;
  /** The part that moves, with per-person staggered phase `t` (and unshifted `raw` seconds since state start). */
  move?: (p: Pose, t: number, raw?: number) => void;
  /** For how long a one-shot action moves; without it as long as they do it. */
  lasts?: number;
  /** Cadence for ongoing states; defaults to `"fast"` for one-shot actions. */
  pace?: "slow" | "work";
}

export const DOING: Record<Act, Doing> = {
  stand: {
    pose: {},
    face: "eyes",
    pace: "slow",
    move(p, t) {
      const b = Math.sin(t * 1.5);
      const sway = Math.sin(t * 0.72);
      p.up += 0.012 * b;
      p.flat -= 0.02 * b;
      p.side += 0.025 * sway;
      p.look += 0.05 * Math.sin(t * 0.62);
      p.tilt += 0.024 * sway;
      p.ay += 0.008 * b;
      p.by += 0.008 * b;
    },
  },
  write: {
    pose: {
      ...SIT,
      turn: 0.4,
      look: -0.12,
      nod: 0.06,
      lean: 0.03,
      ax: 0.09,
      ay: 0.09,
      az: 0.2,
      bx: -0.09,
      by: 0.09,
      bz: 0.2,
      ey: -0.022,
      laptop: 1,
    },
    face: "eyes",
    pace: "work",
    move(p, t) {
      const cadence = 0.7 + 0.3 * Math.sin(t * 1.15);
      p.ay += 0.02 * cadence * Math.max(0, Math.sin(t * 12));
      p.by += 0.02 * cadence * Math.max(0, Math.sin(t * 12 + 2.4));
      p.nod += 0.024 * Math.sin(t * 2.1);
      p.look += 0.055 * Math.sin(t * 0.9);
      p.up += 0.007 * Math.sin(t * 1.6);
    },
  },
  read: {
    pose: { turn: 0.24, nod: 0.12, ax: 0.22, ay: 0.1, az: 0.22, bx: -0.22, by: 0.1, bz: 0.22, ey: -0.02, book: 1 },
    face: "eyes",
    pace: "work",
    move(p, t) {
      // the eyes go along the lines, and jump back, with a gentle head follow and subtle book sway
      const line = (t * 0.55) % 1;
      const scan = line < 0.85 ? line / 0.85 - 0.5 : 0.5 - (line - 0.85) / 0.15;
      p.ex += 0.026 * scan;
      p.look += 0.05 * scan;
      p.nod += 0.024 * Math.sin(t * 1.1);
      p.up += 0.008 * Math.sin(t * 1.5);
      p.ay += 0.01 * Math.sin(t * 1.4);
      p.by -= 0.008 * Math.sin(t * 1.4);
    },
  },
  run: {
    pose: {
      turn: 0.3,
      nod: 0.1,
      look: 0.05,
      ax: 0.22,
      ay: 0.12,
      az: 0.15,
      bx: -0.05,
      by: 0.12,
      bz: 0.17,
      ex: 0.02,
      ey: -0.02,
      gear: 1,
    },
    face: "eyes",
    pace: "work",
    move(p, t) {
      p.ay += 0.022 * Math.sin(t * 2.2);
      p.by -= 0.022 * Math.sin(t * 2.2);
      p.nod += 0.024 * Math.sin(t * 2.2);
      p.tilt += 0.022 * Math.sin(t * 1.1);
      p.up += 0.008 * Math.sin(t * 4.4);
    },
  },
  ask: {
    pose: { turn: 0, tilt: -0.07, ax: 0.42, ay: 0.4, az: 0.06, bx: -0.4, by: 0.17, bz: 0.17, sign: 1 },
    face: "glad",
    pace: "slow",
    move(p, t, raw = t) {
      const intro = raw < WAVE ? soft(Math.min(1, raw * 4)) * soft(Math.min(1, Math.max(0, (WAVE - raw) / 0.6))) : 0;
      if (intro > 0) {
        p.ax += 0.075 * intro * Math.sin(raw * 10.5);
        p.ay -= 0.02 * intro * Math.abs(Math.sin(raw * 10.5));
        p.up += 0.025 * intro * Math.abs(Math.sin(raw * 5.2));
      }
      const calm = 1 - intro * 0.6;
      const sway = Math.sin(t * 1.6);
      p.ax += 0.036 * calm * sway;
      p.ay += 0.014 * calm * Math.cos(t * 1.6);
      p.by += 0.014 * calm * Math.sin(t * 1.6 + 0.8);
      p.tilt += 0.045 * calm * sway;
      p.up += 0.011 * calm * sway;
    },
  },
  stuck: {
    pose: {
      ...SIT,
      turn: 0.12,
      nod: 0.13,
      lean: 0.12,
      ax: 0.2,
      ay: 0.21,
      az: 0.24,
      bx: -0.2,
      by: 0.21,
      bz: 0.24,
      ey: -0.012,
      mark: 1,
    },
    face: "worried",
    pace: "slow",
    move(p, t) {
      const s = Math.sin(t * 1.65);
      const think = Math.sin(t * 0.92);
      p.up += 0.012 * s;
      p.flat -= 0.02 * s;
      p.nod += 0.036 * s;
      p.tilt += 0.048 * think;
      p.look += 0.05 * Math.sin(t * 0.68);
      p.ax += 0.012 * think;
      p.bx += 0.012 * think;
    },
  },
  wait: {
    // (the hourglass stands beside them, and they look at it)
    pose: {
      turn: 0.05,
      look: 0.3,
      nod: 0.1,
      tilt: -0.1,
      ax: 0.15,
      ay: 0.14,
      az: 0.19,
      bx: -0.15,
      by: 0.14,
      bz: 0.19,
      ex: 0.02,
      ey: -0.02,
      glass: 1,
    },
    face: "eyes",
    pace: "slow",
    move(p, t) {
      const w = Math.sin(t * 1.55);
      const shift = Math.sin(t * 0.78);
      p.up += 0.012 * w;
      p.flat -= 0.018 * w;
      p.side += 0.034 * shift;
      p.look += 0.055 * Math.sin(t * 0.95);
      p.tilt += 0.032 * shift;
      p.ay += 0.008 * w;
      p.by += 0.008 * w;
    },
  },
  hand: {
    pose: { turn: 0.08, lean: 0.1, nod: -0.1, ax: 0.15, ay: 0.12, az: 0.24, bx: -0.15, by: 0.12, bz: 0.24, folder: 1 },
    face: "glad",
    pace: "slow",
    move(p, t) {
      const h = Math.sin(t * 1.7);
      const offer = Math.sin(t * 0.85);
      p.up += 0.013 * h;
      p.flat -= 0.018 * h;
      p.ay += 0.015 * h;
      p.by += 0.015 * h;
      p.az += 0.014 * offer;
      p.bz += 0.014 * offer;
      p.nod -= 0.03 * h;
      p.tilt += 0.03 * offer;
    },
  },
  cheer: {
    pose: { turn: 0, nod: -0.1, ax: 0.41, ay: 0.42, az: 0.03, bx: -0.41, by: 0.42, bz: 0.03 },
    face: "glad",
    lasts: CHEER,
    move(p, t) {
      const hop = Math.abs(Math.sin(t * 5.2)) * Math.max(0, 1 - t / CHEER);
      p.up += 0.24 * hop;
      p.legA -= 0.5 * hop;
      p.legB += 0.4 * hop;
      p.side += 0.08 * Math.sin(t * 5.2) * Math.max(0, 1 - t / CHEER);
    },
  },
  sleep: {
    pose: {
      ...SIT,
      turn: 0.2,
      nod: 0.24,
      tilt: 0.34,
      side: -0.06,
      ax: 0.1,
      ay: 0.03,
      az: 0.17,
      bx: -0.1,
      by: 0.03,
      bz: 0.17,
      zed: 1,
    },
    face: "shut",
    pace: "slow",
    move(p, t) {
      const b = Math.sin(t * ((Math.PI * 2) / BREATH));
      p.up += 0.015 * b;
      p.flat -= 0.026 * b;
      p.nod -= 0.055 * b;
      p.tilt += 0.024 * b;
      p.lean -= 0.022 * b;
    },
  },
  walk: {
    // (`t` counts hops here, not seconds: the feet leave the ground as often as the way is long)
    pose: { turn: 0.7, lean: 0.08, ay: 0.08, by: 0.08 },
    face: "glad",
    move(p, t) {
      const high = Math.sin(Math.PI * (t % 1));
      const foot = Math.floor(t) % 2 ? -1 : 1;
      p.up += 0.17 * high;
      p.flat += 0.1 * (1 - Math.min(1, high * 2.5));
      p.legA -= (0.2 + 0.4 * foot) * high;
      p.legB -= (0.2 - 0.4 * foot) * high;
      p.ay += 0.16 * high;
      p.by += 0.16 * high;
      p.side += 0.06 * foot * high;
    },
  },
};
