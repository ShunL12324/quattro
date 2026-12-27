// The light of the space: floors, contact shadows, and what glows inside the glass.
import {
  AdditiveBlending,
  Color,
  Mesh,
  type MeshPhysicalMaterial,
  NormalBlending,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
} from "three";

export type Flat = Mesh<PlaneGeometry, ShaderMaterial>;
/** Shared by all that lies flat; never disposed with one of them. */
export const flat = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

const OUT = "\n#include <colorspace_fragment>\n";
// (a little noise, or a large soft gradient shows its steps)
const DITHER = "gl_FragColor.rgb+=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5)/255.-.002;";
const SOLID =
  "varying vec3 p; varying vec3 n; void main(){ p=position; n=normal; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }";

// the light in a zone comes from who is at work there. l: x, z (from the middle of the zone), strength, amber 0..1
const SPOTS = 12;
const spots = () => ({ l: { value: Array.from({ length: SPOTS }, () => new Vector4()) }, R: { value: 100 } });
const SPOT = `uniform vec4 l[${SPOTS}]; uniform float R;
vec2 spot(vec2 p){ vec2 t=vec2(0.); for(int i=0;i<${SPOTS};i++){ vec2 d=(p-l[i].xy)/(R*(1.-.35*l[i].w)); float k=l[i].z*exp(-dot(d,d)); t+=k*vec2(1.-l[i].w,l[i].w); } return 1.-exp(-1.2*t); }`;

export interface Lamp {
  x: number;
  z: number;
  on: number;
  gold: number;
}
export function shine({ uniforms }: ShaderMaterial, lamps: Lamp[], sx: number, sz: number, reach: number) {
  uniforms.R.value = reach;
  (uniforms.l.value as Vector4[]).forEach((v, i) => {
    const p = lamps[i];
    if (p) v.set(p.x / sx, p.z / sz, p.on, p.gold);
    else v.set(0, 0, 0, 0);
  });
}

function lying(material: ShaderMaterial, order: number): Flat {
  const m = new Mesh(flat, material);
  m.renderOrder = order;
  m.frustumCulled = false;
  return m;
}

/** A soft rectangle on the floor: a contact shadow, or light that falls out of a block. */
export const soft = (color: string, adds = false) =>
  lying(
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: adds ? AdditiveBlending : NormalBlending,
      uniforms: {
        c: { value: new Color(color) },
        a: { value: 0 },
        s: { value: new Vector2(1, 1) },
        b: { value: 10 },
      },
      vertexShader:
        "varying vec2 p; uniform vec2 s; uniform float b; void main(){ p=position.xz*(s+4.*b); gl_Position=projectionMatrix*modelViewMatrix*vec4(position.x*(s.x+4.*b),position.y,position.z*(s.y+4.*b),1.); }",
      fragmentShader: `varying vec2 p; uniform vec2 s; uniform float a,b; uniform vec3 c;
void main(){ vec2 q=abs(p)-s*.5+b; float d=length(max(q,0.))+min(max(q.x,q.y),0.)-b; float k=1.-smoothstep(-b,b*1.7,d); gl_FragColor=vec4(c,a*k*k); ${OUT} }`,
    }),
    -1,
  );
export function lay({ material: { uniforms } }: Flat, w: number, d: number, blur: number, a: number) {
  (uniforms.s.value as Vector2).set(w, d);
  uniforms.b.value = blur;
  uniforms.a.value = a;
}

/** The floor of the whole space: it runs away from the eye until the air takes it. e: the eye, r: how far it looks. */
export const world = () =>
  lying(
    new ShaderMaterial({
      depthWrite: false,
      uniforms: {
        f: { value: new Color() },
        n: { value: new Color() },
        e: { value: new Vector3() },
        r: { value: 500 },
      },
      vertexShader:
        "varying vec3 p; uniform vec3 e; uniform float r; void main(){ p=vec3(position.x*r*12.+e.x,0.,position.z*r*12.+e.z); gl_Position=projectionMatrix*viewMatrix*vec4(p,1.); }",
      fragmentShader: `varying vec3 p; uniform vec3 f,n,e; uniform float r;
void main(){ gl_FragColor=vec4(mix(n,f,smoothstep(.92,1.97,length(p-e)/r)),1.); ${OUT} ${DITHER} }`,
    }),
    -3,
  );

