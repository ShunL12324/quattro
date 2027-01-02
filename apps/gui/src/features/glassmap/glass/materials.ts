// The materials of the map. The glass is solid: every ray is followed in through the rounded surface, through the
// thickness, out again, and down to the table or up to the lamps. The lamps are real rectangles at real places.
import {
  BackSide,
  Color,
  CustomBlending,
  DoubleSide,
  Matrix3,
  MeshPhysicalMaterial,
  NoBlending,
  OneFactor,
  OneMinusSrcAlphaFactor,
  ShaderMaterial,
  type Texture,
  Vector2,
  Vector3,
  Vector4,
} from "three";

import { PITCH } from "../lens";
import { FADING, HOLE } from "../measures";
import { THICK } from "./view";

/** What all of them share and what changes for all at once. */
export interface Shared {
  eye: { value: Vector3 };
  /** How wide a pixel is, as an angle. */
  px: { value: number };
  /** The table as seen from above, and which part of it: its lower left corner and its size. */
  bg: { value: Texture | null };
  area: { value: Vector4 };
  light: { value: Vector2 };
  shine: { value: number };
  /** How many rays a pixel at an edge gets, and one in a soft bend. */
  rays: { value: Vector2 };
  table: { value: Vector3 };
  pool: { value: Vector3 };
  holeDark: { value: Vector3 };
  holeBright: { value: Vector3 };
  /** How strongly the map fades at its left, top, right and lower edge: not where it ends there. */
  edges: { value: Vector4 };
  /** The view: its width and height, where the map ends below, and how far away the eye is. */
  room: { value: Vector4 };
  /** The lower left corner of the picture being drawn, on the page, and how many pixels one of its points is. */
  spot: { value: Vector3 };
  /** How far the table has moved below the eye, and how large it is seen. */
  shift: { value: Vector3 };
}

export const sharedUniforms = (): Shared => ({
  eye: { value: new Vector3() },
  px: { value: 0 },
  bg: { value: null },
  area: { value: new Vector4(0, 0, 1, 1) },
  light: { value: new Vector2(1, 1) },
  shine: { value: 1 },
  rays: { value: new Vector2(14, 5) },
  table: { value: new Vector3() },
  pool: { value: new Vector3() },
  holeDark: { value: new Vector3() },
  holeBright: { value: new Vector3() },
  edges: { value: new Vector4() },
  room: { value: new Vector4(1, 1, 1, 1) },
  spot: { value: new Vector3(0, 0, 1) },
  shift: { value: new Vector3(0, 0, 1) },
});

