// Light and material of the crystal map: every colour, and the shader text that says how a surface looks.
// `lt` in the shaders is 0 in the dark theme and 1 in the light one.
import type { MapState } from "./contract";

export type Rgb = [number, number, number];
export type Theme = "dark" | "light";

const scale = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k];
const mix = (a: Rgb, b: Rgb, k: number): Rgb => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k,
];

// How much a crystal takes out of the light that goes through it.
const CLEAR: Record<Theme, Rgb> = { dark: [0.62, 0.56, 0.5], light: [0.16, 0.1, 0.07] };
const SMOKE: Record<Theme, Rgb> = { dark: [5, 4.9, 4.8], light: [0.95, 0.9, 0.85] };
const BLUE: Record<Theme, Rgb> = { dark: [4.4, 2, 0.16], light: [5, 1.9, 0.1] };
const AMBER: Rgb = [0.1, 0.8, 2.2];
const RED: Rgb = [0.15, 2.4, 2.4];
// What it gives off itself.
const LIGHT = {
  blue: [0.05, 0.29, 1] as Rgb,
  amber: [1, 0.42, 0.06] as Rgb,
  red: [1, 0.045, 0.03] as Rgb,
  white: [1, 0.95, 0.88] as Rgb,
  gold: [1, 0.6, 0.25] as Rgb,
};
// finished blocks shine a little, so that they differ from those not started
const DONE: Record<Theme, number> = { dark: 0.15, light: 0.02 };
const NONE: Rgb = [0, 0, 0];
// the tower's plates that are not lit yet: one block, not stripes
const PLATE: Record<Theme, Glass> = {
  dark: { tint: [1.7, 1.62, 1.5], glow: scale(LIGHT.white, 0.012), rim: 0.07 },
  light: { tint: [3.4, 3.4, 3.4], glow: NONE, cloud: [0.32, 0.325, 0.34] },
};

/** `rim`: how bright the cut edges are in the dark theme. `cloud`: the colour of cloudy glass where it is thick. */
export interface Glass {
  tint: Rgb;
  glow: Rgb;
  rim?: number;
  cloud?: Rgb;
}

/** One block of a task. `full`: this step is done; `current`: the one being worked on. */
export function blockLook(state: MapState, full: boolean, current: boolean, theme: Theme): Glass & { height: number } {
  const height = 0.13 + (full ? 0.31 : 0) + (current ? 0.13 : 0);
  if (state === "now" && (full || current))
    return {
      height,
      tint: mix(SMOKE[theme], BLUE[theme], current ? 0.7 : 1),
      glow: scale(LIGHT.blue, (current ? 0.16 : 0.5) * (theme === "light" ? 0.9 : 1)),
    };
  if (current && state === "ask") return { height, tint: AMBER, glow: scale(LIGHT.amber, 0.8) };
  if (current) return { height, tint: RED, glow: scale(LIGHT.red, 1.15) };
  return full
    ? { height, tint: CLEAR[theme], glow: scale(LIGHT.white, DONE[theme]) }
    : { height, tint: SMOKE[theme], glow: NONE, rim: 0.5 };
}

export const plateLook = (done: boolean, theme: Theme): Glass =>
  done ? { tint: CLEAR[theme], glow: scale(LIGHT.gold, 0.2) } : PLATE[theme];

export const startLook = (theme: Theme): Glass => ({ tint: CLEAR[theme], glow: scale(LIGHT.white, DONE[theme]) });

export const routeLook = (state: "done" | "now" | "todo", theme: Theme): Rgb =>
  state === "now"
    ? scale(LIGHT.blue, 0.85)
    : state === "done"
      ? scale(theme === "light" ? [0.3, 0.31, 0.34] : LIGHT.white, 0.3)
      : NONE;

/** What platforms and floor scatter. */
export const METAL: Record<Theme, Rgb> = { dark: [0.1, 0.098, 0.097], light: [0.4, 0.404, 0.41] };
export const STONE: Record<Theme, Rgb> = { dark: [0.006, 0.0061, 0.0066], light: [0.5, 0.503, 0.51] };

