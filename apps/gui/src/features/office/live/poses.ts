// How a person of design/people is posed: a pose says where the hands, the feet and the head are, elbows and knees
// follow, and every bone gets its place from it. A pose is a row of numbers, so two of them mix by mixing the numbers.
// Units and axes are those of the figures: z is up, somebody stands at 0,0 and looks to -y; L is their left, at +x.

/** A person's measures (design/people/live/builds.json). */
export interface Build {
  thigh: number;
  shin: number;
  ankle: number;
  hip: number;
  torso: number;
  neck: number;
  shw: number;
  sho: number;
  arm: number;
  hipw: number;
  head: number;
  /** How far they lean by themselves. */
  hunch: number;
  /** How far the belly keeps the hands off, 1 for most. */
  front: number;
}

/** Where a pose has its numbers. Turns are in radians round x (forward), y (to the side) and z (left). */
export const P = {
  hips: 0,
  turnHips: 3,
  chest: 6,
  head: 9,
  handL: 12,
  poleL: 15,
  handR: 18,
  poleR: 21,
  footL: 24,
  footR: 27,
  toeL: 30,
  toeR: 31,
  /** How much the chest is lifted by a breath. */
  breath: 32,
  /** 1 open, 0 shut. */
  eyes: 33,
  brows: 34,
  mouth: 35,
  /** What is in the hands, 1 when it is there, and how it is tilted. */
  folder: 36,
  card: 37,
  mug: 38,
  sheet: 39,
  tilt: 40,
  /** 0: the phone lies on the desk, 1: it is in the left hand. */
  phone: 41,
  /** How far the left hand is at the ear, wherever that is just now. */
  ear: 42,
  headset: 43,
} as const;
export const SIZE = 44;
export type Pose = Float64Array;

/** The seat of a chair, the desk's top, and how far back somebody sits. */
export const SEAT = 0.355;
export const DESK = 0.505;
const BACK = -0.02;

export function put(p: Pose, at: number, x: number, y: number, z: number) {
  p[at] = x;
  p[at + 1] = y;
  p[at + 2] = z;
}

/** On the chair, the feet before it. */
export function sit(p: Pose, b: Build) {
  p.fill(0);
  put(p, P.hips, 0, BACK, SEAT);
  put(p, P.chest, b.hunch, 0, 0);
  put(p, P.footL, b.hipw + 0.02, -0.23, b.ankle);
  put(p, P.footR, -b.hipw - 0.02, -0.23, b.ankle);
  put(p, P.poleL, 0.9, 0.35, -0.35);
  put(p, P.poleR, -0.9, 0.35, -0.35);
  p[P.eyes] = 1;
}

/** On the feet, the arms down. */
export function stand(p: Pose, b: Build) {
  p.fill(0);
  put(p, P.hips, 0, 0, b.hip);
  put(p, P.chest, b.hunch + 0.02, 0, 0);
  put(p, P.footL, b.hipw, 0, b.ankle);
  put(p, P.footR, -b.hipw, 0, b.ankle);
  put(p, P.handL, b.shw + 0.09, -0.04, b.sho - b.arm * 1.8);
  put(p, P.handR, -b.shw - 0.09, -0.04, b.sho - b.arm * 1.8);
  put(p, P.poleL, 0.55, 0.8, -0.2);
  put(p, P.poleR, -0.55, 0.8, -0.2);
  p[P.eyes] = 1;
}

/** Where the phone and the drink stand on the own desk. */
export const PHONE = [0.46, -0.41, DESK + 0.012] as const;
export const DRINK = [-0.45, -0.41, DESK] as const;

/** The bones in the order of the figures' file, the things people carry last. */
export const BAKED = [
  ...["root", "hips", "chest", "armL", "foreL", "handL", "armR", "foreR", "handR", "head", "brows", "eyes", "open"],
  ...["smile", "legL", "shinL", "footL", "legR", "shinR", "footR", "folder", "card", "mug", "sheet"],
] as const;
/** With those of the things made here (things.ts). */
export const BONES = [...BAKED, "phone", "headset", "drink"] as const;
/** Numbers a person takes: three rows of four for every bone. */
export const STRIDE = BONES.length * 12;

