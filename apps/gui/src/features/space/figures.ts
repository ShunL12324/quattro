// The people of the view: who somebody is, what they do as a pose that needs no legend, and the way from one pose to the
// next. One group for the scene; whoever draws says where everybody is and asks after each step whether something moves.
import {
  Bone,
  Color,
  DataTexture,
  Group,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RGBAFormat,
  Skeleton,
  SkinnedMesh,
  Sphere,
  Vector3,
} from "three";

import { ARM, EYE, FACE, HIP, type Joint, JOINTS, KNOWN, LARGE, NECK, shapeOf, SHOULDER, sizeOf } from "./figures-made";

/**
 * What somebody does. `ask` waits for the boss, `stuck` cannot go on, `wait` waits for somebody else, `hand` has handed
 * in, `cheer` has just finished (once, then `stand`), `walk` is on the way to another place.
 */
export type Act = "write" | "read" | "run" | "ask" | "stuck" | "wait" | "hand" | "cheer" | "sleep" | "stand" | "walk";

export interface Someone {
  /** One person can stand in two places: the key of this one. */
  id: string;
  figure: string;
  act: Act;
  /** Where their feet are. */
  x: number;
  y: number;
  z: number;
  /** How high they are, in the units of the scene. */
  h: number;
  /** Where they look, in radians to the right of the viewer; 0 or nothing: as the pose has it. */
  turn?: number;
  /** How much of them is seen through the air: 1 all, 0 nothing. */
  dim?: number;
  /** On the way: how many hops they have made. */
  hops?: number;
  /** What they are at, in any words: with every new step of theirs their hands move for a while. */
  beat?: string;
}

// ---- a pose is a row of numbers, so one goes over into another by mixing them
const PARTS = [
  ...["up", "flat", "lean", "side", "turn", "nod", "look", "tilt"],
  ...["ax", "ay", "az", "bx", "by", "bz", "legA", "legB"],
  ...["ex", "ey"],
  ...["laptop", "book", "gear", "sign", "mark", "folder", "glass", "zed"],
] as const;
type Part = (typeof PARTS)[number];
type Pose = Record<Part, number>;
const HELD = new Set<Part>(["laptop", "book", "gear", "sign", "mark", "folder", "glass", "zed"]);
type Held = "laptop" | "book" | "gear" | "sign" | "mark" | "folder" | "glass" | "zed";

const REST: Pose = {
  ...{ up: 0, flat: 0, lean: 0, side: 0, turn: 0.25, nod: 0, look: 0, tilt: 0 },
  ...{ ax: 0.22, ay: 0.05, az: 0.05, bx: -0.22, by: 0.05, bz: 0.05, legA: 0, legB: 0, ex: 0, ey: 0 },
  ...{ laptop: 0, book: 0, gear: 0, sign: 0, mark: 0, folder: 0, glass: 0, zed: 0 },
};
const SIT = { up: -0.075, legA: -1.45, legB: -1.45 };
/** What tells the most is a little larger than life: it has to be read from far. */
const LARGER: Partial<Record<Joint, number>> = {
  laptop: 1.12,
  sign: 1.18,
  mark: 1.3,
  glass: 1.35,
  book: 1.2,
  zed: 1.35,
  zed2: 1.35,
};
/** Somebody waves this long, then only holds the sign. */
const WAVE = 2.4;
export const CHEER = 1.9;
/** So long the hands go on after a new step; then nothing moves, and nothing is drawn, until the next one. */
const BEAT = 5;
/** One calm breath of a sleeper, in seconds; varied slightly per person so sleepers drift apart. */
const BREATH = 4.2;
/** One Z rising from a sleeper and shrinking away, in seconds. */
const DRIFT = 3.6;

/** How often another picture is needed: `fast` for work and walks, `slow` for breathing sleepers, `false` at rest. */
export type Pace = false | "slow" | "fast";