/** The ground of a thread: a pool of light on that floor. It is gone at the edge of the picture, which so has none. */
export const pool = () =>
  lying(
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        ...spots(),
        c: { value: new Color() },
        g: { value: new Color() },
        y: { value: new Color() },
        a: { value: 1 },
        s: { value: new Vector2(1, 1) },
      },
      vertexShader:
        "varying vec2 p; varying vec4 o; uniform vec2 s; void main(){ p=position.xz*(s*1.5+160.); o=gl_Position=projectionMatrix*modelViewMatrix*vec4(p.x,0.,p.y,1.); }",
      fragmentShader: `varying vec2 p; varying vec4 o; uniform vec2 s; uniform vec3 c,g,y; uniform float a; ${SPOT}
void main(){ vec2 q=p/(s*.75+80.); float d=dot(q,q)+.35*q.x*q.x*q.y*q.y; float k=1.-smoothstep(0.,1.,d); k*=k*(3.-2.*k); vec2 m=1.-smoothstep(.75,1.,abs(o.xy/o.w)); k*=m.x*m.y; vec2 t=spot(p); float to=smoothstep(.55,-.5,p.y/s.y); gl_FragColor=vec4(mix(mix(c*(.82+.5*to),g,t.x*(1.-t.y)),y,t.y*t.y*.3),a*k); ${OUT} ${DITHER} }`,
    }),
    -2,
  );

/** Light held inside a block: brightest low in the middle, falling off to the edge. e, l: a line along the edge, and how strong. f: how much of it is lit, from the left. */
export const core = (w: number, h: number, d: number) =>
  new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      c: { value: new Color() },
      s: { value: new Vector3(w, h, d) },
      a: { value: 1 },
      e: { value: new Color() },
      l: { value: 0 },
      f: { value: 1 },
    },
    vertexShader: SOLID,
    fragmentShader: `varying vec3 p; varying vec3 n; uniform vec3 c,s,e; uniform float a,l,f;
void main(){ vec2 q=abs(p.xz)/(s.xz*.5); float t=1.-smoothstep(.05,1.1,length(pow(q,vec2(1.7)))); float top=smoothstep(.2,.9,n.y); vec3 k=mix(c*.42,c*.92,p.y/s.y); k=mix(k,mix(c*.72,c*1.14,t),top); float u=step(f,.999)*smoothstep(-1.5,1.5,p.x-(f-.5)*s.x); vec2 r=abs(p.xz)-s.xz*.5+20.; float o=length(max(r,0.))+min(max(r.x,r.y),0.)-20.; float b=l*smoothstep(-7.5,-5.5,o); gl_FragColor=vec4(mix(k,e,b),a*(1.-.72*u)*mix(1.,mix(mix(.62,1.,t),1.,b),top)); ${OUT} }`,
  });

/** The inside of a thread from far: dim glass, lit only around the people at work. */
export const inside = (w: number, h: number, d: number) =>
  new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      ...spots(),
      c: { value: new Color() },
      g: { value: new Color() },
      y: { value: new Color() },
      s: { value: new Vector3(w, h, d) },
      a: { value: 1 },
    },
    vertexShader: SOLID,
    fragmentShader: `varying vec3 p; varying vec3 n; uniform vec3 c,g,y,s; uniform float a; ${SPOT}
void main(){ vec2 q=abs(p.xz)/(s.xz*.5); float e=1.-smoothstep(.5,1.05,length(pow(q,vec2(3.)))); vec2 t=spot(p.xz); vec3 k=mix(mix(c,g,t.x*(1.-t.y)),y,t.y*t.y*.6); k*=mix(mix(.5,.8,p.y/s.y),.78+.24*e,smoothstep(.2,.9,n.y)); gl_FragColor=vec4(k,a); ${OUT} ${DITHER} }`,
  });

/** Cast glass: clear in the middle, bright where it turns away from the eye. */
export interface Edge {
  uEdge: { value: Color };
  uClear: { value: number };
  uRim: { value: number };
}
export function clearing(m: MeshPhysicalMaterial): Edge {
  const u: Edge = { uEdge: { value: new Color() }, uClear: { value: 0.3 }, uRim: { value: 0.5 } };
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    s.fragmentShader = `uniform vec3 uEdge; uniform float uClear,uRim;\n${s.fragmentShader.replace(
      "#include <opaque_fragment>",
      "float fr=pow(1.-abs(dot(normal,normalize(vViewPosition))),2.2); outgoingLight+=uEdge*fr*uRim; diffuseColor.a*=mix(uClear,.92,clamp(fr*1.5,0.,1.));\n#include <opaque_fragment>",
    )}`;
  };
  return u;
}
