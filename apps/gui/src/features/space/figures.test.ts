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
function bone(p: People, meshIndex: number, name: (typeof JOINTS)[number]) {
  const meshes = p.group.children.filter((c): c is SkinnedMesh => "skeleton" in c);
  return meshes[meshIndex].skeleton.bones[JOINTS.indexOf(name)];
}

test("every figure has a shape and a picture", () => {
  expect([...KNOWN].sort()).toEqual([...FIGURES].sort());
  expect(FIGURES.filter((f) => !headOf(f))).toEqual([]);
});

test("working states keep moving beyond five seconds at work cadence and spin the run gear", () => {
  for (const act of ["write", "read", "run"] as const) {
    const p = new People();
    p.set([someone(act, { beat: act })]);
    p.draw(0, true);
    expect(p.draw(1), `${act} early`).toBe("work");
    expect(p.draw(10), `${act} past 5s`).toBe("work");
    expect(p.animate(25), `${act} steady animate`).toBe("work");

    const watched =
      act === "write"
        ? () => bone(p, 0, "handA").position.y
        : act === "read"
          ? () => bone(p, 0, "eyes").position.x + bone(p, 0, "head").rotation.y
          : () => bone(p, 0, "gear").rotation.z;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i <= 40; i++) {
      p.animate(10 + i * 0.05);
      const v = watched();
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    expect(max - min, `${act} movement past 5s`).toBeGreaterThan(0.01);
    p.dispose();
  }
});

test("quiet states keep moving gently at slow cadence and ask settles after its greeting wave", () => {
  for (const act of ["wait", "stuck", "ask", "hand", "stand", "sleep"] as const) {
    const p = new People();
    p.set([someone(act)]);
    p.draw(0, true);
    if (act === "ask") {
      expect(p.draw(1), "ask greeting wave").toBe("work");
      expect(p.draw(3), "ask after greeting wave").toBe("slow");
    } else {
      expect(p.draw(1), `${act} early`).toBe("slow");
    }
    expect(p.draw(12), `${act} past 5s`).toBe("slow");
    expect(p.animate(20), `${act} animate`).toBe("slow");

    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i <= 60; i++) {
      p.animate(12 + i * 0.1);
      const body = bone(p, 0, "body");
      const head = bone(p, 0, "head");
      const v = body.position.y + head.rotation.z + head.rotation.y;
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    expect(max - min, `${act} gentle loop past 5s`).toBeGreaterThan(0.01);
    p.dispose();
  }
});

test("neighbors in the same state do not move in step", () => {
  for (const act of ["write", "read", "run", "wait", "stuck", "ask", "hand", "stand"] as const) {
    const p = new People();
    p.set([someone(act, { id: "4:ada" }), someone(act, { id: "4:ben", x: 100 })]);
    p.draw(0, true);
    p.draw(12);
    const diff =
      Math.abs(bone(p, 0, "body").position.y - bone(p, 1, "body").position.y) +
      Math.abs(bone(p, 0, "head").rotation.y - bone(p, 1, "head").rotation.y) +
      Math.abs(bone(p, 0, "head").rotation.z - bone(p, 1, "head").rotation.z) +
      Math.abs(bone(p, 0, "handA").position.y - bone(p, 1, "handA").position.y);
    expect(diff, `${act} staggered neighbors`).toBeGreaterThan(0.005);
    p.dispose();
  }
});

test("transitions run fast then settle to state cadence, and cheering finishes naturally", () => {
  const p = new People();
  p.set([someone("wait")]);
  p.draw(0, true);
  expect(p.draw(1)).toBe("slow");

  p.set([someone("write")]);
  expect(p.draw(2)).toBe("fast");
  expect(p.draw(2.6)).toBe("work");

  p.set([someone("wait")]);
  expect(p.draw(3)).toBe("fast");
  expect(p.draw(3.6)).toBe("slow");

  p.set([someone("run")]);
  p.draw(4);
  p.draw(4.6);
  const spun = bone(p, 0, "gear").rotation.z;
  expect(spun).not.toBe(0);
  p.set([someone("wait")]);
  p.draw(4.7);
  expect(bone(p, 0, "gear").rotation.z).toBe(spun);

  p.set([someone("cheer")]);
  expect(rest(p, 50)).toBeLessThan(CHEER + 0.2);
  expect(p.draw(55)).toBe(false);
  p.dispose();
});

test("sleepers breathe slowly, drift Zs without a visible jump, and are not in step", () => {
  const p = new People();
  p.set([someone("sleep", { id: "4:ada" }), someone("sleep", { id: "4:ben", x: 100 })]);
  p.draw(0, true);
  expect(p.draw(1)).toBe("slow");
  expect(p.draw(20)).toBe("slow");
  expect(p.animate(20.1)).toBe("slow");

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

test("with motion reduced every state snaps at once and stays completely still", () => {
  const p = new People();
  for (const act of ["write", "read", "run", "ask", "stuck", "wait", "hand", "stand", "sleep", "cheer"] as const) {
    p.set([someone(act)]);
    expect(p.draw(1, true), `${act} initial`).toBe(false);
    const y0 = bone(p, 0, "body").position.y;
    const g0 = bone(p, 0, "gear").rotation.z;
    const z0 = bone(p, 0, "zed").position.y;
    expect(p.draw(5, true), `${act} draw`).toBe(false);
    expect(p.animate(8, true), `${act} animate`).toBe(false);
    expect(bone(p, 0, "body").position.y).toBe(y0);
    expect(bone(p, 0, "gear").rotation.z).toBe(g0);
    expect(bone(p, 0, "zed").position.y).toBe(z0);
  }
  p.dispose();
});
