// Turns the map into boxes, sorts them into a tree for the rays, and gives each matt face its place in the light atlas.
import type { MapScene } from "./contract";
import { blockLook, METAL, plateLook, type Rgb, routeLook, STONE, startLook, type Theme } from "./look";

export const FLOOR = -0.3;
export const TASK_DEPTH = 0.6;
export const ATLAS = 1024;

const enum Kind {
  Stone,
  Metal,
  Glass,
  Route,
}
type Vec = [number, number, number];
/** `turn`: angle about z, or about x when 20 is added to it. `lead`: what is left of a route here, and its direction. */
type Box = { c: Vec; h: Vec; kind: Kind; color: Rgb; glow: Rgb; round: number; turn: number; blue?: boolean; lead?: Vec };

/** Rows of the box texture: place, size, colour, glow, and the atlas place of up to five faces (a route: `lead`). */
export const BOX_ROWS = 9;

export type Packed = {
  boxes: Float32Array;
  boxCount: number;
  nodes: Float32Array;
  nodeCount: number;
  /** Six vertices for each face: atlas place (2), point (3), normal (3), rectangle (4). */
  faces: Float32Array;
  faceVertices: number;
  atlasRows: number;
  /** Middle and half size of what stands on the floor. */
  content: [number, number, number, number];
};

const ROUTE_W = 0.038;
const ROUTE_H = 0.014;
const LIFT = 0.016;

function build(scene: MapScene, theme: Theme): { boxes: Box[]; content: Packed["content"] } {
  const boxes: Box[] = [];
  const add = (c: Vec, h: Vec, kind: Kind, color: Rgb, glow: Rgb, round: number, more: Partial<Box> = {}) =>
    boxes.push({ c, h, kind, color, glow, round, turn: 0, ...more });
  const none: Rgb = [0, 0, 0];
  const metal = METAL[theme];

  for (const t of scene.tiers) {
    const h = Math.max(0.01, (t.top - FLOOR) / 2);
    add(
      [(t.x0 + t.x1) / 2, FLOOR + h, (t.z0 + t.z1) / 2],
      [Math.abs(t.x1 - t.x0) / 2, h, Math.abs(t.z1 - t.z0) / 2],
      Kind.Metal,
      metal,
      none,
      0.03,
    );
  }
  for (const t of scene.tasks) {
    const n = Math.max(1, t.steps);
    add([t.x, t.y + 0.01, t.z], [t.w / 2 + 0.045, 0.01, TASK_DEPTH / 2 + 0.045], Kind.Metal, metal, none, 0.008);
    const gap = Math.min(0.05, (t.w / n) * 0.16);
    const w = (t.w - gap * (n - 1)) / n;
    const idle = t.state === "todo" || t.state === "done";
    for (let i = 0; i < n; i++) {
      const full = t.state === "done" || i < t.done;
      // A task that waits or failed after its last step still has to show it.
      const current = !idle && i === Math.min(t.done, n - 1);
      const look = blockLook(t.state, full && !(current && t.state !== "now"), current && (!full || t.state !== "now"), theme);
      const h = look.height / 2;
      add(
        [t.x - t.w / 2 + w / 2 + i * (w + gap), t.y + 0.022 + h, t.z],
        [w / 2, h, TASK_DEPTH / 2],
        Kind.Glass,
        look.tint,
        look.glow,
        Math.min(0.035, w * 0.2),
        { blue: t.state === "now" },
      );
    }
  }

  // The start block stands left of where its routes begin.
  const starts = new Map<string, [number, number]>();
  for (const r of scene.routes) {
    const first = r.points[0];
    if (first && Math.abs(first[1] - FLOOR) < 0.02) starts.set(`${first[0].toFixed(2)} ${first[2].toFixed(2)}`, [first[0], first[2]]);
    const glow = routeLook(r.state, theme);
    let rest = 0;
    for (let i = 1; i < r.points.length; i++) rest += Math.hypot(...r.points[i].map((v, k) => v - r.points[i - 1][k]));
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1];
      const b = r.points[i];
      const d: Vec = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const len = Math.hypot(...d);
      if (len < 0.01) continue;
      const alongZ = Math.abs(d[2]) > Math.abs(d[0]);
      const half = len / 2 + (alongZ ? ROUTE_W : Math.abs(d[1]) > 0.01 ? 0.004 : ROUTE_W / 2);
      const turn = Math.abs(d[1]) < 0.001 ? 0 : alongZ ? 20 + Math.atan2(-d[1] * Math.sign(d[2]), Math.abs(d[2])) : Math.atan2(d[1] * Math.sign(d[0]), Math.abs(d[0]));
      add(
        [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + LIFT, (a[2] + b[2]) / 2],
        alongZ ? [ROUTE_W, ROUTE_H, half] : [half, ROUTE_H, ROUTE_W],
        Kind.Route,
        none,
        glow,
        0.008,
        { turn, blue: r.state === "now", lead: [rest - len / 2, alongZ ? 0 : Math.sign(d[0]), alongZ ? Math.sign(d[2]) : 0] },
      );
      rest -= len;
    }
  }
  for (const [x, z] of starts.values()) {
    const look = startLook(theme);
    add([x - 0.3, FLOOR + 0.17, z], [0.3, 0.165, 0.3], Kind.Glass, look.tint, look.glow, 0.05);
  }

  if (scene.goal) {
    const { x, z, plates, done } = scene.goal;
    add([x, FLOOR + 0.14, z], [1.15, 0.14, 1], Kind.Metal, metal, none, 0.04);
    for (let i = 0; i < plates; i++) {
      const look = plateLook(i < done, theme);
      add([x, FLOOR + 0.331 + i * 0.148, z], [0.875, 0.031, 0.72], Kind.Glass, look.tint, look.glow, 0.022);
    }
  }

  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { c, h } of boxes) {
    x0 = Math.min(x0, c[0] - h[0]);
    x1 = Math.max(x1, c[0] + h[0]);
    z0 = Math.min(z0, c[2] - h[2]);
    z1 = Math.max(z1, c[2] + h[2]);
  }
  if (!boxes.length) [x0, x1, z0, z1] = [-1, 1, -1, 1];
  const content: Packed["content"] = [(x0 + x1) / 2, (z0 + z1) / 2, (x1 - x0) / 2, (z1 - z0) / 2];
  // The floor comes first; the rays test it by itself.
  boxes.unshift({
    c: [content[0], FLOOR - 0.5, content[1]],
    h: [content[2] + 8, 0.5, content[3] + 5],
    kind: Kind.Stone,
    color: STONE[theme],
    glow: none,
    round: 0.03,
    turn: 0,
  });
  return { boxes, content };
}

