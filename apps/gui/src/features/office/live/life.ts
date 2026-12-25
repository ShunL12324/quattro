// What people do with themselves: while they work, rest, wait, ask or are stuck, each goes from one small thing to the
// next in an order and at times of their own. Nothing here repeats like a film: breath, glances and hands follow slow
// irregular curves, and one movement runs out softly into the next, wherever it is interrupted.
import { type Build, DESK, DRINK, P, PHONE, type Pose, put, SEAT, sit, SIZE, stand } from "./poses";

const { sin, cos, abs, max, min, PI } = Math;
const TAU = PI * 2;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const smooth = (a: number, b: number, t: number) => {
  const k = min(1, max(0, (t - a) / (b - a)));
  return k * k * (3 - 2 * k);
};
/** Up at a, down again at b, each in `soft` seconds. */
const pulse = (t: number, a: number, b: number, soft: number) => smooth(a, a + soft, t) * (1 - smooth(b, b + soft, t));

/** A number from 0 to 1 that is always the same for the same two. */
function chance(n: number, seed: number) {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((seed * 4096) | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 13), 0x27d4eb2f);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
/** A slow curve without a pattern, from -1 to 1; about one hill a unit of t. */
function drift(t: number, seed: number) {
  const n = Math.floor(t);
  const k = t - n;
  return mix(chance(n, seed), chance(n + 1, seed), k * k * k * (k * (k * 6 - 15) + 10)) * 2 - 1;
}
/** Looks somewhere, stays, looks elsewhere: from -1 to 1, about every `every` seconds. */
function glance(t: number, seed: number, every: number, ease = 0.55) {
  const n = Math.floor(t / every);
  const at = (n + 0.45 * chance(n, seed + 7)) * every;
  return mix(chance(n - 1, seed), chance(n, seed), smooth(at, at + ease, t)) * 2 - 1;
}

/** 1 in some of the stretches of `every` seconds, 0 in the others. */
function sometimes(t: number, seed: number, every: number, share: number, ease: number) {
  const n = Math.floor(t / every);
  const at = (n + 0.4 * chance(n, seed + 7)) * every;
  const [a, b] = [Number(chance(n - 1, seed) < share), Number(chance(n, seed) < share)];
  return mix(a, b, smooth(at, at + ease, t));
}

/** `t`: seconds into this movement; `now`: the clock, for all that goes on across movements; `s`: whose it is. */
type Move = (p: Pose, b: Build, t: number, now: number, s: number) => void;
interface Habit {
  move: Move;
  /** Seconds, at least and at most. */
  long: readonly [number, number];
  /** How often, next to the others. */
  often: number;
  /** Seen from afar: only one in a room does such a thing at a time. */
  big?: boolean;
}

const hands = (p: Pose, x: number, y: number, z: number) => {
  put(p, P.handL, x, y, z);
  put(p, P.handR, -x, y, z);
};
const elbows = (p: Pose, x: number, y: number, z: number) => {
  put(p, P.poleL, x, y, z);
  put(p, P.poleR, -x, y, z);
};
const inLap = (p: Pose, b: Build) => {
  hands(p, 0.075, -0.21 * b.front, SEAT + 0.12);
  elbows(p, 1, 0.2, -0.3);
};
/** The head goes there, the shoulders follow a little. */
const look = (p: Pose, x: number, y: number, z: number, follow = 0.22) => {
  put(p, P.head, x, y, z);
  p[P.chest + 2] += z * follow;
};
const lean = (p: Pose, b: Build, x: number, y = 0, z = 0) => put(p, P.chest, x + b.hunch, y, z);

// ------------------------------------------------------------------------------------------------------- at work

