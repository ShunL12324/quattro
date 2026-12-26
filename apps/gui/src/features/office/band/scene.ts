// Draws the floor with three.js: whatever looks alike is one call to the graphics card. The sun throws shadows (a picture
// of the floor from where it stands), the sky fills them, and each desk has its own lamp and screen. The ground has no
// edge, it runs out into the page.
import {
  type BufferGeometry,
  Color,
  CustomBlending,
  DataTexture,
  DepthTexture,
  DynamicDrawUsage,
  FloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LessEqualCompare,
  LinearFilter,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  SrcAlphaFactor,
  UnsignedIntType,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
  ZeroFactor,
} from "three";

import { type Kit, SPAN } from "../live/figures";
import { type Pose, solve, STRIDE } from "../live/poses";
import { drinks, headset, phone } from "../live/things";
import { type Eye, LENS } from "./plan";
import { type Light } from "./sun";
import { type Shape, SHAPES } from "./things";

export type Rgb = readonly [number, number, number];
/** The desk somebody or something is at: where, turned by, and how much its lamp and screen are on. */
export type At = readonly [x: number, y: number, a: number, lit: number];
const NOWHERE: At = [0, 0, 0, 0];

/** So many dots the picture of the shadows has, each way. */
const SHADOWS = 2048;

const COMMON = `
  uniform vec4 uBox;  // the picture in its own dots, and one px of the page
  uniform vec3 uTo; uniform vec3 uSun; uniform vec3 uSky; uniform vec3 uBounce;
  uniform vec3 uLamp; uniform vec3 uGlow;
  uniform vec3 uFloor; // the colour of the floor; faint things sink into it
  uniform mat4 uShade; uniform float uSoft; uniform highp sampler2DShadow uMap;
  // how much of the sun gets there
  float sunny(vec3 p, vec3 n) {
    vec3 q = (uShade * vec4(p + n * 0.025, 1.0)).xyz;
    if (min(q.x, q.y) < 0.0 || max(q.x, q.y) > 1.0) return 1.0;
    float sum = 0.0;
    for (int i = 0; i < 16; i++) {
      float r = sqrt((float(i) + 0.5) / 16.0) * uSoft, a = float(i) * 2.39996;
      sum += textureLod(uMap, vec3(q.xy + r * vec2(cos(a), sin(a)), q.z - 0.0012), 0.0);
    }
    return sum / 16.0;
  }
  // the lamp and the screen of the desk it is at
  vec3 near(vec3 p, vec3 n, vec4 desk) {
    if (desk.w < 0.01) return vec3(0.0);
    float c = cos(desk.z), s = sin(desk.z);
    mat2 back = mat2(c, -s, s, c);
    p = vec3(back * (p.xy - desk.xy), p.z); n = vec3(back * n.xy, n.z);
    vec3 v = vec3(-0.47, -0.53, 0.86) - p;
    float d = length(v), under = smoothstep(-0.1, 0.12, v.z);
    vec3 l = uLamp * under * max(0.0, dot(n, v) / d * 0.8 + 0.2) / (0.35 + 5.0 * d * d);
    v = vec3(0.0, -0.62, 0.8) - p; d = length(v);
    l += uGlow * smoothstep(-0.05, 0.5, -v.y / d) * max(0.0, dot(n, v) / d * 0.8 + 0.2) / (0.5 + 3.0 * d * d);
    return l * desk.w;
  }
  vec3 light(vec3 p, vec3 n, float open, vec4 desk) {
    vec3 l = mix(uBounce, uSky, 0.5 + 0.5 * n.z) * open;
    float facing = dot(n, uTo);
    if (facing > 0.0) l += uSun * facing * sunny(p, n);
    return l + near(p, n, desk);
  }
  vec3 srgb(vec3 c) {
    // (what is very bright keeps its colour)
    c = mix(c, 1.0 - exp(-c * 1.25), smoothstep(0.55, 1.4, max(c.r, max(c.g, c.b))));
    return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }
  // how much is left of something so many px from the sides, the top and the bottom
  float edge(float side, float top, float bottom) {
    vec2 p = gl_FragCoord.xy / uBox.z, s = uBox.xy / uBox.z;
    return smoothstep(0.0, side, min(p.x, s.x - p.x)) * smoothstep(0.0, top, s.y - p.y) * smoothstep(0.0, bottom, p.y);
  }`;

