// The people in the holes of the cards. They are the only thing that moves by itself, so they are drawn apart from the
// glass: one small picture for each card with people.
import {
  CapsuleGeometry,
  CircleGeometry,
  DirectionalLight,
  type Euler,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  ShadowMaterial,
  Shape,
  ShapeGeometry,
  type Texture,
  TorusGeometry,
  Vector3,
} from "three";

import { People, type Someone } from "../../space/figures";
import type { Doing } from "../contract";
import { PITCH } from "../lens";
import { HOLE } from "../measures";
import { type Shared, type Vinyl, vinyl } from "./materials";
import { ACTS, moveMore, seekAt } from "./motions";
import type { GlassCard } from "./scene";
import type { Slab } from "./slabs";
import { type Part, THICK, type View } from "./view";

const HIGH = 35;
/** They look a little to this side or that, never all to the same one. */
const TURNS = [0.16, -0.14, 0.12, -0.16];
/** The picture of their shadows, and how soft they are. */
const SHADOW = 512;
const SOFT = 3.1;
const SUN = new Vector3(-190, 250, 600);
/** How far a person and their shadow reach out of the hole. */
const AROUND = { left: 27, right: 40, top: 42, bottom: 27 };

interface Somebody {
  id: string;
  card: string;
  doing: Doing;
  turn: number;
  x: number;
  y: number;
  z: number;
  zoom: number;
}
interface Stage {
  part: Part;
  face: Mesh<ShapeGeometry, ShadowMaterial>;
  size: string;
}

function magnifier(): Group {
  const brass = new MeshStandardMaterial({ color: "#e3b04f", roughness: 0.38, metalness: 0.15, transparent: true });
  const glass = new MeshBasicMaterial({ color: "#cfe6ff", transparent: true, opacity: 0.3 });
  const grip = new Mesh(new CapsuleGeometry(1.6, 6, 6, 12), brass);
  grip.position.set(6.3, -6.9, 0);
  grip.rotation.z = 0.74;
  const all = new Group();
  all.add(new Mesh(new CircleGeometry(5.3, 40), glass), new Mesh(new TorusGeometry(5.4, 1.35, 12, 40), brass), grip);
  for (const m of all.children) m.renderOrder = 3;
  return all;
}

function faceOf(w: number, h: number): ShapeGeometry {
  const [a, b, r] = [w / 2 - 1, h / 2 - 1, 13];
  const s = new Shape().moveTo(r - a, -b);
  s.absarc(a - r, r - b, r, -Math.PI / 2, 0).absarc(a - r, b - r, r, 0, Math.PI / 2);
  s.absarc(r - a, b - r, r, Math.PI / 2, Math.PI).absarc(r - a, r - b, r, Math.PI, Math.PI * 1.5);
  return new ShapeGeometry(s, 8);
}

export class Crowd {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera();
  private table = new Group();
  private inverse = new Matrix4();
  private folk = new People();
  private sun = new DirectionalLight("#fff3e2", 1.6);
  private edge = new DirectionalLight("#c6dcff", 0.9);
  private all: Somebody[] = [];
  private dressed = new Map<string, Vinyl>();
  private lenses = new Map<string, Group>();
  private stages = new Map<string, Stage>();
  private view!: View;

