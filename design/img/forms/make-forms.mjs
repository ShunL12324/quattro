/* The member portraits' raw renders (384 px, transparent): vega's parametric generator from
   design-next/make-forms.mjs at 61b3a6b, with its eight forms and the ten made for #card-535.
   1. node make-forms.mjs            -> raw/<form>.png (run outside the repo: it writes beside itself)
   2. node bake.mjs raw . <forms...> -> <form>-dark.png / -light.png with the theme filters baked in
   3. convert to WebP (quality 90, alpha 100) into this folder. */
import {mkdirSync,writeFileSync} from 'node:fs';
import {deflateSync,crc32} from 'node:zlib';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
mkdirSync('raw',{recursive:true});
const {cos:c,sin:s,PI,min,max,pow,abs,sqrt,exp}=Math;
const tau=2*PI;
const sub=(a,b)=>a.map((x,i)=>x-b[i]);
const cross=([a,b,c],[x,y,z])=>[b*z-c*y,c*x-a*z,a*y-b*x];
const norm=a=>{const d=Math.hypot(...a)||1;return a.map(x=>x/d)};
const length=a=>Math.hypot(...a);
const mix=(x,y,t)=>x*(1-t)+y*t;
function rotate([x,y,z],a=0,b=0,d=0){
  const u=x*c(a)-y*s(a),v=x*s(a)+y*c(a),w=v*c(b)-z*s(b),h=v*s(b)+z*c(b);
  return [u*c(d)-h*s(d),w,u*s(d)+h*c(d)];
}
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b};
function png(path,size,buffer){
  function chunk(name,...data){
    const bytes=Buffer.concat([Buffer.from(name),...data]);
    return Buffer.concat([u32(bytes.length-4),bytes,u32(crc32(bytes))]);
  }
  writeFileSync(path,Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',u32(size),u32(size),Buffer.from([8,6,0,0,0])),
    chunk('IDAT',deflateSync(buffer,{level:9})),chunk('IEND')]));
}
function tube(fn,r,rotation=[0,0,0],twist=0,flat=1,p=1,ticks=0){
  const sp=x=>Math.sign(x)*pow(abs(x),p);
  return (u,v)=>{
    const pos=fn(u),t=norm(sub(fn(u+.0001),fn(u-.0001)));
    const a=norm(cross(t,[0,0,1])),b=cross(a,t);
    const alpha=twist*u, width=typeof r==='function'?r(u):r;
    const x=sp(c(v))*width,y=sp(s(v))*width*flat;
    const rib=ticks>0?1+.012*c(u*ticks):1;
    return rotate(pos.map((h,i)=>h+rib*((x*c(alpha)-y*s(alpha))*a[i]+(x*s(alpha)+y*c(alpha))*b[i])),...rotation);
  };
}
const ring=(r,axis,t=0,f=1,p=1,ticks=0)=>tube(u=>[c(u),s(u),0],r,axis,t,f,p,ticks);
const loop=(n,p=.22,a=0,h=.58)=>u=>[(1+p*c(n*u))*c(u+a),(1+p*c(n*u))*s(u+a),h*s(n*u)];
const weave=(n,ang=0,d=.45)=>u=>[(1+d*c(n*u))*c(2*u+ang),(1+d*c(n*u))*s(2*u+ang),.52*s(n*u)];
const petals=(n,w,h,lean,r=.6)=>Array.from({length:n},(_,i)=>
  (u,v)=>rotate([r+h*c(u),w*s(u)*c(v)+lean*c(u),w*.78*s(u)*s(v)+.21*s(u)*c(v)],i*tau/n));
