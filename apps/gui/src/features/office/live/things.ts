// The small things of a desk that are made here and not in the figures' file: the phone, the headset and the drinks.
// Each hangs on a bone of its own (poses.ts) and is drawn like the people.
import {
  BoxGeometry,
  BufferAttribute,
  type BufferGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  LatheGeometry,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

import { SPAN } from "./figures";
import { BONES } from "./poses";

type Part = [shape: BufferGeometry, colour: string];

/** One mesh of several shapes, as the shader of the people wants it. */
function thing(bone: (typeof BONES)[number], ...parts: Part[]) {
  const all = parts.map(([shape, colour]) => {
    const g = shape.index ? shape.toNonIndexed() : shape;
    const n = g.attributes.position.count;
    const { r, g: green, b } = new Color(colour).convertLinearToSRGB();
    const each = (...v: number[]) =>
      new BufferAttribute(
        Float32Array.from({ length: n * 4 }, (_, i) => v[i % 4]),
        4,
      );
    g.deleteAttribute("uv");
    g.scale(1 / SPAN, 1 / SPAN, 1 / SPAN);
    g.setAttribute("paint", each(r, green, b, 1));
    g.setAttribute("skinIndex", each(BONES.indexOf(bone), 0, 0, 0));
    g.setAttribute("skinWeight", each(1, 0, 0, 0));
    return g;
  });
  return mergeGeometries(all);
}
/** A round body: its outline from the middle of the bottom to the middle of the top, as radius and height. */
const turned = (...outline: [number, number][]) =>
  new LatheGeometry(
    outline.map(([r, z]) => new Vector2(r, z)),
    18,
  ).rotateX(Math.PI / 2);

/** Upright, its face to +x (towards the head when it is at the left ear, its middle at 0 otherwise). */
export const phone = () =>
  thing(
    "phone",
    [new BoxGeometry(0.026, 0.1, 0.2), "#f4f5f7"],
    [new BoxGeometry(0.004, 0.082, 0.172).translate(0.0135, 0, 0), "#33415c"],
    [new BoxGeometry(0.008, 0.034, 0.034).translate(-0.016, 0.02, 0.066), "#8f99aa"],
  );

/** For a head of radius 1 around 0. */
export const headset = () => {
  const cup = (k: number): Part[] => [
    [new CylinderGeometry(0.33, 0.33, 0.2, 18).rotateZ(Math.PI / 2).translate(k * 1.13, 0, 0), "#3b4252"],
    [new CylinderGeometry(0.22, 0.25, 0.06, 18).rotateZ((-k * Math.PI) / 2).translate(k * 1.25, 0, 0), "#e9ecf1"],
  ];
  const mic = new CatmullRomCurve3([
    new Vector3(1.15, -0.2, -0.18),
    new Vector3(1.06, -0.7, -0.44),
    new Vector3(0.55, -1.08, -0.56),
  ]);
  return thing(
    "headset",
    [new TorusGeometry(1.16, 0.085, 8, 28, Math.PI).rotateX(Math.PI / 2).scale(1, 1, 1.06), "#e9ecf1"],
    ...cup(1),
    ...cup(-1),
    [new TubeGeometry(mic, 12, 0.04, 6), "#3b4252"],
    [new SphereGeometry(0.1, 10, 8).translate(0.52, -1.09, -0.56), "#3b4252"],
  );
};

/** Each stands on 0; the hand holds it at about 0.05. */
const DRINKS: (() => Part[])[] = [
  // a coffee cup to go, with a sleeve
  () => [
    [turned([0, 0], [0.038, 0], [0.052, 0.13], [0, 0.13]), "#f7f5f0"],
    [turned([0.0425, 0.034], [0.047, 0.036], [0.0525, 0.088], [0.048, 0.09]), "#b98a5e"],
    [turned([0.056, 0.128], [0.056, 0.14], [0.046, 0.152], [0, 0.152]), "#54423a"],
  ],
  // tea in a glass
  () => [
    [turned([0, 0], [0.036, 0], [0.044, 0.02], [0.046, 0.085], [0, 0.085]), "#c98a3a"],
    [turned([0.046, 0.085], [0.048, 0.12], [0.043, 0.12], [0.041, 0.087]), "#dfeaec"],
    [turned([0, 0.0855], [0.042, 0.0855]), "#a8662a"],
  ],
  // a can
  () => [
    [turned([0, 0], [0.032, 0], [0.041, 0.012], [0.041, 0.118], [0.033, 0.132]), "#4f9e8b"],
    [turned([0.0415, 0.05], [0.0418, 0.052], [0.0418, 0.08], [0.0415, 0.082]), "#f2f4f1"],
    [turned([0.033, 0.132], [0.033, 0.136], [0, 0.133]), "#c3c9d1"],
  ],
  // a bottle of water
  () => [
    [turned([0, 0], [0.036, 0], [0.041, 0.01], [0.041, 0.12], [0.017, 0.158], [0.017, 0.17]), "#a9cfe6"],
    [turned([0.0415, 0.05], [0.042, 0.052], [0.042, 0.095], [0.0415, 0.097]), "#f4f7fa"],
    [turned([0.021, 0.166], [0.021, 0.19], [0, 0.19]), "#4c78b8"],
  ],
];
export const drinks = () => DRINKS.map((parts) => thing("drink", ...parts()));