const FLAT = `varying vec2 p;
void main() { p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const CORNER = "14.0";
const ROUNDED = `float rounded(vec2 q, vec2 s, float r) {
  vec2 d = abs(q) - s + r;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}`;

/** How much of the map is there at a place of the page; the page fades the words in the same way (glassmap.css). */
const FADE = `
uniform vec4 edges, room;
float fadeAt(vec2 p) {
  vec4 k = mix(vec4(1.0), clamp(vec4(p, room.x - p.x, room.z - p.y) / ${FADING}.0, 0.0, 1.0), edges);
  return k.x * k.y * k.z * k.w;
}`;
/** The same for the point that is being drawn, and for a place on the table. */
const FADE_HERE = `${FADE}
uniform vec3 spot;
float fadeHere() { return fadeAt(spot.xy + vec2(gl_FragCoord.x, -gl_FragCoord.y) * spot.z); }`;
const FADE_TABLE = `${FADE}
float fadeTable(vec2 q) {
  float k = room.w / (room.w + q.y * ${Math.sin(PITCH).toFixed(5)});
  return fadeAt(room.xy * 0.5 + vec2(q.x, -q.y * ${Math.cos(PITCH).toFixed(5)}) * k);
}`;
const fading = ({ edges, room, spot }: Shared) => ({ edges, room, spot });

const LAMPS = `
uniform float shine;
uniform vec2 light;
// one rectangle of light: its middle, two axes, half its size, and how soft its edge is
float lamp(vec3 p, vec3 d, vec3 c, vec3 u, vec3 v, vec2 h, float s) {
  vec3 n = cross(u, v);
  float k = dot(d, n);
  float t = abs(k) < 1e-4 ? -1.0 : dot(c - p, n) / k;
  vec3 q = p + d * t - c;
  vec2 a = abs(vec2(dot(q, u), dot(q, v))) - h;
  float e = length(max(a, 0.0)) + min(max(a.x, a.y), 0.0);
  return t < 0.0 ? 0.0 : smoothstep(s, -s, e);
}
vec3 studio(vec3 at, vec3 d) {
  vec3 p = vec3(at.xy * light, at.z);
  vec3 c = vec3(0.10, 0.105, 0.115) * smoothstep(-0.3, 1.0, d.z);
  vec3 u = normalize(vec3(0.92, 0.38, 0.0));
  vec3 v = normalize(vec3(-0.38, 0.92, -0.18));
  v = normalize(v - u * dot(u, v));
  // the big soft box, up and to the left
  vec3 o = vec3(-330.0, 470.0, 760.0);
  float a = lamp(p, d, o, u, v, vec2(560.0, 330.0), 300.0);
  vec3 n = cross(u, v);
  float k = dot(d, n);
  vec3 q = p + d * (dot(o - p, n) / (abs(k) < 1e-4 ? 1e-4 : k)) - o;
  c += a * vec3(1.0, 0.975, 0.94)
    * (0.16 + 1.75 * pow(smoothstep(-330.0, 330.0, dot(q, v)), 1.5) + 0.5 * smoothstep(-200.0, 520.0, dot(q, u)));
  // behind: draws the far edges; left; and low in front: the near edge
  c += lamp(p, d, vec3(0.0, 1000.0, 210.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), vec2(760.0, 150.0), 60.0)
    * vec3(0.92, 0.96, 1.0) * 24.0;
  c += lamp(p, d, vec3(-900.0, 0.0, 260.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), vec2(520.0, 170.0), 70.0)
    * vec3(1.0, 0.95, 0.88) * 8.0;
  c += lamp(p, d, vec3(120.0, -1000.0, 300.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), vec2(420.0, 70.0), 60.0)
    * vec3(0.9, 0.95, 1.0) * 1.2;
  return c * shine;
}`;

/** So many steps fit into the shader (steps.ts shows no more). */
export const MOST_STEPS = 8;

export const glassUniforms = (shared: Shared) => ({
  eye: shared.eye,
  px: shared.px,
  bg: shared.bg,
  area: shared.area,
  light: shared.light,
  shine: shared.shine,
  rays: shared.rays,
  ...fading(shared),
  /** It does not belong to the map that moves, and does not fade with it. */
  held: { value: 0 },
  /** Half its size, its middle, and how much of it is there. */
  s: { value: new Vector2() },
  o3: { value: new Vector3() },
  /** How large it is seen, and how it is turned: all its own measures are those of zoom 1 and lie flat. */
  big: { value: 1 },
  turn: { value: new Matrix3() },
  seen: { value: 1 },
  absorb: { value: new Vector3() },
  /** Its own light, and a little more when somebody points at it. */
  body: { value: 1 },
  lit: { value: 0 },
  /** How much brighter it is along its edge. */
  rim: { value: 0 },
  /** The first hole, how many, and how far apart. */
  holes: { value: new Vector4(0, 0, 0, 1) },
  holeR: { value: HOLE.r },
  /** The groove: how many pieces, how many are full, where it is across its length, and whether it is upright. */
  groove: { value: new Vector4() },
  /** The pieces of an upright one: their middle and half their length; of one that lies: its start and the pitch. */
  steps: { value: Array.from({ length: MOST_STEPS }, () => new Vector2()) },
  bar: { value: new Vector2() },
  full: { value: new Color() },
  now: { value: new Color() },
  /** How bright the piece being worked on is, and how dark an empty one; the light of a full one and around it. */
  tone: { value: new Vector4(0.26, 0.42, 1, 0.11) },
});
export type GlassUniforms = ReturnType<typeof glassUniforms>;

const GLASS = `
varying vec3 wp;
uniform vec3 o3, eye, absorb, full, now;
uniform vec2 s, bar, rays;
uniform vec4 holes, groove, tone, area;
uniform vec2 steps[${MOST_STEPS}];
uniform float px, body, lit, rim, seen, holeR, held, big;
uniform mat3 turn;
uniform sampler2D bg;
${FADE_HERE}
${ROUNDED}
${LAMPS}
const float R = ${Math.min(3.1, THICK / 2 - 0.25).toFixed(2)}, HT = ${(THICK / 2).toFixed(2)}, GR = 2.9;
// the piece of the groove nearest to q: how far along it, its number, and half its length
vec3 pieceAt(vec2 q) {
  vec3 found = vec3(0.0);
  if (groove.w > 0.5) {
    float best = 1e6;
    for (int j = 0; j < ${MOST_STEPS}; j++) {
      float along = q.y - steps[j].x;
      float off = abs(along) - steps[j].y;
      if (float(j) < groove.x && off < best) { best = off; found = vec3(along, float(j), steps[j].y); }
    }
  } else {
    float i = clamp(floor((q.x - bar.x) / bar.y), 0.0, groove.x - 1.0);
    found = vec3(q.x - bar.x - (i + 0.5) * bar.y, i, bar.y * 0.5 - 1.7);
  }
  return found;
}
float acrossAt(vec2 q) { return (groove.w > 0.5 ? q.x : q.y) - groove.z; }
float capsule(vec2 q) {
  vec3 a = pieceAt(q);
  return length(vec2(max(abs(a.x) - (a.z - GR), 0.0), acrossAt(q)));
}
float cuts = 1.0;
float outline(vec2 q) {
  float d = rounded(q, s, ${CORNER});
  if (holes.z * cuts > 0.5) {
    float i = clamp(floor((q.x - holes.x) / holes.w + 0.5), 0.0, holes.z - 1.0);
    d = max(d, holeR - length(q - vec2(holes.x + i * holes.w, holes.y)));
  }
  return d;
}
float solid(vec3 q) {
  vec2 w = vec2(outline(q.xy), abs(q.z) - HT) + R;
  float d = length(max(w, 0.0)) + min(max(w.x, w.y), 0.0) - R;
  if (groove.x > 0.5 && cuts > 0.5) d = max(d, GR - length(vec2(capsule(q.xy), q.z - HT - 0.55)));
  return d;
}
vec3 normalAt(vec3 q) {
  vec2 e = vec2(0.05, -0.05);
  return normalize(e.xyy * solid(q + e.xyy) + e.yyx * solid(q + e.yyx) + e.yxy * solid(q + e.yxy) + e.xxx * solid(q + e.xxx));
}
vec3 onTable(vec3 p) { return o3 + turn * (p * big); }
vec3 world(vec3 p, vec3 d) {
  float t = -p.z / min(d.z, -0.02);
  vec3 down = textureLod(bg, (p.xy + d.xy * t - area.xy) / area.zw, 1.1 + clamp(t * 0.012, 0.0, 1.5)).rgb;
  return d.z < -0.02 ? down : studio(p, d);
}
vec3 grooved(vec3 col, vec2 q) {
  vec3 a = pieceAt(q);
  float c = capsule(q);
  float inside = smoothstep(GR - 0.1, GR - 0.9, c);
  float done = step(a.y, groove.y - 0.5), at = step(abs(a.y - groove.y), 0.5);
  vec3 colour = mix(full, now, at);
  // (an amber or red one keeps its colour)
  vec3 lit = mix(colour * colour, colour, max(0.4, at * step(0.5, tone.x)));
  float much = max(done, at * tone.x);
  col = mix(col, col * tone.y, inside * (1.0 - much));
  // (by day the light in it covers what is behind; by night it is added)
  col = mix(col, col * (1.0 - much * inside), step(tone.z, 0.9));
  return col + much * lit * (inside * tone.z * (0.60 + 0.45 * smoothstep(1.8, -1.8, acrossAt(q)))
    + tone.w * exp(-max(c - GR, 0.0) / 3.0));
}
vec4 follow(vec3 ro, vec3 rd, out float edge) {
  vec3 m = 1.0 / rd, b = abs(m) * vec3(s + 2.0, HT + 2.0), n0 = -m * ro - b, f0 = -m * ro + b;
  float t = max(max(n0.x, n0.y), n0.z), far = min(min(f0.x, f0.y), f0.z), best = 1e9, bt = t;
  for (int i = 0; i < 56; i++) {
    float d = solid(ro + rd * t);
    if (d < best) { best = d; bt = t; }
    if (d < 0.006 || t > far) break;
    t += d;
  }
  vec3 p = ro + rd * bt;
  edge = max(outline(p.xy), best);
  if (groove.x > 0.5) edge = max(edge, -1.4 - max(capsule(p.xy) - GR, 0.0) * 2.0);
  if (best > 0.05) return vec4(0.0);
  vec3 n = normalAt(p);
  float F = 0.04 + 0.96 * pow(1.0 - max(dot(-rd, n), 0.13), 5.0);
  vec3 mirrored = min(studio(onTable(p), turn * reflect(rd, n)), vec3(7.0));
  if (rounded(p.xy, s, ${CORNER}) > -5.5) cuts = 0.0;
  vec3 q = p - n * 0.06, v = refract(rd, n, 1.0 / 1.5), through = vec3(0.0);
  float len = 0.0;
  for (int turn = 0; turn < 3; turn++) {
    float u = 0.0;
    for (int i = 0; i < 14; i++) {
      float e = -solid(q + v * u);
      if (e < 0.01 && u > 0.1) break;
      u += max(e, 0.03);
    }
    len += u;
    q += v * u;
    vec3 ni = -normalAt(q);
    vec3 x = refract(v, ni, 1.5);
    if (dot(x, x) > 0.01) {
      float g = 1.0 - max(dot(x, -ni), 0.0);
      vec3 a = refract(v, ni, 1.48), z = refract(v, ni, 1.52);
      if (dot(z, z) < 0.01) z = x;
      if (dot(a, a) < 0.01) a = x;
      vec3 from = onTable(q);
      through = vec3(world(from, turn * a).r, world(from, turn * x).g, world(from, turn * z).b) * (0.96 - 0.96 * pow(g, 5.0));
      break;
    }
    v = reflect(v, ni);
    q += ni * 0.06;
    if (turn == 2) through = studio(onTable(q), turn * v) * 0.3;
  }
  cuts = 1.0;
  through = min(through, vec3(1.6)) * exp(-absorb * len);
  float fall = smoothstep(-520.0, 420.0, dot(onTable(p).xy * light, vec2(-0.5, 0.86)));
  vec3 own = vec3(0.96, 0.985, 1.0) * (0.008 + 0.016 * fall + 0.006 * lit) * body;
  vec3 col = through * (1.0 - F) + mirrored * F + own + rim * smoothstep(-2.4, -0.8, rounded(p.xy, s, ${CORNER}));
  if (groove.x > 0.5) col = grooved(col, p.xy);
  return vec4(col, 1.0);
}
vec3 squeeze(vec3 c) { return c / (1.0 + max(c.r, max(c.g, c.b))); }
// flat glass needs one ray; where it bends, a pixel holds many directions
void main() {
  float there = seen * mix(fadeHere(), 1.0, held);
  if (there <= 0.0) discard;
  // (a vector before a matrix is turned the other way round: from the table into the card)
  vec3 ro = (eye - o3) * turn / big, rd = normalize(wp - eye) * turn;
  float e, other;
  vec4 c = follow(ro, rd, e);
  if (e > -9.0) {
    vec3 across = normalize(cross(rd, vec3(0.0, 1.0, 0.0))), up = cross(across, rd);
    vec4 a = c.a > 0.0 ? vec4(squeeze(c.rgb), 1.0) : vec4(0.0);
    float many = e > -1.6 * max(1.0, 1.0 / big) ? rays.x : rays.y;
    for (int i = 0; i < 14; i++) {
      if (float(i) >= many) break;
      float turn = float(i) * 2.39996 + 0.7, r = sqrt((float(i) + 0.6) / many) * 0.72 * px;
      vec4 k = follow(ro, normalize(rd + (across * cos(turn) + up * sin(turn)) * r), other);
      if (k.a > 0.0) a += vec4(squeeze(k.rgb), 1.0);
    }
    if (a.a < 0.5) discard;
    c.rgb = a.rgb / a.a;
    c.rgb /= 1.0 - min(max(c.r, max(c.g, c.b)), 0.95);
    c.a = a.a / (many + 1.0);
  }
  if (c.a <= 0.0) discard;
  gl_FragColor = vec4(c.rgb, c.a * there);
}`;

/** It is drawn on the inside of a box a little larger than the card. */
export const BOX_MORE = 4;
export const glassMaterial = (uniforms: GlassUniforms) =>
  new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    side: BackSide,
    uniforms,
    vertexShader: `varying vec3 wp;