type Face = "eyes" | "glad" | "shut" | "worried";
interface Doing {
  pose: Partial<Pose>;
  face: Face;
  /** The part that moves, `t` seconds after it began; not called when nothing may move. */
  move?: (p: Pose, t: number) => void;
  /** For how long it moves; without it as long as they do it. */
  lasts?: number;
  /** Moves slowly, so far fewer pictures a second are enough. */
  slow?: boolean;
}
const DOING: Record<Act, Doing> = {
  stand: { pose: {}, face: "eyes" },
  write: {
    pose: {
      ...SIT,
      turn: 0.4,
      look: -0.12,
      nod: 0.06,
      lean: 0.03,
      ax: 0.09,
      ay: 0.09,
      az: 0.2,
      bx: -0.09,
      by: 0.09,
      bz: 0.2,
      ey: -0.022,
      laptop: 1,
    },
    face: "eyes",
    move(p, t) {
      p.ay += 0.018 * Math.max(0, Math.sin(t * 13));
      p.by += 0.018 * Math.max(0, Math.sin(t * 13 + 2.4));
      p.nod += 0.02 * Math.sin(t * 2.1);
      p.look += 0.05 * Math.sin(t * 0.9);
    },
  },
  read: {
    pose: { turn: 0.24, nod: 0.12, ax: 0.22, ay: 0.1, az: 0.22, bx: -0.22, by: 0.1, bz: 0.22, ey: -0.02, book: 1 },
    face: "eyes",
    move(p, t) {
      // the eyes go along the lines, and jump back
      const line = (t * 0.55) % 1;
      p.ex += 0.026 * (line < 0.85 ? line / 0.85 - 0.5 : 0.5 - (line - 0.85) / 0.15);
    },
  },
  run: {
    pose: {
      turn: 0.3,
      nod: 0.1,
      look: 0.05,
      ax: 0.22,
      ay: 0.12,
      az: 0.15,
      bx: -0.05,
      by: 0.12,
      bz: 0.17,
      ex: 0.02,
      ey: -0.02,
      gear: 1,
    },
    face: "eyes",
    move(p, t) {
      p.ay += 0.022 * Math.sin(t * 2.2);
      p.by -= 0.022 * Math.sin(t * 2.2);
    },
  },
  ask: {
    pose: { turn: 0, tilt: -0.07, ax: 0.42, ay: 0.4, az: 0.06, bx: -0.4, by: 0.17, bz: 0.17, sign: 1 },
    face: "glad",
    lasts: WAVE,
    move(p, t) {
      const k = Math.min(1, t * 4, (WAVE - t) * 2);
      p.ax += 0.075 * k * Math.sin(t * 10.5);
      p.ay -= 0.02 * k * Math.abs(Math.sin(t * 10.5));
      p.up += 0.025 * k * Math.abs(Math.sin(t * 5.2));
    },
  },
  stuck: {
    pose: {
      ...SIT,
      turn: 0.12,
      nod: 0.13,
      lean: 0.12,
      ax: 0.2,
      ay: 0.21,
      az: 0.24,
      bx: -0.2,
      by: 0.21,
      bz: 0.24,
      ey: -0.012,
      mark: 1,
    },
    face: "worried",
  },
  wait: {
    // (the hourglass stands beside them, and they look at it)
    pose: {
      turn: 0.05,
      look: 0.3,
      nod: 0.1,
      tilt: -0.1,
      ax: 0.15,
      ay: 0.14,
      az: 0.19,
      bx: -0.15,
      by: 0.14,
      bz: 0.19,
      ex: 0.02,
      ey: -0.02,
      glass: 1,
    },
    face: "eyes",
  },
  hand: {
    pose: { turn: 0.08, lean: 0.1, nod: -0.1, ax: 0.15, ay: 0.12, az: 0.24, bx: -0.15, by: 0.12, bz: 0.24, folder: 1 },
    face: "glad",
  },
  cheer: {
    pose: { turn: 0, nod: -0.1, ax: 0.41, ay: 0.42, az: 0.03, bx: -0.41, by: 0.42, bz: 0.03 },
    face: "glad",
    lasts: CHEER,
    move(p, t) {
      const hop = Math.abs(Math.sin(t * 5.2)) * Math.max(0, 1 - t / CHEER);
      p.up += 0.24 * hop;
      p.legA -= 0.5 * hop;
      p.legB += 0.4 * hop;
      p.side += 0.08 * Math.sin(t * 5.2) * Math.max(0, 1 - t / CHEER);
    },
  },
  sleep: {
    pose: {
      ...SIT,
      turn: 0.2,
      nod: 0.24,
      tilt: 0.34,
      side: -0.06,
      ax: 0.1,
      ay: 0.03,
      az: 0.17,
      bx: -0.1,
      by: 0.03,
      bz: 0.17,
      zed: 1,
    },
    face: "shut",
    slow: true,
    move(p, t) {
      const b = Math.sin(t * ((Math.PI * 2) / BREATH));
      p.up += 0.015 * b;
      p.flat -= 0.026 * b;
      p.nod -= 0.055 * b;
      p.tilt += 0.024 * b;
      p.lean -= 0.022 * b;
    },
  },
  walk: {
    // (`t` counts hops here, not seconds: the feet leave the ground as often as the way is long)
    pose: { turn: 0.7, lean: 0.08, ay: 0.08, by: 0.08 },
    face: "glad",
    move(p, t) {
      const high = Math.sin(Math.PI * (t % 1));
      const foot = Math.floor(t) % 2 ? -1 : 1;
      p.up += 0.17 * high;
      p.flat += 0.1 * (1 - Math.min(1, high * 2.5));
      p.legA -= (0.2 + 0.4 * foot) * high;
      p.legB -= (0.2 - 0.4 * foot) * high;
      p.ay += 0.16 * high;
      p.by += 0.16 * high;
      p.side += 0.06 * foot * high;
    },
  },
};
/** The eye looks down on them: they lean back a little, or a hat would hide all they do. */
const BACK = 0.36;
/** And their faces are turned up to it. */
const UP = 0.15;
/** How high the hands are, above the hips, when a pose says 0. */
const LAP = HIP + 0.05;
/** From one pose to the next. */
const TURN = 0.44;
const soft = (k: number) => k * k * (3 - 2 * k);

