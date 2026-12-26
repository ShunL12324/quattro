// The look of the space: how a thread, a task and a person are drawn. Where they stand and what is true is space.ts's.
import {
  type BufferGeometry,
  CapsuleGeometry,
  CatmullRomCurve3,
  Color,
  ExtrudeGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  PMREMGenerator,
  Shape,
  SphereGeometry,
  SplineCurve,
  type Texture,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  type WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { lay, soft } from "./shaders";

// (these are lights and materials of a picture, not colours of the interface)
export const PALETTE = {
  dark: {
    zone0: "#20262d",
    zone1: "#4a93dd",
    stuck: "#4a3a52",
    lens: "#515a63",
    far: "#30446a",
    near: "#1b2843",
    island: "#2f4870",
    glow: "#3f74ab",
    body: "#9db0d3",
    edge: "#d3e0f8",
    fresh: "#4b9bff",
    gold: "#ffc545",
    bad: "#ff6b6b",
    done: "#59626c",
    figure: "#b4bdc7",
    rest: "#8d97a2",
    eye: "#121417",
    trail: "#91c6fa",
    line: "#f1f1f1",
    shade: 0.34,
    env: 0.42,
    sun: 1.9,
    sky: 1.5,
  },
  light: {
    zone0: "#c3cbd2",
    zone1: "#3d96ee",
    stuck: "#f6dfe0",
    lens: "#8fa5bb",
    far: "#eef7fe",
    near: "#d2e6f5",
    island: "#f7fcff",
    glow: "#a9d4fb",
    body: "#9fb9d6",
    edge: "#ffffff",
    fresh: "#4a97f7",
    gold: "#ffb92e",
    bad: "#f2605f",
    done: "#8fa3b6",
    figure: "#c9ced4",
    rest: "#7e8892",
    eye: "#23282e",
    trail: "#2e7cc4",
    line: "#6d747c",
    shade: 0.2,
    env: 0.32,
    sun: 1.7,
    sky: 2.1,
  },
};
export type Palette = (typeof PALETTE)["dark"];

const k2 = new Color();
const to = (c: Color, hex: string, k: number) => c.lerp(k2.set(hex), k);

/** A plate from y = 0 up to h, with a rounded upper and lower edge of size b. */
export function plate(w: number, d: number, h: number, r: number, b: number) {
  b = Math.min(b, h / 2 - 0.01);
  const [x, y] = [w / 2 - b, d / 2 - b];
  r = Math.min(Math.max(0.5, r - b), x, y);
  const s = new Shape();
  s.moveTo(-x + r, -y);
  s.lineTo(x - r, -y);
  s.absarc(x - r, -y + r, r, -Math.PI / 2, 0);
  s.lineTo(x, y - r);
  s.absarc(x - r, y - r, r, 0, Math.PI / 2);
  s.lineTo(-x + r, y);
  s.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI);
  s.lineTo(-x, -y + r);
  s.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5);
  return new ExtrudeGeometry(s, {
    depth: h - 2 * b,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 6,
    curveSegments: 14,
  })
    .rotateX(-Math.PI / 2)
    .translate(0, b, 0);
}

/** What glass and porcelain reflect. */
export function reflections(renderer: WebGLRenderer): Texture {
  const made = new PMREMGenerator(renderer);
  const { texture } = made.fromScene(new RoomEnvironment(), 0.06);
  made.dispose();
  return texture;
}
export const glass = (envMap: Texture) =>
  new MeshPhysicalMaterial({
    roughness: 0.22,
    envMap,
    transparent: true,
    depthWrite: false,
    clearcoat: 1,
    clearcoatRoughness: 0.12,
  });

// ---------------------------------------------------------------------------------------------------------- people
// Porcelain: a small cloaked figure with a face of dark glass. The hood tells one from the other; the eyes are lit at
// work and closed while waiting.

