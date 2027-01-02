// The eye on the map. It looks at the table from a little below, as it was approved, but through a lens that is pushed up
// (as for houses): what lies flat on the table keeps its right angles, so a card is exactly behind its words everywhere.
import { Matrix4, type PerspectiveCamera } from "three";

export const PITCH = (20 * Math.PI) / 180;
/** The height the picture was made for: a higher map is seen from further away, and its light reaches as far as it. */
const MADE = { width: 600, height: 860, most: 1400 };
/** A card's middle is so high above the table, and it is so thick. */
export const CARD_Z = 13;
export const THICK = 4;
export const TABLE_Z = -2;

/** A part of the map, in pixels from its left and top. */
export interface Part {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class View {
  /** In the space of the table: its middle is the middle of the map, y goes up, z towards the eye. */
  readonly eye: readonly [x: number, y: number, z: number];
  /** From places on the map to places in the light it was made for. */
  readonly light: readonly [number, number];

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    const far = (MADE.height / 2 / Math.tan((12 * Math.PI) / 180)) * Math.max(1, height / MADE.most);
    this.eye = [0, -far * Math.sin(PITCH), far * Math.cos(PITCH)];
    this.light = [Math.min(1, MADE.width / width), MADE.height / height];
  }

  /** How large something `z` above the table has to be, to be seen as large as on it. */
  scale = (z: number): number => (this.eye[2] - z) / this.eye[2];

  /** What is `z` above the table and is seen at this pixel. */
  at(x: number, y: number, z: number): [number, number] {
    const [, ey] = this.eye;
    return [(x - this.width / 2) * this.scale(z), ey + (this.height / 2 - y - ey) * this.scale(z)];
  }

  /** Points the eye's picture at one part of the map. */
  aim(camera: PerspectiveCamera, { x, y, w, h }: Part) {
    const [, ey, ez] = this.eye;
    const near = ez * 0.5;
    const k = near / ez;
    const left = (x - this.width / 2) * k;
    const top = (this.height / 2 - y - ey) * k;
    camera.position.set(...this.eye);
    camera.projectionMatrix.copy(new Matrix4().makePerspective(left, left + w * k, top, top - h * k, near, ez * 1.5));
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }
}