function bounds({ c, h, turn }: Box): [Vec, Vec] {
  const aboutX = turn > 10;
  const angle = aboutX ? turn - 20 : turn;
  const k = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  const e: Vec = aboutX
    ? [h[0], h[1] * k + h[2] * s, h[1] * s + h[2] * k]
    : [h[0] * k + h[1] * s, h[0] * s + h[1] * k, h[2]];
  return [
    [c[0] - e[0], c[1] - e[1], c[2] - e[2]],
    [c[0] + e[0], c[1] + e[1], c[2] + e[2]],
  ];
}

/** A tree in the order a ray walks it: each node says where to go on when the ray misses it. */
function tree(boxes: Box[]): { nodes: Float32Array; nodeCount: number } {
  const items = boxes.slice(1).map((b, i) => ({ id: i + 1, c: b.c, b: bounds(b) }));
  const out: number[][] = [];
  const walk = (list: typeof items) => {
    const lo: Vec = [Infinity, Infinity, Infinity];
    const hi: Vec = [-Infinity, -Infinity, -Infinity];
    for (const { b } of list)
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], b[0][a]);
        hi[a] = Math.max(hi[a], b[1][a]);
      }
    const node = [...lo, list.length === 1 ? list[0].id : -1, ...hi, 0];
    out.push(node);
    if (list.length > 1) {
      // Cut where the two halves have the least surface.
      let best = { cost: Infinity, axis: 0, at: 1 };
      for (let axis = 0; axis < 3; axis++) {
        const sorted = [...list].sort((p, q) => p.c[axis] - q.c[axis]);
        const area = (from: number, to: number, step: number) => {
          const l: Vec = [Infinity, Infinity, Infinity];
          const h: Vec = [-Infinity, -Infinity, -Infinity];
          const sums: number[] = [];
          for (let i = from; i !== to; i += step) {
            for (let a = 0; a < 3; a++) {
              l[a] = Math.min(l[a], sorted[i].b[0][a]);
              h[a] = Math.max(h[a], sorted[i].b[1][a]);
            }
            const [x, y, z] = [h[0] - l[0], h[1] - l[1], h[2] - l[2]];
            sums.push(x * y + y * z + z * x);
          }
          return sums;
        };
        const left = area(0, sorted.length, 1);
        const right = area(sorted.length - 1, -1, -1);
        for (let at = 1; at < sorted.length; at++) {
          const cost = left[at - 1] * at + right[sorted.length - at - 1] * (sorted.length - at);
          if (cost < best.cost) best = { cost, axis, at };
        }
      }
      const sorted = [...list].sort((p, q) => p.c[best.axis] - q.c[best.axis]);
      walk(sorted.slice(0, best.at));
      walk(sorted.slice(best.at));
    }
    node[7] = out.length;
  };
  if (items.length) walk(items);
  const count = Math.max(1, out.length);
  const nodes = new Float32Array(count * 8);
  out.forEach((n, i) => {
    nodes.set(n.slice(0, 4), i * 4);
    nodes.set(n.slice(4), (count + i) * 4);
  });
  return { nodes, nodeCount: out.length };
}