/** Hands on the keys: bursts and pauses, each hand at its own pace. */
function keys(p: Pose, now: number, s: number, speed: number, high: number) {
  for (const [k, hand] of [
    [1, P.handL],
    [-1, P.handR],
  ] as const) {
    const own = s + k * 3.1;
    // (a pause now and then: the hand lies still on the keys)
    const busy = smooth(-0.62, -0.38, drift(now * 0.42, own + 1) + 0.25 * drift(now * 0.13, s));
    const beat = speed * now + 0.9 * drift(now * 0.8, own + 2) + own;
    const stroke = max(0, sin(TAU * beat)) ** 2 * mix(0.6, 1, chance(Math.floor(beat), own)) * busy;
    put(p, hand, k * 0.115 + 0.035 * drift(now * 1.1, own + 4) * busy, -0.47 + 0.012 * busy, 0.572 + high * stroke);
  }
  elbows(p, 0.9, 0.35, -0.35);
}
const type: Move = (p, b, _, now, s) => {
  sit(p, b);
  keys(p, now, s, 2.7, 0.04);
  lean(p, b, 0.15 + 0.035 * drift(now * 0.2, s + 5), 0.03 * drift(now * 0.17, s + 6));
  const down = sometimes(now, s + 8, 2.6, 0.3, 0.45);
  look(p, 0.07 + 0.14 * down, 0.03 * drift(now * 0.3, s), 0.13 * glance(now, s + 9, 1.9, 0.4));
};
const hammer: Move = (p, b, _, now, s) => {
  sit(p, b);
  keys(p, now, s, 4.1, 0.07);
  const beat = abs(sin(TAU * 2.05 * now + s));
  lean(p, b, 0.36 + 0.03 * beat, 0.05 * drift(now * 0.7, s + 1));
  look(p, 0.0 + 0.05 * beat, 0.04 * drift(now * 0.6, s), 0.06 * drift(now * 0.9, s + 2));
  p[P.brows] = -0.012;
};
/** Reads what is on the screen, close to it, a hand at the mouse. */
const study: Move = (p, b, t, now, s) => {
  sit(p, b);
  const near = smooth(0.2, 1.4, t);
  lean(p, b, mix(0.15, 0.32, near), 0.04, -0.04);
  look(p, 0.05 + 0.1 * glance(now, s, 1.7, 0.4), 0.05, 0.16 * glance(now, s + 3, 1.3, 0.35), 0.1);
  put(p, P.handL, 0.13, -0.45, 0.565);
  const move = drift(now * 1.3, s + 5);
  put(p, P.handR, -0.3 + 0.03 * move, -0.45 + 0.03 * drift(now * 1.1, s + 6), DESK + 0.05);
  elbows(p, 0.9, 0.35, -0.35);
  p[P.brows] = 0.008 * near;
};
const think: Move = (p, b, t, now, s) => {
  sit(p, b);
  lean(p, b, -0.03 + 0.02 * drift(now * 0.3, s), -0.04);
  put(p, P.handR, -0.05, -0.27, SEAT + b.torso + 0.01 + 0.006 * drift(now * 1.2, s));
  put(p, P.poleR, -0.35, -0.5, -1);
  put(p, P.handL, 0.13, -0.44, 0.565);
  put(p, P.poleL, 0.9, 0.35, -0.35);
  const up = pulse(t, 0.5, 2.2, 0.5);
  look(p, 0.06 - 0.2 * up, 0.1, 0.28 * up * (chance(3, s) > 0.5 ? 1 : -1) + 0.05 * drift(now * 0.6, s));
};

// -------------------------------------------------------------------------------------------------------- at rest