// ---- turns are nine numbers, row by row; all of this runs for everybody in every picture, so nothing is allocated
type M3 = Float64Array;
const m3 = () => new Float64Array(9);
const HIPS = m3();
const CHEST = m3();
const HEAD = m3();
const TURN = m3();
const UPPER = m3();
const LOWER = m3();
const FOOT = m3();
const ARM_OUT = 0.3;
const OUT = [Math.sin(ARM_OUT), 0, -Math.cos(ARM_OUT)] as const;

/** Turned round x first, then y, then z. */
function euler(m: M3, x: number, y: number, z: number) {
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(x), Math.sin(x), Math.cos(y), Math.sin(y), Math.cos(z), Math.sin(z)];
  m[0] = cy * cz;
  m[1] = sx * sy * cz - cx * sz;
  m[2] = cx * sy * cz + sx * sz;
  m[3] = cy * sz;
  m[4] = sx * sy * sz + cx * cz;
  m[5] = cx * sy * sz - sx * cz;
  m[6] = -sy;
  m[7] = sx * cy;
  m[8] = cx * cy;
}
function times(out: M3, a: M3, b: M3) {
  for (let r = 0; r < 9; r += 3)
    for (let c = 0; c < 3; c++) out[r + c] = a[r] * b[c] + a[r + 1] * b[3 + c] + a[r + 2] * b[6 + c];
}

/** Writes the row of a bone: turned by `m` about its joint, which is at `rest` in the mesh and at x, y, z now. */
function bone(
  out: Float32Array,
  to: number,
  m: M3,
  x: number,
  y: number,
  z: number,
  rx: number,
  ry: number,
  rz: number,
  sx = 1,
  sy = 1,
  sz = 1,
) {
  const at3 = [x, y, z];
  for (let r = 0; r < 3; r++) {
    const a = m[r * 3] * sx;
    const b = m[r * 3 + 1] * sy;
    const c = m[r * 3 + 2] * sz;
    out[to + r * 4] = a;
    out[to + r * 4 + 1] = b;
    out[to + r * 4 + 2] = c;
    out[to + r * 4 + 3] = at3[r] - (a * rx + b * ry + c * rz);
  }
}

/** The turn that brings a limb's direction at rest (`side` out, down) to d, with its hinge along n. */
function limbTurn(m: M3, dx: number, dy: number, dz: number, nx: number, ny: number, nz: number, side: number) {
  // the frame of now: d, n and what is square to both; the one at rest: r, x made square to r, and their product
  const [cx, cy, cz] = [dy * nz - dz * ny, dz * nx - dx * nz, dx * ny - dy * nx];
  const [rx, rz] = side ? [side * OUT[0], OUT[2]] : [0, -1];
  const [ux, uz] = [rz === 0 ? 0 : Math.abs(rz), rz === 0 ? 1 : (-rx * Math.abs(rz)) / rz];
  // (r × u, with y the only part both lack)
  const wy = rz * ux - rx * uz;
  m[0] = dx * rx + nx * ux;
  m[1] = cx * wy;
  m[2] = dx * rz + nx * uz;
  m[3] = dy * rx + ny * ux;
  m[4] = cy * wy;
  m[5] = dy * rz + ny * uz;
  m[6] = dz * rx + nz * ux;
  m[7] = cz * wy;
  m[8] = dz * rz + nz * uz;
}

const hand = { L: [0, 0, 0], R: [0, 0, 0] };
const wanted: Pose = new Float64Array(3);