const DOWN = new Vector3(0, -1, 0);
const reach = new Vector3();
const place = new Matrix4();
/** Low-discrepancy phase in [0, 1) so even two sleepers side by side never move in step. */
let spread = 0;

class Figure {
  readonly mesh: SkinnedMesh;
  readonly of: string;
  private joints = Object.fromEntries(JOINTS.map((j) => [j, new Bone()])) as Record<Joint, Bone>;
  private now: Pose = { ...REST };
  private from: Pose = { ...REST };
  private act?: Act;
  private since = 0;
  /** When they began to go over into this pose, and when their last step came. */
  private turned = 0;
  private beat?: string;
  private stepped = 0;
  private born = true;
  private size: number;
  /** Not everybody blinks or breathes at the same moment. */
  private odd = (spread = (spread + 0.61803398875) % 1);
  /** Where the drifting Zs are in their loop, or -1 at rest. */
  private zPhase = -1;
  private air = { value: 0 };
  who!: Someone;

  constructor(figure: string, fog: { value: Color }) {
    this.of = figure;
    this.size = sizeOf(figure);
    this.mesh = new SkinnedMesh(shapeOf(figure), cloth(this.air, fog));
    const j = this.joints;
    this.mesh.add(j.body, j.legA, j.legB);
    j.body.add(j.head, j.armA, j.armB, j.handA, j.handB);
    j.head.add(j.eyes, j.glad, j.shut, j.brows);
    for (const k of JOINTS) if (!j[k].parent) this.mesh.add(j[k]);
    j.head.position.y = NECK - HIP;
    j.head.scale.setScalar(LARGE);
    for (const k of ["eyes", "glad", "shut", "brows"] as const) j[k].position.y = FACE;
    j.armA.position.set(SHOULDER[0], SHOULDER[1] - HIP, 0);
    j.armB.position.set(-SHOULDER[0], SHOULDER[1] - HIP, 0);
    const skeleton = new Skeleton(
      JOINTS.map((k) => j[k]),
      JOINTS.map(() => new Matrix4()),
    );
    this.mesh.bind(skeleton, new Matrix4());
    // (its size is known: nobody has to go through all its points to see whether it is in the picture)
    this.mesh.frustumCulled = false;
    // Three also uses the centre to sort meshes. Avoid skinning every vertex
    // on first draw just to locate the middle of a one-unit figure.
    this.mesh.boundingSphere = new Sphere(new Vector3(0, 0.5, 0), 2);
    this.mesh.castShadow = true;
  }