const PEOPLE = {
  vertexShader: `
    precision highp float; precision highp int;
    attribute vec4 skinIndex; attribute vec4 skinWeight; attribute vec4 paint;
    attribute vec4 iAt;   // where, turned by, how visible
    attribute vec2 iRow;  // whose bones, in the table; how faint
    attribute vec4 iDesk;
    uniform highp sampler2D bones;
    varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen; varying float vDim;
    varying vec3 vAt; varying vec4 vDesk;
    vec3 turn(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z); }
    mat4 bone(float b) {
      int x = int(b) * 3, y = int(iRow.x);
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
      vOpen = paint.a; vSeen = iAt.w; vDim = iRow.y; vDesk = iDesk;
      vAt = turn(p, iAt.z) + vec3(iAt.xy, 0.0);
      gl_Position = projectionMatrix * viewMatrix * vec4(vAt, 1.0);
    }`,
  fragmentShader: `
    precision highp float;
    varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen; varying float vDim;
    varying vec3 vAt; varying vec4 vDesk;
    ${COMMON}
    void main() {
      vec3 c = srgb(mix(vColor, uFloor, vDim) * light(vAt, normalize(vNormal), mix(0.55, 1.0, vOpen), vDesk));
      // (what comes or goes lets the page through, not what stands behind it)
      float a = edge(20.0, 1.0, 6.0) * vSeen;
      gl_FragColor = vec4(c * a, a);
    }`,
};

const THINGS = {
  vertexShader: `
    attribute vec3 lit;
    attribute vec4 iAt;   // where, turned by, how visible
    attribute vec3 iMore; // how faint, whether somebody is at it, how far its page has gone
    attribute vec4 iDesk;
    varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen; varying vec3 vMore; varying vec3 vLit;
    varying vec3 vAt; varying vec4 vDesk;
    void main() {
      float c = cos(iAt.z), s = sin(iAt.z);
      mat3 m = mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0);
      vColor = color; vNormal = m * normal; vSeen = iAt.w; vMore = iMore; vLit = lit; vDesk = iDesk;
      vOpen = mix(0.62, 1.0, smoothstep(0.0, 0.42, position.z));
      vAt = m * position + vec3(iAt.xy, 0.0);
      gl_Position = projectionMatrix * viewMatrix * vec4(vAt, 1.0);
    }`,
  fragmentShader: `
    precision highp float;
    varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen; varying vec3 vMore; varying vec3 vLit;
    varying vec3 vAt; varying vec4 vDesk;
    uniform vec3 uScreen;
    ${COMMON}
    float chance(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec3 c = srgb(mix(vColor, uFloor, vMore.x) * light(vAt, normalize(vNormal), vOpen, vDesk));
      if (vLit.z > 1.5) {
        // lines of a page, as long as chance has it
        float y = vLit.y * 8.0 - vMore.z, row = floor(y);
        float line = step(0.3, fract(y)) * step(fract(y), 0.7) * step(0.08, vLit.x)
          * step(vLit.x, 0.2 + 0.65 * chance(vec2(row, 3.0))) * step(0.2, chance(vec2(row, 7.0)));
        c = mix(c, mix(uScreen, uScreen * 0.55, line * 0.7), vMore.y);
      } else if (vLit.z > 0.5) c = mix(c, vec3(1.0, 0.93, 0.74), vMore.y);
      // (what comes or goes lets the page through, not what stands behind it)
      float a = edge(20.0, 1.0, 6.0) * vSeen;
      gl_FragColor = vec4(c * a, a);
    }`,
};
/** Only how far away from the sun it is. */
const CAST = `
  precision highp float; varying float vSeen;
  void main() { if (vSeen < 0.5) discard; gl_FragColor = vec4(1.0); }`;

