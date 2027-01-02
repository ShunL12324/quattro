// The lines between the cards, as flat bands along their curves: one that is seen, and below it its soft shadow.
import { BufferGeometry, Color, Float32BufferAttribute, Mesh, type Scene } from "three";

import { type Line, pointOn } from "../lines";
import { CARD_Z } from "../measures";
import type { Look } from "./looks";
import { lineMaterial, lineShade, type Shared } from "./materials";
import { TABLE_Z, type View } from "./view";

const PIECES = 28;
const WIDTH = 0.65;
const THINNEST = 0.45;
const SHADE = { width: 6, x: 6, y: -6 };

interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** The points along a line. It leaves one card at its height, lies on the table on the way, and rises to the next. */
function along({ pieces }: Line, view: View, zoom: number): Point3[] {
  const points: Point3[] = [];
  pieces.forEach((piece, i) => {
    for (let n = i ? 1 : 0; n <= PIECES; n++) {
      const t = n / PIECES;
      const lift = (i ? 0 : (1 - t) ** 3) + (i < pieces.length - 1 ? 0 : t ** 3);
      const z = TABLE_Z + 2 + lift * (CARD_Z * zoom - TABLE_Z - 2);
      const [x, y] = view.at(...pointOn(piece, t), z);
      points.push({ x, y, z });
    }
  });
  return points;
}

/** All the lines in one piece: while the map moves it is made anew for every picture. */
class Bands {
  private at: number[] = [];
  private bands: number[] = [];
  private tones: number[] = [];
  private corners: number[] = [];

  /** `dense(i)`: how much of the band is there at each point. */
  add(points: readonly Point3[], half: number, dense: (i: number) => number, { r, g, b }: Color) {
    const { at, bands, tones, corners } = this;
    const first = at.length / 3;
    points.forEach((p, i) => {
      const from = points[Math.max(0, i - 1)];
      const to = points[Math.min(points.length - 1, i + 1)];
      const long = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      const nx = (-(to.y - from.y) / long) * half;
      const ny = ((to.x - from.x) / long) * half;
      at.push(p.x + nx, p.y + ny, p.z, p.x - nx, p.y - ny, p.z);
      bands.push(-1, dense(i), 1, dense(i));
      tones.push(r, g, b, r, g, b);
      const n = first + i * 2;
      if (i) corners.push(n - 2, n - 1, n, n, n - 1, n + 1);
    });
  }

  made(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(this.at, 3));
    g.setAttribute("band", new Float32BufferAttribute(this.bands, 2));
    g.setAttribute("tone", new Float32BufferAttribute(this.tones, 3));
    g.setIndex(this.corners);
    return g;
  }
}

const NO_TONE = new Color();

export class GlassLines {
  private seen;
  private shade;

  constructor(shared: Shared, above: Scene, below: Scene) {
    this.seen = new Mesh(new BufferGeometry(), lineMaterial(shared));
    this.shade = new Mesh(new BufferGeometry(), lineShade(shared));
    for (const m of [this.seen, this.shade]) m.frustumCulled = false;
    this.seen.renderOrder = -2;
    this.shade.renderOrder = -3;
    above.add(this.seen);
    below.add(this.shade);
  }

  set(lines: readonly Line[], view: View, look: Look, zoom: number) {
    const seen = new Bands();
    const shade = new Bands();
    const [now, past] = [new Color(look.line), new Color(look.past)];
    for (const line of lines) {
      const points = along(line, view, zoom);
      const last = points.length - 1;
      seen.add(points, Math.max(THINNEST, WIDTH * zoom) + 0.5, () => line.seen, line.past ? past : now);
      const flat = points.map(({ x, y }) => ({ x: x + SHADE.x * zoom, y: y + SHADE.y * zoom, z: 0 }));
      shade.add(flat, SHADE.width * zoom, (i) => line.seen * Math.min(1, i / 3, (last - i) / 3), NO_TONE);
    }
    this.seen.geometry.dispose();
    this.seen.geometry = seen.made();
    this.shade.geometry.dispose();
    this.shade.geometry = shade.made();
    this.shade.material.uniforms.k.value = look.shade;
  }
}