/** An arm or a leg: from its joint to the place wanted, bent towards the pole. Returns where it ends. */
function limb(
  out: Float32Array,
  to: number,
  ax: number,
  ay: number,
  az: number,
  p: ArrayLike<number>,
  target: number,
  px: number,
  py: number,
  pz: number,
  l1: number,
  l2: number,
  side: number,
  bend: number,
  restX: number,
  restZ: number,
  end: number[],
) {
  let [vx, vy, vz] = [p[target] - ax, p[target + 1] - ay, p[target + 2] - az];
  const far = Math.hypot(vx, vy, vz) || 1e-6;
  const l = Math.max(0.02, Math.min(far, (l1 + l2) * 0.999));
  vx /= far;
  vy /= far;
  vz /= far;
  const along = vx * px + vy * py + vz * pz;
  let [qx, qy, qz] = [px - vx * along, py - vy * along, pz - vz * along];
  const q = Math.hypot(qx, qy, qz) || 1e-6;
  qx /= q;
  qy /= q;
  qz /= q;
  const k = (l1 * l1 - l2 * l2 + l * l) / (2 * l);
  const off = Math.sqrt(Math.max(0, l1 * l1 - k * k));
  const [mx, my, mz] = [ax + vx * k + qx * off, ay + vy * k + qy * off, az + vz * k + qz * off];
  const [ex, ey, ez] = [ax + vx * l, ay + vy * l, az + vz * l];
  const [nx, ny, nz] = [(vy * qz - vz * qy) * bend, (vz * qx - vx * qz) * bend, (vx * qy - vy * qx) * bend];
  limbTurn(UPPER, (mx - ax) / l1, (my - ay) / l1, (mz - az) / l1, nx, ny, nz, side);
  // (a limb pulled shorter than it can fold still points at its end)
  const low = Math.hypot(ex - mx, ey - my, ez - mz) || 1e-6;
  limbTurn(LOWER, (ex - mx) / low, (ey - my) / low, (ez - mz) / low, nx, ny, nz, side);
  const [rx, rz] = side ? [side * OUT[0], OUT[2]] : [0, -1];
  bone(out, to, UPPER, ax, ay, az, restX, 0, restZ);
  bone(out, to + 12, LOWER, mx, my, mz, restX + rx * l1, 0, restZ + rz * l1);
  end[0] = ex;
  end[1] = ey;
  end[2] = ez;
}

const grown = (v: number) => {
  const k = Math.min(1, Math.max(0, (v - 0.35) / 0.4));
  return k * k * (3 - 2 * k);
};
const foot = [0, 0, 0];

