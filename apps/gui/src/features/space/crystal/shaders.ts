// Shader text of the crystal map. Each long shader has ONE loop with ONE ray in it: Direct3D unrolls and copies nested
// loops, and the same work written the short way took it 14 to 20 seconds to compile.
import { DEVELOP, LAMPS, SURFACES } from "./look";

const HEAD = `#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
`;

const SCREEN_VS = `${HEAD}in vec2 at;void main(){gl_Position=vec4(at,0.,1.);}`;

const RAYS = `
uniform sampler2D boxes,nodes;uniform int nodeCount,turn;
uvec3 rs;
float rnd(){rs=rs*1664525u+1013904223u;rs.x+=rs.y*rs.z;rs.y+=rs.z*rs.x;rs.z+=rs.x*rs.y;rs^=rs>>16u;rs.x+=rs.y*rs.z;return float(rs.x>>8u)/16777216.;}
// evenly spread over the turns, with another start at each point
vec2 even(vec2 start){return fract(start+float(turn)*vec2(.7548776662,.5698402910));}
vec4 bx(int i,int r){return texelFetch(boxes,ivec2(i,r),0);}
vec3 rdir(){float z=rnd()*2.-1.,a=rnd()*6.2831853,r=sqrt(max(0.,1.-z*z));return vec3(r*cos(a),r*sin(a),z);}
// into the box's own directions
vec3 into(float w,vec3 v){if(w==0.)return v;bool x=w>10.;float a=x?w-20.:w,s=sin(a),k=cos(a);
  return x?vec3(v.x,k*v.y+s*v.z,-s*v.y+k*v.z):vec3(k*v.x+s*v.y,-s*v.x+k*v.y,v.z);}
vec3 safe(vec3 d){return d+step(abs(d),vec3(1e-7))*2e-7;}
vec2 slab(vec3 o,vec3 d,vec3 h){vec3 m=1./safe(d),n=m*o,k=abs(m)*h,a=-n-k,b=-n+k;return vec2(max(max(a.x,a.y),a.z),min(min(b.x,b.y),b.z));}
int trace(vec3 ro,vec3 rd,float far,out float near){
  int id=-1;near=far;
  if(rd.y<0.){float t=(-.3-ro.y)/rd.y;if(t>1e-4&&t<near){near=t;id=0;}}
  vec3 m=1./safe(rd);int n=0;
  for(int k=0;k<4096;k++){
    if(n>=nodeCount)break;
    vec4 lo=texelFetch(nodes,ivec2(n,0),0),hi=texelFetch(nodes,ivec2(n,1),0);
    vec3 a=(lo.xyz-ro)*m,b=(hi.xyz-ro)*m,p=min(a,b),q=max(a,b);
    float t0=max(max(p.x,p.y),p.z),t1=min(min(q.x,q.y),q.z);
    if(t0<=t1&&t1>0.&&t0<near){
      if(lo.w>=0.){int i=int(lo.w);vec4 c=bx(i,0);
        vec2 t=c.w==0.?vec2(t0,t1):slab(into(c.w,ro-c.xyz),into(c.w,rd),bx(i,1).xyz);
        if(t.x<t.y&&t.x>1e-4&&t.x<near){near=t.x;id=i;}}
      n++;
    }else n=int(hi.w);}
  return id;}
vec3 loc(int i,vec3 p){vec4 c=bx(i,0);return into(c.w,p-c.xyz);}
vec3 faceN(vec3 l,vec3 h){vec3 d=abs(abs(l)-h);return d.x<d.y&&d.x<d.z?vec3(sign(l.x),0.,0.):d.y<d.z?vec3(0.,sign(l.y),0.):vec3(0.,0.,sign(l.z));}
`;

// ---- the light on floor and metal: from each texel one ray to the sun and up to three bounces, through the glass
const LIGHT_VS = `${HEAD}in vec2 at;in vec3 point,normal;in vec4 rect;out vec3 P;flat out vec3 N;flat out vec4 Q;
void main(){P=point;N=normal;Q=rect;gl_Position=vec4(at,0.,1.);}`;

