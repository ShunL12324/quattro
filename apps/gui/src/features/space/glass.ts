// The look of the space: how a thread, a task and a person are drawn. Where they stand and what is true is space.ts's.
import {
  Color,
  ExtrudeGeometry,
  MeshPhysicalMaterial,
  PMREMGenerator,
  Shape,
  type Texture,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

// (these are lights and materials of a picture, not colours of the interface)
/** Colours read once: reading one from its text for every use in every picture is slow. */
export const inks = <T extends Record<string, string | number>>(look: T) =>
  Object.fromEntries(Object.entries(look).map(([k, v]) => [k, typeof v === "string" ? new Color(v) : v])) as {
    readonly [K in keyof T]: T[K] extends string ? Color : number;
  };

export const PALETTE = {
  // (`far` and `near` are the panel's own colour, so that the picture has no edge in it)
  dark: inks({
    zone0: "#20262d",
    zone1: "#4a93dd",
    stuck: "#4a3638",
    lens: "#515a63",
    far: "#1d1d1d",
    near: "#1d1d1d",
    island: "#32363c",
    glow: "#46525f",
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
  }),
  light: inks({
    zone0: "#c3cbd2",
    zone1: "#3d96ee",
    stuck: "#f6dfe0",
    lens: "#8fa5bb",
    far: "#f1f1f1",
    near: "#f1f1f1",
    island: "#ffffff",
    glow: "#dbe3ea",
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
  }),
};
export type Palette = (typeof PALETTE)["dark"];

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

/** What glass and porcelain reflect. Whoever asks for it disposes all of it: its texture alone leaves the rest behind. */
export function reflections(renderer: WebGLRenderer): WebGLRenderTarget {
  const made = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  try {
    return made.fromScene(room, 0.06);
  } finally {
    room.dispose();
    made.dispose();
  }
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

/** The air: how much of a thing is lost in it. t: how far away it is, 1 = the point the eye looks at. */
export const air = (t: number) => {
  const k = Math.min(1, Math.max(0, (t - 0.92) / 1.05));
  return k * k * (3 - 2 * k);
};
