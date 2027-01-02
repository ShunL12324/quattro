// What people do, large enough to be read at the size of a hole: on top of the motions of the figures themselves.
import type { Bone, SkinnedMesh } from "three";

import type { Act } from "../../space/figures";
import { type Joint, JOINTS } from "../../space/figures-made";
import type { Doing } from "../contract";

export const ACTS: Record<Doing, Act> = {
  write: "write",
  read: "read",
  run: "run",
  search: "stand",
  think: "stand",
  ask: "ask",
  wait: "wait",
  stuck: "stuck",
  rest: "stand",
};

type Bones = (name: Joint) => Bone;
const { sin, cos, max, PI } = Math;

const MORE: Partial<Record<Doing, (b: Bones, t: number) => void>> = {
  write(b, t) {
    b("laptop").position.set(0, 0.135, 0.46);
    b("laptop").scale.multiplyScalar(1.12);
    const busy = sin(t * 0.8) > -0.75 ? 1 : 0.15;
    b("handA").position.set(0.2, 0.13 + 0.08 * busy * max(0, sin(t * 13)), 0.36);
    b("handB").position.set(-0.2, 0.13 + 0.08 * busy * max(0, sin(t * 13 + 2.6)), 0.36);
    b("head").rotation.x += 0.05 * sin(t * 3.2) * busy + 0.1;
    b("head").rotation.y += 0.12 * sin(t * 0.9);
  },
  read(b, t) {
    const page = (t * 0.5) % 1;
    const turn = page > 0.86 ? sin(((page - 0.86) / 0.14) * PI) : 0;
    b("book").position.set(0, 0.31 + 0.025 * turn, 0.42);
    b("book").scale.multiplyScalar(1.25);
    b("handA").position.set(0.21 - 0.3 * turn, 0.2 + 0.1 * turn, 0.42);
    b("handB").position.set(-0.21, 0.2, 0.42);
    b("head").rotation.y += 0.34 * (page < 0.86 ? page / 0.86 - 0.5 : 0.5 - (page - 0.86) / 0.14);
    b("head").rotation.x += 0.12;
  },
  run(b, t) {
    b("gear").position.set(0.25, 0.34 + 0.02 * sin(t * 4.4), 0.42);
    b("gear").scale.multiplyScalar(1.3);
    b("gear").rotation.z = -t * 2.4;
    b("handA").position.set(0.27, 0.2, 0.36);
    b("handB").position.set(-0.1 + 0.05 * sin(t * 4.4), 0.17 + 0.05 * cos(t * 4.4), 0.36);
    b("head").rotation.z += 0.07 * sin(t * 2.2);
    b("head").rotation.y += 0.22;
  },
  ask(b, t) {
    const wave = sin(t * 2.5);
    b("handB").position.set(-0.37 + 0.05 * sin(t * 5), 0.43, 0.2);
    b("sign").position.set(0.38, 0.36 + 0.03 * wave, 0.34);
    b("sign").scale.multiplyScalar(1.25);
    b("sign").rotation.z = -0.2 + 0.12 * wave;
    b("handA").position.set(0.36, 0.22 + 0.03 * wave, 0.3);
    b("head").rotation.z += 0.05 * wave;
  },
  search(b, t) {
    // (the magnifier itself is not one of their things: see seekAt)
    const across = sin(t * 1.5);
    const down = 0.5 * sin(t * 3);
    b("head").rotation.y += 0.3 * across;
    b("head").rotation.x += 0.06 * down;
    b("handA").position.set(0.36 + 0.13 * across, 0.17 + 0.05 * down, 0.36);
    b("handB").position.set(-0.16, 0.2, 0.3);
  },
  think(b, t) {
    // a hand at the chin, the head slowly from one side to the other, looking up
    const slow = sin(t * 0.7);
    b("handA").position.set(0.13, 0.33 + 0.012 * sin(t * 1.9), 0.4);
    b("handB").position.set(-0.1, 0.14, 0.34);
    b("head").rotation.z += 0.13 + 0.07 * slow;
    b("head").rotation.y += 0.26 * slow;
    b("head").rotation.x -= 0.1 + 0.05 * sin(t * 0.5);
  },
  rest(b) {
    b("handA").position.set(0.16, 0.2, 0.3);
    b("handB").position.set(-0.16, 0.2, 0.3);
  },
};

/** Where the magnifier of somebody who searches is, from the middle of their hole. */
export const seekAt = (t: number): [number, number, number] => [2.5 + 5 * sin(t * 1.5), -6.5 + sin(t * 3), 32];

/** After the figure has taken its own pose. */
export function moveMore(mesh: SkinnedMesh, doing: Doing, t: number) {
  MORE[doing]?.((name) => mesh.skeleton.bones[JOINTS.indexOf(name)], t);
}
