// The eye on the map. It looks at the table straight from the front, so what lies flat on it keeps its shape wherever it
// is. Everything is laid out in the pixels of the page, and the lens says where above the table it has to be to be seen
// there.

/** The height the picture was made for: a higher map is seen from further away, and its light reaches as far as it. */
const MADE = { width: 600, height: 860, most: 1400 };

export class Lens {
  /** How far away the table is. */
  readonly far: number;
  /** In the space of the table: its middle is the middle of the map, y goes up, z towards the eye. */
  readonly eye: readonly [x: number, y: number, z: number];
  /** From places on the map to places in the light it was made for. */
  readonly light: readonly [number, number];

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.far = (MADE.height / 2 / Math.tan((12 * Math.PI) / 180)) * Math.max(1, height / MADE.most);
    this.eye = [0, 0, this.far];
    this.light = [Math.min(1, MADE.width / width), MADE.height / height];
  }

  /** How wide something has to be, `z` above the table, to be seen one pixel wide. */
  scale(z: number): number {
    return (this.far - z) / this.far;
  }

  /** How high on the table something is that is seen at `y` on the page, `z` above the table. */
  up(y: number, z: number): number {
    return (this.height / 2 - y) * this.scale(z);
  }

  /** What is `z` above the table and is seen at this pixel. */
  at(x: number, y: number, z: number): [number, number] {
    return [(x - this.width / 2) * this.scale(z), this.up(y, z)];
  }

  /** Where on the page a place above the table is seen. */
  seen(x: number, y: number, z: number): [number, number] {
    const k = this.scale(z);
    return [this.width / 2 + x / k, this.height / 2 - y / k];
  }
}