// axis, side, and the two axes of the face
const SIDES = [
  [1, 1, 0, 2],
  [0, 1, 1, 2],
  [0, -1, 1, 2],
  [2, 1, 0, 1],
  [2, -1, 0, 1],
] as const;

type Face = { box: number; side: number; w: number; h: number; x: number; y: number };

/** Gives each face a rectangle; coarser when they do not all fit. */
function place(boxes: Box[]): { faces: Face[]; rows: number } {
  for (let fine = 28; ; fine *= 0.85) {
    const faces: Face[] = [];
    boxes.forEach((b, box) => {
      if (b.kind > Kind.Metal) return;
      SIDES.forEach(([, , u, v], side) => {
        if (box === 0 && side) return;
        const size = (half: number) => {
          const n = Math.ceil(half * 2 * (box ? fine : fine * 0.43));
          return Math.min(ATLAS - 2, Math.max(3, n) + 1);
        };
        faces.push({ box, side, w: size(b.h[u]), h: size(b.h[v]), x: 0, y: 0 });
      });
    });
    faces.sort((a, b) => b.h - a.h);
    let [x, y, row] = [0, 0, 0];
    for (const f of faces) {
      if (x + f.w > ATLAS) {
        x = 0;
        y += row;
        row = 0;
      }
      f.x = x;
      f.y = y;
      x += f.w;
      row = Math.max(row, f.h);
    }
    if (y + row <= ATLAS) return { faces, rows: y + row };
  }
}

export function pack(scene: MapScene, theme: Theme): Packed {
  const { boxes, content } = build(scene, theme);
  const n = boxes.length;
  const data = new Float32Array(n * BOX_ROWS * 4);
  const put = (i: number, row: number, v: number[]) => data.set(v, (row * n + i) * 4);
  boxes.forEach((b, i) => {
    put(i, 0, [...b.c, b.turn]);
    put(i, 1, [...b.h, b.kind]);
    put(i, 2, [...b.color, b.round]);
    put(i, 3, [...b.glow, b.blue ? 1 : 0]);
    if (b.lead) put(i, 4, b.lead);
  });
  const { faces, rows } = place(boxes);
  const vertices = new Float32Array(faces.length * 6 * 12);
  let at = 0;
  for (const f of faces) {
    const b = boxes[f.box];
    const [axis, sign, u, v] = SIDES[f.side];
    // Texel middles lie on the edges of the face, so that neighbours do not bleed in.
    put(f.box, 4 + f.side, [f.x + 0.5, f.y + 0.5, f.w - 1, f.h - 1]);
    for (const [s, t] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) {
      const p: Vec = [0, 0, 0];
      const normal: Vec = [0, 0, 0];
      const across = (k: number, size: number) => ((k * size - 0.5) / (size - 1)) * 2 - 1;
      p[axis] = b.c[axis] + sign * b.h[axis];
      normal[axis] = sign;
      p[u] = b.c[u] + across(s, f.w) * b.h[u];
      p[v] = b.c[v] + across(t, f.h) * b.h[v];
      vertices.set(
        [
          ((f.x + s * f.w) / ATLAS) * 2 - 1,
          ((f.y + t * f.h) / ATLAS) * 2 - 1,
          ...p,
          ...normal,
          f.x,
          f.y,
          f.x + f.w - 1,
          f.y + f.h - 1,
        ],
        at,
      );
      at += 12;
    }
  }
  return { boxes: data, boxCount: n, ...tree(boxes), faces: vertices, faceVertices: faces.length * 6, atlasRows: rows, content };
}