const read: Move = (p, b, t, now, s) => {
  sit(p, b);
  lean(p, b, 0.06 + 0.03 * drift(now * 0.21, s), 0.03 * drift(now * 0.16, s + 1));
  // along the lines and back, down the page; at times a look over its edge
  const line = (now * 0.45 + s) % 1;
  const over = sometimes(now, s + 2, 4.6, 0.25, 0.8);
  look(
    p,
    mix(0.2 + 0.05 * drift(now * 0.2, s + 3), -0.06, over),
    0.09,
    mix(-0.12 + 0.13 * (line < 0.86 ? line / 0.86 : (1 - line) / 0.14), 0.4 * glance(now, s + 4, 4.6, 0.8), over),
    0.12,
  );
  put(p, P.handL, 0.13 + 0.008 * drift(now * 0.5, s + 5), -0.4, 0.62 + 0.014 * drift(now * 0.35, s + 6));
  put(p, P.poleL, 0.9, 0.3, -0.4);
  // the other hand: at the chin, or turning the page
  const turn = pulse(t % 7.3, 4.2, 4.9, 0.45);
  put(p, P.handR, mix(-0.05, 0.03, turn), mix(-0.27, -0.44, turn), mix(SEAT + b.torso + 0.01, 0.7, turn));
  put(p, P.poleR, -0.35, -0.5, -1);
  p[P.sheet] = 1;
  p[P.tilt] = 0.05 * drift(now * 0.4, s + 7) - 0.15 * turn;
};
/** Takes the drink from the desk, drinks, holds it for a moment and puts it back; `neck`: how high that is. */
function drink(p: Pose, b: Build, t: number, now: number, s: number, neck: number) {
  const up = pulse(t, 0.65, 3.5, 0.7);
  const sip = max(pulse(t, 1.1, 1.9, 0.5), 0.9 * pulse(t, 2.7, 3, 0.4) * Number(chance(4, s) > 0.4));
  p[P.chest] += mix(0.12, -0.03, up) - 0.05 * sip;
  look(p, mix(0.2, 0.02, up) - 0.12 * sip, 0, mix(-0.3, 0, up) + 0.4 * glance(now, s + 1, 2.3, 0.7) * up * (1 - sip));
  const [desk, chest, mouth] = [
    [DRINK[0] - 0.045, DRINK[1] + 0.055, DRINK[2] + 0.05],
    [-0.13, -0.32 * b.front, neck - 0.16],
    [-0.045, -0.06 - b.head * 1.02, neck + 0.1],
  ];
  const at = [0, 1, 2].map((i) => mix(mix(desk[i], chest[i], up), mouth[i], sip));
  put(p, P.handR, at[0], at[1], at[2]);
  put(p, P.poleR, -1, 0.1, -0.7);
  p[P.eyes] = 1 - 0.9 * smooth(0.5, 1, sip);
  p[P.mug] = pulse(t, 0.5, 4.2, 0.12);
  p[P.tilt] = -0.6 * smooth(0.6, 1, sip);
}
const tea: Move = (p, b, t, now, s) => {
  sit(p, b);
  put(p, P.handL, 0.14, -0.39, DESK + 0.05);
  drink(p, b, t, now, s, SEAT + b.torso);
};
const around: Move = (p, b, _, now, s) => {
  sit(p, b);
  lean(p, b, -0.17 + 0.03 * drift(now * 0.2, s), 0.05 * drift(now * 0.22, s + 1));
  inLap(p, b);
  look(
    p,
    -0.04 + 0.12 * glance(now, s + 2, 2.9, 0.7),
    0.06 * drift(now * 0.4, s + 3),
    0.75 * glance(now, s + 4, 2.7, 0.75),
  );
  // (a foot swings along)
  p[P.toeR] = -0.22 * (0.5 + 0.5 * sin(now * 3.1 + s)) * smooth(-0.1, 0.3, drift(now * 0.2, s + 6));
};
const dream: Move = (p, b, _, now, s) => {
  sit(p, b);
  lean(p, b, 0.2 + 0.02 * drift(now * 0.2, s), -0.07);
  put(p, P.handR, -0.06, -0.285, SEAT + b.torso + 0.015);
  put(p, P.poleR, -0.3, -0.5, -1);
  put(p, P.handL, 0.02 + 0.01 * drift(now * 0.3, s), -0.42, DESK + 0.045);
  put(p, P.poleL, 1, 0, -0.3);
  look(
    p,
    0.03 + 0.06 * drift(now * 0.25, s + 1),
    -0.16 + 0.05 * drift(now * 0.3, s + 2),
    0.3 * glance(now, s + 3, 3.7, 1),
    0.15,
  );
};
const folded: Move = (p, b, _, now, s) => {
  sit(p, b);
  lean(p, b, -0.11 + 0.02 * drift(now * 0.2, s), 0.04 * drift(now * 0.2, s + 1));
  put(p, P.handL, -0.085, -0.225 * b.front, SEAT + b.torso * 0.6);
  put(p, P.handR, 0.085, -0.225 * b.front, SEAT + b.torso * 0.5);
  elbows(p, 1, 0.1, -0.6);
  look(p, 0.03 + 0.08 * glance(now, s + 2, 3.3, 0.7), 0.05 * drift(now * 0.3, s), 0.55 * glance(now, s + 3, 3, 0.8));
};
const stretch: Move = (p, b, t, now, s) => {
  sit(p, b);
  const k = pulse(t, 0.25, 2.3, 0.8);
  const side = 0.13 * sin((t - 0.6) * 1.9) * k;
  lean(p, b, -0.05 - 0.2 * k, side);
  hands(p, mix(0.09, b.shw * 0.55, k), mix(-0.24, 0.02, k), mix(SEAT + 0.12, SEAT + b.torso + b.arm * 1.68, k));
  p[P.handL] += side * 0.9;
  p[P.handR] += side * 0.9;
  elbows(p, 1, mix(0.2, 0.5, k), -0.3 * (1 - k));
  look(p, -0.26 * k + 0.02 * drift(now, s), side, 0);
  // a yawn goes with it
  const yawn = pulse(t, 0.8, 1.9, 0.45);
  p[P.mouth] = 0.75 * yawn;
  p[P.eyes] = 1 - 0.95 * yawn;
  p[P.brows] = 0.015 * yawn;
};
const neck: Move = (p, b, t, now, s) => {
  sit(p, b);
  const k = pulse(t, 0.1, 3, 0.7);
  const a = TAU * (t / 2.3) * (chance(5, s) > 0.5 ? 1 : -1);
  lean(p, b, -0.06, 0.05 * k * sin(a));
  inLap(p, b);
  p[P.breath] += 0.016 * k * (0.5 + 0.5 * cos(a));
  look(p, 0.08 + 0.2 * k * cos(a), 0.3 * k * sin(a), 0.03 * drift(now, s), 0);
  p[P.eyes] = 1 - 0.92 * k;
};
/** The head sinks, and starts up again. */
const nod: Move = (p, b, t, now, s) => {
  sit(p, b);
  const sink = smooth(0.4, 5.6, t) * (1 - smooth(6.1, 6.6, t));
  const wake = pulse(t, 6.2, 7, 0.35);
  lean(p, b, -0.08 + 0.12 * sink - 0.06 * wake, 0.05 * sink);
  inLap(p, b);
  look(
    p,
    0.02 + 0.42 * sink + 0.05 * sin(now * 1.5) * sink - 0.12 * wake,
    0.14 * sink,
    0.3 * wake * glance(now, s, 1.6),
  );
  p[P.eyes] = 1 - 0.95 * smooth(0.25, 0.5, sink);
  p[P.brows] = 0.02 * wake;
};

// ------------------------------------------------------------------------------------- waiting for somebody, standing