void main() { wp = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: GLASS,
  });

/** The table: matt, a fine grain, one wide soft pool of light. */
export const tableMaterial = (shared: Shared) =>
  new ShaderMaterial({
    uniforms: { table: shared.table, pool: shared.pool, light: shared.light, area: shared.area, shift: shared.shift },
    vertexShader: `varying vec2 p; uniform vec4 area;
void main() { p = area.xy + (position.xy + 0.5) * area.zw;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 p;
uniform vec3 table, pool;
uniform vec2 light;
uniform vec3 shift;
float hash(vec2 a) { return fract(sin(dot(a, vec2(12.98, 78.23))) * 43758.5); }
float grain(vec2 a) {
  vec2 i = floor(a), f = fract(a);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}
void main() {
  vec2 q = p * light;
  vec3 l = vec3(-330.0, 470.0, 760.0) - vec3(q, 0.0);
  float r = length(l), falls = l.z / r * 760.0 * 760.0 / (r * r);
  float far = length((q - vec2(-30.0, 150.0)) / vec2(560.0, 620.0));
  vec3 c = table * (0.9 + 0.5 * falls) + pool * exp(-far * far * 1.15);
  // (it belongs to the table; from far away it is too fine to be seen)
  vec2 g = (p + shift.xy) / shift.z;
  float fine = smoothstep(0.35, 1.0, shift.z);
  gl_FragColor = vec4(c * (1.0 + fine * (0.06 * grain(g * 0.9) + 0.04 * grain(g * 2.3) - 0.05)), 1.0);
}`,
  });

