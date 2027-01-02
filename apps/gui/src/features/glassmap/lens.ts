// The eye on the map. It looks at the table from a little below, so the table leans back: what is further up is further
// away and a little smaller. Everything is laid out in the pixels of the page, and the lens says where on the table it
// has to be to be seen there; and the other way round how far the words of a card have to follow its slanted edges.
export const PITCH = (20 * Math.PI) / 180;
const SIN = Math.sin(PITCH);
const COS = Math.cos(PITCH);
/** The height the picture was made for: a higher map is seen from further away, and its light reaches as far as it. */
const MADE = { width: 600, height: 860, most: 1400 };

export class Lens {
  /** How far away the middle of the table is. */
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
    this.eye = [0, -this.far * SIN, this.far * COS];
    this.light = [Math.min(1, MADE.width / width), MADE.height / height];
  }

  /** How high on the table something is that is seen at `y` on the page, `z` above the table. */
  up(y: number, z: number): number {
    const v = this.height / 2 - y;
    return (v * (this.far - z * COS) - this.far * z * SIN) / (this.far * COS - v * SIN);
  }

  /** How wide something has to be there to be seen one pixel wide. */
  scale(y: number, z: number): number {
    return (this.far + this.up(y, z) * SIN - z * COS) / this.far;
  }

  /** What is `z` above the table and is seen at this pixel. */
  at(x: number, y: number, z: number): [number, number] {
    return [(x - this.width / 2) * this.scale(y, z), this.up(y, z)];
  }

  /** Where on the page a place on the table is seen. */
  seen(x: number, y: number, z: number): [number, number] {
    const k = this.far / (this.far + y * SIN - z * COS);
    return [this.width / 2 + x * k, this.height / 2 - (y * COS + z * SIN) * k];
  }

  /** How much wider everything gets for each pixel further down, in a card that is seen there. */
  lean(top: number, height: number, z: number): number {
    return (this.scale(top, z) / this.scale(top + height, z) - 1) / Math.max(1, height);
  }
}
