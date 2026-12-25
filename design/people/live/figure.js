// Reads the people of design/people (one glTF each, with a skeleton) for the live office: their meshes, standing at
// rest, and the names of the bones. How they move is worked out in the app (features/office/live/poses.ts), from the
// measures in builds.json. Runs while building (bake.mjs), not in the page.
// Units are Blender units above the floor; z is up, a figure stands at 0,0 and looks to -y.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// What they carry is not in the file; each thing gets a bone of its own, after those of the skeleton.
export const THINGS = ["folder", "card", "mug", "sheet"];
// a mesh of a glTF as plain floats, z up, with the colour in its corners
function plain(m, turn, bone) {
  const geo = new THREE.BufferGeometry(), n = m.geometry.attributes.position.count;
  for (const [k, size] of [["position", 3], ["normal", 3], ["skinIndex", 4], ["skinWeight", 4], ["color", 3]]) {
    const from = m.geometry.attributes[k], data = new Float32Array(n * size);
    for (let i = 0; i < n; i++) for (let c = 0; c < size; c++) data[i * size + c] = from ? from.getComponent(i, c) : k === "color" ? m.material.color.toArray()[c] : k === "skinIndex" && !c ? bone || 0 : k === "skinWeight" && !c ? 1 : 0;
    geo.setAttribute(k, new THREE.BufferAttribute(data, size));
  }
  geo.setIndex([...m.geometry.index.array]);
  return turn ? geo.applyMatrix4(turn) : geo;
}
// The card somebody with a question holds up: the studio's has a "!", as the mark of a fault has. Here it asks, and on
// both sides, since the room can be turned.
function asking({ geometry: g }) {
  const c = g.attributes.color, dark = (i) => c.getX(i) < 0.5, ink = [...g.index.array].find(dark), blank = new THREE.BufferGeometry();
  for (const k of ["position", "normal", "color"]) blank.setAttribute(k, new THREE.BufferAttribute(Float32Array.from({ length: c.count * 3 }, (_, i) => g.attributes[k].getComponent((i / 3) | 0, i % 3)), 3));
  const at = [...g.index.array];
  blank.setIndex(at.filter((_, i) => !dark(at[i - (i % 3)])));
  const hook = Array.from({ length: 9 }, (_, i) => { const a = Math.PI * (1.05 - (i / 8) * 1.3); return new THREE.Vector3(0.037 * Math.cos(a), 0.171 + 0.037 * Math.sin(a), 0); });
  const line = new THREE.CatmullRomCurve3([...hook, new THREE.Vector3(0.004, 0.128, 0), new THREE.Vector3(0, 0.106, 0)]);
  const mark = [new THREE.TubeGeometry(line, 28, 0.0145, 8), new THREE.SphereGeometry(0.0145, 8, 6).translate(...line.getPoint(0)), new THREE.SphereGeometry(0.0145, 8, 6).translate(...line.getPoint(1)), new THREE.SphereGeometry(0.0185, 10, 8).translate(0, 0.071, 0)].map((m) => {
    m.deleteAttribute("uv");
    return m.setAttribute("color", new THREE.BufferAttribute(Float32Array.from({ length: m.attributes.position.count * 3 }, (_, i) => c.getComponent(ink, i % 3)), 3)).translate(0, 0, 0.016);
  });
  return { geometry: mergeGeometries([blank, ...mark, ...mark.map((m) => m.clone().rotateY(Math.PI))]) };
}
export async function loadGlbs({ props, ...files }) {
  const upright = new THREE.Matrix4().makeRotationX(Math.PI / 2), figures = [], goods = {};
  let bones = [];
  (await new GLTFLoader().parseAsync(props, "")).scene.traverse((o) => o.isMesh && (goods[o.name] = o));
  goods.card = asking(goods.card);
  for (const [who, buffer] of Object.entries(files)) {
    const g = await new GLTFLoader().parseAsync(buffer, ""), skins = [];
    g.scene.traverse((o) => o.isSkinnedMesh && skins.push(o));
    const names = skins[0].skeleton.bones.map((b) => b.name);
    if (bones.length && names.join() !== bones.join()) throw new Error(`${who} has other bones`);
    bones = names;
    figures.push({ who, geometry: mergeGeometries([...skins.map((m) => plain(m, upright)), ...THINGS.map((k, j) => plain(goods[k], upright, names.length + j))]) });
  }
  const set = (...names) => mergeGeometries(names.map((k) => plain(goods[k], upright)));
  return { figures, bones: [...bones, ...THINGS], firstThing: bones.length, furniture: { desk: set("desk", "chair", "laptop", "screen"), sofa: set("sofa"), pile: set("pile"), ...Object.fromEntries(figures.map((f) => [`own-${f.who}`, set(`own-${f.who}`)])) } };
}