export const SHADE_MORE = 130;
/** What a card does to the light on the table: it takes some away, and its rounded edge gathers a little of it. */
export const shadeMaterial = (shared: Shared) =>
  new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    uniforms: {
      ...fading(shared),
      s: { value: new Vector2() },
      up: { value: 13 },
      big: { value: 1 },
      k: { value: 1 },
      held: { value: 0 },
    },
    vertexShader: `varying vec2 p, on;
void main() { p = position.xy * vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz));
  on = (modelMatrix * vec4(position, 1.0)).xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 p, on;
uniform vec2 s;
uniform float up, k, held, big;
${FADE_TABLE}
${ROUNDED}
float soft(float d, float a) { return 1.0 / (1.0 + exp(d / a)); }
void main() {
  vec2 off = vec2(0.43, -0.62) * up, q = p / big, near = q - off * 1.1;
  float a = rounded(near, s, 14.0), b = rounded(q - off * 1.9, s - 3.0, 24.0), wide = 2.0 + up * 0.17;
  float dark = 0.30 * soft(a, wide) + 0.34 * soft(b, wide * 4.2);
  vec2 g = normalize(vec2(rounded(near + vec2(0.5, 0.0), s, 14.0) - a, rounded(near + vec2(0.0, 0.5), s, 14.0) - a) + 1e-5);
  float away = smoothstep(0.1, 1.0, dot(g, normalize(off)));
  float rim = exp(-pow((a + 7.0) / (7.0 + up * 0.22), 2.0)) * away * 0.016;
  gl_FragColor = vec4(vec3(1.0, 0.97, 0.92) * rim, clamp(dark, 0.0, 0.93)) * k * mix(fadeTable(on), 1.0, held);
}`,
  });

