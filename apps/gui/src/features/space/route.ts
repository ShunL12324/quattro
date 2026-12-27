// The look of a route map: the paths between steps, the steps in their seven states, and the goal.
// One rule carries it: whole = finished, in pieces = still open. It holds for a path and for the ring of the goal.
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  type IUniform,
  Mesh,
  type MeshPhysicalMaterial,
  type Texture,
  Vector2,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { glass, inks, type Palette, plate } from "./glass";
import { clearing, core, type Edge, type Flat, lay, soft, UniformShader } from "./shaders";

/** What the route map adds to the app's palette. */
export const ROUTE = {
  dark: inks({
    done: "#5fd0b0",
    open: "#868b92",
    holds: "#e8edf5",
    full: "#b9f3df",
    ring: "#6fe0be",
    rest: "#868b92",
    wait: "#8f949b",
    shade: 0.3,
    halo: "#8fc0f5",
    stage: "#8fc0f5",
    glow: 0.24,
  }),
  light: inks({
    done: "#43c49f",
    open: "#98a1ae",
    holds: "#5a6473",
    full: "#ffffff",
    ring: "#35c79d",
    rest: "#a7b0bc",
    wait: "#c3c8d0",
    shade: 0.14,
    halo: "#ffffff",
    stage: "#8fb8e8",
    glow: 0.75,
  }),
};
export type RoutePalette = (typeof ROUTE)["dark"];

const k2 = new Color();
const to = (c: Color, hex: string | Color, k: number) => c.lerp(k2.set(hex), k);

// ------------------------------------------------------------------------------------------------------------ paths

export type Point = [x: number, z: number];

export function rounded(c: Point[], radius: number): Point[] {
  const out: Point[] = [c[0]];
  for (let i = 1; i < c.length - 1; i++) {
    const [a, b, d] = [c[i - 1], c[i], c[i + 1]];
    const [la, ld] = [Math.hypot(a[0] - b[0], a[1] - b[1]), Math.hypot(d[0] - b[0], d[1] - b[1])];
    const r = Math.min(radius, la / 2, ld / 2);
    if (r < 0.5) continue;
    const p: Point = [b[0] + ((a[0] - b[0]) / la) * r, b[1] + ((a[1] - b[1]) / la) * r];
    const q: Point = [b[0] + ((d[0] - b[0]) / ld) * r, b[1] + ((d[1] - b[1]) / ld) * r];
    for (let j = 0; j <= 10; j++) {
      const t = j / 10;
      const [u, v, w] = [(1 - t) ** 2, 2 * t * (1 - t), t * t];
      out.push([u * p[0] + v * b[0] + w * q[0], u * p[1] + v * b[1] + w * q[1]]);
    }
  }
  out.push(c[c.length - 1]);
  return out;
}

const BAND = 30;
/** A flat band along the points. uv: along it and across it, in units of the floor. */
function band(all: Point[]) {
  // (two points at one place make a piece without length, which is drawn as a dark mark across the path)
  const points: Point[] = [all[0]];
  for (const p of all.slice(1, -1)) {
    const [q, end] = [points[points.length - 1], all[all.length - 1]];
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 1 && Math.hypot(p[0] - end[0], p[1] - end[1]) > 1) points.push(p);
  }
  points.push(all[all.length - 1]);
  const pos: number[] = [];
  const way: number[] = [];
  const index: number[] = [];
  let long = 0;
  // how sharply it turns at each point, and to which side
  const turns = points.map(([x, z], i) => {
    if (!i || i === points.length - 1) return 0;
    const [ax, az, bx, bz] = [x - points[i - 1][0], z - points[i - 1][1], points[i + 1][0] - x, points[i + 1][1] - z];
    return (2 * Math.atan2(ax * bz - az * bx, ax * bx + az * bz)) / (Math.hypot(ax, az) + Math.hypot(bx, bz) || 1);
  });
  // (inside a bend the band ends at the middle of the bend: it would lie on itself and be drawn twice there)
  const reach = (i: number, side: number) =>
    Math.min(BAND, 1 / Math.max(1e-3, ...turns.slice(Math.max(0, i - 1), i + 2).map((t) => t * side)));
  points.forEach(([x, z], i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [tx, tz] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    if (i) long += Math.hypot(x - points[i - 1][0], z - points[i - 1][1]);
    // (longer than the path at both ends, for the round ends and the shadow)
    const over = i === 0 ? -BAND : i === points.length - 1 ? BAND : 0;
    for (const side of [-1, 1]) {
      const by = side * reach(i, side);
      pos.push(x + tx * over - tz * by, 0, z + tz * over + tx * by);
      way.push(long + over, by);
    }
    if (i) index.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i, 2 * i - 1, 2 * i + 1);
  });
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute("way", new BufferAttribute(new Float32Array(way), 2));
  g.setIndex(index);
  return { g, long };
}

