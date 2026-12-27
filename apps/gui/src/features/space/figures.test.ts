import type { SkinnedMesh } from "three";
import { expect, test } from "vitest";

import { FIGURES, headOf } from "../../design/figures";
import { type Act, CHEER, People, type Someone } from "./figures";
import { JOINTS, KNOWN } from "./figures-made";

const someone = (act: Act, more: Partial<Someone> = {}): Someone => ({
  ...{ id: "4:ada", figure: "lin", act, x: 0, y: 0, z: 0, h: 100 },
  ...more,
});
/** Draws ten pictures a second and says when the last one was needed. */
function rest(p: People, from: number, to = from + 20) {
  let last = from;
  for (let t = from; t < to; t += 0.1) if (p.draw(t)) last = t;
  return last - from;
}

test("every figure has a shape and a picture", () => {
  expect([...KNOWN].sort()).toEqual([...FIGURES].sort());
  expect(FIGURES.filter((f) => !headOf(f))).toEqual([]);
});

test("nothing is drawn while nothing happens, at work neither", () => {
  const p = new People();
  for (const act of ["write", "read", "run", "ask", "stuck", "wait", "hand", "cheer", "stand"] as const) {
    p.set([someone(act, { beat: act })]);
    p.draw(0, true);
    expect(rest(p, 100), act).toBeLessThan(6);
  }
  p.dispose();
});

test("a new step moves the hands again, and the jump comes once", () => {
  const p = new People();
  p.set([someone("write", { beat: "a.ts" })]);
  rest(p, 0);
  expect(p.draw(30)).toBe(false);
  p.set([someone("write", { beat: "b.ts" })]);
  expect(p.draw(31)).toBe("fast");
  p.set([someone("cheer")]);
  expect(rest(p, 50)).toBeLessThan(CHEER + 0.2);
  p.dispose();
});

test("sleepers breathe slowly, drift Zs without a visible jump, and are not in step", () => {
  const p = new People();
  p.set([someone("sleep", { id: "4:ada" }), someone("sleep", { id: "4:ben", x: 100 })]);
  p.draw(0, true);
  expect(p.draw(1)).toBe("slow");
  expect(p.draw(20)).toBe("slow");
  expect(p.breathe(20.1)).toBe("slow");

  const meshes = p.group.children.filter((c): c is SkinnedMesh => "skeleton" in c);
  expect(meshes).toHaveLength(2);
  const bones = (m: SkinnedMesh) => {
    const at = (name: (typeof JOINTS)[number]) => m.skeleton.bones[JOINTS.indexOf(name)];
    return { body: at("body"), head: at("head"), zed: at("zed"), zed2: at("zed2") };
  };
  const [a, b] = meshes.map(bones);

  // Two sleepers at the same moment do not share the same breathing or Z phase
  p.draw(2);
  expect(
    Math.abs(a.body.position.y - b.body.position.y) + Math.abs(a.zed.position.y - b.zed.position.y),
  ).toBeGreaterThan(0.05);

  // Over two full drift cycles, Zs move continuously and whenever a Z wraps back down its scale is near zero
  let prevY = a.zed.position.y;
  let prevScale = a.zed.scale.x;
  let wraps = 0;
  let minBodyY = Infinity;
  let maxBodyY = -Infinity;
  for (let i = 1; i <= 160; i++) {
    p.draw(2 + i * 0.05);
    const y = a.zed.position.y;
    const sc = a.zed.scale.x;
    minBodyY = Math.min(minBodyY, a.body.position.y);
    maxBodyY = Math.max(maxBodyY, a.body.position.y);
    if (y < prevY - 0.1) {
      wraps++;
      expect(Math.max(prevScale, sc)).toBeLessThan(0.05);
    }
    prevY = y;
    prevScale = sc;
  }
  expect(wraps).toBeGreaterThanOrEqual(2);
  expect(maxBodyY - minBodyY).toBeGreaterThan(0.02);
  p.dispose();
});

test("with motion reduced a pose is there at once and sleepers stay still", () => {
  const p = new People();
  p.set([someone("write")]);
  p.draw(0, true);
  p.set([someone("ask")]);
  expect(p.draw(1, true)).toBe(false);
  p.set([someone("sleep")]);
  expect(p.draw(2, true)).toBe(false);
  const mesh = p.group.children.find((c): c is SkinnedMesh => "skeleton" in c)!;
  const body = mesh.skeleton.bones[JOINTS.indexOf("body")];
  const zed = mesh.skeleton.bones[JOINTS.indexOf("zed")];
  const y0 = body.position.y;
  const zy0 = zed.position.y;
  expect(p.draw(5, true)).toBe(false);
  expect(p.breathe(8, true)).toBe(false);
  expect(body.position.y).toBe(y0);
  expect(zed.position.y).toBe(zy0);
  p.dispose();
});