/** On both feet, the weight now on one, now on the other. */
function shift(p: Pose, b: Build, now: number, s: number, far = 1) {
  stand(p, b);
  const w = glance(now, s + 20, 3.4, 0.9) * far;
  p[P.hips] = 0.05 * w;
  p[P.hips + 2] -= 0.012 * abs(w);
  p[P.turnHips + 1] = -0.07 * w;
  p[P.chest + 1] = 0.1 * w;
  p[P.handL] += 0.04 * w;
  p[P.handR] += 0.04 * w;
}
const tap = (p: Pose, now: number, on: number) => {
  p[P.toeR] = -0.4 * max(0, sin(TAU * 2.1 * now)) * on;
};
const lookout: Move = (p, b, _, now, s) => {
  shift(p, b, now, s);
  look(
    p,
    -0.05 + 0.08 * glance(now, s + 1, 2.4, 0.6),
    0.04 * drift(now * 0.3, s),
    0.85 * glance(now, s + 2, 2.3, 0.7),
    0.3,
  );
};
const watch: Move = (p, b, t, now, s) => {
  shift(p, b, now, s, 0.5);
  const k = pulse(t, 0.3, 1.9, 0.45);
  put(p, P.handL, mix(b.shw + 0.06, 0.02, k), mix(-0.04, -0.26 * b.front, k), mix(b.sho - 0.41, b.sho - 0.03, k));
  put(p, P.poleL, 1, 0.2, -0.4);
  put(p, P.handR, -(b.shw + 0.06), -0.02, b.hip + 0.06);
  put(p, P.poleR, -1, 0.5, 0);
  look(p, 0.3 * k - 0.03, 0, 0.1 * k - 0.55 * smooth(2.5, 3.1, t) * (chance(2, s) > 0.5 ? 1 : -1));
  tap(p, now, smooth(2.2, 2.6, t));
};
const hipsy: Move = (p, b, _, now, s) => {
  shift(p, b, now, s, 0.8);
  hands(p, b.shw + 0.05, -0.03, b.hip + 0.06);
  p[P.handL] += p[P.hips];
  p[P.handR] += p[P.hips];
  elbows(p, 1, 0.5, 0);
  look(p, -0.02 + 0.06 * drift(now * 0.4, s), 0.03, 0.6 * glance(now, s + 3, 2.6, 0.7), 0.3);
  tap(p, now, smooth(-0.1, 0.2, drift(now * 0.35, s + 4)));
};
const crossed: Move = (p, b, _, now, s) => {
  shift(p, b, now, s, 0.7);
  put(p, P.handL, p[P.hips] - 0.085, -0.225 * b.front, b.hip + b.torso * 0.6);
  put(p, P.handR, p[P.hips] + 0.085, -0.225 * b.front, b.hip + b.torso * 0.5);
  elbows(p, 1, 0.1, -0.6);
  look(p, 0.04 + 0.08 * glance(now, s + 5, 2.9, 0.7), 0.08, 0.5 * glance(now, s + 6, 2.8, 0.8), 0.3);
  tap(p, now, smooth(0, 0.3, drift(now * 0.3, s + 7)));
};
/** Up on the toes to see farther. */
const tiptoe: Move = (p, b, t, now, s) => {
  stand(p, b);
  const k = pulse(t, 0.3, 1.7, 0.45);
  p[P.hips + 2] += 0.055 * k;
  for (const [foot, toe] of [
    [P.footL, P.toeL],
    [P.footR, P.toeR],
  ] as const) {
    p[toe] = 0.5 * k;
    p[foot + 2] += 0.045 * k;
  }
  // a hand over the eyes
  put(p, P.handR, mix(-(b.shw + 0.09), -0.17, k), mix(-0.04, -0.29, k), mix(b.sho - 0.42, b.neck + b.head * 1.35, k));
  put(p, P.poleR, -1, 0.1, -0.3);
  look(p, -0.06 * k, 0, 0.6 * k * glance(now, s, 1.6, 0.6), 0.3);
};

// ----------------------------------------------------------------------------------------- stuck, and with a question

const despair: Move = (p, b, _, now, s) => {
  sit(p, b);
  const r = sin(TAU * 0.42 * now + s) * smooth(-0.5, 0.2, drift(now * 0.3, s));
  lean(p, b, 0.4 + 0.03 * drift(now * 0.3, s + 1), 0.03 * r);
  look(p, 0.36, 0.08 * r, 0.16 * r, 0.3);
  hands(p, b.head * 0.93, -0.215 - 0.3 * b.torso, SEAT + b.torso + b.head * 0.75);
  elbows(p, 0.8, -0.6, -1);
  p[P.brows] = 0.01;
  p[P.eyes] = 0.35;
};
const scratch: Move = (p, b, t, now, s) => {
  sit(p, b);
  const rub = sin(TAU * 2.6 * now) * pulse(t, 0.4, 2.8, 0.3);
  lean(p, b, 0.16, -0.04);
  look(p, 0.08, 0.12 + 0.02 * rub, 0.12 * drift(now * 0.7, s), 0.1);
  put(p, P.handR, -0.15 + 0.03 * rub, -0.1, SEAT + b.torso + b.head * 1.72);
  put(p, P.poleR, -1, -0.1, 0.1);
  put(p, P.handL, 0.13, -0.44, 0.565);
  p[P.brows] = 0.016;
};
const sigh: Move = (p, b, t, now, s) => {
  sit(p, b);
  const up = pulse(t, 0.3, 1.5, 0.7);
  lean(p, b, 0.05 - 0.2 * up + 0.12 * smooth(2, 2.8, t));
  look(p, 0.25 - 0.5 * up, 0.05 * drift(now, s), 0.1 * drift(now * 0.5, s + 1));
  p[P.breath] += 0.03 * up;
  inLap(p, b);
  p[P.mouth] = 0.35 * pulse(t, 1.4, 2.1, 0.3);
  p[P.eyes] = 1 - 0.7 * up;
  p[P.brows] = 0.012;
};
/** Both palms up at the screen: why? */
const shrug: Move = (p, b, t, now, s) => {
  sit(p, b);
  const k = pulse(t, 0.2, 1.6, 0.3);
  lean(p, b, 0.02);
  hands(
    p,
    mix(0.12, 0.33, k),
    mix(-0.44, -0.3, k),
    mix(0.57, SEAT + b.torso * 0.86, k) + 0.015 * sin(TAU * 1.7 * now) * k,
  );
  elbows(p, 1, 0.4, -0.8);
  look(p, 0.03, 0.12 * k, 0.12 * drift(now, s));
  p[P.breath] += 0.02 * k;
  p[P.mouth] = 0.4 * k;
  p[P.brows] = 0.02 * k;
};