export interface PathLook {
  /** How far it is filled, from its beginning: 0 open, 1 finished. Easing this is the motion of a finished step. */
  fill: number;
  /** How much it is on the way that holds up the goal: 0..1. */
  holds: number;
  a: number;
  /** Units of the floor for one pixel there: from afar a path stays wide enough to see. */
  px: number;
}
interface PathUniforms {
  c: IUniform<Color>;
  o: IUniform<Color>;
  a: IUniform<number>;
  h: IUniform<number>;
  L: IUniform<number>;
  F: IUniform<number>;
  W: IUniform<Vector2>;
  D: IUniform<Vector2>;
  e: IUniform<number>;
  s: IUniform<Color>;
  G: IUniform<number>;
}
export class Path {
  readonly mesh: Mesh<BufferGeometry, UniformShader<PathUniforms>>;
  /** Its shadow and light, drawn before every path: they lie on the floor, never on another path. */
  private under?: Mesh<BufferGeometry, UniformShader<PathUniforms>>;
  private long = 1;
  constructor(
    points: Point[],
    private round = false,
  ) {
    const m = new UniformShader<PathUniforms>({
      transparent: true,
      depthWrite: false,
      side: 2,
      // (0: all of it, 1: only its shadow and light, 2: only the path)
      defines: { PART: round ? 0 : 2 },
      uniforms: {
        c: { value: new Color() },
        o: { value: new Color() },
        a: { value: 1 },
        h: { value: 0.4 },
        L: { value: 1 },
        F: { value: 0 },
        W: { value: new Vector2(5, 4) },
        D: { value: new Vector2(20, 11) },
        e: { value: 1 },
        s: { value: new Color() },
        G: { value: 0 },
      },
      vertexShader:
        "attribute vec2 way; varying vec2 q; void main(){ q=way; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }",
      // pill: a piece from x0 to x1 with round ends, r = half its width
      fragmentShader: `varying vec2 q; uniform vec3 c,o,s; uniform float a,h,L,F,e,G; uniform vec2 W,D;
float pill(vec2 p,float x0,float x1,float r){ float m=clamp(p.x,min(x0+r,x1-r),max(x0+r,x1-r)); return length(vec2(p.x-m,p.y))-r; }
float open(vec2 p){ if(F>=L-.5) return 1e3; float n=max(1.,floor((L+D.y)/(D.x+D.y)+.5)), s=(L+D.y)/n; float i=clamp(floor((p.x+D.y*.5)/s),0.,n-1.); float x0=max(i*s,F+D.y), x1=i*s+s-D.y; return x1-x0<1.5*W.y ? 1e3 : pill(p,x0,x1,W.y); }
float full(vec2 p){ return F<=.5 ? 1e3 : pill(p,min(0.,F-2.*W.x),F,W.x); }
void main(){
  float f=full(q), g=open(q), w=fwidth(q.y)+fwidth(q.x)*.5;
  float dark=max(1.-smoothstep(-2.,8.,full(q-vec2(0.,2.))),(1.-smoothstep(-2.,6.,g))*.6)*h;
  float k1=clamp(1.-(f+W.x)/${BAND.toFixed(1)},0.,1.); float light=k1*k1*G;
  float kf=1.-smoothstep(-w*.6,w*.6,f), kg=(1.-smoothstep(-w*.6,w*.6,g))*e;
  float r=clamp(abs(q.y)/W.x,0.,1.);
  vec3 col=mix(o,c*(1.1-.26*r*r),kf); float k=max(kf,kg);
  vec4 under=mix(vec4(vec3(0.),dark),vec4(s,light),step(dark*(1.-G),light));
#if PART == 1
  k=0.;
#elif PART == 2
  under.a=0.;
#endif
  gl_FragColor=vec4(mix(under.rgb,col,k/max(k+under.a*(1.-k),1e-3)),a*(k+under.a*(1.-k)));
  #include <colorspace_fragment>
}`,
    });
    this.mesh = new Mesh(new BufferGeometry(), m);
    this.mesh.position.y = 0.6;
    this.mesh.frustumCulled = false;
    if (!round) {
      const under = m.clone();
      under.defines.PART = 1;
      under.uniforms = m.uniforms;
      this.under = new Mesh(this.mesh.geometry, under);
      this.under.frustumCulled = false;
      this.under.renderOrder = -0.7;
      this.mesh.add(this.under);
    }
    this.set(points);
  }
  /** Another way for it: the map has changed. */
  set(points: Point[]) {
    const { g, long } = band(points);
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
    if (this.under) this.under.geometry = g;
    this.long = long;
  }
  draw(s: PathLook, R: RoutePalette, fog: Color, dim = 1) {
    const u = this.mesh.material.uniforms;
    this.mesh.visible = s.a > 0.01;
    // (what holds up the goal lies over the others where they meet, and the finished ones over the open)
    this.mesh.renderOrder = -0.6 + 0.2 * s.fill + 0.4 * s.holds;
    const out = (1 - dim) * 0.85;
    u.c.value.set(R.done).lerp(fog, out);
    to(u.o.value.set(R.open), R.holds, s.holds).lerp(fog, out);
    u.a.value = s.a;
    u.h.value = R.shade * dim * (this.round ? 0 : 1);
    u.s.value.set(R.halo).lerp(fog, out);
    u.G.value = R.glow * dim * (0.4 + 0.6 * s.fill);
    u.L.value = this.long;
    u.F.value = this.long * s.fill;
    const half = Math.max(8, 2.4 * s.px);
    const open = Math.max(3.2, 1.1 * s.px) * (1 + 0.9 * s.holds);
    u.W.value.set(half, this.round ? half * 0.62 : open);
    // (far from the goal in time: small round marks; what holds it up is long and bright)
    if (this.round) u.D.value.set(half * 2.6, half * 1.5);
    else u.D.value.set(open * (2.2 + 2.8 * s.holds), open * (3.6 - 1.7 * s.holds));
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.under?.material.dispose();
    this.mesh.removeFromParent();
  }
}