  /** One step; how often another picture is needed while they move. */
  draw(now: number, still: boolean): Pace {
    const { act, beat, dim = 1 } = this.who;
    this.air.value = (1 - dim) * 0.85;
    this.syncAct(act, beat, now, still);
    const doing = DOING[act];
    const t = Math.max(0, now - this.since);
    const works = act === "write" || act === "read" || act === "run";
    const over = this.isOver(doing, works, now, t);
    const quietCheer = act === "cheer" && (over || still);
    const p: Pose = { ...REST, ...(quietCheer ? {} : doing.pose) };
    if (this.who.turn) p.turn = this.who.turn;
    if (!still) this.animatePose(p, act, t, now, over);
    const k = still ? 1 : soft(Math.min(1, (now - this.turned) / TURN));
    if (k < 1) this.blendFrom(p, k);
    this.now = p;
    this.updateSnooze(act, t, still, p.zed);
    const cheerTime = act === "cheer" && !still && !over ? t : -1;
    const wheel = works ? this.wheel(act, now, still || over) : 0;
    this.put(p, cheerTime, wheel, this.zPhase);
    this.updateEyes(p, k, t, works && !still && !over, quietCheer ? "eyes" : doing.face);
    return this.paceFor(doing, k, over, still);
  }

  private isOver(doing: (typeof DOING)[Act], works: boolean, now: number, t: number): boolean {
    return works ? now - this.stepped >= BEAT : doing.lasts !== undefined && t >= doing.lasts;
  }

  private paceFor(doing: (typeof DOING)[Act], k: number, over: boolean, still: boolean): Pace {
    if (still) return false;
    if (k < 1) return "fast";
    if (!doing.move || over) return false;
    return doing.slow ? "slow" : "fast";
  }

  private syncAct(act: Act, beat: string | undefined, now: number, still: boolean) {
    if (act !== this.act) {
      Object.assign(this.from, this.now);
      this.act = act;
      this.since = this.stepped = now;
      this.turned = still || this.born ? -TURN : now;
    }
    if (beat !== this.beat) {
      this.beat = beat;
      this.stepped = now;
    }
    this.born = false;
  }

  private animatePose(p: Pose, act: Act, t: number, now: number, over: boolean) {
    const doing = DOING[act];
    if (doing.move) {
      if (act === "write" || act === "read" || act === "run") {
        // (the hands come to rest softly, and begin so)
        const rest = { ...p };
        const s = now - this.stepped;
        const k = over ? 0 : soft(Math.min(1, s * 3, (BEAT - s) * 2));
        doing.move(p, t);
        for (const i of PARTS) p[i] = rest[i] + (p[i] - rest[i]) * k;
      } else if (!over) {
        const phase =
          act === "walk"
            ? (this.who.hops ?? 0)
            : act === "sleep"
              ? t * (0.92 + this.odd * 0.16) + this.odd * BREATH
              : t;
        doing.move(p, phase);
      }
    }
    // (the end of cheering goes softly back to standing)
    if (act === "cheer" && !over) {
      const back = soft(Math.min(1, Math.max(0, (t - CHEER + 0.4) / 0.4)));
      for (const part of PARTS) p[part] += (REST[part] - p[part]) * back;
    }
  }

