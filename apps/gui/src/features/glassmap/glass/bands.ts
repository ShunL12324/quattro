// The lines between the cards, as flat bands along their curves: one that is seen, and below it its soft shadow.
import { BufferGeometry, Float32BufferAttribute, Mesh, type Scene } from "three";

import { curves, type Line } from "../place";
import type { Look } from "./looks";
import { lineMaterial, lineShade } from "./materials";
import { CARD_Z, TABLE_Z, type View } from "./view";

const PIECES = 18;
const WIDTH = 0.65;
const SHADE = { width: 6, x: 6, y: -6 };

interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** The points along a line. It leaves one card at its height, lies on the table on the way, and rises to the next. */
function along(line: Line, view: View): Point3[] {
  const pieces = curves(line);
  const points: Point3[] = [];
  pieces.forEach(([a, b, c, d], i) => {
    for (let n = i ? 1 : 0; n <= PIECES; n++) {
      const t = n / PIECES;
      const [ka, kb, kc, kd] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
      const lift = (i ? 0 : ka) + (i < pieces.length - 1 ? 0 : kd);
      const z = TABLE_Z + 2 + lift * (CARD_Z - TABLE_Z - 2);
      const [x, y] = view.at(
        ka * a[0] + kb * b[0] + kc * c[0] + kd * d[0],
        ka * a[1] + kb * b[1] + kc * c[1] + kd * d[1],
        z,
      );
      points.push({ x, y, z });
    }
  });
  return points;
}

/** `dense(i)`: how much of the band is there at each point. */
function band(g: BufferGeometry, points: readonly Point3[], half: number, dense: (i: number) => number) {
  const at: number[] = [];
  const bands: number[] = [];
  const corners: number[] = [];
  points.forEach((p, i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = (-(b.y - a.y) / long) * half;
    const ny = ((b.x - a.x) / long) * half;
    at.push(p.x + nx, p.y + ny, p.z, p.x - nx, p.y - ny, p.z);
    bands.push(-1, dense(i), 1, dense(i));
    if (i) corners.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
  });
  g.setAttribute("position", new Float32BufferAttribute(at, 3));
  g.setAttribute("band", new Float32BufferAttribute(bands, 2));
  g.setIndex(corners);
}

class GlassLine {
  readonly seen = new Mesh(new BufferGeometry(), lineMaterial());
  readonly shade = new Mesh(new BufferGeometry(), lineShade());

  constructor(above: Scene, below: Scene) {
    for (const m of [this.seen, this.shade]) m.frustumCulled = false;
    this.seen.renderOrder = -2;
    this.shade.renderOrder = -3;
    above.add(this.seen);
    below.add(this.shade);
  }

  set(line: Line, view: View, look: Look) {
    const points = along(line, view);
    for (const m of [this.seen, this.shade]) {
      m.geometry.dispose();
      m.geometry = new BufferGeometry();
    }
    band(this.seen.geometry, points, WIDTH + 0.5, () => line.seen);
    const last = points.length - 1;
    const flat = points.map(({ x, y }) => ({ x: x + SHADE.x, y: y + SHADE.y, z: 0 }));
    band(this.shade.geometry, flat, SHADE.width, (i) => line.seen * Math.min(1, i / 3, (last - i) / 3));
    this.seen.material.uniforms.color.value.set(line.past ? look.past : look.line);
    this.shade.material.uniforms.k.value = look.shade;
  }

  dispose() {
    for (const m of [this.seen, this.shade]) {
      m.geometry.dispose();
      m.material.dispose();
      m.removeFromParent();
    }
  }
}

export class GlassLines {
  private all = new Map<string, GlassLine>();
  constructor(
    private above: Scene,
    private below: Scene,
  ) {}

  set(lines: readonly Line[], view: View, look: Look) {
    const gone = new Set(this.all.keys());
    for (const line of lines) {
      gone.delete(line.key);
      let one = this.all.get(line.key);
      if (!one) this.all.set(line.key, (one = new GlassLine(this.above, this.below)));
      one.set(line, view, look);
    }
    for (const key of gone) {
      this.all.get(key)!.dispose();
      this.all.delete(key);
    }
  }
}