/** Writes every bone of a pose, from `to` on. */
export function solve(p: Pose, b: Build, out: Float32Array, to: number) {
  const row = (i: number) => to + i * 12;
  const [hx, hy, hz] = [p[0], p[1], p[2]];
  euler(HIPS, p[P.turnHips], p[P.turnHips + 1], p[P.turnHips + 2]);
  euler(TURN, p[P.chest], p[P.chest + 1], p[P.chest + 2]);
  times(CHEST, HIPS, TURN);
  // (where they look does not depend on how they lean)
  euler(HEAD, p[P.head], p[P.head + 1], p[P.head + 2]);
  const up = b.torso * 0.42;
  const [cx, cy, cz] = [hx + HIPS[2] * up, hy + HIPS[5] * up, hz + HIPS[8] * up + p[P.breath]];
  const chestZ = b.hip + up;
  const neck = b.neck - chestZ;
  const [nx, ny, nz] = [cx + CHEST[2] * neck, cy + CHEST[5] * neck, cz + CHEST[8] * neck];
  euler(TURN, 0, 0, 0);
  bone(out, row(0), TURN, 0, 0, 0, 0, 0, 0);
  bone(out, row(1), HIPS, hx, hy, hz, 0, 0, b.hip);
  bone(out, row(2), CHEST, cx, cy, cz, 0, 0, chestZ);
  bone(out, row(9), HEAD, nx, ny, nz, 0, 0, b.neck);
  // the face: small parts on the head, which only grow and shrink
  const mid = 0.02 + b.head * 0.92;
  const face = (i: number, height: number, lift: number, sx: number, sy: number, sz: number) => {
    const [fy, fz] = [-b.head * 0.9, mid + height + lift];
    bone(
      out,
      row(i),
      HEAD,
      nx + HEAD[1] * fy + HEAD[2] * fz,
      ny + HEAD[4] * fy + HEAD[5] * fz,
      nz + HEAD[7] * fy + HEAD[8] * fz,
      0,
      fy,
      b.neck + mid + height,
      sx,
      sy,
      sz,
    );
  };
  const open = Math.min(1, Math.max(0.01, p[P.mouth]));
  face(10, 0.09, p[P.brows], 1, 1, 1);
  face(11, 0, 0, 1, 1, Math.min(1, Math.max(0.08, p[P.eyes])));
  face(12, -0.12, 0, Math.sqrt(open), open > 0.05 ? 1 : 0.01, open);
  const smile = open < 0.3 ? 1 : 0.01;
  face(13, -0.115, 0, smile, smile, smile);

  // a hand at the ear goes where the head goes
  const ear = (i: number, x: number, y: number, z: number) =>
    HEAD[i * 3] * x + HEAD[i * 3 + 1] * y + HEAD[i * 3 + 2] * z + (i ? (i > 1 ? nz : ny) : nx);
  for (let i = 0; i < 3; i++)
    wanted[i] = p[P.handL + i] + (ear(i, b.head * 1.15 + 0.05, -0.07, mid - 0.09) - p[P.handL + i]) * p[P.ear];

  for (const s of [1, -1] as const) {
    const [first, target, pole, end] =
      s > 0 ? ([3, P.handL, P.poleL, hand.L] as const) : ([6, P.handR, P.poleR, hand.R] as const);
    const [jx, jz] = [s * b.shw, b.sho - chestZ];
    limb(
      out,
      row(first),
      cx + CHEST[0] * jx + CHEST[2] * jz,
      cy + CHEST[3] * jx + CHEST[5] * jz,
      cz + CHEST[6] * jx + CHEST[8] * jz,
      s > 0 ? wanted : p,
      s > 0 ? 0 : target,
      p[pole],
      p[pole + 1],
      p[pole + 2],
      b.arm,
      b.arm,
      s,
      1,
      jx,
      b.sho,
      end,
    );
    // (a hand goes on where the arm below the elbow points)
    const restHand = [jx + s * OUT[0] * b.arm * 2, b.sho + OUT[2] * b.arm * 2];
    bone(out, row(first + 2), LOWER, end[0], end[1], end[2], restHand[0], 0, restHand[1]);

    const [leg, step, toe] = s > 0 ? [14, P.footL, P.toeL] : [17, P.footR, P.toeR];
    const lx = s * b.hipw;
    limb(
      out,
      row(leg),
      hx + HIPS[0] * lx,
      hy + HIPS[3] * lx,
      hz + HIPS[6] * lx,
      p,
      step,
      s * 0.12,
      -1,
      0.25,
      b.thigh,
      b.shin,
      0,
      -1,
      lx,
      b.hip,
      foot,
    );
    euler(FOOT, p[toe], 0, s * 0.08);
    bone(out, row(leg + 2), FOOT, foot[0], foot[1], foot[2], lx, 0, b.ankle);
  }

  // what they carry, at the hands
  const [l, r] = [hand.L, hand.R];
  const thing = (i: number, there: number, x: number, y: number, z: number, tx: number, ty: number, tz: number) => {
    const k = grown(there);
    if (!k) return out.fill(0, row(i), row(i) + 12);
    euler(TURN, tx, ty, tz);
    return bone(out, row(i), TURN, x, y, z, 0, 0, 0, k, k, k);
  };
  const tilt = p[P.tilt];
  const [mx, my, mz] = [(l[0] + r[0]) / 2, (l[1] + r[1]) / 2, (l[2] + r[2]) / 2];
  thing(20, p[P.folder], mx, my - 0.035, mz + 0.02, tilt, 0, 0);
  thing(21, p[P.card], l[0], l[1] - 0.02, l[2] + 0.05, 0, tilt, 0.45);
  out.fill(0, row(22), row(23));
  thing(23, p[P.sheet], l[0] - 0.05, l[1] - 0.04, l[2] + 0.06, tilt - 0.75, 0, 0.1);
  // these stay where they are on the desk until a hand takes them
  const to1 = (v: number) => Math.min(1, Math.max(0, v));
  const [call, drinks] = [to1(p[P.phone]), to1(p[P.mug])];
  const between = (a: number, c: number, k: number) => a + (c - a) * k;
  euler(
    TURN,
    between(0, p[P.head] + 0.4, call),
    between(-Math.PI / 2, p[P.head + 1] - 0.12, call),
    between(1.35, p[P.head + 2], call),
  );
  bone(
    out,
    row(24),
    TURN,
    between(PHONE[0], l[0] - 0.035, call),
    between(PHONE[1], l[1] - 0.01, call),
    between(PHONE[2], l[2] + 0.045, call),
    0,
    0,
    0,
  );
  const set = grown(p[P.headset]) * b.head;
  const [ex, ey, ez] = [HEAD[2] * mid + nx, HEAD[5] * mid + ny, HEAD[8] * mid + nz];
  bone(out, row(25), HEAD, ex, ey, ez, 0, 0, 0, set, set, set);
  euler(TURN, tilt * drinks, 0, 0);
  bone(
    out,
    row(26),
    TURN,
    between(DRINK[0], r[0] + 0.045, drinks),
    between(DRINK[1], r[1] - 0.055, drinks),
    between(DRINK[2], r[2] - 0.05, drinks),
    0,
    0,
    0,
  );
}