  private blendFrom(p: Pose, k: number) {
    // (what they held is put away before the next thing comes out: two never go through each other)
    const away = soft(Math.min(1, k / 0.45));
    const out = soft(Math.max(0, (k - 0.45) / 0.55));
    for (const i of PARTS) {
      const a = this.from[i];
      const b = p[i];
      p[i] = !HELD.has(i) || a === b ? a + (b - a) * k : a * (1 - away) + b * out;
    }
    p.flat += 0.06 * Math.sin(Math.PI * k);
  }

  private updateSnooze(act: Act, t: number, still: boolean, zed: number) {
    if (act === "sleep" && !still) this.zPhase = (t * (0.92 + this.odd * 0.16)) / DRIFT + this.odd;
    else if (still || zed <= 0.001) this.zPhase = -1;
  }

  private updateEyes(p: Pose, k: number, t: number, active: boolean, look: Face) {
    this.face(k < 0.5 ? undefined : look);
    // a blink now and then, and only at work: whoever is still stays still
    // (and one between two poses: behind it the look changes)
    const blinks = active && (t + this.odd * 4.3) % 4.3 < 0.14;
    const lid = blinks ? 0.12 : k < 1 ? Math.min(1, 0.12 + Math.abs(k - 0.5) * 5) : 1;
    const closed = Math.max(lid, k < 1 ? 0.12 : 1);
    const { eyes, glad, shut } = this.joints;
    if (eyes.scale.x === 1) eyes.scale.y = lid;
    if (glad.scale.x === 1) glad.scale.y = closed;
    if (shut.scale.x === 1) shut.scale.y = closed;
    eyes.position.set(p.ex, FACE + p.ey + EYE[1] * (1 - lid), 0);
  }

  /** How far the wheel has turned: it stops where it is. */
  private turns = 0;
  private last = 0;
  private wheel(act: Act, now: number, rests: boolean) {
    if (act === "run" && !rests) this.turns += Math.min(0.1, now - this.last);
    this.last = now;
    return this.turns;
  }

  private face(f: Face | undefined) {
    if (!f) return;
    const { eyes, glad, shut, brows } = this.joints;
    const show = (b: Bone, on: boolean) => b.scale.setScalar(on ? 1 : 0.0001);
    show(eyes, f === "eyes" || f === "worried");
    show(glad, f === "glad");
    show(shut, f === "shut");
    show(brows, f === "worried");
  }

