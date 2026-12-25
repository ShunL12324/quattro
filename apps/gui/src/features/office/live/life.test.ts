import { describe, expect, it } from "vitest";

import builds from "../../../../../../design/people/live/builds.json";
import { Life } from "./life";
import { BONES, type Build, P, type Pose, solve, STRIDE } from "./poses";

const FPS = 60;
const all = Object.entries(builds) as [string, Build][];
const row = (name: (typeof BONES)[number]) => BONES.indexOf(name) * 12;
/** Where a point of the mesh is under a bone. */
const under = (out: Float32Array, at: number, [x, y, z]: number[]) =>
  [0, 1, 2].map((r) => out[at + r * 4] * x + out[at + r * 4 + 1] * y + out[at + r * 4 + 2] * z + out[at + r * 4 + 3]);
const far = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]));

/** Follows the nose, the chest and both hands of somebody; `each` gets how far each came since the picture before. */
function follow(
  name: string,
  b: Build,
  clip: (t: number) => string,
  seconds: number,
  each: (d: number[], t: number, p: Pose) => void,
) {
  const life = new Life(name, b);
  const out = new Float32Array(STRIDE);
  const points: [number, number[]][] = [
    [row("head"), [0, -b.head, b.neck + 0.2]],
    [row("chest"), [0, -0.1, b.sho]],
    [row("handL"), [b.shw + 2 * b.arm * Math.sin(0.3), 0, b.sho - 2 * b.arm * Math.cos(0.3)]],
    [row("handR"), [-b.shw - 2 * b.arm * Math.sin(0.3), 0, b.sho - 2 * b.arm * Math.cos(0.3)]],
  ];
  let before: number[][] | null = null;
  for (let i = 0; i < seconds * FPS; i++) {
    const t = 100 + i / FPS;
    const pose = life.at(clip(t), t, false);
    solve(pose, b, out, 0);
    const now = points.map(([at, p]) => under(out, at, p));
    if (before)
      each(
        now.map((p, k) => far(p, before![k])),
        t,
        pose,
      );
    before = now;
  }
}

describe("a person", () => {
  it.each(["idle", "wait", "type", "stuck", "ask", "phone says 1", "phone hears -1", "headset hears 0"])(
    "is never frozen and never jumps (%s)",
    (clip) => {
      for (const [name, b] of all.slice(0, 6)) {
        let way = 0;
        let least = Infinity;
        let most = 0;
        let from = 0;
        follow(
          name,
          b,
          () => clip,
          240,
          (d, t) => {
            way += Math.max(...d);
            most = Math.max(most, ...d);
            if (!from) from = t;
            if (t - from < 2) return;
            least = Math.min(least, way);
            [way, from] = [0, t];
          },
        );
        // (a room draws a unit at about 45 pixels: a pixel in two seconds, at the very quietest)
        expect(least, `${name}: way in the quietest two seconds`).toBeGreaterThan(0.018);
        expect(most * FPS, `${name}: the fastest, units a second`).toBeLessThan(3.6);
      }
    },
  );

  it("turns softly from anything to anything else, at any time", () => {
    const clips = ["idle", "phone up", "phone says 1", "ask", "phone hears -1", "phone down", "type", "wait", "stuck"];
    clips.push("headset on", "headset says 0", "headset hears 1", "submit", "headset off", "stand");
    for (const [name, b] of all.slice(0, 4)) {
      let last: number[] = [0, 0, 0, 0];
      let jolt = 0;
      follow(
        name,
        b,
        (t) => clips[Math.floor(t * 1.7) % clips.length],
        60,
        (d) => {
          jolt = Math.max(jolt, ...d.map((v, k) => Math.abs(v - last[k])));
          last = d;
        },
      );
      expect(jolt * FPS, `${name}: the hardest start, units a second`).toBeLessThan(2.4);
    }
  });

  it("does not do the same as a neighbour, nor the same thing twice in a row", () => {
    const seen = all.map(([name, b]) => {
      const cups: number[] = [];
      follow(
        name,
        b,
        () => "idle",
        120,
        (_, t, p) => {
          if (Math.round(t * FPS) % FPS === 0) cups.push(Math.round(p[P.mug] + 2 * p[P.sheet] + 4 * p[P.mouth]));
        },
      );
      return cups.join("");
    });
    expect(new Set(seen).size).toBe(all.length);
  });
});