/** Where the feet stand and under the desks no light of the sky comes; `iDark` below 0 is light instead. */
const SPOTS = {
  vertexShader: `
    attribute vec4 iAt; attribute float iDark; varying vec2 vPoint; varying float vDark;
    void main() {
      vPoint = position.xy * 2.0; vDark = iDark;
      gl_Position = projectionMatrix * viewMatrix * vec4(position.xy * iAt.zw * 1.2 + iAt.xy, 0.0, 1.0);
    }`,
  fragmentShader: `
    precision highp float; varying vec2 vPoint; varying float vDark;
    ${COMMON}
    void main() {
      gl_FragColor = vec4(0.0, 0.0, 0.0, (1.0 - smoothstep(0.1, 1.0, length(vPoint))) * vDark * edge(40.0, 1.0, 20.0));
    }`,
};
/** What the lamps throw on the floor around a desk. */
const POOLS = {
  vertexShader: SPOTS.vertexShader,
  fragmentShader: `
    precision highp float; varying vec2 vPoint; varying float vDark;
    ${COMMON}
    void main() {
      float k = 1.0 - smoothstep(0.0, 1.0, length(vPoint));
      gl_FragColor = vec4((uLamp * 0.8 + uGlow * 0.35) * uFloor * k * k * vDark * mix(1.0, 0.35, uFloor.g) * edge(40.0, 30.0, 20.0), 0.0);
    }`,
};

const PATCHES = {
  vertexShader: `
    attribute vec4 iAt; attribute vec4 iTone; varying vec2 vPoint; varying vec2 vHalf; varying vec4 vTone; varying vec3 vAt;
    void main() {
      vHalf = iAt.zw; vPoint = position.xy * 2.0 * (iAt.zw + 0.1); vTone = iTone; vAt = vec3(vPoint + iAt.xy, 0.0);
      gl_Position = projectionMatrix * viewMatrix * vec4(vAt, 1.0);
    }`,
  fragmentShader: `
    precision highp float; varying vec2 vPoint; varying vec2 vHalf; varying vec4 vTone; varying vec3 vAt;
    ${COMMON}
    void main() {
      vec2 d = abs(vPoint) - vHalf + 0.28;
      float o = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - 0.28, w = fwidth(o);
      vec3 c = srgb(vTone.rgb * light(vAt, vec3(0.0, 0.0, 1.0), 1.0, vec4(0.0)));
      gl_FragColor = vec4(c, (1.0 - smoothstep(-w, w, o)) * vTone.a * edge(40.0, 1.0, 20.0));
    }`,
};

const GROUND = {
  vertexShader: `
    uniform vec2 uWide; varying vec3 vAt;
    void main() {
      vAt = vec3(position.xy * 2.0 * (uWide + 9.0), 0.0);
      gl_Position = projectionMatrix * viewMatrix * vec4(vAt, 1.0);
    }`,
  fragmentShader: `
    precision highp float; uniform vec2 uWide; varying vec3 vAt;
    ${COMMON}
    void main() {
      vec3 c = srgb(uFloor * light(vAt, vec3(0.0, 0.0, 1.0), 1.0, vec4(0.0)));
      float out_ = length(max(abs(vAt.xy) - uWide, 0.0));
      float a = (1.0 - smoothstep(0.0, 5.5, out_));
      // (round, so that no side of the picture is seen)
      vec2 p = abs(gl_FragCoord.xy / uBox.xy * 2.0 - 1.0);
      a *= a * (1.0 - smoothstep(0.62, 1.0, pow(p.x * p.x * p.x + p.y * p.y * p.y, 0.3333)));
      // (so soft a fade would show its steps)
      a += (fract(52.9829 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0 * step(0.002, a);
      gl_FragColor = vec4(c, clamp(a, 0.0, 1.0));
    }`,
};

/** One shape at many places; the numbers of each are pushed one after the other in every picture. */
class Many {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  /** The same, as the sun sees it. */
  readonly shade: Mesh<InstancedBufferGeometry, ShaderMaterial> | null;
  private readonly parts: { name: string; size: number }[];
  private readonly size: number;
  private data = new Float32Array(0);
  private n = 0;
  private room = 0;