  private put(p: Pose, party: number, wheel: number, snooze: number) {
    const j = this.joints;
    const { x, y, z, h } = this.who;
    this.mesh.position.set(x, y, z);
    const s = h * this.size;
    this.mesh.scale.set(s * (1 + p.flat / 2), s * (1 - p.flat), s * (1 + p.flat / 2));
    this.mesh.rotation.set(-BACK, p.turn, 0);
    j.body.position.y = HIP + p.up;
    j.body.rotation.set(p.lean, 0, p.side);
    j.head.rotation.set(p.nod - UP, p.look, p.tilt);
    for (const [arm, hand, leg, s, hx, hy, hz, turn] of [
      [j.armA, j.handA, j.legA, 1, p.ax, p.ay, p.az, p.legA],
      [j.armB, j.handB, j.legB, -1, p.bx, p.by, p.bz, p.legB],
    ] as const) {
      hand.position.set(hx, hy + LAP - HIP, hz);
      reach.copy(hand.position).sub(arm.position);
      const far = reach.length();
      arm.quaternion.setFromUnitVectors(DOWN, reach.divideScalar(far || 1));
      arm.scale.y = Math.min(2, far / ARM);
      leg.position.set(s * 0.068, HIP + p.up, 0);
      leg.rotation.set(turn, s * 0.22 * Math.min(1, Math.abs(turn)), 0);
    }
    const at = (k: Held | "zed2", ...[tx, ty, tz]: [number, number, number]) => {
      j[k].position.set(tx, ty, tz);
      j[k].scale.setScalar(Math.max(0.0001, p[k === "zed2" ? "zed" : k] * (LARGER[k] ?? 1)));
    };
    at("laptop", 0, 0.12, 0.4);
    at("book", 0, LAP + 0.09 + p.up, 0.33);
    j.book.rotation.x = 1.95;
    at("gear", 0.085, LAP + 0.115 + p.up, 0.225);
    j.gear.rotation.z = -wheel * 1.6;
    at("sign", p.bx, LAP + p.by + p.up, p.bz + 0.02);
    j.sign.rotation.z = 0.34;
    at("mark", 0.45, 1.04, 0.1);
    at("folder", 0, LAP + 0.13 + p.up, 0.3);
    at("glass", 0.43, 0.22, 0.2);
    if (snooze >= 0) {
      // two Zs rise from near the tilted head, staggered by half a cycle, shrinking to nothing before they wrap
      for (const [k, lag, boost] of [
        ["zed", 0, 1],
        ["zed2", 0.5, 1.05],
      ] as const) {
        const u = (snooze + lag) % 1;
        const grow = soft(Math.min(1, u / 0.22));
        const fade = soft(Math.min(1, Math.max(0, (0.94 - u) / 0.28)));
        const scale = p.zed * (LARGER[k] ?? 1) * boost * grow * fade;
        const drift = u * (0.85 + 0.15 * u);
        j[k].position.set(-0.38 - 0.3 * drift + 0.04 * Math.sin(u * Math.PI * 2), 0.8 + 0.46 * drift, 0.1);
        j[k].scale.setScalar(Math.max(0.0001, scale));
        j[k].rotation.z = 0.15 + 0.14 * Math.sin(u * Math.PI * 2);
      }
    } else {
      at("zed", -0.46, 0.94, 0.1);
      at("zed2", -0.64, 1.18, 0.1);
      j.zed.rotation.z = j.zed2.rotation.z = 0.15;
    }
    for (let i = 0; i < 8; i++) {
      const bit = j[`bit${i}` as Joint];
      const t = party - 0.12;
      const on = party >= 0 && t > 0 && t < 1.5;
      bit.scale.setScalar(on ? 2.8 * Math.min(1, t * 8, (1.5 - t) * 3) : 0.0001);
      if (!on) continue;
      const a = ((i + 0.5) / 8) * Math.PI;
      const side = Math.cos(a) * (0.45 + 0.1 * (i % 3));
      bit.position.set(
        side * (1 - Math.exp(-3 * t)) * 1.3,
        0.85 + (0.55 + 0.25 * Math.sin(a)) * t * 1.9 - 0.95 * t * t,
        -0.16,
      );
      bit.rotation.set(0.6 * Math.sin(t * (3 + i)), 0.6 * Math.sin(t * 4 + i), i + t);
    }
  }

  dispose() {
    (this.mesh.material as MeshStandardMaterial).dispose();
    this.mesh.skeleton.dispose();
    this.mesh.removeFromParent();
  }
}

/** What they are made of: soft matt cloth, dark glass for the face, and eyes with a light of their own. */
function cloth(air: { value: number }, fog: { value: Color }) {
  const m = new MeshStandardMaterial({ roughness: 0.68, metalness: 0 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uAir: air, uFog: fog });
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 look;\nvarying vec4 vLook;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLook = vec4(look.rgb * look.rgb, look.a);");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vLook;\nuniform float uAir;\nuniform vec3 uFog;")
      .replace("#include <color_fragment>", "diffuseColor.rgb *= vLook.rgb;")
      .replace(
        "#include <roughnessmap_fragment>",
        "float roughnessFactor = vLook.a > 0.25 && vLook.a < 0.75 ? 0.22 : roughness;",
      )
      // Cloth has a light of its own: the lights of the map together are brighter than white, and a colour that is cut
      // off there turns garish. Here a colour is at most itself; away from the light it gets deeper, not grey. The edge
      // stands out from the ground: brighter on a dark one, darker on a bright one.
      .replace(
        "#include <opaque_fragment>",
        `float edge = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
        edge *= edge * edge;
        if (vLook.a < 0.25) {
          vec3 own = diffuseColor.rgb;
          float key = saturate(dot(normal, directionalLights[0].direction) * 0.62 + 0.38);
          float sky = dot(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz)) * 0.5 + 0.5;
          float lit = key * 0.62 + sky * 0.38;
          vec3 deep = own * mix(vec3(0.34, 0.36, 0.46), own, 0.3);
          outgoingLight = mix(deep, own, smoothstep(0.1, 0.94, lit));
          outgoingLight = mix(outgoingLight, vec3(1.0), 0.14 * smoothstep(0.76, 1.0, lit));
          outgoingLight *= 1.0 + edge * mix(0.4, -0.2, smoothstep(0.1, 0.7, uFog.g));
        } else outgoingLight += diffuseColor.rgb * (0.04 + 0.32 * edge);
        if (vLook.a > 0.75) outgoingLight = vLook.rgb;
        outgoingLight = mix(outgoingLight, uFog, uAir);
        #include <opaque_fragment>`,
      );
  };
  return m;
}
function spot() {
  const n = 32;
  const data = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    const r = Math.hypot((i % n) - n / 2 + 0.5, Math.floor(i / n) - n / 2 + 0.5) / (n / 2);
    data.set([255, 255, 255, 255 * soft(Math.max(0, 1 - r))], i * 4);
  }
  const t = new DataTexture(data, n, n, RGBAFormat);
  t.minFilter = t.magFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}