/** On the feet, the card high over the head, in the hand that is nearer at home; `swing`: how far it goes. */
function card(p: Pose, b: Build, now: number, s: number, swing: number, pace: number) {
  stand(p, b);
  const w = sin(TAU * pace * now + s) * swing;
  p[P.hips] = 0.02 * w;
  p[P.hips + 2] += 0.01;
  lean(p, b, -0.03, -0.08 + 0.05 * w);
  put(p, P.handL, b.shw + 0.06 + 0.09 * w, -0.04, b.sho + b.arm * 1.97);
  put(p, P.poleL, 1, 0.2, -0.3);
  put(p, P.handR, -(b.shw + 0.08), -0.02, b.hip + 0.06);
  put(p, P.poleR, -1, 0.5, 0);
  p[P.card] = 1;
  p[P.tilt] = 0.22 * w;
  p[P.brows] = 0.02;
  p[P.toeL] = p[P.toeR] = 0.18;
  p[P.footL + 2] += 0.01;
  p[P.footR + 2] += 0.01;
}
const wave: Move = (p, b, _, now, s) => {
  card(p, b, now, s, 1, 0.95 + 0.25 * chance(1, s));
  look(p, -0.05, -0.05 * p[P.tilt], 0.2 * glance(now, s + 2, 2.4, 0.6));
  p[P.mouth] = 0.55;
};
const hold: Move = (p, b, _, now, s) => {
  card(p, b, now, s, 0.3 * drift(now * 0.5, s), 0.5);
  look(p, -0.03, 0.05, 0.6 * glance(now, s + 3, 1.9, 0.6), 0.3);
  p[P.hips] += 0.03 * drift(now * 0.3, s + 4);
};
const hop: Move = (p, b, t, now, s) => {
  const on = pulse(t, 0.15, 1.5, 0.25);
  card(p, b, now, s, 1, 1.6);
  const up = 0.075 * abs(sin(TAU * 1.15 * t)) * on;
  p[P.hips + 2] += up;
  p[P.footL + 2] += up;
  p[P.footR + 2] += up;
  p[P.handR + 2] += up;
  p[P.handL + 2] += up;
  look(p, -0.08, 0, 0.1 * drift(now, s));
  p[P.mouth] = 0.9;
};

// ------------------------------------------------------------------------------------------------- with a colleague

/** A call at the own desk; `side`: where the others sit, -1 to their right, 1 to their left. */
const calls =
  (side: number, set: boolean) =>
  (p: Pose, b: Build, far = 1) => {
    sit(p, b);
    p[P.chest + 2] = side * 0.2 * far;
    put(p, P.poleL, 0.9, -0.15, -0.8);
    if (set) p[P.headset] = 1;
    else p[P.phone] = p[P.ear] = 1;
  };