// Shapes for the ten forms made for #card-535: a figure eight and chain links.
const eight=u=>[1.25*s(u),.62*s(2*u),.32*c(u)];
const link=(dx,plane)=>u=>plane?[.62*c(u)+dx,0,.42*s(u)]:[.62*c(u)+dx,.42*s(u),0];
const models={
  knot:[tube(weave(3,-PI/2,.55),.385,[0,.28,-.16],0,.94,.78)],
  petals:petals(7,.205,.67,.27,.76),
  twist:[ring(.59,[-.46,.2,.63],2,.28,.54)],
  orbit:[ring(.18,[0,.95,.45]),ring(.18,[0,.08,-.95]),ring(.18,[0,.66,1.1])],
  frame:[tube(loop(4,.11,PI/4,.08),.33,[0,.45,.36],0,.91,.36,64)],
  wheel:[ring(.33,[0,.25,-.4],0,1,.66,36)],
  ruffle:[ring(.37,[0,.32,.63],3,.6,.6,42)],
  cross:petals(4,.35,.64,.06,.77),
  // made for #card-535 with the same primitives
  clover:[tube(loop(3,.34,PI/2,.16),.21,[0,.42,.2],0,1,.8)],
  crown:[tube(loop(6,.1,0,.42),.17,[0,.5,0],0,1,.8)],
  eight:[tube(eight,.2,[0,.35,.25],0,1,.8)],
  chain:[tube(link(-.5,false),.15,[.4,.35,.15]),tube(link(.5,true),.15,[.4,.35,.15])],
  band:[ring(.5,[0,.62,.3],1,.18,.6)],
  propeller:petals(3,.3,.72,.22,.62),
  heart:[tube(u=>[pow(s(u),3),-(13*c(u)-5*c(2*u)-2*c(3*u)-c(4*u))/16+.1,.18*s(u)],.13,[0,.28,.12],0,1,.8)],
  beads:[tube(u=>[c(u),s(u),0],u=>.07+.15*pow(abs(c(3*u)),3),[0,.62,.2])],
  drop:[tube(u=>[.62*s(u)*s(u/2),-c(u),.2*s(u)],.17,[0,.3,.2],0,1,.8)],
  coil:[tube(u=>[(1+.2*c(11*u))*c(u),(1+.2*c(11*u))*s(u),.2*s(11*u)],.075,[0,.55,.3],0,1,1)],
};
function draw(key,surfaces,size=256,aa=2) {
  const n=size*aa;
  const zbuffer=new Float32Array(n*n).fill(-1e5);
  const normals=new Float32Array(n*n*3);
  let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
  const nu=size>256?1400:460,nv=112;
  const patches=surfaces.map(surface=>{
    const mesh=[];
    for(let i=0;i<nu;i++)for(let j=0;j<nv;j++){
      const point=surface(tau*i/nu,tau*j/nv);
      minX=min(minX,point[0]);maxX=max(maxX,point[0]);minY=min(minY,point[1]);maxY=max(maxY,point[1]);
      mesh.push(point);
    }
    return mesh;
  });
  const scale=.95*(n-1)/max(maxX-minX,maxY-minY);
  function raster(a,b,d){
    const x0=a[0],y0=a[1],dx=b[0]-x0,dy=b[1]-y0,ex=d[0]-x0,ey=d[1]-y0;
    const det=dx*ey-ex*dy;
    if(abs(det)<1e-8)return;
    const firstX=Math.ceil(min(x0,b[0],d[0])),lastX=Math.floor(max(x0,b[0],d[0]));
    const firstY=Math.ceil(min(y0,b[1],d[1])),lastY=Math.floor(max(y0,b[1],d[1]));
    for(let y=firstY;y<=lastY;y++)for(let x=firstX;x<=lastX;x++){
      const u=((x-x0)*ey-(y-y0)*ex)/det,v=(dx*(y-y0)-dy*(x-x0))/det,w=1-u-v;
      if(min(u,v,w)<-1e-7)continue;
      const p=x+n*y,z=w*a[2]+u*b[2]+v*d[2];
      if(z<=zbuffer[p])continue;
      zbuffer[p]=z;
      for(let k=0;k<3;k++)normals[p*3+k]=w*a[k+3]+u*b[k+3]+v*d[k+3];
    }
  }
  for(const mesh of patches) {
    const at=(i,j)=>mesh[((i+nu)%nu)*nv+(j+nv)%nv];
    for(const v of mesh){v[0]=n/2+(v[0]-(minX+maxX)/2)*scale;v[1]=n/2+(v[1]-(minY+maxY)/2)*scale;v[2]*=scale}
    for(let i=0;i<nu;i++)for(let j=0;j<nv;j++){
      const a=at(i,j),u=sub(at(i+1,j).slice(0,3),at(i-1,j)),v=sub(at(i,j+1).slice(0,3),at(i,j-1));
      const normal=norm(cross(u,v));
      a.push(...normal);
    }
    for(let i=0;i<nu;i++)for(let j=0;j<nv;j++){
      const a=at(i,j),b=at(i+1,j),d=at(i,j+1),e=at(i+1,j+1);
      raster(a,b,d);raster(b,d,e);
    }
  }
  const buf=Buffer.alloc(size*(size*4+1));
  const f=(x,w)=>exp(-x*x/(w*w));
  const offsets=[.018,.052,.135].flatMap(r=>Array.from({length:12},(_,i)=>[Math.round(n*r*c(i*tau/12)),Math.round(n*r*s(i*tau/12)),r*n]));
  const tone=({knot:[1.03,1.005,.948],petals:[1.013,.98,1.05],twist:[.91,.99,1.06],orbit:[.91,1.035,1.02],frame:[1.08,.958,.916],clover:[.93,1.03,.98],crown:[1,.97,1.06],eight:[1.06,.96,.95],chain:[.92,.98,1.07],propeller:[1.04,1,.93],heart:[1.07,.95,.97],drop:[.92,1,1.06],coil:[1.03,.96,1.04]})[key]||[1,1,1];
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    let count=0,L=0;
    for(let j=0;j<aa;j++)for(let i=0;i<aa;i++){
      const X=x*aa+i,Y=y*aa+j,p=Y*n+X;
      if(zbuffer[p]<-1e4)continue;
      let nx=normals[p*3],ny=normals[p*3+1],nz=normals[p*3+2];
      const factor=(nz<0?-1:1)/(sqrt(nx*nx+ny*ny+nz*nz)||1);
      nx*=factor;ny*=factor;nz*=factor;
      let occ=0;
      for(const [ox,oy,r] of offsets){
        if(X+ox<0||X+ox>=n||Y+oy<0||Y+oy>=n)continue;
        const dz=zbuffer[p+ox+n*oy]-zbuffer[p];
        occ+=max(0,min(1,(ox*nx+oy*ny+dz*nz)/r));
      }
      const rx=2*nz*nx,ry=2*nz*ny,rz=2*nz*nz-1;
      const tilt=ry+.29*rx-.15*rz;
      const broad=max(0,.7*nz-.4*nx-.82*ny);
      const spec=f(tilt+.6,.46)*.50+f(tilt+.36,.082)*.2+f(rx-.78,.21)*.38+f(tilt-.8,.24)*.5+f(rx+.6,.09)*.12;
      const amount=(.10+broad*.36+spec+pow(1-nz,3)*.38)*exp(-occ*.06);
      L+=min(1,amount);count++;
    }
    if(count){
      const pixel=y*(size*4+1)+x*4+1;
      for(let k=0;k<3;k++)buf[pixel+k]=min(255,Math.round(L/count*255*tone[k]));
      buf[pixel+3]=Math.round(255*count/(aa*aa));
    }
  }
  png('raw/'+key+'.png',size,buf);
}
if(process.argv[2]==='grain'){
  const n=156, pixels=Buffer.alloc(n*(n*4+1));
  let seed=701;
  const random=()=> (seed=seed*16807%2147483647)/2147483647;
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const offset=y*(n*4+1)+x*4+1;
    const v=random()+random()-1;
    pixels.fill(v>0?255:0,offset,offset+3);
    pixels[offset+3]=Math.round(abs(v)*5);
  }
  png('raw/grain.png',n,pixels);
}
for(const [name,model] of Object.entries(models)){
  if(process.argv[2]&&process.argv[2]!==name)continue;
  draw(name,model,['cover','study'].includes(name)?880:384,2);
}