const LIGHT_FS = `${HEAD}${RAYS}${LAMPS}
uniform sampler2D before;in vec3 P;flat in vec3 N;out vec4 O;
vec3 around(vec3 n,vec2 u){float z=u.x*2.-1.,a=u.y*6.2831853,r=sqrt(max(0.,1.-z*z));return normalize(n+vec3(r*cos(a),r*sin(a),z)*.9999);}
void main(){
  ivec2 at=ivec2(gl_FragCoord.xy);
  rs=uvec3(at,7);rnd();rnd();vec2 start=vec2(rnd(),rnd()),start2=vec2(rnd(),rnd());
  rs=uvec3(at,turn+11);rnd();rnd();
  vec3 sum=vec3(0.),w=vec3(1.),from=P+N*2e-3,ro=from,n=N;
  vec3 rd=normalize(SUN+(around(vec3(0.),even(start2)))*.05),c=w*SUNC*max(dot(n,rd),0.);
  bool sun=dot(n,rd)>0.;int bounce=0;if(!sun)rd=around(n,even(start));
  for(int k=0;k<20;k++){
    float t;int i=trace(ro,rd,60.,t);
    bool turnOff=false;
    if(i<0){
      if(!sun){sum+=w*sky(rd)*step(0.,rd.y);break;}
      sum+=c;turnOff=true;
    }else{
      vec4 h=bx(i,1);
      if(h.w==2.){
        vec3 l=loc(i,ro);float far=slab(l,rd,h.xyz).y,len=max(far-t,0.);vec3 tint=bx(i,2).rgb;
        float pass=exp(-dot(tint,vec3(.5))*len);
        if(sun)c*=.84*pass;else{sum+=w*thrown(bx(i,3))*glow(l+rd*(t+far)*.5,h.xyz)*len*4.6;w*=.86*pass;}
        ro+=rd*(far+2e-4);
      }else if(sun)turnOff=true;
      else{
        if(h.w==3.)sum+=w*thrown(bx(i,3));
        if(++bounce==3)break;
        vec3 p=ro+rd*t;n=i==0?vec3(0.,1.,0.):h.w==3.?vec3(0.,1.,0.):faceN(loc(i,p),h.xyz);
        w*=passOn(i==0);from=p+n*2e-3;ro=from;
        rd=normalize(SUN+rdir()*.05);c=w*SUNC*max(dot(n,rd),0.);sun=dot(n,rd)>0.;
        if(!sun)rd=around(n,vec2(rnd(),rnd()));
      }
    }
    if(turnOff){sun=false;ro=from;rd=around(n,bounce==0?even(start):vec2(rnd(),rnd()));}
  }
  if(any(isnan(sum))||any(isinf(sum)))sum=vec3(0.);
  O=texelFetch(before,at,0)+vec4(sum,1.);
}`;

// ---- takes the grain out of the light, inside each face only
const SMOOTH_FS = `${HEAD}uniform sampler2D light;uniform float wide;in vec3 P;flat in vec3 N;flat in vec4 Q;out vec4 O;
void main(){ivec2 p=ivec2(gl_FragCoord.xy),lo=ivec2(Q.xy+.5),hi=ivec2(Q.zw+.5);vec4 s=vec4(0.);
  vec4 m=texelFetch(light,p,0);float own=dot(m.rgb/m.a,vec3(.3,.5,.2));
  for(int k=0;k<49;k++){ivec2 d=ivec2(k%7-3,k/7-3);vec4 a=texelFetch(light,clamp(p+d,lo,hi),0);vec3 c=a.rgb/a.a;
    float e=(dot(c,vec3(.3,.5,.2))-own)/(own+.02);
    s+=vec4(c,1.)*exp(-float(d.x*d.x+d.y*d.y)/(2.*wide*wide)-e*e*2.5);}
  O=vec4(s.rgb/s.a,1.);}`;

