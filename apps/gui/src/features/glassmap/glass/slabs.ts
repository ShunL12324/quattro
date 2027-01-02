// The cards of glass: each a slab with its groove, the holes in it with their bottoms, and its shadow on the table.
import { BoxGeometry, Color, Mesh, PlaneGeometry, type Scene, type ShaderMaterial } from "three";

import { HOLE } from "../measures";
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
import { CARD_Z, THICK, type View } from "./view";

const LIFT = 7;
const box = new BoxGeometry(1, 1, 1);
const plane = new PlaneGeometry(1, 1);
const round = new PlaneGeometry(HOLE.r * 2 + 3, HOLE.r * 2 + 3);

/** Where a card of glass is, in the space of the table. */
export interface Place {
  x: number;
  y: number;
  z: number;
  /** Its real size: a little smaller than it looks, as it is nearer to the eye. */
  w: number;
  h: number;
  k: number;
}

export function placeOfCard(card: GlassCard, view: View, lift: number): Place {
  const z = CARD_Z + lift * LIFT;
  // (the page puts its box on whole pixels)
  const left = Math.round(card.x - card.w / 2);
  const top = Math.round(card.y);
  const w = Math.round(card.w);
  const h = Math.round(card.h);
  const [x, y] = view.at(left + w / 2, top + h / 2, z);
  const k = view.scale(z);
  return { x, y, z, w: w * k, h: h * k, k };
}

export class Slab {
  private uniforms: GlassUniforms;
  private glass: Mesh<BoxGeometry, ShaderMaterial>;
  private shade = new Mesh(plane, shadeMaterial());
  private holes: Mesh[] = [];
  /** How far it is lifted, and how far it shall be: 0 or 1. */
  lift = 0;
  place!: Place;

  constructor(
    shared: Shared,
    private bottom: ReturnType<typeof holeMaterial>,
    private above: Scene,
    below: Scene,
  ) {
    this.uniforms = glassUniforms(shared);
    this.glass = new Mesh(box, glassMaterial(this.uniforms));
    for (const m of [this.glass, this.shade]) m.frustumCulled = false;
    this.shade.renderOrder = -4;
    above.add(this.glass);
    below.add(this.shade);
  }

  set(card: GlassCard, view: View, look: Look) {
    const at = (this.place = placeOfCard(card, view, this.lift));
    const u = this.uniforms;
    u.s.value.set(at.w / 2, at.h / 2);
    u.o3.value.set(at.x, at.y, at.z);
    u.seen.value = card.seen;
    u.absorb.value.set(...look.absorb[card.tint]);
    u.body.value = look.body;
    u.lift.value = this.lift;
    u.holeR.value = HOLE.r * at.k;
    const people = card.people.length;
    u.holes.value.set((HOLE.left - card.w / 2) * at.k, (HOLE.bottom - card.h / 2) * at.k, people, HOLE.pitch * at.k);
    this.groove(card, look);
    this.glass.position.set(at.x, at.y, at.z);
    this.glass.scale.set(at.w + BOX_MORE, at.h + BOX_MORE, THICK + BOX_MORE);
    this.glass.renderOrder = this.lift;
    this.shade.position.set(at.x, at.y, -1);
    this.shade.scale.set(at.w + SHADE_MORE * 2, at.h + SHADE_MORE * 2, 1);
    const shade = this.shade.material.uniforms;
    shade.s.value.set(at.w / 2, at.h / 2);
    shade.up.value = at.z;
    shade.k.value = card.seen * look.shade;
    while (this.holes.length > people) this.holes.pop()!.removeFromParent();
    while (this.holes.length < people) {
      const hole = new Mesh(round, this.bottom);
      hole.renderOrder = -1;
      this.above.add(hole);
      this.holes.push(hole);
    }
    this.holes.forEach((hole, i) => {
      const { x, y } = this.hole(card, i);
      hole.position.set(x, y, at.z - THICK / 2 + 0.6);
    });
  }

  /** The middle of a hole on the table. */
  hole(card: GlassCard, i: number): { x: number; y: number } {
    const { x, y, k } = this.place;
    const { x: hx, y: hy } = card.people[i];
    return { x: x + (hx - card.w / 2) * k, y: y + (card.h / 2 - hy) * k };
  }

  private groove({ groove, tint, w, h }: GlassCard, look: Look) {
    const u = this.uniforms;
    if (!groove) {
      u.groove.value.set(0, 0, 0, 0);
      return;
    }
    const { k } = this.place;
    u.full.value = new Color(groove.upright ? look.full : look.goal);
    u.now.value = new Color(groove.upright ? look.now[tint] : look.goal);
    u.tone.value.set(tint === "clear" ? look.begun : 0.8, look.groove, ...look.glow);
    if (groove.upright) {
      const pieces = groove.pieces.slice(0, MOST_STEPS);
      u.groove.value.set(pieces.length, groove.full, (groove.x - w / 2) * k, 1);
      pieces.forEach(({ at, half }, i) => u.steps.value[i].set((h / 2 - at) * k, half * k));
    } else {
      u.groove.value.set(groove.count, groove.full, (h / 2 - groove.y) * k, 0);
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
