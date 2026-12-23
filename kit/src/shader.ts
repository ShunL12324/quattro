import { type Form, type Light } from "./avatar.tsx";
import { type Theme, theme } from "./theme.ts";

// The light study, and the same silver by day. The 192px maps encode the surface normal
// in RG, occlusion in B and coverage in A. The light, not the object, turns.
const tones: Partial<Record<Form, number[]>> = {
  petals: [1.013, 0.98, 1.05],
  twist: [0.91, 0.99, 1.06],
  frame: [1.08, 0.958, 0.916],
  chain: [0.92, 0.98, 1.07],
  eight: [1.06, 0.96, 0.95],
  propeller: [1.04, 1, 0.93],
  heart: [1.07, 0.95, 0.97],
  drop: [0.92, 1, 1.06],
  coil: [1.03, 0.96, 1.04],
};

// How each state is lit. `level` is exposure in the dark, polish by day: a dull form hardly reflects.
const states: Record<Theme, Record<Light, { angle: number; level: number; tint: number[] }>> = {
  dark: {
    rest: { angle: 0, level: 0.5, tint: [0.95, 0.97, 1.04] },
    work: { angle: 0, level: 1.12, tint: [1, 1, 1] },
    ask: { angle: 0.35, level: 1.16, tint: [1.12, 0.9, 0.56] },
    done: { angle: 0, level: 0.86, tint: [1, 1, 1] },
  },
  light: {
    rest: { angle: 0, level: 0.1, tint: [0.985, 0.995, 1.02] },
    work: { angle: 0, level: 1.12, tint: [1, 1, 1] },
    ask: { angle: 0.35, level: 0.95, tint: [1, 0.79, 0.4] },
    done: { angle: 0, level: 0.8, tint: [1, 1, 1] },
  },
};
const turn = 5200;
/** Side of the normal maps, and the largest a portrait is drawn. */
export const lampSize = 192;

const vertex = `
  attribute vec2 p;
  varying vec2 v;
  void main() {
    v = vec2(p.x * .5 + .5, .5 - p.y * .5);
    gl_Position = vec4(p, 0., 1.);
  }`;

const fragment = `
  precision highp float;
  varying vec2 v;
  uniform sampler2D map;
  uniform float angle, level, side;
  uniform bool day;
  uniform vec3 tint;

  float f(float x, float w) { return exp(-x*x/(w*w)); }
  vec4 lit(vec2 at) {
    vec4 m = texture2D(map, at);
    vec2 n = m.xy * 2. - 1.;
    float nz = sqrt(max(0., 1. - dot(n,n)));
    float c = cos(angle), s = sin(angle);
    n = vec2(n.x*c-n.y*s, n.x*s+n.y*c);
    vec3 r = vec3(2.*nz*n, 2.*nz*nz-1.);
    float t = r.y + .29*r.x - .15*r.z;
    float broad = max(0., .7*nz - .4*n.x - .82*n.y);
    float spec = f(t+.6,.46)*.5 + f(t+.36,.082)*.2 + f(r.x-.78,.21)*.38
               + f(t-.8,.24)*.5 + f(r.x+.6,.09)*.12;
    float l;
    if (day) {
      // a bright room: the horizon and the reader are the dark things in it, and the rim keeps the outline
      float room = .7 + broad*.3 - f(t+.3,.3)*.44 - f(t-.62,.26)*.34 - f(r.x-.62,.2)*.2 + f(t+.68,.16)*.24
                 - pow(1.-nz,2.)*.24;
      float dull = .69 + broad*.17 - pow(1.-nz,3.)*.14;
      l = mix(dull, .22 + .74*smoothstep(.0, 1., room), level) * mix(1., m.z, .5);
    } else {
      l = (.1 + broad*.36 + spec + pow(1.-nz,3.)*.38) * m.z * level;
    }
    return vec4(min(vec3(1.), l*tint), 1.) * m.a;
  }
  // The mean of all that a pixel covers: one look at its middle frays the outline, and scaling afterwards blurs it.
  void main() {
    vec4 sum = vec4(0.);
    for (int y = 0; y < 8; y++)
      for (int x = 0; x < 8; x++) sum += lit(v + ((vec2(x, y) + .5) / 8. - .5) / side);
    gl_FragColor = sum.a > 0. ? vec4(sum.rgb / sum.a, sum.a / 64.) : vec4(0.);
  }`;

export function makeLamp(onLost: () => void) {
  const lamp = document.createElement("canvas");
  lamp.width = lamp.height = lampSize;
  const gl = lamp.getContext("webgl", {
    premultipliedAlpha: false,
    preserveDrawingBuffer: true,
    failIfMajorPerformanceCaveat: true,
    antialias: false,
    depth: false,
  });
  if (!gl) return null;
  lamp.addEventListener("webglcontextlost", onLost, { once: true });
  const program = gl.createProgram();
  if (!program) return null;
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const p = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(p);
  gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
  const angle = gl.getUniformLocation(program, "angle");
  const level = gl.getUniformLocation(program, "level");
  const byDay = gl.getUniformLocation(program, "day");
  const tint = gl.getUniformLocation(program, "tint");
  const pixels = gl.getUniformLocation(program, "side");
  const maps = new Map<Form, Promise<WebGLTexture | null>>();

  const load = (form: Form) => {
    const image = new Image();
    image.src = new URL(`./assets/normals/${form}.webp`, import.meta.url).href;
    return image
      .decode()
      .then(() => {
        const texture = gl.createTexture();
        if (!texture) return null;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        return gl.getError() === gl.NO_ERROR ? texture : null;
      })
      .catch(() => null);
  };

  return {
    texture(form: Form) {
      const map = maps.get(form) ?? load(form);
      maps.set(form, map);
      return map;
    },
    /**
     * Fills the canvas, at most `lampSize` wide, pixel for pixel. `light` other than `work` stands still: that is
     * how the stills are made (`scripts/stills.mjs`).
     */
    draw(ctx: CanvasRenderingContext2D, texture: WebGLTexture, form: Form, now: number, light: Light = "work") {
      const lit = states[theme()][light];
      // (by day a full tone reads as coloured plastic)
      const day = theme() === "light";
      const tone = (tones[form] ?? [1, 1, 1]).map((c) => (day ? (1 + c) / 2 : c));
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1f(
        angle,
        light === "work" ? ((now % turn) / turn) * 2 * Math.PI + ((form.length * 1.7) % 6.28) : lit.angle,
      );
      gl.uniform1f(level, lit.level);
      gl.uniform1i(byDay, day ? 1 : 0);
      gl.uniform3fv(
        tint,
        lit.tint.map((c, i) => c * tone[i]),
      );
      const size = ctx.canvas.width;
      gl.uniform1f(pixels, size);
      gl.viewport(0, lampSize - size, size, size);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(lamp, 0, 0, size, size, 0, 0, size, size);
    },
  };
}
