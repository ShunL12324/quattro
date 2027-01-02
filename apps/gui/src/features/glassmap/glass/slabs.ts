// The cards of glass: each a slab with its groove, the holes in it with their bottoms, and its shadow on the table.
import { BoxGeometry, Color, Mesh, PlaneGeometry, type Scene, type ShaderMaterial, type Vector2 } from "three";

import { CARD_Z, HOLE } from "../measures";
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

const LIFT = 7;
const box = new BoxGeometry(1, 1, 1);
const plane = new PlaneGeometry(1, 1);
const round = new PlaneGeometry(HOLE.r * 2 + 3, HOLE.r * 2 + 3);

/** Where a card of glass is, in the space of the table. */
export interface Place {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  /** How wide it has to be at its middle to be seen one pixel wide. */
  k: number;
  /** Where it is seen on the page. */
  page: Part;
}

export function placeOfCard(card: GlassCard, view: View, lift: number): Place {
  const z = CARD_Z + lift * LIFT;
  // (the page puts its box on whole pixels)
  const page = {
    x: Math.round(card.x - card.w / 2),
    y: Math.round(card.y),
    w: Math.round(card.w),
    h: Math.round(card.h),
  };
  const [x] = view.at(page.x + page.w / 2, page.y + page.h / 2, z);
  const top = view.up(page.y, z);
  const low = view.up(page.y + page.h, z);
  const k = view.scale(page.y + page.h / 2, z);
  return { x, y: (top + low) / 2, z, w: page.w * k, h: top - low, k, page };
}

export class Slab {
  private uniforms: GlassUniforms;
  private glass: Mesh<BoxGeometry, ShaderMaterial>;
  private shade: Mesh<PlaneGeometry, ShaderMaterial>;
  private holes: Mesh[] = [];
  /** How far it is lifted, and how far it shall be: 0 or 1. */
  lift = 0;
  /** It is in sight, or its shadow. */
  near = false;
  place!: Place;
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
    const at = (this.place = placeOfCard(card, view, this.lift));
    const u = this.uniforms;
    u.s.value.set(at.w / 2, at.h / 2);
    u.o3.value.set(at.x, at.y, at.z);
    u.seen.value = card.seen;
    u.held.value = card.held ? 1 : 0;
    u.absorb.value.set(...look.absorb[card.tint]);
    u.body.value = look.body[card.tint];
    u.rim.value = look.edge * (card.tint === "later" ? 0.3 : 1);
    u.lift.value = this.lift;
    u.holeR.value = HOLE.r * at.k;
    const people = card.people.length;
    u.holes.value.set((HOLE.left - card.w / 2) * at.k, this.upTo(card.h - HOLE.bottom), people, HOLE.pitch * at.k);
    this.groove(card, look);
    this.glass.position.set(at.x, at.y, at.z);
    this.glass.scale.set(at.w + BOX_MORE, at.h + BOX_MORE, THICK + BOX_MORE);
    this.glass.renderOrder = this.lift;
    this.shade.position.set(at.x, at.y, -1);
    this.shade.scale.set(at.w + SHADE_MORE * 2, at.h + SHADE_MORE * 2, 1);
    const shade = this.shade.material.uniforms;
    (shade.s.value as Vector2).set(at.w / 2, at.h / 2);
    shade.up.value = at.z;
    shade.held.value = card.held ? 1 : 0;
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

  /** How far above its middle something is that is seen `y` pixels below its top. */
  private upTo(y: number): number {
    return this.view.up(this.place.page.y + y, this.place.z) - this.place.y;
  }

  /** The middle of a hole on the table. */
  hole(card: GlassCard, i: number): { x: number; y: number } {
    const { x, y, k } = this.place;
    const { x: hx, y: hy } = card.people[i];
    return { x: x + (hx - card.w / 2) * k, y: y + this.upTo(hy) };
  }

  private groove({ groove, tint, w }: GlassCard, look: Look) {
    const u = this.uniforms;
    if (!groove) {
      u.groove.value.set(0, 0, 0, 0);
      return;
    }
    const { k } = this.place;
    u.full.value = new Color(groove.upright ? look.full : look.goal);
    u.now.value = new Color(groove.upright ? look.now[tint] : look.goal);
    u.tone.value.set(tint === "clear" || tint === "later" ? look.begun : Math.max(look.begun, 0.8), look.groove, ...look.glow);
    if (groove.upright) {
      const pieces = groove.pieces.slice(0, MOST_STEPS);
      u.groove.value.set(pieces.length, groove.full, (groove.x - w / 2) * k, 1);
      pieces.forEach(({ at, half }, i) => {
        const [top, low] = [this.upTo(at - half), this.upTo(at + half)];
        u.steps.value[i].set((top + low) / 2, (top - low) / 2);
      });
    } else {
      u.groove.value.set(groove.count, groove.full, this.upTo(groove.y), 0);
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