/** The lamps, and the light inside a crystal. Used by both the light and the picture. */
export const LAMPS = `
uniform float lt;
const vec3 SUN=normalize(vec3(-.62,1.,.18));const vec3 SUNC=vec3(1.,.95,.89);
// a soft box: direction, centre, up, half size, softness
float sb(vec3 d,vec3 c,vec3 u,vec2 s,float soft){
  vec3 v=normalize(cross(c,u));float k=max(dot(d,c),1e-4);
  vec2 q=abs(vec2(dot(d,normalize(u-c*dot(u,c))),dot(d,v))/k);vec2 e=vec2(1.)-smoothstep(s-soft,s+soft,q);
  return dot(d,c)<=0.?0.:e.x*e.y;}
vec3 sky(vec3 d){ // dark: one wide soft light above, one behind, a thin strip on the right. Light: a white room.
  float high=smoothstep(-.1,.9,d.y);vec3 main_=normalize(vec3(-.5,1.,-.1)),x=vec3(1.,0.,0.);
  vec3 c;
  if(lt>0.)c=mix(vec3(.62,.63,.65),vec3(.8,.81,.83),high)+vec3(.5)*sb(d,main_,x,vec2(.5,.3),.2)
    -vec3(.42,.41,.39)*(1.-smoothstep(-.4,.15,d.z))*smoothstep(.05,.5,d.y)*smoothstep(-.3,.3,d.x);
  else{
    float back=(1.-smoothstep(-.4,.1,d.z))*smoothstep(.1,.5,d.y);
    c=mix(vec3(.004,.0045,.006),vec3(.02,.021,.024),high);
    c+=vec3(.96,.98,1.02)*back*(.013+.27*pow(1.-smoothstep(-.34,.05,d.x),1.5));
    c+=vec3(1.,.97,.93)*1.9*sb(d,main_,x,vec2(.34,.2),.16);
    c+=vec3(.96,.98,1.)*1.5*sb(d,normalize(vec3(-.12,.8,.62)),x,vec2(.9,.07),.05);
    c+=vec3(1.,.95,.88)*1.1*sb(d,normalize(vec3(1.,.5,-.15)),vec3(0.,1.,0.),vec2(.5,.05),.03);}
  return c;}
// light inside the crystal: strongest at the bottom, where it is fed in
float glow(vec3 l,vec3 h){return .06+4.4*exp(-(l.y+h.y)*9.5);}
// the light a crystal or route throws on what is around it; blue is a little paler there
vec3 thrown(vec4 e){return e.w==1.?e.b*vec3(.13,.42,1.):e.rgb;}
// share of the light that floor and metal pass on
float passOn(bool floorHit){return floorHit?mix(.04,.5,lt):mix(.14,.4,lt);}
`;

/** How floor, metal, glass and routes answer a ray. */
export const SURFACES = `
const float REFRACTION=1.525;
float fres(float c,float f0){return f0+(1.-f0)*pow(1.-clamp(c,0.,1.),5.);}
float amount(vec3 tint){return dot(tint,vec3(1.));}
float glassF0(vec3 tint){return amount(tint)>9.&&lt==0.?.085:.05;}
const float GLASS_BACK=.045;
// the cut edges, seen from outside and from inside: bright in the dark theme, drawn in the light one
void facet(vec3 n,vec3 l,vec3 h,float r,vec3 em,float rim,inout vec3 L,inout vec3 w){
  float k=pow(smoothstep(.35,1.,dot(n,normalize(vec3(-.35,.8,.5)))),1.6),g=edge(l,h,r*.46);
  vec3 c=vec3(.9,.91,.93)*mix(.07,.95,k)*mix(.6,1.,l.y/h.y*.5+.5)*rim+em*.45;
  L+=w*mix(c,vec3(.95),lt)*g*mix(1.,.55,lt);w*=1.-lt*.72*g;}
void facetIn(vec3 l,vec3 h,float r,vec3 tint,vec3 em,float rim,inout vec3 L,inout vec3 w){
  float g=edge(l,h,r*.5);L+=w*(vec3(.16)*min(rim*2.,1.)/(1.+.5*amount(tint))+em*.12)*g*(1.-lt);w*=1.-lt*.45*g;}
// a route that is not lit
vec3 offRoute(){return mix(vec3(.05,.05,.051),vec3(.3,.31,.33),lt);}
const float ROUTE_MIRROR=.35;
// a route that leads to work in progress gets brighter towards its end; rest = what is left of its length
float lead(float rest){float s=1.-.04-rest/2.6;return .65+3.2*smoothstep(.5,1.,s)*(1.-smoothstep(.97,1.,s));}
// floor and metal: own = light they scatter, back = how much they mirror, rough = how blurred
void stone(vec3 alb,vec3 I,float c,out vec3 own,out vec3 back,out float rough){
  own=alb*I;back=vec3(fres(c,.055)*mix(1.,.8,lt));rough=.07;}
void metal(vec3 alb,vec3 I,vec3 n,float c,out vec3 own,out vec3 back,out float rough){
  vec3 f0=mix(vec3(.42,.43,.45),vec3(.5,.505,.51),lt);
  own=alb*mix(n.z>0.?.75:.3,.55,lt)*I;back=f0+(1.-f0)*pow(1.-max(c,0.),5.);rough=.06;}
// the light on the floor far away, so that it has no visible end
vec3 farFloor(){return vec3(1.62,1.6,1.58)*lt;}
`;

/** From light to the screen. `u` runs from 0 to 1 over the picture. */
export const DEVELOP = `
uniform float lt;
// what shines over its edges: a narrow and a wide part
const vec2 BLOOM=vec2(.37,.23);const float BLOOM_FROM=.95;
vec3 shoulder(vec3 x){return mix(x,.62+.38*(1.-exp(-(x-.62)/.38)),step(.62,x));}
vec3 develop(vec3 c,vec2 u){
  c*=1.12;
  float m=max(c.r,max(c.g,c.b));vec3 a=m>0.?c*(shoulder(vec3(m)).x/m):c;
  c=mix(a,shoulder(c),.55);
  c=mix(c*12.92,1.055*pow(max(c,0.),vec3(1./2.4))-.055,step(.0031308,c));
  return c*(1.-mix(.28,.06,lt)*smoothstep(.45,1.05,length((u-vec2(.46,.5))*vec2(1.1,1.15))));}
`;
