// The furniture of the floor, made of plain shapes (after Wanda's study for #card-1193). Every piece stands at 0,0 as a
// person has it who sits there and looks to -y; units are those of the figures.
import { BoxGeometry, BufferAttribute, type BufferGeometry, Color, CylinderGeometry, SphereGeometry } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

/** `lit`: 1 for a lamp, 2 for a screen: these shine while somebody works there. */
type Part = [shape: BufferGeometry, colour: string, lit?: number];

const box = (w: number, d: number, h: number, x: number, y: number, z: number) =>
  new BoxGeometry(w, d, h).translate(x, y, z + h / 2);
const rod = (r: number, h: number, x: number, y: number, z: number, sides = 12) =>
  new CylinderGeometry(r, r, h, sides).rotateX(Math.PI / 2).translate(x, y, z + h / 2);
const disc = (r: number, h: number, x: number, y: number, z: number) => rod(r, h, x, y, z, 28);
const ball = (r: number, x: number, y: number, z: number, high = 1) =>
  new SphereGeometry(r, 14, 10).scale(1, 1, high).translate(x, y, z);
/** A box with round upright edges, its middle at 0. */
function soft(w: number, d: number, h: number, r: number) {
  const shapes: BufferGeometry[] = [new BoxGeometry(w - 2 * r, d, h), new BoxGeometry(w, d - 2 * r, h)];
  for (const x of [-1, 1])
    for (const y of [-1, 1])
      shapes.push(
        new CylinderGeometry(r, r, h, 12).rotateX(Math.PI / 2).translate(x * (w / 2 - r), y * (d / 2 - r), 0),
      );
  return mergeGeometries(shapes.map((s) => s.toNonIndexed()));
}

function made(parts: Part[]): BufferGeometry {
  return mergeGeometries(
    parts.map(([shape, colour, lit = 0]) => {
      const g = shape.index ? shape.toNonIndexed() : shape;
      const n = g.attributes.position.count;
      const c = new Color(colour);
      g.setAttribute(
        "color",
        new BufferAttribute(
          Float32Array.from({ length: n * 3 }, (_, i) => [c.r, c.g, c.b][i % 3]),
          3,
        ),
      );
      // (where on the screen a point is, and that it is one)
      const uv = g.attributes.uv;
      g.setAttribute(
        "lit",
        new BufferAttribute(
          Float32Array.from({ length: n * 3 }, (_, i) => {
            const at = Math.floor(i / 3);
            return [uv?.getX(at) ?? 0, uv?.getY(at) ?? 0, lit][i % 3];
          }),
          3,
        ),
      );
      g.deleteAttribute("uv");
      return g;
    }),
  );
}

const C = {
  top: "#efeeeb",
  band: "#cdc6ba",
  frame: "#4a4e56",
  felt: "#a3afbb",
  arm: "#3a3e45",
  bezel: "#202328",
  off: "#2c3037",
  keys: "#e3e4e7",
  chair: "#363b43",
  mesh: "#4b525c",
  chrome: "#9aa0a8",
  oak: "#cbb698",
  white: "#f7f7f6",
  pot: "#d8d4cd",
  leaf: ["#5b8a69", "#4c7a5b", "#6e9b78"],
  sofa: "#7b8ca0",
  cushion: "#8d9db0",
  lamp: "#e9eaeb",
};

/** A desk with its screen on an arm, keys and lamp. */
const desk = () =>
  made([
    [box(1.18, 0.6, 0.02, 0, -0.51, 0.485), C.top],
    [box(1.16, 0.58, 0.014, 0, -0.51, 0.471), C.band],
    ...[-1, 1].flatMap((k): Part[] => [
      [box(0.035, 0.035, 0.471, k * 0.55, -0.51, 0), C.frame],
      [box(0.04, 0.56, 0.025, k * 0.55, -0.51, 0), C.frame],
    ]),
    [box(1.08, 0.03, 0.05, 0, -0.74, 0.41), C.frame],
    [rod(0.016, 0.3, 0, -0.79, 0.505), C.arm],
    [box(0.03, 0.12, 0.022, 0, -0.73, 0.78), C.arm],
    [box(0.56, 0.02, 0.33, 0, -0.665, 0.64), C.bezel],
    [box(0.54, 0.004, 0.31, 0, -0.654, 0.65), C.off, 2],
    [box(0.34, 0.12, 0.012, 0, -0.33, 0.505), C.keys],
    [box(0.05, 0.08, 0.016, 0.27, -0.33, 0.505), C.keys],
    [disc(0.055, 0.014, -0.47, -0.72, 0.505), C.lamp],
    [rod(0.009, 0.33, -0.47, -0.72, 0.505), C.lamp],
    [box(0.012, 0.2, 0.012, -0.47, -0.63, 0.83), C.lamp],
    [new CylinderGeometry(0.025, 0.05, 0.06, 16).rotateX(Math.PI / 2).translate(-0.47, -0.53, 0.81), C.lamp],
    [disc(0.044, 0.004, -0.47, -0.53, 0.776), C.lamp, 1],
  ]);

