// Bakes the people for the live office in the app (apps/gui/src/features/office/live): node bake.mjs FOLDER_OF_GLB
// Needs three and three-mesh-bvh beside it. Writes figures.bin: gzip of [length of the head][head as JSON][data].
// Bones of every clip go into one table, the soft shade between body parts into the corners of the mesh.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import zlib from "node:zlib";
import { MeshBVH } from "three-mesh-bvh";
globalThis.self ??= globalThis;
const { loadGlbs } = await import("./figure.js");

const here = path.dirname(fileURLToPath(import.meta.url)), dir = process.argv[2], SPAN = 2;
const read = (f) => { const b = fs.readFileSync(path.join(dir, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const kit = await loadGlbs(Object.fromEntries(fs.readdirSync(dir).filter((f) => f.endsWith(".glb")).sort().map((f) => [f.slice(0, -4), read(f)])));
const parts = [];
let size = 0;
const add = (a) => { const at = size, b = Buffer.from(a.buffer, a.byteOffset, a.byteLength); parts.push(b, Buffer.alloc((4 - (b.length % 4)) % 4)); size += b.length + parts.at(-1).length; return [at, a.length]; };

// how much of the sky every corner sees: rays against the person itself, standing at rest
const RAYS = Array.from({ length: 48 }, (_, i) => { const z = Math.sqrt(1 - (i + 0.5) / 48), a = i * 2.39996, r = Math.sqrt(1 - z * z); return new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), z); });
function shade(g, firstThing) {
  const P = g.attributes.position, N = g.attributes.normal, n = P.count, out = new Float32Array(n).fill(1), ray = new THREE.Ray(), p = new THREE.Vector3(), nn = new THREE.Vector3(), q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);
  const body = new THREE.BufferGeometry(), keep = [], ix = g.index.array, thing = (i) => g.attributes.skinIndex.getX(i) >= firstThing;
  for (let i = 0; i < ix.length; i += 3) if (!thing(ix[i])) keep.push(ix[i], ix[i + 1], ix[i + 2]);
  body.setAttribute("position", P.clone());
  body.setIndex(keep);
  const tree = new MeshBVH(body);
  for (let i = 0; i < n; i++) {
    if (thing(i)) continue;
    nn.fromBufferAttribute(N, i).normalize();
    p.fromBufferAttribute(P, i).addScaledVector(nn, 0.008);
    q.setFromUnitVectors(Z, nn);
    let open = 0;
    for (const r of RAYS) { ray.origin.copy(p); ray.direction.copy(r).applyQuaternion(q); const hit = tree.raycastFirst(ray, THREE.DoubleSide, 0, 0.45); open += hit ? hit.distance / 0.45 : 1; }
    out[i] = Math.pow(open / RAYS.length, 1.15);
  }
  return out;
}
const figures = kit.figures.map((f) => {
  const g = f.geometry, n = g.attributes.position.count, a = g.attributes, open = shade(g, kit.firstThing), clamp = (v, m) => Math.max(-m, Math.min(m, Math.round(v)));
  if (n > 65535) throw new Error(`${f.who}: ${n} corners are too many`);
  const pos = new Int16Array(n * 4), nor = new Int8Array(n * 4), paint = new Uint8Array(n * 4), si = new Uint8Array(n * 4), sw = new Uint8Array(n * 4), c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) { pos[i * 4 + k] = clamp((a.position.getComponent(i, k) / SPAN) * 32767, 32767); nor[i * 4 + k] = clamp(a.normal.getComponent(i, k) * 127, 127); paint[i * 4 + k] = Math.round(255 * Math.pow(Math.min(1, Math.max(0, a.color.getComponent(i, k))), 1 / 2.2)); }
    paint[i * 4 + 3] = Math.round(255 * open[i]);
    const w = [0, 1, 2, 3].map((k) => Math.round(255 * a.skinWeight.getComponent(i, k)));
    w[w.indexOf(Math.max(...w))] += 255 - w.reduce((x, y) => x + y);
    for (let k = 0; k < 4; k++) { si[i * 4 + k] = a.skinIndex.getComponent(i, k); sw[i * 4 + k] = w[k]; }
  }
  return { who: f.who, clips: f.clips, position: add(pos), normal: add(nor), paint: add(paint), skinIndex: add(si), skinWeight: add(sw), index: add(Uint16Array.from(g.index.array)), faces: g.index.count / 3 };
});
const bones = new Uint16Array(kit.rows.length * kit.nBones * 12);
kit.rows.forEach((r, i) => r.forEach((v, j) => (bones[i * kit.nBones * 12 + j] = THREE.DataUtils.toHalfFloat(v))));
const furniture = Object.fromEntries(Object.entries(kit.furniture).map(([k, g]) => [k, { position: add(g.attributes.position.array), normal: add(g.attributes.normal.array), color: add(g.attributes.color.array), index: add(Uint16Array.from(g.index.array)) }]));
const head = { furniture, figures, nBones: kit.nBones, rows: kit.rows.length, bones: add(bones) };
// (the head is padded so that the data begins at a multiple of four)
const text = JSON.stringify(head), json = Buffer.from(text + " ".repeat((4 - (Buffer.byteLength(text) % 4)) % 4)), length = Buffer.alloc(4);
length.writeUInt32LE(json.length);
fs.writeFileSync(path.join(here, "figures.bin"), zlib.gzipSync(Buffer.concat([length, json, ...parts]), { level: 9 }));
console.log(`${figures.length} people, ${figures.map((f) => f.faces).join("/")} faces, ${(size / 1e3).toFixed(0)} KB, of it movements ${(bones.byteLength / 1e3).toFixed(0)} KB in ${kit.rows.length} pictures`);
