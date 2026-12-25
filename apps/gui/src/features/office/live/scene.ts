// Draws a crowd with three.js. Whatever looks alike is one call to the graphics card, which also moves the bones;
// the light is a formula in the shader and the shadows are soft spots. The floor stays the drawing below the canvas.
import {
  BoxGeometry,
  BufferAttribute,
  type BufferGeometry,
  Color,
  DataTexture,
  DynamicDrawUsage,
  FloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  WebGLRenderer,
} from "three";

import { type Box, type Layout, LIFT, liftSeen, type View } from "../floor";
import { CHAIR, type Crowd, type Person, SPEED } from "./crowd";
import { type Figure, type Kit, SPAN } from "./figures";
import { Life } from "./life";
import { P, solve, STRIDE } from "./poses";
import { drinks, headset, phone } from "./things";

const LIGHT = `
  vec3 lit(vec3 c, vec3 n, float open) {
    float key = max(0.0, dot(n, normalize(vec3(-2.6, -2.4, 3.4))) * 0.8 + 0.2);
    float fill = max(0.0, dot(n, normalize(vec3(3.2, -1.0, 1.6))) * 0.7 + 0.3);
    float back = max(0.0, dot(n, normalize(vec3(0.5, 3.0, 2.2))));
    float sky = 0.5 + 0.5 * n.z;
    vec3 l = vec3(0.50, 0.505, 0.52) * (0.35 + 0.65 * sky) * open * 1.16
      + vec3(0.47) * key * mix(0.45, 1.0, open)
      + vec3(0.185, 0.19, 0.2) * fill * open + vec3(0.16) * back * open;
    return c * l * 1.16;
  }
  vec3 srgb(vec3 c) {
    return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }`;
// (nothing is mixed with what is behind it: a faint figure lets the floor under the canvas through, not its own back)
const FRAGMENT = `
  precision mediump float;
  varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen;
  ${LIGHT}
  void main() { gl_FragColor = vec4(srgb(lit(vColor, normalize(vNormal), vOpen)) * vSeen, vSeen); }`;

const PEOPLE = `
  precision highp float; precision highp int;
  attribute vec4 skinIndex; attribute vec4 skinWeight; attribute vec4 paint;
  attribute vec4 iAt;   // where, turned by, how visible
  attribute float iRow; // whose bones, in the table
  uniform highp sampler2D bones;
  varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen;
  vec3 turn(vec3 p, float a) {
    float c = cos(a), s = sin(a);
    return vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z);
  }
  mat4 bone(float b) {
    int x = int(b) * 3, y = int(iRow);
    vec4 r0 = texelFetch(bones, ivec2(x, y), 0);
    vec4 r1 = texelFetch(bones, ivec2(x + 1, y), 0);
    vec4 r2 = texelFetch(bones, ivec2(x + 2, y), 0);
    return mat4(r0.x, r1.x, r2.x, 0.0, r0.y, r1.y, r2.y, 0.0, r0.z, r1.z, r2.z, 0.0, r0.w, r1.w, r2.w, 1.0);
  }
  void main() {
    mat4 m = bone(skinIndex.x) * skinWeight.x;
    if (skinWeight.y > 0.0) m += bone(skinIndex.y) * skinWeight.y;
    if (skinWeight.z > 0.0) m += bone(skinIndex.z) * skinWeight.z;
    if (skinWeight.w > 0.0) m += bone(skinIndex.w) * skinWeight.w;
    vec3 p = (m * vec4(position * SPAN, 1.0)).xyz;
    vNormal = turn(mat3(m) * normal, iAt.z);
    vColor = pow(paint.rgb, vec3(2.2));
    vOpen = paint.a;
    vSeen = iAt.w;
    gl_Position = projectionMatrix * viewMatrix * vec4(turn(p, iAt.z) + vec3(iAt.xy, 0.0), 1.0);
  }`;

const THINGS = `
  precision highp float;
  attribute vec4 iAt; // where, how visible, how wide
  varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen;
  void main() {
    vColor = color;
    vNormal = normal;
    vOpen = mix(0.62, 1.0, smoothstep(0.0, 0.42, position.z));
    vSeen = iAt.z;
    gl_Position = projectionMatrix * viewMatrix * vec4(position * vec3(iAt.w, 1.0, 1.0) + vec3(iAt.xy, 0.0), 1.0);
  }`;

const SHADOW = {
  vertexShader: `
    attribute vec4 iAt; attribute float iDark;
    varying vec2 vPoint; varying float vDark;
    void main() {
      vPoint = position.xy * 2.0;
      vDark = iDark;
      gl_Position = projectionMatrix * viewMatrix * vec4(position.xy * iAt.zw + iAt.xy, 0.0, 1.0);
    }`,
  fragmentShader: `
    precision mediump float;
    varying vec2 vPoint; varying float vDark;
    void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, (1.0 - smoothstep(0.35, 1.0, length(vPoint))) * vDark); }`,
};