// ------------------------------------------------------------------------------------------------------------ steps

export type State = "done" | "works" | "handed" | "waits" | "ready" | "blocked" | "asks";
/** How high it stands, and how large, in each state: the shape alone tells them apart. */
const SHAPE: Record<State, { high: number; size: number }> = {
  done: { high: 9, size: 0.38 }, //       a small round stone in the way
  works: { high: 24, size: 1 }, //       glass with blue light, and somebody on it
  handed: { high: 24, size: 1 }, //      the white stone is ready, still in its glass
  waits: { high: 7, size: 0.7 }, //      a thin plate
  ready: { high: 24, size: 1 }, //       clear empty glass at full height
  blocked: { high: 24, size: 1 }, //     red, broken in two
  asks: { high: 36, size: 1 }, //        amber, the highest and the brightest
};
/** How high the glass is made; each state stretches it to its own. */
const HIGH = 24;

// The three step shapes and the goal never change size in geometry space.
// Share their vertex buffers, while keeping each stone's material and movement independent.
type Form = "whole" | "broken" | "round";
const stones = new Map<Form, [BufferGeometry, BufferGeometry]>();
let goal: BufferGeometry[] | undefined;

/** Drop the GPU buffers with the renderer. Keep the fixed shapes for the next room. */
export function releasePlates() {
  for (const pair of stones.values()) for (const geometry of pair) geometry.dispose();
  for (const geometry of goal ?? []) geometry.dispose();
}

