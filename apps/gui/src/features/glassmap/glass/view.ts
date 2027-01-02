// The eye on the map as a camera.
import { Matrix4, type PerspectiveCamera } from "three";

import { Lens } from "../lens";

export const THICK = 4;
export const TABLE_Z = -2;

/** A part of the map, in pixels from its left and top. */
export interface Part {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class View extends Lens {
  /** Points the eye's picture at one part of the map. */
  aim(camera: PerspectiveCamera, { x, y, w, h }: Part) {
    const near = this.far * 0.5;
    const k = near / this.far;
    const left = (x - this.width / 2) * k;
    const top = (this.height / 2 - y) * k;
    camera.position.set(...this.eye);
    camera.projectionMatrix.copy(
      new Matrix4().makePerspective(left, left + w * k, top, top - h * k, near, this.far * 1.5),
    );
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }

  /** The part of the table that is seen, with so much around it: its lower left corner and its size. */
  ground(round: number): [x: number, y: number, w: number, h: number] {
    const { width, height } = this;
    return [-width / 2 - round, -height / 2 - round, width + 2 * round, height + 2 * round];
  }
}