const hears = (side: number, set: boolean): Move => {
  const call = calls(side, set);
  return (p, b, t, now, s) => {
    call(p, b);
    p[P.chest] = b.hunch - 0.05 + 0.03 * drift(now * 0.3, s);
    // yes, … yes: two small nods, then a while of listening
    const yes = smooth(-0.15, 0.1, drift(now * 0.75, s + 1));
    look(
      p,
      0.02 + 0.17 * yes * (0.5 - 0.5 * cos(TAU * 1.5 * now)),
      0.07 * side + 0.05 * drift(now * 0.4, s + 2),
      side * 0.4 + 0.12 * drift(now * 0.5, s + 3),
      0.1,
    );
    // with both hands free: on the desk, or the chin in one of them
    const chin = set && chance(9, s) > 0.5 ? 1 : 0;
    if (set) put(p, P.handL, 0.12, -0.42, DESK + 0.05);
    if (set) put(p, P.poleL, 0.9, 0.35, -0.35);
    put(p, P.handR, mix(-0.13, -0.05, chin), mix(-0.41, -0.285, chin), mix(DESK + 0.05, SEAT + b.torso + 0.01, chin));
    put(p, P.poleR, mix(-0.9, -0.35, chin), mix(0.3, -0.5, chin), mix(-0.4, -1, chin));
    p[P.mouth] = 0.35 * pulse(t % 2.7, 1.5, 1.7, 0.12);
    p[P.brows] = 0.008 * yes;
  };
};
const speaks = (side: number, set: boolean): Move => {
  const call = calls(side, set);
  return (p, b, _, now, s) => {
    call(p, b);
    const says = smooth(-0.7, -0.45, drift(now * 0.6, s + 1));
    const [l, r] = [
      set ? smooth(-0.1, 0.5, drift(now * 1.1, s + 2)) * says : 0,
      smooth(-0.3, 0.4, drift(now * 1.1, s + 3)) * says,
    ];
    p[P.chest] = b.hunch + 0.06 + 0.04 * drift(now * 0.6, s + 4);
    p[P.chest + 2] += 0.08 * (l - r);
    const low = SEAT + b.torso * 0.5;
    const beat = 0.022 * sin(now * 10);
    if (set) {
      put(p, P.handL, mix(0.14, 0.29, l), mix(-0.36, -0.34, l), mix(low, low + 0.17, l) + beat * l);
      put(p, P.poleL, 0.9, 0.4, -0.7);
    }
    put(p, P.handR, -mix(0.14, 0.3, r), mix(-0.36, -0.34, r), mix(low, low + 0.17, r) - beat * r);
    put(p, P.poleR, -0.9, 0.4, -0.7);
    look(
      p,
      0.02 + 0.07 * drift(now * 1.3, s + 5),
      0.08 * (l - r) + 0.04 * drift(now * 0.8, s + 6),
      side * 0.42 + 0.14 * drift(now * 0.7, s + 7),
      0,
    );
    p[P.mouth] = says * max(0, 0.45 + 0.55 * sin(now * 13 + 3 * drift(now * 2, s)));
    p[P.brows] = 0.014 * max(l, r);
  };
};
/** The hand goes to the phone and brings it to the ear, or back (`k` from 1 to 0). */
const phone =
  (up: boolean): Move =>
  (p, b, t, now, s) => {
    sit(p, b);
    const k = up ? smooth(PICK * 0.42, PICK, t) : 1 - smooth(0, PUT * 0.65, t);
    lean(p, b, mix(0.12, 0, k), 0, mix(0.12, 0, k));
    look(p, mix(0.2, 0.03, k), 0, mix(0.35, 0, k) + 0.04 * drift(now, s), 0);
    put(p, P.handL, PHONE[0], PHONE[1], PHONE[2] + 0.035);
    put(p, P.poleL, 0.9, mix(0.35, -0.15, k), mix(-0.35, -0.8, k));
    put(p, P.handR, -0.13, -0.42, DESK + 0.05);
    p[P.ear] = k;
    p[P.phone] = up ? smooth(PICK * 0.34, PICK * 0.5, t) : 1 - smooth(PUT * 0.6, PUT * 0.8, t);
  };
/** Both hands put the headset on, or take it off. */
const headset =
  (on: boolean): Move =>
  (p, b, t) => {
    sit(p, b);
    const k = on ? 1 - smooth(PICK * 0.7, PICK, t) : pulse(t, 0, PUT * 0.5, 0.3);
    hands(p, mix(0.13, b.head * 1.3, k), mix(-0.4, -0.06, k), mix(DESK + 0.06, SEAT + b.torso + b.head * 1.05, k));
    elbows(p, 1, mix(0.35, -0.3, k), mix(-0.35, -0.6, k));
    lean(p, b, 0.03);
    look(p, 0.14 * k, 0, 0);
    p[P.headset] = on ? smooth(PICK * 0.3, PICK * 0.6, t) : 1 - smooth(PUT * 0.35, PUT * 0.6, t);
  };
/** Holds the folder out, lays it down, and is glad. */
const submit: Move = (p, b, t) => {
  stand(p, b);
  const out = smooth(0.15, 0.7, t) * (1 - smooth(1, 1.35, t));
  const gone = smooth(1, 1.3, t);
  const up = pulse(t, 1.35, 1.95, 0.25);
  for (const [k, hand] of [
    [1, P.handL],
    [-1, P.handR],
  ] as const) {
    const low = [k * (b.shw + 0.07), -0.05, b.sho - 0.39] as const;
    const holds = [k * 0.125, mix(-0.2 * b.front, -0.36, out), mix(b.sho - 0.15, DESK + 0.1, out)] as const;
    const high = [k * (b.shw + 0.12), -0.03, b.sho + b.arm * 1.7] as const;
    put(p, hand, ...([0, 1, 2].map((i) => mix(mix(holds[i], low[i], gone), high[i], up)) as [number, number, number]));
  }
  elbows(p, 1, 0.5 - up, -0.5);
  const hopped = 0.07 * abs(sin(TAU * 1.5 * (t - 1.35))) * up;
  p[P.hips + 2] += hopped;
  p[P.footL + 2] += hopped;
  p[P.footR + 2] += hopped;
  p[P.toeL] = p[P.toeR] = 5 * hopped;
  lean(p, b, 0.02 + 0.28 * out - 0.06 * up);
  look(p, 0.2 * out - 0.12 * up, 0, 0);
  p[P.folder] = 1 - smooth(1, 1.1, t);
  p[P.tilt] = -1.35 * smooth(0.2, 0.7, t);
  p[P.mouth] = up;
  p[P.eyes] = 1 - 0.85 * up;
};
/** The same on the feet. */
const gulp: Move = (p, b, t, now, s) => {
  shift(p, b, now, s, 0.3);
  drink(p, b, t, now, s, b.hip + b.torso);
};
const still: Move = (p, b, _, now, s) => {
  shift(p, b, now, s, 0.5);
  look(p, -0.06, 0, 0.35 * glance(now, s, 2.2, 0.6));
};
/** One round of the steps covers 0.54 units, whoever walks. */
export const ROUND = 0.54;
function steps(p: Pose, b: Build, walked: number, pace: number) {
  stand(p, b);
  const t = walked / ROUND;
  const far = 0.135 * (b.thigh / 0.17) * mix(0.35, 1, pace);
  for (const [k, foot, toe, hand, pole, o] of [
    [1, P.footL, P.toeL, P.handL, P.poleL, 0],
    [-1, P.footR, P.toeR, P.handR, P.poleR, 0.5],
  ] as const) {
    const f = (((t + o) % 1) + 1) % 1;
    // on the floor for the first half of a round, in the air for the other
    const j = f * 2 - 1;
    const down = j < 0;
    const y = down ? mix(-far, far, f * 2) : mix(far, -far, smooth(0, 1, j));
    const z = down ? 0 : 0.085 * sin(PI * j) * mix(0.5, 1, pace);
    const rolls = f < 0.17 ? mix(-0.25, 0, f * 6) : 0.45 * smooth(0.36, 0.5, f);
    const a = down ? rolls : mix(0.45, -0.25, j);
    put(p, foot, k * b.hipw * 0.8, y, b.ankle + z + max(0, a) * 0.05);
    p[toe] = a * pace;
    const swing = cos(TAU * (t + o)) * pace;
    put(p, hand, k * (b.shw + 0.1), swing * 0.17 - 0.03, b.sho - b.arm * 1.62 + 0.05 * abs(swing) - 0.02);
    put(p, pole, k * 0.35, 1, -0.1);
  }
  const c = cos(TAU * t) * pace;
  p[P.hips + 2] += (-0.02 + 0.03 * abs(sin(TAU * t))) * pace;
  put(p, P.turnHips, 0.03 * pace, 0.05 * c, 0.1 * c);
  lean(p, b, 0.02 + 0.03 * pace, -0.07 * c, -0.2 * c);
  put(p, P.head, 0, 0.05 * c, 0);
}