/** One shape drawn at many places: per place, the numbers of each of its attributes. */
class Many {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private room = 0;

  constructor(
    shape: BufferGeometry,
    material: ShaderMaterial,
    private readonly sizes: Record<string, number>,
  ) {
    const g = new InstancedBufferGeometry();
    g.index = shape.index;
    for (const [name, a] of Object.entries(shape.attributes)) g.setAttribute(name, a);
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.fill([]);
  }

  fill(places: Record<string, readonly number[] | number>[]) {
    const g = this.mesh.geometry;
    if (places.length > this.room || !this.room) {
      // (what the card holds for the smaller one is freed with it)
      g.dispose();
      this.room = Math.max(4, places.length);
      for (const [name, size] of Object.entries(this.sizes))
        g.setAttribute(
          name,
          new InstancedBufferAttribute(new Float32Array(this.room * size), size).setUsage(DynamicDrawUsage),
        );
    }
    g.instanceCount = places.length;
    this.mesh.visible = places.length > 0;
    for (const [name, size] of Object.entries(this.sizes)) {
      const a = g.attributes[name] as InstancedBufferAttribute;
      places.forEach((p, i) => (a.array as Float32Array).set(p[name] as number[], i * size));
      a.needsUpdate = true;
    }
  }
}

/** Which drink somebody has, always the same one. */
const kindOf = (name: string) => [...name].reduce((h, c) => (Math.imul(h, 31) + c.codePointAt(0)!) >>> 0, 5) % 4;

const table = (people: number) =>
  new DataTexture(new Float32Array(people * STRIDE), STRIDE / 4, people, RGBAFormat, FloatType);