// ---- the picture: each ray goes through glass and off metal until it meets that light
const VIEW_FS = `${HEAD}${RAYS}${LAMPS}
vec3 cut(vec3 l,vec3 h,float r){return normalize(sign(l)*smoothstep(vec3(r),vec3(r*.35),h-abs(l))+faceN(l,h)*.001);}
float edge(vec3 l,vec3 h,float r){vec3 e=smoothstep(vec3(r),vec3(r*.3),h-abs(l));return max(e.x*e.y,max(e.y*e.z,e.x*e.z));}
${SURFACES}
uniform sampler2D before,light;uniform vec3 eye,right,up,ahead;uniform vec4 content,part;out vec4 O;
vec3 baked(vec2 p){p-=.5;ivec2 i=ivec2(floor(p));vec2 f=p-vec2(i);
  return mix(mix(texelFetch(light,i,0).rgb,texelFetch(light,i+ivec2(1,0),0).rgb,f.x),mix(texelFetch(light,i+ivec2(0,1),0).rgb,texelFetch(light,i+ivec2(1,1),0).rgb,f.x),f.y);}
vec3 received(int i,vec3 l,vec3 h,vec3 n){
  int k=n.y!=0.?0:n.x>0.?1:n.x<0.?2:n.z>0.?3:4;vec2 uv=n.y!=0.?l.xz/h.xz:n.x!=0.?l.yz/h.yz:l.xy/h.xy;
  vec4 r=bx(i,4+k);if(r.z==0.)return vec3(0.);return baked(r.xy+clamp(uv*.5+.5,0.,1.)*(r.zw-1e-3)+5e-4);}
void main(){
  ivec2 at=ivec2(gl_FragCoord.xy);
  rs=uvec3(at,7);rnd();rnd();vec3 start=vec3(rnd(),rnd(),rnd());
  rs=uvec3(at,turn*7+3);rnd();rnd();
  vec3 own_=fract(start+float(turn)*vec3(.8191725134,.6710436067,.5497004779));
  vec2 u=own_.xy*2.-1.,j=sign(u)*(1.-sqrt(1.-abs(u))); // a soft pixel, two wide
  vec2 q=(gl_FragCoord.xy+j*.85)*part.xy+part.zw;
  vec3 ro=eye,rd=normalize(ahead+right*q.x+up*q.y),L=vec3(0.),w=vec3(1.);
  int in_=-1,turns=0,hits=0;
  vec3 c,h,l,d,tint,em;float r;vec4 more;
  for(int b=0;b<36;b++){
    if(in_>=0){ // inside a crystal: to its next wall
      vec3 m=1./safe(d),x=-m*l+abs(m)*h;float f=max(min(min(x.x,x.y),x.z),0.);
      L+=w*em*(glow(l+d*f*.2,h)+glow(l+d*f*.5,h)+glow(l+d*f*.8,h))*f*.7333;vec3 pass=exp(-tint*f*3.);L+=w*more.yzw*(1.-pass);w*=pass;
      l=clamp(l+d*f,-h,h);vec3 flat_=faceN(l,h),n=cut(l,h,r);if(dot(n,d)<=0.)n=flat_;
      facetIn(l,h,r,tint,em,more.x,L,w);
      vec3 o=refract(d,-n,REFRACTION);float F=o==vec3(0.)?1.:fres(dot(o,n),GLASS_BACK);
      // Deep inside, a weak mirror image costs more grain than it shows.
      if(F<.12&&hits>1||rnd()>=F){rd=o;ro=c+l+flat_*1e-3;in_=-1;}
      else{d=reflect(d,-n);l*=.99999;if(++turns>6)break;}
      continue;}
    if(++hits>9)break;
    float t;int i=trace(ro,rd,120.,t);
    if(i<0){L+=w*sky(rd);break;}
    vec3 p=ro+rd*t;vec4 H=bx(i,1),T=bx(i,2);
    if(H.w==3.){vec4 e=bx(i,3);if(e.r+e.g+e.b>0.){if(e.w==1.){vec4 g=bx(i,4);l=loc(i,p);e*=lead(g.x-l.x*g.y-l.z*g.z);}L+=w*e.rgb;break;}
      L+=w*offRoute();w*=ROUTE_MIRROR;rd=reflect(rd,vec3(0.,1.,0.));ro=p+vec3(0.,1e-3,0.);continue;}
    h=H.xyz;l=loc(i,p);if(i==0)l.y=h.y;r=T.w;
    vec3 fn=i==0?vec3(0.,1.,0.):faceN(l,h),n=i==0?fn:cut(l,h,r);
    if(H.w==2.){
      if(dot(n,rd)>0.)n=fn;tint=T.rgb;em=bx(i,3).rgb;more=bx(i,4);facet(n,l,h,r,em,more.x,L,w);
      float F=fres(-dot(rd,n),glassF0(tint));
      if(hits==1?own_.z<F:F>.12&&rnd()<F){rd=reflect(rd,n);if(dot(rd,fn)<0.)rd=reflect(rd,fn);ro=p+fn*1e-3;continue;}
      d=refract(rd,n,1./REFRACTION);c=bx(i,0).xyz;in_=i;turns=0;continue;}
    if(dot(n,rd)>-.02)n=fn;
    vec3 I;
    if(i==0){vec2 a=abs(l.xz);I=received(0,l,h,fn);
      vec2 e=1.-smoothstep(content.zw*.85,h.xz-.3,a);I=mix(farFloor(),I,e.x*e.y);}
    else I=received(i,l,h,fn);
    vec3 own,back;float rough;
    if(i==0)stone(T.rgb,I,-dot(rd,n),own,back,rough);else metal(T.rgb,I,fn,-dot(rd,n),own,back,rough);
    L+=w*own;w*=back;n=normalize(n+rdir()*rough*sqrt(rnd()));
    rd=reflect(rd,n);if(dot(rd,fn)<=0.)rd=reflect(rd,fn);ro=p+fn*1e-3;
    if(max(w.x,max(w.y,w.z))<.012)break;
  }
  L=min(L,vec3(7.));if(any(isnan(L)))L=vec3(0.);
  O=texelFetch(before,at,0)+vec4(L,1.);
}`;

