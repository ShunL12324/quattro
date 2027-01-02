// The cards of glass: each a slab with its groove, the holes in it with their bottoms, and its shadow on the table.
import {
  BoxGeometry,
  Color,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Quaternion,
  type Scene,
  type ShaderMaterial,
  type Vector2,
} from "three";

import { HOLE } from "../measures";
import { FLAT, type Place, placeAt, type Pose, raised, type Turn, turned, turnOf } from "../pose";
import type { Look } from "./looks";
import {
  BOX_MORE,
  glassMaterial,
  type GlassUniforms,
  glassUniforms,
  type holeMaterial,
  MOST_STEPS,
  SHADE_MORE,
  shadeMaterial,
  type Shared,
} from "./materials";
import type { GlassCard } from "./scene";
import { type Part, THICK, type View } from "./view";

/** A card changes the picture this far around it: its shadow; further when it has come up. */
const REACH = { rest: 90, lifted: 40 };
/** How much brighter the edge is of a card somebody points at. */
const LIT = 0.07;
/** And that of the goal, always. */
const GOAL = 0.05;
const box = new BoxGeometry(1, 1, 1);
const plane = new PlaneGeometry(1, 1);
const round = new PlaneGeometry(HOLE.r * 2 + 3, HOLE.r * 2 + 3);

export class Slab {
  private uniforms: GlassUniforms;
  private glass: Mesh<BoxGeometry, ShaderMaterial>;
  private shade: Mesh<PlaneGeometry, ShaderMaterial>;
  private holes: Mesh[] = [];
  /** It is in sight, or its shadow. */
  near = false;
  place!: Place;
  /** How large it is seen, where its middle is now, and how it is turned. */
  zoom = 1;
  middle: [x: number, y: number, z: number] = [0, 0, 0];
  readonly tilt = new Quaternion();
  /** What of the page changes with it. */
  part: Part = { x: 0, y: 0, w: 0, h: 0 };
  private pose: Pose = FLAT;
  private turn: Turn = turnOf(FLAT);
  private view!: View;

  constructor(
    shared: Shared,
    private bottom: ReturnType<typeof holeMaterial>,
    private above: Scene,
    below: Scene,
  ) {
    this.uniforms = glassUniforms(shared);
    this.glass = new Mesh(box, glassMaterial(this.uniforms));
    this.shade = new Mesh(plane, shadeMaterial(shared));
    for (const m of [this.glass, this.shade]) m.frustumCulled = false;
    this.shade.renderOrder = -4;
    above.add(this.glass);
    below.add(this.shade);
  }

