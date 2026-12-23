import { type Form } from "./avatar.tsx";

// Working state from the light study. The 192px maps encode the surface normal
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
  uniform float angle;
  uniform vec3 tint;

  float f(float x, float w) { return exp(-x*x/(w*w)); }
  void main() {
    vec4 m = texture2D(map, v);
    vec2 n = m.xy * 2. - 1.;
    float nz = sqrt(max(0., 1. - dot(n,n)));
    float c = cos(angle), s = sin(angle);
    n = vec2(n.x*c-n.y*s, n.x*s+n.y*c);
    vec3 r = vec3(2.*nz*n, 2.*nz*nz-1.);
    float t = r.y + .29*r.x - .15*r.z;
    float broad = max(0., .7*nz - .4*n.x - .82*n.y);
    float spec = f(t+.6,.46)*.5 + f(t+.36,.082)*.2 + f(r.x-.78,.21)*.38
               + f(t-.8,.24)*.5 + f(r.x+.6,.09)*.12;
    float l = (.1 + broad*.36 + spec + pow(1.-nz,3.)*.38) * m.z * 1.12;
    gl_FragColor = vec4(min(vec3(1.), l*tint), m.a);
  }`;

export function makeLamp(onLost: () => void) {
  const lamp = document.createElement("canvas");
  lamp.width = lamp.height = 192;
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
  const tint = gl.getUniformLocation(program, "tint");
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
    draw(ctx: CanvasRenderingContext2D, texture: WebGLTexture, form: Form, now: number) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1f(angle, ((now % 5200) / 5200) * 2 * Math.PI + ((form.length * 1.7) % 6.28));
      gl.uniform3fv(tint, tones[form] ?? [1, 1, 1]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const size = ctx.canvas.width;
      ctx.clearRect(0, 0, size, size);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(lamp, 0, 0, size, size);
    },
  };
}