const MOST = 64;
export class People {
  /** All of them, for the scene. It needs a light. */
  readonly group = new Group();
  private all = new Map<string, Figure>();
  /** What the air far away looks like. */
  readonly fog = { value: new Color() };
  private shade = new InstancedMesh(
    new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new MeshBasicMaterial({ map: spot(), transparent: true, depthWrite: false }),
    MOST,
  );

  constructor() {
    this.shade.frustumCulled = false;
    this.shade.count = 0;
    this.group.add(this.shade);
  }

  /** Who is there now. Call it whenever somebody is somewhere else or does something else; it costs next to nothing. */
  set(people: Someone[]) {
    const gone = new Set(this.all.keys());
    for (const who of people) {
      gone.delete(who.id);
      const figure = KNOWN.includes(who.figure) ? who.figure : KNOWN[0];
      let f = this.all.get(who.id);
      if (f?.of !== figure) {
        f?.dispose();
        this.all.set(who.id, (f = new Figure(figure, this.fog)));
        this.group.add(f.mesh);
      }
      f.who = who;
    }
    for (const id of gone) {
      this.all.get(id)!.dispose();
      this.all.delete(id);
    }
  }

  /** One step, `now` in seconds. Says how often another picture is needed: `fast`, `slow`, or `false`. */
  draw(now: number, still = false): Pace {
    let pace: Pace = false;
    let n = 0;
    for (const f of this.all.values()) {
      const p = f.draw(now, still);
      if (p === "fast") pace = "fast";
      else if (p === "slow" && !pace) pace = "slow";
      if (n < MOST) {
        const { x, y, z, h, dim = 1 } = f.who;
        this.shade.setMatrixAt(
          n++,
          place.makeScale(h * 0.62 * dim, 1, h * 0.46 * dim).setPosition(x, y + h * 0.006, z + h * 0.02),
        );
      }
    }
    this.shade.count = n;
    this.shade.instanceMatrix.needsUpdate = true;
    return pace;
  }

  /** Only sleepers advance, while nobody else moves and their shadows stay put. */
  breathe(now: number, still = false): Pace {
    let pace: Pace = false;
    for (const f of this.all.values()) {
      if (f.who.act !== "sleep") continue;
      const p = f.draw(now, still);
      if (p === "fast") pace = "fast";
      else if (p === "slow" && !pace) pace = "slow";
    }
    return pace;
  }

  /** The shade under their feet: its colour, and how strong it is. */
  shadeOf(color: string, a: number) {
    const m = this.shade.material;
    m.color = new Color(color);
    m.opacity = a;
  }

  dispose() {
    for (const f of this.all.values()) f.dispose();
    this.all.clear();
    const m = this.shade.material;
    m.map!.dispose();
    m.dispose();
    this.shade.geometry.dispose();
    this.shade.dispose();
    this.group.removeFromParent();
  }
}