/** A hole: a shallow dish, its near wall in the shadow, its far wall in the light. */
export const holeMaterial = (shared: Shared) =>
  new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { ...fading(shared), dark: shared.holeDark, bright: shared.holeBright, holeR: { value: HOLE.r } },
    vertexShader: FLAT,
    fragmentShader: `varying vec2 p;
uniform vec3 dark, bright;
uniform float holeR;
${FADE_HERE}
void main() {
  float r = length(p) / (holeR + 0.6);
  vec3 c = mix(dark, bright, smoothstep(0.9, -1.0, dot(p / holeR, vec2(-0.35, 0.9))));
  c *= 1.0 - 0.55 * smoothstep(0.55, 1.0, r) * smoothstep(-0.4, 0.9, p.y / holeR);
  gl_FragColor = vec4(c, (1.0 - smoothstep(0.97, 1.0, r)) * fadeHere());
}`,
  });

/** A part of one picture onto a part of another; onto the page with the tones of a camera, four points for each pixel. */
export const copyMaterial = (toPage: boolean) =>
  new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    blending: NoBlending,
    uniforms: {
      from: { value: null as Texture | null },
      part: { value: new Vector4(0, 0, 1, 1) },
      apart: { value: new Vector2() },
    },
    vertexShader: `varying vec2 at;
uniform vec4 part;
void main() { at = part.xy + (position.xy * 0.5 + 0.5) * part.zw; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: toPage
      ? `varying vec2 at;