// ---- what the canvas shows: the new picture, and where that is not good enough yet the last one, moved to its place
// (beyond its edge that edge goes on, until the first rays are there)
const JOIN_FS = `${HEAD}uniform sampler2D picture,last;uniform vec4 part,lastPart;uniform int mode;out vec4 O;
void main(){vec4 a=texelFetch(picture,ivec2(gl_FragCoord.xy),0);vec3 c=a.rgb/max(a.a,1.);
  if(mode>0){vec2 u=((gl_FragCoord.xy*part.xy+part.zw)-lastPart.zw)/lastPart.xy/vec2(textureSize(last,0));
    bool there=all(equal(u,clamp(u,0.,1.)));
    if(mode==2)c=texture(last,u).rgb;else if(there||a.a<1.)c=mix(texture(last,u).rgb,c,smoothstep(6.,24.,a.a));}
  O=vec4(c,1.);}`;

// ---- bloom and development
const BRIGHT_FS = `${HEAD}${DEVELOP}uniform sampler2D picture;uniform int again;out vec4 O;
void main(){ivec2 p=ivec2(gl_FragCoord.xy)*4,m=textureSize(picture,0)-1;vec3 s=vec3(0.);
  for(int k=0;k<16;k++){vec3 c=texelFetch(picture,min(p+ivec2(k%4,k/4),m),0).rgb;
    if(again==0)c*=smoothstep(BLOOM_FROM,BLOOM_FROM+.01,dot(c,vec3(.2126,.7152,.0722)));s+=c;}
  O=vec4(s/16.,1.);}`;
const BLUR_FS = `${HEAD}uniform sampler2D picture;uniform vec2 dir;out vec4 O;
void main(){vec2 m=vec2(textureSize(picture,0));vec3 s=vec3(0.);float n=0.;
  for(int k=-9;k<=9;k++){float g=exp(-float(k*k)/32.);s+=g*texture(picture,(gl_FragCoord.xy+dir*float(k))/m).rgb;n+=g;}
  O=vec4(s/n,1.);}`;
const FINAL_FS = `${HEAD}${DEVELOP}uniform sampler2D picture,near,wide;uniform vec4 part;out vec4 O;
void main(){ivec2 at=ivec2(gl_FragCoord.xy);vec2 u=gl_FragCoord.xy/vec2(textureSize(picture,0));
  vec3 c=texelFetch(picture,at,0).rgb+BLOOM.x*texture(near,u).rgb+BLOOM.y*texture(wide,u).rgb;
  c=develop(c,(gl_FragCoord.xy*part.xy+part.zw)*.5+.5);
  float n=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;O=vec4(c+n/255.,1.);}`;

/** Vertex and fragment text of every program. */
export const SHADERS = {
  light: [LIGHT_VS, LIGHT_FS],
  smooth: [LIGHT_VS, SMOOTH_FS],
  view: [SCREEN_VS, VIEW_FS],
  join: [SCREEN_VS, JOIN_FS],
  bright: [SCREEN_VS, BRIGHT_FS],
  blur: [SCREEN_VS, BLUR_FS],
  final: [SCREEN_VS, FINAL_FS],
} as const;
