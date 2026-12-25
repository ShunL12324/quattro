// Draws the floor with three.js: whatever looks alike is one call to the graphics card. The light is a formula and the
// shadows are soft spots (as in the app's office); the ground has no edge, it runs out into the page.
import {
  type BufferGeometry,
  Color,
  CustomBlending,
  DataTexture,
  DynamicDrawUsage,
  FloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  SrcAlphaFactor,
  Vector4,
  WebGLRenderer,
} from "three";

import { type Kit, SPAN } from "../live/figures";
import { type Pose, solve, STRIDE } from "../live/poses";
import { drinks, headset, phone } from "../live/things";
import { TILT, TURN } from "./plan";
import { type Shape, SHAPES } from "./things";

export type Rgb = readonly [number, number, number];

const COMMON = `
  uniform vec4 uBox;  // the picture in its own dots, and one px of the page
  uniform vec3 uDim;  // what faint things sink into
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
    uniform highp sampler2D bones;
    varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen; varying float vDim;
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
      vOpen = paint.a; vSeen = iAt.w; vDim = iRow.y;
      gl_Position = projectionMatrix * viewMatrix * vec4(turn(p, iAt.z) + vec3(iAt.xy, 0.0), 1.0);
    }`,
  fragmentShader: `
    precision highp float;
    varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen; varying float vDim;
    ${COMMON}
    void main() {
      vec3 c = mix(srgb(lit(vColor, normalize(vNormal), vOpen)), uDim, vDim);
      // (what comes or goes lets the page through, not what stands behind it)
      float a = edge(26.0, 1.0, 6.0) * vSeen;
      gl_FragColor = vec4(c * a, a);
    }`,
};

const THINGS = {
  vertexShader: `
    attribute vec3 lit;
    attribute vec4 iAt;   // where, turned by, how visible
    attribute vec3 iMore; // how faint, whether somebody is at it, how far its page has gone
    varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen; varying vec3 vMore; varying vec3 vLit;
    void main() {
      float c = cos(iAt.z), s = sin(iAt.z);
      mat3 m = mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0);
      vColor = color; vNormal = m * normal; vSeen = iAt.w; vMore = iMore; vLit = lit;
      vOpen = mix(0.62, 1.0, smoothstep(0.0, 0.42, position.z));
      gl_Position = projectionMatrix * viewMatrix * vec4(m * position + vec3(iAt.xy, 0.0), 1.0);
    }`,
  fragmentShader: `
    precision highp float;
    varying vec3 vColor; varying vec3 vNormal; varying float vOpen; varying float vSeen; varying vec3 vMore; varying vec3 vLit;
    uniform vec3 uScreen;
    ${COMMON}
    float chance(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec3 c = srgb(lit(vColor, normalize(vNormal), vOpen));
      if (vLit.z > 1.5) {
        // lines of a page, as long as chance has it
        float y = vLit.y * 8.0 - vMore.z, row = floor(y);
        float line = step(0.3, fract(y)) * step(fract(y), 0.7) * step(0.08, vLit.x)
          * step(vLit.x, 0.2 + 0.65 * chance(vec2(row, 3.0))) * step(0.2, chance(vec2(row, 7.0)));
        c = mix(c, mix(uScreen, uScreen * 0.55, line * 0.7), vMore.y);
      } else if (vLit.z > 0.5) c = mix(c, vec3(1.0, 0.98, 0.93), vMore.y);
      c = mix(c, uDim, vMore.x);
      // (what comes or goes lets the page through, not what stands behind it)
      float a = edge(26.0, 1.0, 6.0) * vSeen;
      gl_FragColor = vec4(c * a, a);
    }`,
};

const SPOTS = {
  vertexShader: `
    attribute vec4 iAt; attribute float iDark; varying vec2 vPoint; varying float vDark;
    void main() {
      vPoint = position.xy * 2.0; vDark = iDark;
      gl_Position = projectionMatrix * viewMatrix * vec4(position.xy * iAt.zw * 1.2 + iAt.xy, 0.0, 1.0);
    }`,
  fragmentShader: `
    precision highp float; varying vec2 vPoint; varying float vDark; uniform float uDark;
    ${COMMON}
    void main() {
      gl_FragColor = vec4(0.0, 0.0, 0.0, (1.0 - smoothstep(0.15, 1.0, length(vPoint))) * vDark * uDark * edge(40.0, 1.0, 20.0));
    }`,
};