export interface StepLook {
  x: number;
  z: number;
  /** How large it is, 1 = whole. */
  size: number;
  /** How much it is in each state now: ease each to 0 or 1. */
  is: Partial<Record<State, number>>;
  /** How much of its light is on, from its left. */
  level: number;
  a: number;
  dim: number;
  hot: number;
  /** From afar what asks or is blocked stays large enough: units of the floor for one pixel. */
  px: number;
}
export class Step {
  readonly g = new Group();
  /** Where its upper side is: people stand there. */
  top = 0;
  /** How large it is now, for names and clicks. */
  size = 1;
  private form?: string;
  private shade = soft("#000");
  private spill: Flat = soft("#fff", true);
  private inner!: Mesh<BufferGeometry, ReturnType<typeof core>>;
  private body!: Mesh<BufferGeometry, MeshPhysicalMaterial>;
  private edge!: Edge;
  readonly w = 106;
  readonly d = 68;
  constructor(env: Texture) {
    const { w, d } = this;
    const m = glass(env);
    this.edge = clearing(m);
    this.inner = new Mesh(new BufferGeometry(), core(w - 4, HIGH, d - 4));
    this.body = new Mesh(new BufferGeometry(), m);
    this.spill.position.y = 0.7;
    this.shade.position.set(2, 0.3, 3);
    this.g.add(this.shade, this.spill, this.inner, this.body);
  }
  /** Whole, in two pieces that have come apart, or a round stone. */
  private shape(form: Form) {
    if (form === this.form) return;
    this.form = form;
    const { w, d } = this;
    const make = (by: number, h: number, r: number, b: number) => {
      if (form === "round") return plate(84 - by, 84 - by, h, 42, b);
      if (form === "whole") return plate(w - by, d - by, h, r, b);
      const [l, k] = [w * 0.74, w * 0.2];
      return mergeGeometries([
        plate(l - by, d - by, h, r, b)
          .rotateY(0.04)
          .translate(-w / 2 + l / 2, 0, 3),
        plate(k - by, d * 0.9 - by, h * 0.7, r, b)
          .rotateY(-0.2)
          .translate(w / 2 - k / 2 + 6, 0, -5),
      ]);
    };
    let pair = stones.get(form);
    if (!pair) stones.set(form, (pair = [make(4, HIGH - 3, 30, 8), make(0, HIGH, 32, 10)]));
    [this.inner.geometry, this.body.geometry] = pair;
  }
  draw(s: StepLook, P: Palette, R: RoutePalette, fog: Color) {
    const { g } = this;
    g.visible = s.a > 0.02;
    if (!g.visible) return;
    const is = (k: State) => s.is[k] ?? 0;
    this.shape(is("done") > 0.5 ? "round" : is("blocked") > 0.5 ? "broken" : "whole");
    let [high, sum] = [0, 0];
    for (const k of Object.keys(SHAPE) as State[]) {
      high += SHAPE[k].high * is(k);
      sum += is(k);
    }
    high /= sum || 1;
    const calls = Math.max(is("asks"), is("blocked"));
    // (never too small to be seen, least of all what needs somebody)
    this.size = Math.max(s.size, ((10 + 14 * calls) * s.px) / this.w);
    this.top = high * s.a;
    g.position.set(s.x, 0, s.z);
    g.scale.set(this.size, (high / HIGH) * s.a, this.size);
    const out = (1 - s.dim) * 0.85;
    const solid = is("done");
    const lit = Math.min(1, is("works") + is("handed") + is("blocked") + is("asks"));
    // (what nobody works on has a little of the light of the sky in it, and gives none)
    const inside = Math.max(lit, is("waits"), solid, 0.7 * is("ready"));

    const m = this.body.material;
    m.color.set(P.body);
    to(m.color, R.done, solid);
    to(m.color, R.wait, 0.9 * is("waits") + 0.8 * is("ready"));
    to(m.color, "#8a6a3a", is("asks"));
    to(m.color, P.bad, is("blocked") * 0.35);
    to(m.color, "#fff", s.hot * 0.2);
    m.color.lerp(fog, out);
    const e = this.edge.uEdge.value.set(P.edge);
    to(e, "#8fc4fb", is("works"));
    to(e, "#ffdf9f", is("asks"));
    to(e, P.bad, is("blocked") * 0.6);
    e.lerp(fog, out);
    this.edge.uClear.value = 0.34 - 0.24 * lit + 0.16 * solid - 0.1 * is("waits");
    this.edge.uRim.value = 0.6 - 0.2 * solid - 0.15 * lit;
    m.opacity = s.dim * (1 - 0.25 * is("waits")) * Math.min(1, s.a * 2);
    m.envMapIntensity = P.env * (1 - 0.4 * solid);
    this.inner.renderOrder = is("asks") > 0.02 ? 3 : 1;
    this.body.renderOrder = this.inner.renderOrder + 1;

    this.spill.visible = lit > 0.02;
    this.inner.visible = inside > 0.02;
    if (inside > 0.02) {
      const { c, a, e: line, l, f } = this.inner.material.uniforms;
      // (ready to be looked at: a line along its edge, as strong as the finished part of the ring)
      line.value.set(R.ring).lerp(fog, out);
      l.value = 0.85 * is("handed");
      const light = (into: Color) => {
        into.set(P.fresh);
        to(into, R.wait, is("waits") + is("ready"));
        to(into, R.done, solid);
        to(into, R.full, is("handed"));
        to(into, P.bad, is("blocked"));
        return to(into, P.gold, is("asks"));
      };
      light(c.value)
        .multiplyScalar(1 + 0.3 * is("asks") + 0.12 * solid)
        .lerp(fog, out);
      a.value = Math.min(1, s.a * 2);
      f.value = s.level;
      this.inner.position.y = 1;
      this.inner.scale.y = inside;
      light(this.spill.material.uniforms.c.value);
      lay(
        this.spill,
        this.w + 10,
        this.d + 14,
        34,
        (0.26 + 0.16 * is("asks") - 0.16 * is("handed")) * lit * s.dim * s.a,
      );
    }
    // (the light comes from the left and the front: the higher it stands, the further its shadow falls)
    this.shade.position.set(2 + high * 0.34, 0.3, 2 - high * 0.12);
    lay(
      this.shade,
      this.w - 40 * solid,
      this.d - 2 * solid,
      5 + high * 0.4 + 26 * solid,
      P.shade * s.dim * s.a * (1 - 0.3 * is("waits")),
    );
  }
  dispose() {
    for (const m of [this.inner, this.body, this.shade, this.spill]) m.material.dispose();
    this.g.removeFromParent();
  }
}