// --------------------------------------------------------------------------------------------------- one after the other

/** What somebody in a call does; `side` as in `calls`. */
export const callClip = (set: boolean, says: boolean, side: -1 | 0 | 1) =>
  `${set ? "headset" : "phone"} ${says ? "says" : "hears"} ${side}`;
/** Seconds to pick the phone up (or put a headset on), and to put it away. */
export const PICK = 1;
export const PUT = 0.9;

const HABITS: Record<string, Habit[]> = {
  type: [
    { move: type, long: [6, 16], often: 6 },
    { move: hammer, long: [2.5, 5], often: 1.2 },
    { move: study, long: [3, 7], often: 2 },
    { move: think, long: [2.8, 4.5], often: 1.2 },
  ],
  idle: [
    { move: read, long: [8, 18], often: 3 },
    { move: tea, long: [4.6, 4.6], often: 1.8, big: true },
    { move: around, long: [6, 12], often: 2.4 },
    { move: dream, long: [6, 12], often: 1.6 },
    { move: folded, long: [6, 11], often: 1.4 },
    { move: stretch, long: [3.5, 3.5], often: 1.5, big: true },
    { move: neck, long: [3.9, 3.9], often: 1 },
    { move: nod, long: [7.6, 7.6], often: 0.7, big: true },
  ],
  // (a page in the hands; the screen; and rest where there is no desk)
  read: [{ move: read, long: [8, 18], often: 1 }],
  watch: [
    { move: study, long: [5, 11], often: 3 },
    { move: think, long: [2.8, 4.5], often: 1 },
  ],
  rest: [
    { move: around, long: [6, 12], often: 3 },
    { move: folded, long: [6, 11], often: 2 },
    { move: read, long: [8, 18], often: 2 },
    { move: neck, long: [3.9, 3.9], often: 0.6 },
    { move: stretch, long: [3.5, 3.5], often: 0.8, big: true },
    { move: nod, long: [7.6, 7.6], often: 0.5, big: true },
  ],
  about: [
    { move: still, long: [4, 9], often: 2 },
    { move: hipsy, long: [4, 8], often: 1 },
    { move: crossed, long: [4, 8], often: 1.4 },
  ],
  wait: [
    { move: lookout, long: [4, 8], often: 2.4 },
    { move: watch, long: [3.8, 4.4], often: 2.6 },
    { move: hipsy, long: [4, 8], often: 2 },
    { move: crossed, long: [4, 8], often: 2 },
    { move: tiptoe, long: [2.6, 2.6], often: 1, big: true },
    { move: gulp, long: [4.6, 4.6], often: 1.2, big: true },
  ],
  stuck: [
    { move: despair, long: [5, 10], often: 4 },
    { move: scratch, long: [3.4, 3.8], often: 1.6 },
    { move: sigh, long: [3.2, 3.8], often: 1.2 },
    { move: shrug, long: [2.2, 2.4], often: 1.2 },
  ],
  ask: [
    { move: wave, long: [3, 6], often: 3 },
    { move: hold, long: [2.5, 4.5], often: 2 },
    { move: hop, long: [2, 2], often: 1, big: true },
  ],
  ...Object.fromEntries(
    Object.entries({
      submit,
      stand: still,
      "phone up": phone(true),
      "phone down": phone(false),
      "headset on": headset(true),
      "headset off": headset(false),
      ...Object.fromEntries(
        ([-1, 0, 1] as const).flatMap((side) =>
          ([false, true] as const).flatMap((set) => [
            [callClip(set, true, side), speaks(side, set)],
            [callClip(set, false, side), hears(side, set)],
          ]),
        ),
      ),
    }).map(([clip, move]) => [clip, [{ move, long: [60, 60], often: 1 }]]),
  ),
};