const PATCHES = {
  vertexShader: `
    attribute vec4 iAt; attribute vec4 iTone; varying vec2 vPoint; varying vec2 vHalf; varying vec4 vTone;
    void main() {
      vHalf = iAt.zw; vPoint = position.xy * 2.0 * (iAt.zw + 0.1); vTone = iTone;
      gl_Position = projectionMatrix * viewMatrix * vec4(vPoint + iAt.xy, 0.0, 1.0);
    }`,
  fragmentShader: `
    precision highp float; varying vec2 vPoint; varying vec2 vHalf; varying vec4 vTone;
    ${COMMON}
    void main() {
      vec2 d = abs(vPoint) - vHalf + 0.28;
      float o = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - 0.28, w = fwidth(o);
      gl_FragColor = vec4(vTone.rgb, (1.0 - smoothstep(-w, w, o)) * vTone.a * edge(40.0, 1.0, 20.0));
    }`,
};

const GROUND = {
  vertexShader: `void main() { gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }`,
  fragmentShader: `
    precision highp float; uniform vec4 uGround;
    ${COMMON}
    void main() {
      float a = uGround.a * edge(min(300.0, uBox.x / uBox.z * 0.3), uBox.y / uBox.z * 0.42, uBox.y / uBox.z * 0.5);
      // (so soft a fade would show its steps)
      a += (fract(52.9829 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
      gl_FragColor = vec4(uGround.rgb, clamp(a, 0.0, 1.0));
    }`,
};

/** One shape at many places; the numbers of each are pushed one after the other in every picture. */
class Many {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly parts: { name: string; size: number }[];
  private readonly size: number;
  private data = new Float32Array(0);
  private n = 0;
  private room = 0;

  constructor(shape: BufferGeometry, material: ShaderMaterial, sizes: Record<string, number>, order = 0) {
    const g = new InstancedBufferGeometry();
    g.index = shape.index;
    for (const [name, a] of Object.entries(shape.attributes)) g.setAttribute(name, a);
    this.parts = Object.entries(sizes).map(([name, size]) => ({ name, size }));
    this.size = this.parts.reduce((n, p) => n + p.size, 0);
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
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
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, -400, 400);
  private readonly all: Many[] = [];
  private readonly shapes = {} as Record<Shape, Many>;
  private readonly bodies = new Map<string, Many>();
  /** The same, for whoever is half there: the floor shows through them. */
  private readonly faint = new Map<string, Many>();
  private readonly patches: Many;
  private readonly spots: Many;
  private readonly phones: Many;
  private readonly headsets: Many;
  private readonly faintHeadsets: Many;
  private readonly drinks: Many[];
  private readonly bones = { value: table(64) };
  private rows = 0;
  private readonly look = {
    uBox: { value: new Vector4(1, 1, 1, 0) },
    uDim: { value: [0, 0, 0] as Rgb },
    uGround: { value: new Vector4() },
    uDark: { value: 1 },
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
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(Math.sin(TURN) * Math.cos(TILT), -Math.cos(TURN) * Math.cos(TILT), Math.sin(TILT));
    this.camera.lookAt(0, 0, 0);
    // (three.js draws what it calls transparent last; these lie on the ground, under everything)
    const flat = {
      ...{ depthWrite: false, depthTest: false, uniforms: this.look, blending: CustomBlending },
      ...{ blendSrc: SrcAlphaFactor, blendDst: OneMinusSrcAlphaFactor },
      ...{ blendSrcAlpha: OneFactor, blendDstAlpha: OneMinusSrcAlphaFactor },
    };
    const quad = new PlaneGeometry(1, 1);
    this.add(new Many(quad, new ShaderMaterial({ ...GROUND, ...flat }), { iNone: 1 }, -3)).push(0);
    this.patches = this.add(new Many(quad, new ShaderMaterial({ ...PATCHES, ...flat }), { iAt: 4, iTone: 4 }, -2));
    this.spots = this.add(new Many(quad, new ShaderMaterial({ ...SPOTS, ...flat }), { iAt: 4, iDark: 1 }, -1));
    const things = new ShaderMaterial({ ...THINGS, vertexColors: true, uniforms: this.look });
    for (const [name, shape] of Object.entries(SHAPES))
      this.shapes[name as Shape] = this.add(new Many(shape(), things, { iAt: 4, iMore: 3 }));
    const people = new ShaderMaterial({
      ...PEOPLE,
      defines: { SPAN: SPAN.toFixed(1) },
      uniforms: { ...this.look, bones: this.bones },
    });
    const own = (shape: BufferGeometry) => this.add(new Many(shape, people, { iAt: 4, iRow: 2 }));
    this.phones = own(phone());
    this.headsets = own(headset());
    this.drinks = drinks().map(own);
    for (const f of kit.figures) this.bodies.set(f.who, own(f.geometry));
    const through = people.clone();
    Object.assign(through, { uniforms: people.uniforms, blending: CustomBlending });
    Object.assign(through, { blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor });
    const half = (shape: BufferGeometry) => this.add(new Many(shape, through, { iAt: 4, iRow: 2 }, 1));
    for (const f of kit.figures) this.faint.set(f.who, half(f.geometry));
    this.faintHeadsets = half(headset());
  }
  private add(many: Many) {
    this.scene.add(many.mesh);
    this.all.push(many);
    return many;
  }