// ------------------------------------------------------------------------------------------------------------- goal

/**
 * The goal: the largest thing, a round stage with light of its own. The ring on it is a path that closes: whole as far as
 * steps are finished, in pieces for the rest. It begins where the paths come in (in front) and goes round clockwise.
 */
const STAGE = 9;
export class Goal {
  readonly g = new Group();
  private ring: Path;
  private shade = soft("#000");
  private light = soft("#fff");
  private stage: Mesh<BufferGeometry, MeshPhysicalMaterial>;
  private stone: Mesh<BufferGeometry, MeshPhysicalMaterial>;
  private lamp: Mesh<BufferGeometry, ReturnType<typeof core>>;
  private edges: Edge[];
  readonly r = 52;
  constructor(env: Texture) {
    const { r } = this;
    this.ring = new Path(
      Array.from({ length: 129 }, (_, i): Point => {
        const t = 0.08 + (i / 128) * (2 * Math.PI - 0.16);
        return [-Math.sin(t) * r, Math.cos(t) * r];
      }),
      true,
    );
    this.ring.mesh.position.y = STAGE + 0.6;
    const [wide, inner] = [2 * (r + 17), 2 * (r - 17)];
    const [a, b] = [glass(env), glass(env)];
    this.edges = [clearing(a), clearing(b)];
    goal ??= [
      plate(wide, wide, STAGE, wide / 2, 5),
      plate(inner, inner, 6, inner / 2, 2.8),
      plate(inner - 3, inner - 3, 5, inner / 2, 2),
    ];
    this.stage = new Mesh(goal[0], a);
    this.stone = new Mesh(goal[1], b);
    this.lamp = new Mesh(goal[2], core(inner, 5, inner));
    this.lamp.position.y = this.stone.position.y = STAGE;
    [this.stage, this.ring.mesh, this.lamp, this.stone].forEach((m, i) => (m.renderOrder = 1 + i * 0.1));
    this.shade.position.set(6, 0.3, -2);
    this.light.position.y = 0.2;
    this.g.add(this.light, this.shade, this.stage, this.ring.mesh, this.lamp, this.stone);
  }
  /** Where the owner stands. */
  get top() {
    return STAGE + 6;
  }
  /** `fill`: finished steps / all steps. `holds`: 1 while something holds it up. */
  draw(s: PathLook & { x: number; z: number }, P: Palette, R: RoutePalette, fog: Color, dim = 1) {
    this.g.position.set(s.x, 0, s.z);
    this.ring.draw(s, { ...R, done: R.ring, open: R.rest }, fog, dim);
    this.ring.mesh.renderOrder = 1.1;
    const out = (1 - dim) * 0.85;
    for (const [i, m] of [this.stage.material, this.stone.material].entries()) {
      to(m.color.set(P.body), R.stage, 0.45).lerp(fog, out);
      m.opacity = s.a * dim;
      m.envMapIntensity = P.env;
      this.edges[i].uEdge.value.set(P.edge).lerp(k2.set(R.full), 0.5).lerp(fog, out);
      this.edges[i].uClear.value = i ? 0.05 : 0.24;
      this.edges[i].uRim.value = 0.7;
    }
    const { c, a } = this.lamp.material.uniforms;
    c.value
      .set(R.halo)
      .lerp(k2.set(R.full), 0.6 + 0.4 * s.fill)
      .multiplyScalar(0.98 + 0.12 * s.fill)
      .lerp(fog, out);
    a.value = s.a * dim;
    this.light.material.uniforms.c.value.set(R.halo);
    lay(this.light, this.r * 2.2, this.r * 2, this.r * 1.5, R.glow * (2.5 + 0.9 * s.fill) * dim * s.a);
    lay(this.shade, this.r * 2.4, this.r * 2.4, 22, P.shade * 0.8 * dim * s.a);
  }
  dispose() {
    this.ring.dispose();
    for (const m of [this.stage, this.stone, this.lamp, this.shade, this.light]) m.material.dispose();
    this.g.removeFromParent();
  }
}