  constructor(
    shape: BufferGeometry,
    material: ShaderMaterial,
    sizes: Record<string, number>,
    order = 0,
    cast?: ShaderMaterial,
  ) {
    const g = new InstancedBufferGeometry();
    g.index = shape.index;
    for (const [name, a] of Object.entries(shape.attributes)) g.setAttribute(name, a);
    this.parts = Object.entries(sizes).map(([name, size]) => ({ name, size }));
    this.size = this.parts.reduce((n, p) => n + p.size, 0);
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.shade = cast ? new Mesh(g, cast) : null;
    if (this.shade) this.shade.frustumCulled = false;
  }
  push(...numbers: number[]) {
    const at = this.n++ * this.size;
    if (at + this.size > this.data.length) {
      const more = new Float32Array(Math.max(8 * this.size, this.data.length * 2));
      more.set(this.data);
      this.data = more;
    }
    this.data.set(numbers, at);
  }
  /** What was pushed since the last picture is what is drawn now. */
  flush() {
    const g = this.mesh.geometry;
    const n = this.n;
    this.n = 0;
    this.mesh.visible = n > 0;
    if (this.shade) this.shade.visible = n > 0;
    if (n > this.room || !this.room) {
      g.dispose();
      this.room = Math.max(1, this.data.length / this.size);
      for (const { name, size } of this.parts)
        g.setAttribute(
          name,
          new InstancedBufferAttribute(new Float32Array(this.room * size), size).setUsage(DynamicDrawUsage),
        );
    }
    g.instanceCount = n;
    let from = 0;
    for (const { name, size } of this.parts) {
      const a = g.attributes[name] as InstancedBufferAttribute;
      const out = a.array as Float32Array;
      for (let i = 0; i < n; i++)
        for (let k = 0; k < size; k++) out[i * size + k] = this.data[i * this.size + from + k];
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * size);
      a.needsUpdate = true;
      from += size;
    }
  }
}

const table = (people: number) =>
  new DataTexture(new Float32Array(people * STRIDE), STRIDE / 4, people, RGBAFormat, FloatType);

export class Stage {
  private readonly gl: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(30, 1, 1, 400);
  /** From where the sun stands. */
  private readonly sun = new OrthographicCamera(-1, 1, 1, -1, -1, 1);
  private readonly shades = new Scene();
  private readonly map = new WebGLRenderTarget(SHADOWS, SHADOWS);
  private readonly all: Many[] = [];
  private readonly shapes = {} as Record<Shape, Many>;
  private readonly bodies = new Map<string, Many>();
  private readonly patches: Many;
  private readonly spots: Many;
  private readonly pools: Many;
  private readonly phones: Many;
  private readonly headsets: Many;
  private readonly drinks: Many[];
  private readonly bones = { value: table(64) };
  private rows = 0;
  private readonly look = {
    uBox: { value: new Vector4(1, 1, 1, 0) },
    uTo: { value: [0, 0, 1] as Rgb },
    uSun: { value: [1, 1, 1] as Rgb },
    uSky: { value: [1, 1, 1] as Rgb },
    uBounce: { value: [1, 1, 1] as Rgb },
    uLamp: { value: [0, 0, 0] as Rgb },
    uGlow: { value: [0, 0, 0] as Rgb },
    uFloor: { value: [1, 1, 1] as Rgb },
    uShade: { value: new Matrix4() },
    uSoft: { value: 0.002 },
    uMap: { value: null as DepthTexture | null },
    uWide: { value: [1, 1] },
    uScreen: { value: [1, 1, 1] as Rgb },
  };