type P3 = [number, number, number];
const turned = (points: [number, number][]) =>
  new LatheGeometry(
    new SplineCurve(points.map((p) => new Vector2(...p))).getPoints(44).map((p) => new Vector2(Math.max(0, p.x), p.y)),
    48,
  );
const cloak = (w: number, top: number) =>
  turned([
    [0.02, 0],
    [w * 0.93, 0.008],
    [w, 0.05],
    [w * 0.84, 0.22],
    [0.2, 0.38],
    [0.225, 0.47],
    [0.262, 0.58],
    [0.268, 0.69],
    [0.225, 0.81],
    [0.13, 0.89],
    [0.02, top],
  ]);
const ball = ([sx, sy, sz]: P3, at: P3, turn = 0) =>
  new SphereGeometry(1, 28, 20)
    .scale(sx, sy, sz)
    .rotateZ(turn)
    .translate(...at);
/** A tube along the points, thinner or thicker towards its round end. */
function tube(points: P3[], r0: number, r1: number) {
  const c = new CatmullRomCurve3(points.map((p) => new Vector3(...p)));
  const g = new TubeGeometry(c, 24, 1, 14);
  const at = g.attributes.position;
  const q = new Vector3();
  for (let i = 0; i <= 24; i++) {
    const o = c.getPointAt(i / 24);
    for (let j = i * 15; j <= i * 15 + 14; j++) {
      q.fromBufferAttribute(at, j)
        .sub(o)
        .multiplyScalar(r0 + ((r1 - r0) * i) / 24)
        .add(o);
      at.setXYZ(j, q.x, q.y, q.z);
    }
  }
  g.computeVertexNormals();
  return mergeGeometries([g, ball([r1, r1, r1], points[points.length - 1])]);
}
const brim = (r: number, h: number, y: number) =>
  turned([
    [0.02, 0],
    [r * 0.94, -0.008],
    [r, h * 0.4],
    [r * 0.9, h],
    [0.02, h * 1.4],
  ]).translate(0, y, 0);
const ear = (d: number) =>
  tube(
    [
      [d * 0.1, 0.84, -0.02],
      [d * 0.2, 1.0, -0.03],
      [d * 0.36, 0.98, -0.03],
      [d * 0.42, 0.82, -0.02],
    ],
    0.06,
    0.075,
  );
const HOODS: (() => BufferGeometry[])[] = [
  // a tip that curls over
  () => [
    cloak(0.29, 0.92),
    tube(
      [
        [0, 0.8, -0.04],
        [-0.03, 1, -0.08],
        [0.1, 1.12, -0.12],
        [0.24, 1.06, -0.12],
      ],
      0.12,
      0.025,
    ),
  ],
  // a wide flat brim
  () => [cloak(0.31, 0.92), brim(0.4, 0.045, 0.8)],
  // two round ears
  () => [
    cloak(0.29, 0.92),
    ball([0.115, 0.115, 0.07], [-0.19, 0.9, -0.03]),
    ball([0.115, 0.115, 0.07], [0.19, 0.9, -0.03]),
  ],
  // a ring above the head
  () => [cloak(0.33, 0.91), new TorusGeometry(0.17, 0.034, 14, 40).translate(0, 1, -0.06)],
  // a round knot
  () => [cloak(0.29, 0.92), ball([0.13, 0.13, 0.13], [0, 0.99, -0.03])],
  // two long ears that hang down
  () => [cloak(0.3, 0.91), ear(-1), ear(1)],
  // a bun on each side
  () => [
    cloak(0.3, 0.91),
    ball([0.13, 0.13, 0.13], [-0.29, 0.74, -0.04]),
    ball([0.13, 0.13, 0.13], [0.29, 0.74, -0.04]),
  ],
  // one leaf
  () => [
    cloak(0.28, 0.91),
    tube(
      [
        [0, 0.84, 0],
        [0, 0.98, 0],
      ],
      0.025,
      0.02,
    ),
    ball([0.17, 0.05, 0.09], [0.14, 1.05, 0], 0.5),
  ],
  // a broad cap
  () => [cloak(0.36, 0.9), ball([0.3, 0.2, 0.27], [0, 0.78, -0.02])],
  // a flat cap, worn to one side
  () => [
    cloak(0.31, 0.92),
    ball([0.31, 0.1, 0.27], [0.07, 0.88, -0.02], -0.22),
    ball([0.035, 0.05, 0.035], [0.09, 0.99, -0.02]),
  ],
];
const hoods: BufferGeometry[] = [];
const hoodOf = (figure: string) => {
  const n = [...figure].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % HOODS.length;
  return (hoods[n] ??= mergeGeometries(HOODS[n]().map((g) => (g.index ? g.toNonIndexed() : g))));
};
const mask = ball([0.2, 0.16, 0.11], [0, 0, 0]);
const eyeOpen = new CapsuleGeometry(1, 1.1, 6, 14);
const eyeShut = new CapsuleGeometry(0.42, 2.1, 4, 10).rotateZ(Math.PI / 2);

