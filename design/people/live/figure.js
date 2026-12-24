// Reads the people of design/people (one glTF each, with a skeleton and clips made for that build) and turns every clip
// into a table: the place of every bone in every picture. Runs while building (bake.mjs), not in the page.
// Units are Blender units above the floor; z is up, a figure stands at 0,0 and looks to -y.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const Q = (x = 0, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, "ZYX"));
const TAU = Math.PI * 2, { sin, max, min, PI } = Math;
const smooth = (a, b, t) => { const k = min(1, max(0, (t - a) / (b - a))); return k * k * (3 - 2 * k); };

// What they carry is not in the file; it gets a bone of its own here, placed at the hands as the studio's pictures do it.
const THINGS = ["folder", "card", "mug", "sheet"];
const AS = { type: "type", hard: "hard", read: "read", ask: "ask", stuck: "stuck", wait: "clock", idle: "read", "listen-left": "watch", "listen-right": "watch", coffee: "rest", doze: "doze", stand: "stand", walk: "walk", carry: "walk", talk: "talk", submit: "submit" };
function carried(name, t, hand, hold) {
  const L = hand("hand.L"), Rr = hand("hand.R"), pulse = (a, b, e) => smooth(a - e, a, t) * (1 - smooth(b, b + e, t));
  if (name === "submit" && t < 0.52) { if (t <= 0.4 || !hold.at) hold.at = L.clone().add(Rr).multiplyScalar(0.5).add(V(0, -0.035, 0.02)); return ["folder", hold.at, Q(-1.35 * smooth(0.1, 0.3, t), 0, 0)]; }
  if (name === "ask") return ["card", Rr.add(V(0, -0.02, 0.02)), Q(0, -0.22 * sin(TAU * t), 0.45)];
  if (name === "coffee") return ["mug", Rr.add(V(0.045, -0.055, 0)), Q(-0.6 * pulse(0.42, 0.62, 0.14), 0, 0)];
  if (name === "read" || name === "idle") return ["sheet", L.add(V(-0.05, -0.04, 0.06)), Q(-0.75, 0, 0.1)];
}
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
export async function loadGlbs({ props, ...files }) {
  const upright = new THREE.Matrix4().makeRotationX(PI / 2), rows = [], figures = [];
  let nBones = 0;
  const goods = {};
  (await new GLTFLoader().parseAsync(props, "")).scene.traverse((o) => o.isMesh && (goods[o.name] = o));
  for (const [who, buffer] of Object.entries(files)) {
    const g = await new GLTFLoader().parseAsync(buffer, ""), skins = [], M = new THREE.Matrix4(), clips = {}, S = V(1, 1, 1);
    g.scene.traverse((o) => o.isSkinnedMesh && skins.push(o));
    const { bones: list, boneInverses } = skins[0].skeleton, mixer = new THREE.AnimationMixer(g.scene), byName = Object.fromEntries(g.animations.map((a) => [a.name, a])), at = Object.fromEntries(list.map((b) => [b.name, b]));
    nBones = list.length + THINGS.length;
    const hand = (n) => V(0, 0, 0).setFromMatrixPosition(M.copy(upright).multiply((at[n] || at[THREE.PropertyBinding.sanitizeNodeName(n)]).matrixWorld));
    for (const [name, source] of Object.entries(AS)) {
      const a = byName[source];
      if (!a) continue;
      const single = name === "idle" || name === "stand", once = source === "submit", n = single ? 1 : max(1, Math.round(a.duration * (source === "walk" ? 30 : 10))), hold = {};
      // (the studio's clips are timed for ten pictures a second; the card fills in between, so one picture more closes the circle)
      clips[name] = { start: rows.length, n, dur: source === "walk" ? 0.54 / 1.25 : a.duration, once };
      const arms = {};
      const at0 = (clip, t) => { mixer.stopAllAction(); mixer.clipAction(clip).reset().play(); mixer.setTime(t); g.scene.updateMatrixWorld(true); };
      if (name === "carry") { at0(byName.submit, 0); for (const b of list) if (/^(arm|fore|hand)/.test(b.name)) arms[b.name] = b.matrixWorld.clone(); arms.L = hand("hand.L"); arms.R = hand("hand.R"); }
      for (let i = 0; i <= (single ? 0 : n); i++) {
        const t = single ? 0 : i / n, row = new Float32Array(nBones * 12), put = (e, j) => row.set([e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]], j * 12);
        at0(a, once ? min(t, 0.999) * a.duration : (t % 1) * a.duration);
        list.forEach((b, j) => put(M.copy(upright).multiply(arms[b.name] || b.matrixWorld).multiply(boneInverses[j]).elements, j));
        const c = name === "carry" ? ["folder", arms.L.clone().add(arms.R).multiplyScalar(0.5).add(V(0, -0.035, 0.02)), Q()] : carried(name, t, hand, hold);
        THINGS.forEach((k, j) => c?.[0] === k && put(M.compose(c[1], c[2], S).elements, list.length + j));
        rows.push(row);
      }
    }
    const parts = [...skins.map((m) => plain(m)), ...THINGS.map((k, j) => plain(goods[k], upright, list.length + j))];
    figures.push({ who, geometry: mergeGeometries(parts), clips });
  }
  const set = (...names) => mergeGeometries(names.map((k) => plain(goods[k], upright)));
  return { figures, rows, nBones, firstThing: nBones - THINGS.length, furniture: { desk: set("desk", "chair", "laptop", "screen"), sofa: set("sofa"), pile: set("pile"), ...Object.fromEntries(figures.map((f) => [`own-${f.who}`, set(`own-${f.who}`)])) } };
}