  /** Throws where there is no graphics card to speak of. */
  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly kit: Kit,
  ) {
    this.gl = new WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      stencil: false,
      powerPreference: "low-power",
      failIfMajorPerformanceCaveat: true,
    });
    this.gl.setClearAlpha(0);
    this.gl.debug.checkShaderErrors = import.meta.env.DEV;
    this.camera.up.set(0, 0, 1);
    this.sun.up.set(0, 0, 1);
    const depth = new DepthTexture(SHADOWS, SHADOWS, UnsignedIntType);
    depth.compareFunction = LessEqualCompare;
    depth.minFilter = depth.magFilter = LinearFilter;
    this.map.depthTexture = this.look.uMap.value = depth;
    // (three.js draws what it calls transparent last; these lie on the ground, under everything)
    const flat = {
      ...{ depthWrite: false, depthTest: false, uniforms: this.look, blending: CustomBlending },
      ...{ blendSrc: SrcAlphaFactor, blendDst: OneMinusSrcAlphaFactor },
      ...{ blendSrcAlpha: OneFactor, blendDstAlpha: OneMinusSrcAlphaFactor },
    };
    const quad = new PlaneGeometry(1, 1);
    this.add(new Many(quad, new ShaderMaterial({ ...GROUND, ...flat }), { iNone: 1 }, -4)).push(0);
    this.patches = this.add(new Many(quad, new ShaderMaterial({ ...PATCHES, ...flat }), { iAt: 4, iTone: 4 }, -3));
    this.spots = this.add(new Many(quad, new ShaderMaterial({ ...SPOTS, ...flat }), { iAt: 4, iDark: 1 }, -2));
    const more = {
      ...flat,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      blendSrcAlpha: ZeroFactor,
      blendDstAlpha: OneFactor,
    };
    this.pools = this.add(new Many(quad, new ShaderMaterial({ ...POOLS, ...more }), { iAt: 4, iDark: 1 }, -1));
    const things = new ShaderMaterial({ ...THINGS, vertexColors: true, uniforms: this.look });
    const cast = new ShaderMaterial({ ...THINGS, fragmentShader: CAST, vertexColors: true, uniforms: this.look });
    for (const [name, shape] of Object.entries(SHAPES))
      this.shapes[name as Shape] = this.add(new Many(shape(), things, { iAt: 4, iMore: 3, iDesk: 4 }, 0, cast));
    const people = new ShaderMaterial({
      ...PEOPLE,
      defines: { SPAN: SPAN.toFixed(1) },
      uniforms: { ...this.look, bones: this.bones },
    });
    const theirs = new ShaderMaterial({
      ...{ ...PEOPLE, fragmentShader: CAST },
      defines: { SPAN: SPAN.toFixed(1) },
      uniforms: { ...this.look, bones: this.bones },
    });
    const own = (shape: BufferGeometry) => this.add(new Many(shape, people, { iAt: 4, iRow: 2, iDesk: 4 }, 0, theirs));
    this.phones = own(phone());
    this.headsets = own(headset());
    this.drinks = drinks().map(own);
    for (const f of kit.figures) this.bodies.set(f.who, own(f.geometry));
  }
  private add(many: Many) {
    this.scene.add(many.mesh);
    if (many.shade) this.shades.add(many.shade);
    this.all.push(many);
    return many;
  }

  /** The colour of the floor (linear) and of the screens. */
  dress(floor: Rgb, screen: string) {
    this.look.uFloor.value = floor;
    const { r, g, b } = new Color(screen).convertLinearToSRGB();
    this.look.uScreen.value = [r, g, b];
  }
  /** The light of this time of the day. */
  light({ to, sun, sky, bounce, lamps }: Light) {
    const { look } = this;
    [look.uTo.value, look.uSun.value, look.uSky.value, look.uBounce.value] = [to, sun, sky, bounce];
    look.uLamp.value = [1.5 * lamps, 0.92 * lamps, 0.42 * lamps];
    look.uGlow.value = [0.34 * lamps, 0.5 * lamps, 0.78 * lamps];
    this.stale = true;
  }
  /** So far there are desks and other things, from the middle. */
  wide(x: number, y: number) {
    const was = this.look.uWide.value;
    if (was[0] === x && was[1] === y) return;
    this.look.uWide.value = [x, y];
    this.stale = true;
  }
  /** So large in px of the page, `dots` to each. */
  size(w: number, h: number, dots: number) {
    this.gl.setPixelRatio(dots);
    this.gl.setSize(w, h, false);
    this.look.uBox.value.set(this.canvas.width, this.canvas.height, dots, 0);
  }

  patch(x: number, y: number, hx: number, hy: number, [r, g, b]: Rgb, seen: number) {
    this.patches.push(x, y, hx, hy, r, g, b, seen);
  }
  spot(x: number, y: number, w: number, d: number, dark: number) {
    this.spots.push(x, y, w, d, dark);
  }
  /** Light on the floor around a lamp. */
  pool(x: number, y: number, w: number, d: number, on: number) {
    this.pools.push(x, y, w, d, on);
  }
  thing(shape: Shape, x: number, y: number, a: number, seen: number, dim: number, on = 0, page = 0, at = NOWHERE) {
    this.shapes[shape].push(x, y, a, seen, dim, on, page, ...at);
  }
  /** Somebody, in a pose. `desk`: where their own things stand, a drink of this kind among them. */
  person(
    who: string,
    pose: Pose,
    x: number,
    y: number,
    a: number,
    seen: number,
    dim: number,
    wears: boolean,
    desk: { x: number; y: number; a: number; drink: number; lit: number } | null,
  ) {
    const row = this.rows++;
    if (row >= this.bones.value.image.height) {
      const more = table(row * 2);
      (more.image.data as Float32Array).set(this.bones.value.image.data as Float32Array);
      this.bones.value.dispose();
      this.bones.value = more;
    }
    solve(pose, this.build(who), this.bones.value.image.data as Float32Array, row * STRIDE);
    const at = desk ? ([desk.x, desk.y, desk.a, desk.lit] as const) : NOWHERE;
    this.bodies.get(this.known(who))!.push(x, y, a, seen, row, dim, ...at);
    if (wears) this.headsets.push(x, y, a, seen, row, dim, ...at);
    if (!desk) return;
    this.phones.push(desk.x, desk.y, desk.a, seen, row, dim, ...at);
    this.drinks[desk.drink].push(desk.x, desk.y, desk.a, seen, row, dim, ...at);
  }
  private known = (who: string) => (this.bodies.has(who) ? who : this.kit.figures[0].who);
  build = (who: string) => this.kit.figures.find((f) => f.who === this.known(who))!.build;

  private stale = true;
  /** Shows what was put on the floor since the last picture, seen from there. `moved`: the shadows are others now. */
  draw(eye: Eye, w: number, h: number, moved: boolean) {
    for (const many of this.all) if (many !== this.all[0]) many.flush();
    if (!this.grounded) this.all[0].flush();
    this.grounded = true;
    this.bones.value.needsUpdate = this.rows > 0;
    this.rows = 0;
    if (moved || this.stale) this.shadows();

    const { camera } = this;
    const [c, s, low, high] = [Math.cos(eye.turn), Math.sin(eye.turn), Math.sin(eye.tilt), Math.cos(eye.tilt)];
    camera.position.set(eye.x - s * high * eye.far, eye.y - c * high * eye.far, low * eye.far);
    camera.lookAt(eye.x, eye.y, 0);
    camera.fov = (2 * Math.atan(0.5 / LENS) * 180) / Math.PI;
    camera.aspect = w / h;
    camera.near = Math.max(0.3, eye.far * 0.1);
    camera.far = eye.far * 4;
    camera.setViewOffset(w, h, -eye.cx, -eye.cy, w, h);
    this.gl.render(this.scene, camera);
  }
  private shadows() {
    const { sun, look, map } = this;
    const [x, y, z] = look.uTo.value;
    const [hx, hy] = look.uWide.value;
    const reach = Math.hypot(hx, hy) + 0.8;
    sun.position.set(x, y, z);
    sun.lookAt(0, 0, 0);
    Object.assign(sun, { left: -reach, right: reach, top: reach, bottom: -reach, near: -reach - 2, far: reach + 2 });
    sun.updateProjectionMatrix();
    sun.updateMatrixWorld();
    look.uShade.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(sun.projectionMatrix)
      .multiply(sun.matrixWorldInverse);
    look.uSoft.value = 0.07 / (2 * reach);
    // (nothing may read the picture while it is made)
    look.uMap.value = null;
    this.gl.setRenderTarget(map);
    this.gl.clear();
    this.gl.render(this.shades, sun);
    this.gl.setRenderTarget(null);
    look.uMap.value = map.depthTexture;
    this.stale = false;
  }
  private grounded = false;

  /** Lets the driver build the shaders beside the page instead of holding it up. */
  async ready() {
    for (const o of this.scene.children) o.visible = true;
    await this.gl.compileAsync(this.scene, this.camera);
  }
  close() {
    for (const o of this.scene.children) (o as Mesh).geometry.dispose();
    this.map.dispose();
    this.gl.dispose();
    this.gl.forceContextLoss();
  }
}
