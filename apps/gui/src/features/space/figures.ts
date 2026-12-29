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
import {
  type Act,
  BREATH,
  CHEER,
  DOING,
  DRIFT,
  type Face,
  faster,
  HELD,
  type Held,
  LARGER,
  type Pace,
  PARTS,
  type Pose,
  REST,
  SIT,
  soft,
  WAVE,
} from "./figures-poses";

export { type Act, CHEER, type Pace };

export interface Someone {
  /** One person can stand in two places: the key of this one. */
  id: string;
  figure: string;
  act: Act;
  /** They do it sitting on the ground, whatever it is. */
  sits?: boolean;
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
  /** What they are at, in any words. */
  beat?: string;
}

/** The eye looks down on them: they lean back a little, or a hat would hide all they do. */
const BACK = 0.36;
/** And their faces are turned up to it. */
const UP = 0.15;
/** How high the hands are, above the hips, when a pose says 0. */
const LAP = HIP + 0.05;
/** From one pose to the next. */
const TURN = 0.44;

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
  /** When they began to go over into this pose. */
  private turned = 0;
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
    const { act, dim = 1 } = this.who;
    this.air.value = (1 - dim) * 0.85;
    this.syncAct(act, now, still);
    const doing = DOING[act];
    const t = Math.max(0, now - this.since);
    const works = act === "write" || act === "read" || act === "run";
    const over = doing.lasts !== undefined && t >= doing.lasts;
    const quietCheer = act === "cheer" && (over || still);
    const p: Pose = { ...REST, ...(quietCheer ? {} : doing.pose), ...(this.who.sits ? SIT : {}) };
    if (this.who.turn) p.turn = this.who.turn;
    const phase = this.phaseFor(act, t);
    if (!still) this.animatePose(p, act, t, phase, over);
    const k = still ? 1 : soft(Math.min(1, (now - this.turned) / TURN));
    if (k < 1) this.blendFrom(p, k);
    this.now = p;
    this.updateSnooze(act, t, still, p.zed);
    const cheerTime = act === "cheer" && !still && !over ? t : -1;
    const wheel = this.wheel(act, now, still);
    const markBob = act === "stuck" && !still ? 0.024 * Math.sin(phase * 1.65) : 0;
    this.put(p, cheerTime, wheel, this.zPhase, markBob);
    this.updateEyes(p, k, t, works && !still, quietCheer ? "eyes" : doing.face);
    return this.paceFor(act, doing, k, t, over, still);
  }

  private phaseFor(act: Act, t: number): number {
    if (act === "walk") return this.who.hops ?? 0;
    if (act === "cheer") return t;
    const period = act === "sleep" ? BREATH : 6.28;
    return t * (0.92 + this.odd * 0.16) + this.odd * period;
  }

  private paceFor(act: Act, doing: (typeof DOING)[Act], k: number, t: number, over: boolean, still: boolean): Pace {
    if (still) return false;
    if (k < 1) return "fast";
    if (!doing.move || over) return false;
    if (act === "ask" && t < WAVE) return "work";
    return doing.pace ?? "fast";
  }

  private syncAct(act: Act, now: number, still: boolean) {
    if (act !== this.act) {
      Object.assign(this.from, this.now);
      this.act = act;
      this.since = now;
      this.turned = still || this.born ? -TURN : now;
    }
    this.born = false;
  }

  private animatePose(p: Pose, act: Act, t: number, phase: number, over: boolean) {
    const doing = DOING[act];
    if (doing.move && !over) doing.move(p, phase, t);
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
  private last = -1;
  private wheel(act: Act, now: number, rests: boolean) {
    if (this.last >= 0 && act === "run" && !rests) this.turns += Math.min(0.25, Math.max(0, now - this.last));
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

  private put(p: Pose, party: number, wheel: number, snooze: number, markBob: number) {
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
    at("mark", 0.45, 1.04 + markBob, 0.1);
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

  /** One step, `now` in seconds. Says how often another picture is needed: `fast`, `work`, `slow`, or `false`. */
  draw(now: number, still = false): Pace {
    let pace: Pace = false;
    let n = 0;
    for (const f of this.all.values()) {
      pace = faster(pace, f.draw(now, still));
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

  /** Only in-place figure motions advance, while layout and foot shadows stay put. */
  animate(now: number, still = false): Pace {
    let pace: Pace = false;
    for (const f of this.all.values()) pace = faster(pace, f.draw(now, still));
    return pace;
  }

  /** Advance one figure in place without stepping the rest of the group. */
  animateOne(id: string, now: number, still = false): Pace {
    const f = this.all.get(id);
    return f ? f.draw(now, still) : false;
  }

  /** Hide every figure mesh so callers can isolate a single character per render. */
  hideAll() {
    for (const f of this.all.values()) f.mesh.visible = false;
  }

  /** Look up one figure's SkinnedMesh in O(1) for isolated rendering. */
  meshOf(id: string): SkinnedMesh | undefined {
    return this.all.get(id)?.mesh;
  }

  /** The shade under their feet: its colour, and how strong it is. */
  shadeOf(color: string, a: number) {
    const m = this.shade.material;
    m.color = new Color(color);
    m.opacity = a;
    this.shade.visible = a > 0;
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