uniform sampler2D from;
uniform vec2 apart;
uniform vec4 part;
// (beside the part may be something else)
vec3 tone(vec2 by) {
  vec2 half_ = 0.5 / vec2(textureSize(from, 0));
  vec2 to = clamp(at + by, part.xy + half_, part.xy + part.zw - half_);
  return linearToOutputTexel(vec4(toneMapping(textureLod(from, to, 0.0).rgb), 1.0)).rgb;
}
void main() {
  vec3 c = tone(-apart) + tone(apart) + tone(vec2(-apart.x, apart.y)) + tone(vec2(apart.x, -apart.y));
  gl_FragColor = vec4(c * 0.25, 1.0);
}`
      : `varying vec2 at;
uniform sampler2D from;
void main() { gl_FragColor = vec4(textureLod(from, at, 0.0).rgb, 1.0); }`,
  });

/** The glass once more over the people in front of it, where the map fades. */
export const veilMaterial = (shared: Shared) =>
  new ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      ...fading(shared),
      from: { value: null as Texture | null },
      part: { value: new Vector4(0, 0, 1, 1) },
    },
    vertexShader: `varying vec2 at;
uniform vec4 part;
void main() { at = part.xy + (position.xy * 0.5 + 0.5) * part.zw; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `varying vec2 at;
uniform sampler2D from;
${FADE_HERE}
void main() {
  float gone = 1.0 - fadeHere();
  if (gone <= 0.0) discard;
  gl_FragColor = vec4(textureLod(from, at, 0.0).rgb, gone);
}`,
  });

/** A line of light on the table, drawn as a flat band: `across` goes from -1 to 1 over it, and the colour says how dense. */
export const lineMaterial = (shared: Shared) =>
  new ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
    uniforms: fading(shared),
    vertexShader: `attribute vec2 band;
attribute vec3 tone;
varying vec2 b;
varying vec3 color;
void main() { b = band; color = tone; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 b;
varying vec3 color;
${FADE_HERE}
void main() {
  float a = abs(b.x), soft = fwidth(b.x);
  float round_ = sqrt(max(0.0, 1.0 - a * a));
  gl_FragColor = vec4(color * (0.62 + 0.5 * round_ - 0.18 * b.x), b.y * smoothstep(1.0, 1.0 - min(soft * 1.2, 1.0), a) * fadeHere());
}`,
  });