export class Office {
  /** Every room is drawn here and copied to its own canvas: there is one graphics context, however many rooms. */
  readonly canvas = new OffscreenCanvas(1, 1);
  private readonly gl: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, -200, 200);
  private readonly desks: Many;
  private readonly doors: Many;
  private readonly spots: Many;
  private readonly phones: Many;
  private readonly headsets: Many;
  private readonly drinks: Many[];
  /** The bones of everybody in the room that is drawn, a row each. */
  private readonly bones = { value: table(16) };
  private readonly lives = new WeakMap<Person, Life>();
  private readonly bodies = new Map<string, { figure: Figure; body: Many; own: Many }>();

  /** Throws where there is no graphics card to speak of. */
  constructor(kit: Kit) {
    this.gl = new WebGLRenderer({
      canvas: this.canvas,
      alpha: true,
      antialias: true,
      stencil: false,
      powerPreference: "low-power",
      failIfMajorPerformanceCaveat: true,
    });
    this.gl.setClearAlpha(0);
    this.gl.setScissorTest(true);
    this.camera.up.set(0, 0, 1);
    const things = new ShaderMaterial({ vertexShader: THINGS, fragmentShader: FRAGMENT, vertexColors: true });
    const people = new ShaderMaterial({
      vertexShader: PEOPLE,
      fragmentShader: FRAGMENT,
      defines: { SPAN: SPAN.toFixed(1) },
      uniforms: { bones: this.bones },
    });
    const shadow = new ShaderMaterial({ ...SHADOW, transparent: true, depthWrite: false });
    this.spots = this.add(new Many(new PlaneGeometry(1, 1), shadow, { iAt: 4, iDark: 1 }));
    this.spots.mesh.renderOrder = -1;
    this.desks = this.add(new Many(kit.furniture.desk, things, { iAt: 4 }));
    const leaf = new BoxGeometry(LIFT.w / 2 - 0.02, 0.03, LIFT.h - 0.14).translate(0, 0, (LIFT.h - 0.14) / 2);
    const grey = new Float32Array(leaf.attributes.position.count * 3);
    this.doors = this.add(new Many(leaf.setAttribute("color", new BufferAttribute(grey, 3)), things, { iAt: 4 }));
    const own = (shape: BufferGeometry) => this.add(new Many(shape, people, { iAt: 4, iRow: 1 }));
    this.phones = own(phone());
    this.headsets = own(headset());
    this.drinks = drinks().map(own);
    for (const figure of kit.figures)
      this.bodies.set(figure.who, {
        figure,
        body: this.add(new Many(figure.geometry, people, { iAt: 4, iRow: 1 })),
        own: this.add(new Many(kit.furniture[`own-${figure.who}`], things, { iAt: 4 })),
      });
  }

  private add(many: Many) {
    this.scene.add(many.mesh);
    return many;
  }

  /** The doors of the lift, in the colour the drawn ones have in the theme. */
  dress(doors: string) {
    if (doors === this.dressed) return;
    this.dressed = doors;
    // (the light in the scene makes it a little brighter)
    const { r, g, b } = new Color(doors).multiplyScalar(0.83);
    const a = this.doors.mesh.geometry.attributes.color as BufferAttribute;
    for (let i = 0; i < a.count; i++) a.setXYZ(i, r, g, b);
    a.needsUpdate = true;
  }
  private dressed = "";

  /** Lets the driver build the shaders beside the page instead of holding it up. */
  async ready() {
    // (an empty call would be left out)
    for (const o of this.scene.children) o.visible = true;
    await this.gl.compileAsync(this.scene, this.camera);
  }

  /** Draws a room at so many pixels, `box` being what of the view is in the picture; the picture is then in the lower left corner of the canvas. */
  draw(
    { people, lift }: Crowd,
    { plan }: Layout,
    view: View,
    box: Box,
    w: number,
    h: number,
    now: number,
    seen: (name: string) => number,
  ) {
    // (it only grows: rooms of different sizes take turns)
    if (w > this.canvas.width || h > this.canvas.height)
      this.gl.setSize(Math.max(w, this.canvas.width), Math.max(h, this.canvas.height), false);
    this.gl.setViewport(0, 0, w, h);
    this.gl.setScissor(0, 0, w, h);
    const { left, top, width, height } = box;
    const flat = Math.cos(view.tilt);
    this.camera.position.set(Math.sin(view.turn) * flat, -Math.cos(view.turn) * flat, Math.sin(view.tilt));
    this.camera.lookAt(0, 0, 0);
    Object.assign(this.camera, { left, right: left + width, top: -top, bottom: -(top + height) });
    this.camera.updateProjectionMatrix();
    const seated = new Map(people.filter((p) => p.desk).map((p) => [String(p.desk), p]));
    const half = LIFT.w / 2;
    const door = (half * (1 - 0.93 * lift * lift * (3 - 2 * lift))) / half;
    const wall = liftSeen(view);
    this.doors.fill(
      plan.lift && wall > 0.004
        ? [-1, 1].map((k) => ({ iAt: [plan.w - LIFT.x + k * (half - (half / 2) * door), plan.d + 0.02, wall, door] }))
        : [],
    );
    const at = plan.desks.map((d) => {
      const p = seated.get(String(d));
      return [d[0], d[1] + CHAIR, p ? seen(p.name) : 1, 1];
    });
    this.desks.fill(at.map((iAt) => ({ iAt })));
    this.spots.fill([
      ...at.flatMap(([x, y, k]) => [
        { iAt: [x, y - 0.6, 1.5, 0.95], iDark: [0.42 * k] },
        { iAt: [x, y + 0.08, 0.75, 0.75], iDark: [0.4 * k] },
      ]),
      ...people
        .filter((p) => p.steps.length)
        .map((p) => ({ iAt: [p.x, p.y, 0.62, 0.55], iDark: [0.5 * seen(p.name)] })),
    ]);
    if (people.length > this.bones.value.image.height) {
      this.bones.value.dispose();
      this.bones.value = table(people.length + 8);
    }
    const wearing = people.map((p, i) => this.pose(p, i, people, now));
    this.bones.value.needsUpdate = true;
    for (const [who, { body, own }] of this.bodies) {
      const mine = people.flatMap((p, i) => (p.figure === who ? [[p, i] as const] : []));
      body.fill(mine.map(([p, i]) => ({ iAt: [p.x, p.y, p.a, seen(p.name)], iRow: [i] })));
      own.fill(mine.flatMap(([p]) => (p.desk ? [{ iAt: [p.desk[0], p.desk[1] + CHAIR, seen(p.name), 1] }] : [])));
    }
    // (what is on a desk is there also while its owner walks)
    const things = people.flatMap(({ desk, name }, i) =>
      desk ? [{ iAt: [desk[0], desk[1] + CHAIR, 0, seen(name)], iRow: [i], kind: kindOf(name) }] : [],
    );
    this.phones.fill(things);
    this.drinks.forEach((all, k) => all.fill(things.filter((t) => t.kind === k)));
    this.headsets.fill(
      people.flatMap((p, i) => (wearing[i] ? [{ iAt: [p.x, p.y, p.a, seen(p.name)], iRow: [i] }] : [])),
    );
    this.gl.render(this.scene, this.camera);
  }

  /** Writes the bones of one of them. Returns whether they have a headset on. */
  private pose(p: Person, row: number, all: Person[], now: number) {
    const { build } = (this.bodies.get(p.figure) ?? this.bodies.values().next().value!).figure;
    let life = this.lives.get(p);
    if (!life) this.lives.set(p, (life = new Life(p.name, build)));
    const busy = all.some((o) => o !== p && this.lives.get(o)?.big);
    const pose = life.at(p.clip, now, busy, p.steps[0]?.way ? p.walked : null, p.speed / SPEED);
    solve(pose, build, this.bones.value.image.data as Float32Array, row * STRIDE);
    return pose[P.headset] > 0.3;
  }

  close() {
    for (const o of this.scene.children) (o as Mesh).geometry.dispose();
    this.gl.dispose();
  }
}