/** How quickly one movement runs out into the next (a second: 1 % of it is left). */
const EASE = 6.5;
const SOON = 0.004;

/** One person's way through the day. */
export class Life {
  readonly pose: Pose = new Float64Array(SIZE);
  /** At something seen from afar right now. */
  big = false;
  private readonly seed: number;
  private readonly speed = new Float64Array(SIZE);
  private readonly shown = new Float64Array(SIZE);
  private readonly rest = new Float64Array(SIZE);
  private readonly restSpeed = new Float64Array(SIZE);
  /** The pose a moment later, to see how fast a new movement begins. */
  private readonly soon: Pose = new Float64Array(SIZE);
  private clip = "";
  private habit: Habit | null = null;
  private since = 0;
  private until = 0;
  private last = 0;
  private turns = 0;

  constructor(
    name: string,
    private readonly build: Build,
  ) {
    let h = 7;
    for (const c of name) h = (Math.imul(h, 31) + c.codePointAt(0)!) >>> 0;
    this.seed = (h % 8191) / 8.191;
  }

  private next(clip: string, now: number, busy: boolean) {
    const all = HABITS[clip] ?? HABITS.type;
    const free = all.filter((h) => all.length === 1 || (h !== this.habit && !(busy && h.big)));
    let k = chance(++this.turns, this.seed) * free.reduce((n, h) => n + h.often, 0);
    this.habit = free.find((h) => (k -= h.often) < 0) ?? free[0];
    this.since = now;
    this.until = now + mix(...this.habit.long, chance(this.turns, this.seed + 1));
  }

  /** What it would be if nothing had been before. */
  private write(p: Pose, clip: string, now: number, walked: number | null, pace: number) {
    const { build, seed } = this;
    if (this.habit) this.habit.move(p, build, now - this.since, now, seed);
    else {
      steps(p, build, walked ?? 0, pace);
      if (clip === "carry") {
        hands(p, 0.125, -0.2 * build.front, build.sho - 0.15);
        elbows(p, 1, 0.5, -0.5);
        p[P.folder] = 1;
      }
    }
    // breath, and the eyes shut for a moment every few seconds
    const breath = sin(TAU * ((0.22 + 0.07 * chance(1, seed)) * now + 0.3 * drift(now * 0.15, seed + 11)));
    p[P.breath] += 0.011 * breath;
    p[P.chest] += 0.03 * drift(now * 0.42, seed + 16) - 0.024 * breath;
    p[P.chest + 1] += 0.035 * drift(now * 0.37, seed + 17);
    // (nobody holds their head quite still)
    p[P.head] += 0.045 * drift(now * 0.7, seed + 13) + 0.012 * breath;
    p[P.head + 1] += 0.035 * drift(now * 0.5, seed + 14);
    p[P.head + 2] += 0.08 * drift(now * 0.6, seed + 15);
    const n = Math.floor(now / 3.1);
    const blink = abs(now - (n + 0.1 + 0.8 * chance(n, seed + 12)) * 3.1);
    p[P.eyes] = min(p[P.eyes], max(0.08, min(1, blink / 0.085)));
  }

  /** The pose at a time. `walked`: how far on their feet, null for somebody who does not walk; `busy`: somebody else in
   *  the room is at something big. */
  at(clip: string, now: number, busy: boolean, walked: number | null = null, pace = 1): Pose {
    const { pose: p, seed, rest, restSpeed, shown, speed } = this;
    const first = !this.clip;
    const dt = min(0.1, max(1e-4, now - this.last));
    let change = clip !== this.clip;
    if (walked !== null) {
      this.habit = null;
    } else if (change || now >= this.until) {
      this.next(clip, now, busy);
      change = true;
      // (who is seen for the first time is in the middle of something)
      if (first) {
        const into = chance(3, seed) * (this.until - this.since) * 0.8;
        this.since -= into;
        this.until -= into;
      }
    }
    this.big = !!this.habit?.big;
    this.clip = clip;
    this.last = now;
    if (change) this.write(this.soon, clip, now + SOON, walked === null ? null : walked + pace * SOON, pace);
    this.write(p, clip, now, walked, pace);
    if (first) {
      shown.set(p);
      return p;
    }
    // what differs from the picture before, in place and in speed, runs out softly
    const e = Math.exp(-EASE * dt);
    for (let i = 0; i < SIZE; i++) {
      if (change) {
        rest[i] = shown[i] - p[i];
        restSpeed[i] = speed[i] - (this.soon[i] - p[i]) / SOON;
      }
      const c = restSpeed[i] + EASE * rest[i];
      rest[i] = (rest[i] + c * dt) * e;
      restSpeed[i] = (restSpeed[i] - c * EASE * dt) * e;
      const v = p[i] + rest[i];
      speed[i] = (v - shown[i]) / dt;
      shown[i] = p[i] = v;
    }
    return p;
  }
}