  constructor(
    private shared: Shared,
    room: Texture,
    turned: Euler,
  ) {
    // (the lamps stay where they are in the room: it is the table that is tipped)
    this.table.rotation.x = -PITCH;
    this.table.updateMatrixWorld(true);
    this.inverse.copy(this.table.matrixWorld).invert();
    this.scene.environment = room;
    this.scene.environmentRotation.copy(turned);
    const { sun, edge, folk, table } = this;
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW, SHADOW);
    sun.shadow.normalBias = 0.8;
    sun.shadow.bias = -0.0015;
    edge.position.set(380, 220, 140);
    folk.shadeOf("#000", 0);
    table.add(folk.group, this.camera);
    this.scene.add(table, sun, sun.target, edge);
  }

  lights(sun: number, edge: number, room: number) {
    this.sun.intensity = sun;
    this.edge.intensity = edge;
    this.scene.environmentIntensity = room;
  }

  /** The keys of the cards with people, and which part of the map each of them needs. */
  get parts(): ReadonlyMap<string, { part: Part }> {
    return this.stages;
  }

  set(cards: readonly GlassCard[], slabs: ReadonlyMap<string, Slab>, view: View) {
    this.view = view;
    this.all = [];
    const people: Someone[] = [];
    const gone = new Set(this.stages.keys());
    const everybody = new Set<string>();
    for (const card of cards) {
      if (!card.people.length) continue;
      const slab = slabs.get(card.id)!;
      if (card.near) {
        gone.delete(card.id);
        this.stage(card, slab);
      }
      // (whoever is out of sight is made already: nothing falters when they come into it)
      card.people.forEach(({ id, figure, doing }, i) => {
        const turn = doing === "ask" ? 0.04 : TURNS[i % TURNS.length];
        everybody.add(id);
        if (card.near) {
          const [x, y, z] = slab.hole(card, i, 0);
          this.all.push({ id, card: card.id, doing, turn: i, x, y, z, zoom: card.zoom });
        }
        people.push({ id, figure, act: ACTS[doing], x: 0, y: 0, z: 0, h: HIGH, turn });
      });
    }
    this.folk.set(people);
    for (const id of gone) this.dropStage(id);
    for (const one of this.all) this.dress(one);
    for (const [id, { material }] of this.dressed) {
      if (everybody.has(id)) continue;
      material.dispose();
      this.dressed.delete(id);
    }
    const seek = new Set(this.all.filter(({ doing }) => doing === "search").map(({ id }) => id));
    for (const [id, lens] of this.lenses) {
      if (seek.has(id)) continue;
      dropAll(lens);
      this.lenses.delete(id);
    }
  }

  private stage(card: GlassCard, slab: Slab) {
    const { x, y, w, h } = slab.place;
    const { zoom } = card;
    const [wide, tall] = [Math.round(card.w / zoom), Math.round(card.h / zoom)];
    const size = `${wide} ${tall}`;
    let stage = this.stages.get(card.id);
    if (stage?.size !== size) {
      if (stage) this.dropStage(card.id);
      const face = new Mesh(faceOf(wide, tall), new ShadowMaterial({ opacity: 0.34, depthWrite: false }));
      face.receiveShadow = true;
      face.renderOrder = 1;
      this.table.add(face);
      this.stages.set(card.id, (stage = { face, size, part: { x: 0, y: 0, w: 0, h: 0 } }));
    }
    stage.face.position.set(x, y, slab.middle[2] + (THICK / 2 + 0.05) * zoom);
    stage.face.quaternion.copy(slab.tilt);
    stage.face.scale.set(w / wide, h / tall, 1);
    const [left, top] = this.view.seen(...slab.hole(card, 0, 0));
    stage.part = {
      x: left - AROUND.left * zoom,
      y: top - AROUND.top * zoom,
      w: ((card.people.length - 1) * HOLE.pitch + AROUND.left + AROUND.right) * zoom,
      h: (AROUND.top + AROUND.bottom) * zoom,
    };
  }

  private dropStage(id: string) {
    const { face } = this.stages.get(id)!;
    face.geometry.dispose();
    face.material.dispose();
    face.removeFromParent();
    this.stages.delete(id);
  }

  private dress({ id, x, y, z, zoom }: Somebody) {
    const mesh = this.folk.meshOf(id)!;
    let own = this.dressed.get(id);
    if (own?.material !== mesh.material) {
      own?.material.dispose();
      const before = mesh.material;
      for (const m of Array.isArray(before) ? before : [before]) m.dispose();
      own = vinyl(this.shared, this.inverse);
      this.dressed.set(id, own);
      mesh.material = own.material;
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.renderOrder = 2;
    }
    own.hole.set(x, y, zoom);
    own.rim.value = z + (THICK / 2 - 3) * zoom;
  }

  /** One step of everybody, `now` in seconds. */
  move(now: number, still: boolean) {
    const t = still ? 1.1 : now;
    const { x: ex, z: ez } = this.shared.eye.value;
    for (const { id, doing, turn, x, y, z, zoom } of this.all) {
      this.folk.animateOne(id, t, still);
      const mesh = this.folk.meshOf(id)!;
      mesh.scale.multiplyScalar(zoom);
      mesh.position.set(x + ((ex - x) * 12 * zoom) / (ez - z), y - HIGH * 0.69 * zoom, z + 5 * zoom);
      mesh.rotation.x = PITCH * 0.7;
      const own = t + turn * 1.7;
      moveMore(mesh, doing, own);
      if (doing !== "search") continue;
      let lens = this.lenses.get(id);
      if (!lens) {
        this.lenses.set(id, (lens = magnifier()));
        this.table.add(lens);
      }
      const [dx, dy, dz] = seekAt(own);
      lens.scale.setScalar(zoom);
      lens.position.set(x + dx * zoom, y + dy * zoom, z + dz * zoom);
    }
  }

  /** Points eye and sun at the people of one card: nobody else is in the next picture. */
  aim(card: string, part: Part) {
    this.folk.hideAll();
    for (const one of this.all) {
      const seen = one.card === card;
      this.folk.meshOf(one.id)!.visible = seen;
      const lens = this.lenses.get(one.id);
      if (lens) lens.visible = seen;
    }
    for (const [id, { face }] of this.stages) face.visible = id === card;
    this.view.aim(this.camera, part);
    const { target, shadow, position } = this.sun;
    const [x, y] = this.view.at(part.x + part.w / 2, part.y + part.h / 2, 0);
    target.position.set(x, y, 0).applyMatrix4(this.table.matrixWorld);
    position.copy(target.position).add(SUN);
    const reach = Math.max(part.w, part.h) / 2 + 12;
    Object.assign(shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 500, far: 900 });
    shadow.camera.updateProjectionMatrix();
    shadow.radius = (SOFT * SHADOW) / (2 * reach);
  }

  get moves(): boolean {
    return this.all.length > 0;
  }
}

function dropAll(group: Group) {
  for (const m of group.children as Mesh<ShapeGeometry, MeshBasicMaterial>[]) {
    m.geometry.dispose();
    m.material.dispose();
  }
  group.removeFromParent();
}