/** What the line keeps from the light: a soft dark band. */
export const lineShade = (shared: Shared) =>
  new ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
    uniforms: { ...fading(shared), k: { value: 1 } },
    vertexShader: `attribute vec2 band;
varying vec2 b, on;
void main() { b = band; on = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 b, on;
uniform float k;
${FADE_TABLE}
void main() {
  float a = 1.0 - abs(b.x);
  gl_FragColor = vec4(0.0, 0.0, 0.0, b.y * k * 0.42 * a * a * (3.0 - 2.0 * a) * fadeTable(on));
}`,
  });

export interface Vinyl {
  material: MeshPhysicalMaterial;
  /** The middle of the hole they look out of and how large it is seen, and how high its edge is. */
  hole: Vector3;
  rim: { value: number };
}

/** What the people are made of here: smooth vinyl, cut off by the edge of their hole below and free above it. */
export function vinyl(shared: Shared, inverse: unknown): Vinyl {
  const material = new MeshPhysicalMaterial({
    transparent: true,
    roughness: 0.46,
    sheen: 0.15,
    sheenRoughness: 0.5,
    clearcoat: 0.2,
    clearcoatRoughness: 0.35,
    envMapIntensity: 0.6,
  });
  const hole = new Vector3(0, 0, 1);
  const rim = { value: 0 };
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { hole: { value: hole }, tableInverse: { value: inverse }, eye: shared.eye, rim });
    s.vertexShader = s.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec4 look;
varying vec4 vLook;
varying vec3 wp;
varying float fore;
uniform mat4 tableInverse;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vLook = vec4(look.rgb * look.rgb, look.a);
// (hands and what they hold reach over the edge; 14 is the gear)
fore = abs(skinIndex.x - 14.0) < 0.5 ? 2.0 : (skinIndex.x > 11.5 || (skinIndex.x > 3.5 && skinIndex.x < 5.5)) ? 1.0 : 0.0;`,
      )
      .replace(
        "#include <project_vertex>",
        "#include <project_vertex>\nwp = (tableInverse * modelMatrix * vec4(transformed, 1.0)).xyz;",
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec4 vLook;
varying vec3 wp;
varying float fore;
uniform vec3 hole, eye;
uniform float rim;`,
      )
      .replace(
        "#include <clipping_planes_fragment>",
        `vec2 seenAt = eye.xy + (wp.xy - eye.xy) * ((rim - eye.z) / (wp.z - eye.z));
vec2 off = (seenAt - hole.xy) / hole.z;
float over = length(off) - ${HOLE.r}.0 - 14.0 * pow(smoothstep(-11.5, -3.0, off.y), 1.3);
float keep = off.y < 9.0 && fore < 0.5 ? 1.0 - smoothstep(-0.3, 0.3, over) : 1.0;
if (keep <= 0.0) discard;
#include <clipping_planes_fragment>`,
      )
      .replace(
        "#include <color_fragment>",
        `vec3 own = vLook.rgb;
float grey = dot(own, vec3(0.3, 0.6, 0.1));
if (fore > 1.5) own = vec3(0.21, 0.24, 0.29);
diffuseColor.rgb *= vLook.a < 0.25 ? max(mix(vec3(grey), own, 1.5), 0.0) : own * 0.5;
if (fore < 0.5) diffuseColor.rgb *= mix(0.3, 1.0, smoothstep(-0.5, 5.0, -over));`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        "float roughnessFactor = vLook.a > 0.25 && vLook.a < 0.75 ? 0.1 : roughness;",
      )
      .replace(
        "#include <opaque_fragment>",
        "diffuseColor.a *= keep;\nif (vLook.a > 0.75) outgoingLight = vLook.rgb * 0.95;\n#include <opaque_fragment>",
      );
  };
  return { material, hole, rim };
}