  set(card: GlassCard, view: View, look: Look) {
    this.view = view;
    this.near = card.near;
    for (const m of [this.glass, this.shade, ...this.holes]) m.visible = card.near;
    if (!card.near) return;
    const { zoom, pose } = card;
    const at = (this.place = placeAt(card, view, zoom));
    this.turnTo(pose);
    this.zoom = zoom;
    this.middle = raised(at, view, pose, zoom);
    const r = REACH.rest * Math.max(1, zoom) + REACH.lifted * pose.lift * zoom;
    this.part = { x: card.x - card.w / 2 - r, y: card.y - r, w: card.w + 2 * r, h: card.h + 2 * r };
    const u = this.uniforms;
    u.s.value.set(at.w / 2 / zoom, at.h / 2 / zoom);
    u.o3.value.set(...this.middle);
    u.big.value = zoom;
    u.turn.value.set(...this.turn);
    u.seen.value = card.seen;
    u.absorb.value.set(...look.absorb[card.tint]);
    u.body.value = look.body[card.tint];
    u.rim.value = look.edge * (card.tint === "later" ? 0.3 : 1) + LIT * pose.lit + (card.id === "goal" ? GOAL : 0);
    u.lit.value = pose.lit;
    u.holeR.value = HOLE.r * at.k;
    const people = card.people.length;
    const wide = card.w / zoom;
    u.holes.value.set(
      (HOLE.left - wide / 2) * at.k,
      this.upTo(card, card.h / zoom - HOLE.bottom),
      people,
      HOLE.pitch * at.k,
    );
    this.groove(card, look);
    this.glass.position.set(...this.middle);
    this.glass.quaternion.copy(this.tilt);
    this.glass.scale.set(at.w + BOX_MORE, at.h + BOX_MORE, THICK * zoom + BOX_MORE);
    this.glass.renderOrder = pose.lift;
    this.shade.position.set(at.x, at.y, -1);
    this.shade.scale.set(at.w + SHADE_MORE * 2 * zoom, at.h + SHADE_MORE * 2 * zoom, 1);
    const shade = this.shade.material.uniforms;
    (shade.s.value as Vector2).set(at.w / 2 / zoom, at.h / 2 / zoom);
    shade.big.value = zoom;
    shade.up.value = this.middle[2] / zoom;
    shade.k.value = card.seen * look.shade;
    while (this.holes.length > people) this.holes.pop()!.removeFromParent();
    while (this.holes.length < people) {
      const hole = new Mesh(round, this.bottom);
      hole.renderOrder = -1;
      this.above.add(hole);
      this.holes.push(hole);
    }
    this.holes.forEach((hole, i) => {
      hole.position.set(...this.hole(card, i, 0.6 - THICK / 2));
      hole.quaternion.copy(this.tilt);
      hole.scale.setScalar(zoom);
    });
  }

  private turnTo(pose: Pose) {
    if (pose === this.pose) return;
    this.pose = pose;
    const m = (this.turn = turnOf(pose));
    this.tilt.setFromRotationMatrix(
      new Matrix4().set(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1),
    );
  }

  /** How far above its middle something is that is seen `y` of its own pixels below its top, in the same pixels. */
  private upTo({ y: top, zoom }: GlassCard, y: number): number {
    return (this.view.up(top + y * zoom, this.place.z) - this.place.y) / zoom;
  }

  /** The middle of a hole above the table, so far above the middle of the glass. */
  hole(card: GlassCard, i: number, up: number): [x: number, y: number, z: number] {
    const { place, zoom, middle } = this;
    const { x: hx, y: hy } = card.people[i];
    const across = (hx - card.w / zoom / 2) * place.k * zoom;
    const [x, y, z] = turned(this.turn, across, this.upTo(card, hy) * zoom, up * zoom);
    return [middle[0] + x, middle[1] + y, middle[2] + z];
  }

  private groove(card: GlassCard, look: Look) {
    const { groove, tint, zoom } = card;
    const w = card.w / zoom;
    const u = this.uniforms;
    if (!groove) {
      u.groove.value.set(0, 0, 0, 0);
      return;
    }
    const { k } = this.place;
    u.full.value = new Color(groove.upright ? look.full : look.goal);
    u.now.value = new Color(groove.upright ? look.now[tint] : look.goal);
    u.tone.value.set(
      groove.breathes ? look.breathes : tint === "clear" || tint === "later" ? look.begun : Math.max(look.begun, 0.8),
      look.groove,
      ...look.glow,
    );
    if (groove.upright) {
      const pieces = groove.pieces.slice(0, MOST_STEPS);
      u.groove.value.set(pieces.length, groove.full, (groove.x - w / 2) * k, 1);
      pieces.forEach(({ at, half }, i) => {
        const [top, low] = [this.upTo(card, at - half), this.upTo(card, at + half)];
        u.steps.value[i].set((top + low) / 2, (top - low) / 2);
      });
    } else {
      u.groove.value.set(groove.count, groove.full, this.upTo(card, groove.y), 0);
      u.bar.value.set((groove.from - w / 2) * k, groove.pitch * k);
    }
  }

  dispose() {
    for (const m of [this.glass, this.shade]) {
      m.material.dispose();
      m.removeFromParent();
    }
    for (const hole of this.holes) hole.removeFromParent();
  }
}