export interface FigureLook {
  x: number;
  y: number;
  z: number;
  size: number;
  on: boolean;
  dim: number;
  /** How much they are at it: 0..1. */
  awake: number;
}
export class Figure {
  readonly g = new Group();
  private shade = soft("#000");
  private body: Mesh<BufferGeometry, MeshPhysicalMaterial>;
  private mask: Mesh<BufferGeometry, MeshPhysicalMaterial>;
  private eyes: Mesh<BufferGeometry, MeshBasicMaterial>[];
  constructor(figure: string, envMap: Texture) {
    this.shade.position.y = 0.02;
    this.body = new Mesh(
      hoodOf(figure),
      new MeshPhysicalMaterial({ roughness: 0.42, envMap, clearcoat: 0.6, clearcoatRoughness: 0.25 }),
    );
    this.body.rotation.set(-0.16, 0.32, 0);
    this.mask = new Mesh(
      mask,
      new MeshPhysicalMaterial({ roughness: 0.2, envMap, envMapIntensity: 0.5, clearcoat: 1 }),
    );
    this.mask.position.set(0, 0.635, 0.178);
    this.eyes = [-1, 1].map((d) => {
      const eye = new Mesh(eyeOpen, new MeshBasicMaterial());
      eye.position.set(d * 0.078, 0.645, 0.283);
      eye.rotation.y = d * 0.3;
      return eye;
    });
    this.body.add(this.mask, ...this.eyes);
    this.g.add(this.shade, this.body);
  }
  draw(s: FigureLook, P: Palette, fog: Color) {
    this.g.visible = s.on;
    if (!s.on) return;
    const out = (1 - s.dim) * 0.85;
    const open = s.awake > 0.4;
    this.g.position.set(s.x, s.y, s.z);
    this.g.scale.setScalar(s.size);
    const m = this.body.material;
    to(m.color.set(P.rest), P.figure, s.awake).lerp(fog, out);
    m.envMapIntensity = P.env * 0.7;
    lay(this.shade, 0.62, 0.5, 0.16, P.shade * s.dim);
    const face = this.mask.material.color.set(P.eye).lerp(m.color, out * 0.5);
    for (const e of this.eyes) {
      e.geometry = open ? eyeOpen : eyeShut;
      const r = open ? 0.034 : 0.026;
      e.scale.set(r, open ? r * Math.min(1, (s.awake - 0.3) / 0.7) : r, 0.012);
      to(e.material.color.set("#c4ccd4"), "#eaf6ff", s.awake).lerp(face, out * 0.7);
    }
  }
  dispose() {
    for (const m of [this.shade, this.body, this.mask, ...this.eyes]) m.material.dispose();
    this.g.removeFromParent();
  }
}

/** The air: how much of a thing is lost in it. t: how far away it is, 1 = the point the eye looks at. */
export const air = (t: number) => {
  const k = Math.min(1, Math.max(0, (t - 0.92) / 1.05));
  return k * k * (3 - 2 * k);
};