  /** The colours of the page. */
  dress(ground: readonly [...Rgb, number], dim: Rgb, dark: number, screen: string) {
    this.look.uGround.value.set(...ground);
    this.look.uDim.value = dim;
    this.look.uDark.value = dark;
    const { r, g, b } = new Color(screen).convertLinearToSRGB();
    this.look.uScreen.value = [r, g, b];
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
  thing(shape: Shape, x: number, y: number, a: number, seen: number, dim: number, on = 0, page = 0) {
    this.shapes[shape].push(x, y, a, seen, dim, on, page);
  }
  /** Somebody, in a pose. `past`: how much of them is left while a text is before them. `desk`: where their own things stand, a drink of this kind among them. */
  person(
    who: string,
    pose: Pose,
    x: number,
    y: number,
    a: number,
    seen: number,
    dim: number,
    wears: boolean,
    desk: { x: number; y: number; a: number; drink: number } | null,
    past = 1,
  ) {
    const row = this.rows++;
    if (row >= this.bones.value.image.height) {
      const more = table(row * 2);
      (more.image.data as Float32Array).set(this.bones.value.image.data as Float32Array);
      this.bones.value.dispose();
      this.bones.value = more;
    }
    solve(pose, this.build(who), this.bones.value.image.data as Float32Array, row * STRIDE);
    const half = past < 1;
    (half ? this.faint : this.bodies).get(this.known(who))!.push(x, y, a, seen * past, row, dim);
    if (wears) (half ? this.faintHeadsets : this.headsets).push(x, y, a, seen * past, row, dim);
    if (!desk) return;
    this.phones.push(desk.x, desk.y, desk.a, seen, row, dim);
    this.drinks[desk.drink].push(desk.x, desk.y, desk.a, seen, row, dim);
  }
  private known = (who: string) => (this.bodies.has(who) ? who : this.kit.figures[0].who);
  build = (who: string) => this.kit.figures.find((f) => f.who === this.known(who))!.build;

  /** Shows what was put on the floor since the last picture; `u`, `v` is the middle, `k` px a unit. */
  draw(u: number, v: number, k: number, w: number, h: number) {
    Object.assign(this.camera, {
      left: u - w / 2 / k,
      right: u + w / 2 / k,
      top: v + h / 2 / k,
      bottom: v - h / 2 / k,
    });
    this.camera.updateProjectionMatrix();
    for (const many of this.all) if (many !== this.all[0]) many.flush();
    if (!this.grounded) this.all[0].flush();
    this.grounded = true;
    this.bones.value.needsUpdate = this.rows > 0;
    this.rows = 0;
    this.gl.render(this.scene, this.camera);
  }
  private grounded = false;

  /** Lets the driver build the shaders beside the page instead of holding it up. */
  async ready() {
    for (const o of this.scene.children) o.visible = true;
    await this.gl.compileAsync(this.scene, this.camera);
  }
  close() {
    for (const o of this.scene.children) (o as Mesh).geometry.dispose();
    this.gl.dispose();
    this.gl.forceContextLoss();
  }
}
