// The look of the space: how a thread, a task and a person are drawn. Where they stand and what is true is space.ts's.
import {
  Color,
  ExtrudeGeometry,
  MeshPhysicalMaterial,
  PMREMGenerator,
  Shape,
  type Texture,
  type WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

// (these are lights and materials of a picture, not colours of the interface)
export const PALETTE = {
  dark: {
    zone0: "#20262d",
    zone1: "#4a93dd",
    stuck: "#323130",
    lens: "#515a63",
    far: "#2b3947",
    near: "#0f1216",
    island: "#26313d",
    glow: "#2f4d6c",
    body: "#8d99a6",
    edge: "#b9c6d3",
    fresh: "#4f9be8",
    gold: "#f5b04a",
    bad: "#e0685f",
    done: "#59626c",
    figure: "#b4bdc7",
    rest: "#8d97a2",
    eye: "#121417",
    trail: "#91c6fa",
    line: "#f1f1f1",
    shade: 0.5,
    env: 0.42,
    sun: 1.9,
    sky: 1.5,
  },
  light: {
    zone0: "#c3cbd2",
    zone1: "#3d96ee",
    stuck: "#b9b8b6",
    lens: "#8fa5bb",
    far: "#f3f7fa",
    near: "#d3dbe3",
    island: "#dfe6ec",
    glow: "#9fcaf4",
    body: "#7f97ae",
    edge: "#c9d9e8",
    fresh: "#4b9bea",
    gold: "#f0a52e",
    bad: "#d4483e",
    done: "#8fa3b6",
    figure: "#c9ced4",
    rest: "#7e8892",
    eye: "#23282e",
    trail: "#2e7cc4",
    line: "#6d747c",
    shade: 0.3,
    env: 0.32,
    sun: 1.7,
    sky: 2.1,
  },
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

/** The air: how much of a thing is lost in it. t: how far away it is, 1 = the point the eye looks at. */
export const air = (t: number) => {
  const k = Math.min(1, Math.max(0, (t - 0.92) / 1.05));
  return k * k * (3 - 2 * k);
};