const chair = () =>
  made([
    ...[0, 1, 2, 3, 4].flatMap((k): Part[] => {
      const a = (k * 2 * Math.PI) / 5;
      return [
        [box(0.03, 0.26, 0.025, 0, 0.13, 0.045).rotateZ(a).translate(0, 0.03, 0), C.chair],
        [ball(0.025, -Math.sin(a) * 0.255, 0.03 + Math.cos(a) * 0.255, 0.025), C.chair],
      ];
    }),
    [rod(0.022, 0.24, 0, 0.03, 0.07), C.chrome],
    [soft(0.42, 0.42, 0.055, 0.1).translate(0, 0.03, 0.3275), C.chair],
    [box(0.05, 0.03, 0.2, 0, 0.255, 0.33), C.chair],
    [soft(0.4, 0.05, 0.36, 0.024).rotateX(-0.12).translate(0, 0.27, 0.62), C.mesh],
  ]);

const plant = () =>
  made([
    [new CylinderGeometry(0.17, 0.13, 0.34, 20).rotateX(Math.PI / 2).translate(0, 0, 0.17), C.pot],
    [rod(0.012, 0.6, 0, 0, 0.3), "#6b5a48"],
    ...[
      [0, 0, 0.62, 0.22],
      [0.12, 0.06, 0.82, 0.18],
      [-0.1, -0.05, 0.9, 0.17],
      [0.03, -0.1, 1.05, 0.15],
      [-0.08, 0.1, 0.72, 0.16],
    ].map(([x, y, z, r], i): Part => [ball(r, x, y, z, 1.15), C.leaf[i % 3]]),
  ]).scale(0.62, 0.62, 0.62);

function sofa(seats: number) {
  const w = seats * 0.62 + 0.3;
  return made([
    [soft(w, 0.72, 0.2, 0.08).translate(0, 0.02, 0.18), C.sofa],
    [soft(w, 0.2, 0.46, 0.09).translate(0, 0.31, 0.43), C.sofa],
    ...[-1, 1].map((k): Part => [soft(0.16, 0.72, 0.34, 0.07).translate(k * (w / 2 - 0.08), 0.02, 0.34), C.sofa]),
    ...Array.from({ length: seats }, (_, i): Part => [
      soft(0.6, 0.6, 0.075, 0.12).translate((i - (seats - 1) / 2) * 0.62, -0.02, 0.3175),
      C.cushion,
    ]),
    ...[-1, 1].flatMap((k) =>
      [-1, 1].map((j): Part => [box(0.04, 0.04, 0.08, k * (w / 2 - 0.1), 0.02 + j * 0.28, 0), C.frame]),
    ),
  ]);
}

const coffee = () =>
  made([
    [soft(1.7, 0.55, 0.86, 0.06).translate(0, 0, 0.43), "#e4e2de"],
    [soft(1.76, 0.6, 0.035, 0.07).translate(0, 0, 0.8775), C.oak],
    [box(0.3, 0.3, 0.36, -0.45, 0.05, 0.895), "#3b3f46"],
    [box(0.22, 0.04, 0.12, -0.45, -0.115, 1.03), "#9aa0a8"],
    [disc(0.04, 0.09, 0.15, -0.05, 0.895), C.white],
    [disc(0.04, 0.09, 0.27, 0.06, 0.895), "#a8b8c8"],
    [box(0.5, 0.32, 0.03, 0.45, 0.02, 0.895), "#d9d4cb"],
  ]);

const table = () =>
  made([
    [disc(0.36, 0.03, 0, 0, 0.36), C.oak],
    [rod(0.025, 0.36, 0, 0, 0), C.frame],
    [disc(0.2, 0.02, 0, 0, 0), C.frame],
  ]);

/** The low screen between two rows, for one desk of its length. */
const felt = () => made([[box(1.2, 0.025, 0.3, 0, 0, 0.505), C.felt]]);

export const SHAPES = { desk, chair, plant, sofa: () => sofa(3), armchair: () => sofa(1), coffee, table, felt };
export type Shape = keyof typeof SHAPES;
