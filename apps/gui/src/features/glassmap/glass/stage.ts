// Draws the glass into the one canvas of the app. There are two kinds of work. The glass itself is traced ray by ray, which
// is dear, so it is drawn only when something has changed, only where, and in pieces so small that the computer stays
// free between them. The people move all the time; their small pictures are laid over the finished glass.
import {
  ACESFilmicToneMapping,
  DataTexture,
  EquirectangularReflectionMapping,
  Euler,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  NoToneMapping,
  OrthographicCamera,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  type ShaderMaterial,
  type Texture,
  type Vector2,
  type Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";

import { GlassLines } from "./bands";
import { Crowd } from "./crowd";
import { DAY, type Look, NIGHT } from "./looks";
import { copyMaterial, glassMaterial, glassUniforms, holeMaterial, sharedUniforms, tableMaterial } from "./materials";
import { Meter } from "./meter";
import type { GlassCard, GlassScene } from "./scene";
import { Slab } from "./slabs";
import roomUrl from "./studio.hdr?url";
import { type Part, TABLE_Z, View } from "./view";

/** How fine the picture is: points along each pixel of the screen, and rays at an edge and in a soft bend. */
const LEVELS = [
  { points: 2, rays: [14, 5] },
  { points: 1.5, rays: [10, 4] },
  { points: 1, rays: [5, 2] },
  { points: 0.75, rays: [3, 1] },
] as const;
/** Parts of the picture are whole blocks of so many pixels: then they are whole points too, and no seam is seen. */
const BLOCK = 4;
/** While cards move nobody sees that much. */
const MOVING_RAYS = [3, 1] as const;
const MOST_POINTS = 6e6;
const MOST_PIXELS = 4e6;
/** How much of the table around the map is drawn: the glass bends the look outwards. */
const ROUND = 120;
/** A card changes the picture this far around it: its shadow. */
const SHADOW_REACH = 90;
/** What one piece of work may take of the graphics card, and a whole picture before it is made coarser, in ms. */
const PIECE = 10;
const TOO_LONG = 450;
/** A picture that is made in this time can follow cards that move. */
const SWIFT = 16;
const STILL_SWIFT = 26;
/** From one picture of the people to the next, in ms: so long that they take no more than a part of the graphics card. */
const PEOPLE = { least: 28, most: 70, times: 6.5 };
const SETTLE = 160;
const LIFT = 0.18;

export interface Seen {
  top: number;
  bottom: number;
}
export interface StageHooks {
  /** A picture is there; `quick`: cards may move with it. */
  ready(quick: boolean): void;
  failed(): void;
}

const target = (depth: boolean, samples: number) =>
  new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: depth,
    samples,
  });
const partKey = (c: GlassCard) => JSON.stringify([c.x, c.y, c.w, c.h, c.seen, c.tint, c.groove, c.people.length]);

const around = (a: Part | null, b: Part): Part => {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** The work on one picture, piece by piece. */
interface Took {
  ms: number;
  open: number;
  fine: boolean;
  share: number;
}

export class Stage {
  private renderer: WebGLRenderer;
  private shared = sharedUniforms();
  /** The table with its shadows, what is above it, and the plate for copies. */
  private below = new Scene();
  private above = new Scene();
  private plate = new Scene();
  private plateMesh = new Mesh<PlaneGeometry, ShaderMaterial>(new PlaneGeometry(2, 2));
  private toPage = copyMaterial(true);
  private toTile = copyMaterial(false);
  private camera = new PerspectiveCamera();
  private high = new OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 1, 400);
  private table: Mesh;
  private ground = target(false, 0);
  private glass = target(false, 0);
  private tile = target(true, 4);
  private bottom = holeMaterial(this.shared);
  private slabs = new Map<string, Slab>();
  private keys = new Map<string, string>();
  private linesKey = "";
  private lines = new GlassLines(this.above, this.below);
  private crowd!: Crowd;
  private view = new View(1, 1);
  private look: Look = NIGHT;
  private scene: GlassScene | null = null;
  private meter: Meter;

  private dpr = 1;
  private points = 1;
  private level = 0;
  /** A whole picture was finished on this computer once: it can do it, however long it takes. */
  proven = false;

  /** What has to be drawn again, and the pieces of it that still wait. */
  private dirty: Part | null = null;
  private pieces: Part[] = [];
  private region: Part | null = null;
  private groundDirty = false;
  private fine = true;
  private changed = 0;
  /** What a whole picture takes, a fine one and one of moving cards, and the people of one moment, in ms. */
  private cost = Infinity;
  private moving: number | null = null;
  private swift = false;
  private peopleMs = 0;
  private took: Took = { ms: 0, open: 0, fine: true, share: 1 };
  private seen: Seen = { top: 0, bottom: Infinity };
  private next = 0;
  private timer = 0;
  private last = 0;
  private awake = false;
  private still = false;
  private gone = false;
  hooks: StageHooks | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    context: WebGL2RenderingContext,
  ) {
    const r = (this.renderer = new WebGLRenderer({ canvas, context, antialias: false, depth: false, alpha: false }));
    r.setPixelRatio(1);
    r.autoClear = false;
    r.shadowMap.enabled = true;
    r.shadowMap.type = PCFShadowMap;
    r.info.autoReset = true;
    this.ground.texture.generateMipmaps = true;
    this.ground.texture.minFilter = LinearMipmapLinearFilter;
    this.shared.bg.value = this.ground.texture;
    this.meter = new Meter(context);
    this.table = new Mesh(new PlaneGeometry(1, 1), tableMaterial(this.shared));
    this.table.frustumCulled = false;
    this.table.renderOrder = -5;
    this.below.add(this.table);
    this.high.position.z = 200;
    this.plateMesh.frustumCulled = false;
    this.plate.add(this.plateMesh);
    canvas.addEventListener("webglcontextlost", this.fail);
  }

  /** Loads the light and prepares everything that takes long, without holding up the page. */
  async prepare() {
    const got = await fetch(roomUrl);
    const hdr = new HDRLoader().parse(await got.arrayBuffer());
    const room = new DataTexture(hdr.data, hdr.width, hdr.height, undefined, hdr.type);
    room.mapping = EquirectangularReflectionMapping;
    room.minFilter = room.magFilter = LinearFilter;
    room.flipY = true;
    room.needsUpdate = true;
    const maker = new PMREMGenerator(this.renderer);
    const light: Texture = maker.fromEquirectangular(room).texture;
    maker.dispose();
    room.dispose();
    this.crowd = new Crowd(this.shared, light, new Euler(0.45, 4.71, 0));
    // (the glass is the one program that takes long to build)
    const first = new Scene();
    first.add(new Mesh(new PlaneGeometry(1, 1), glassMaterial(glassUniforms(this.shared))));
    this.renderer.setRenderTarget(this.glass);
    await this.renderer.compileAsync(first, this.camera);
    this.renderer.setRenderTarget(null);
  }

  private fail = () => {
    if (this.gone) return;
    const { hooks } = this;
    this.dispose();
    hooks?.failed();
  };

  setLook(day: boolean, dpr: number, still: boolean) {
    const look = day ? DAY : NIGHT;
    if (this.look !== look || this.dpr !== dpr) this.keys.clear();
    this.look = look;
    this.dpr = dpr;
    this.still = still;
    if (this.scene) this.show(this.scene);
  }

  setAwake(awake: boolean) {
    this.awake = awake;
    this.wake();
  }

  setSeen(seen: Seen) {
    this.seen = seen;
    this.wake();
  }

  /** Another picture: only what is different is drawn again. */
  show(scene: GlassScene) {
    const { width, height } = scene;
    const fresh = !this.scene || !this.keys.size || width !== this.view.width || height !== this.view.height;
    this.scene = scene;
    if (fresh) this.resize(width, height);
    let moved: Part | null = null;
    const gone = new Set(this.slabs.keys());
    for (const card of scene.cards) {
      gone.delete(card.id);
      const key = partKey(card);
      if (this.keys.get(card.id) === key) continue;
      moved = this.touched(moved, card.id);
      let slab = this.slabs.get(card.id);
      if (!slab) this.slabs.set(card.id, (slab = new Slab(this.shared, this.bottom, this.above, this.below)));
      slab.set(card, this.view, this.look);
      this.keys.set(card.id, key);
      moved = this.touched(moved, card.id);
    }
    for (const id of gone) {
      moved = this.touched(moved, id);
      this.slabs.get(id)!.dispose();
      this.slabs.delete(id);
      this.keys.delete(id);
    }
    const lines = JSON.stringify(scene.lines);
    const whole = { x: 0, y: 0, w: width, h: height };
    if (fresh || lines !== this.linesKey) {
      this.linesKey = lines;
      this.lines.set(scene.lines, this.view, this.look);
      moved = whole;
    }
    if (moved) this.mark(moved);
    this.crowd.set(scene.cards, this.slabs, this.view);
    this.wake(true);
  }

  private touched(part: Part | null, id: string): Part | null {
    const slab = this.slabs.get(id);
    if (!slab?.place) return part;
    const { x, y, w, h } = slab.place.page;
    const r = SHADOW_REACH;
    return around(part, { x: x - r, y: y - r, w: w + 2 * r, h: h + 2 * r });
  }

  private mark(part: Part) {
    const x = Math.max(0, Math.floor(part.x));
    const y = Math.max(0, Math.floor(part.y));
    const w = Math.min(this.view.width, Math.ceil(part.x + part.w)) - x;
    const h = Math.min(this.view.height, Math.ceil(part.y + part.h)) - y;
    if (w <= 0 || h <= 0) return;
    this.dirty = around(this.dirty, { x, y, w, h });
    // (what was begun and not finished belongs to it)
    if (this.region && this.pieces.length) this.dirty = around(this.dirty, this.region);
    this.pieces = [];
    this.groundDirty = true;
    this.changed = performance.now();
  }

  private resize(width: number, height: number) {
    const { view, shared, renderer, look } = this;
    const pixels = Math.min(this.dpr, Math.sqrt(MOST_PIXELS / (width * height)));
    const most = Math.sqrt(MOST_POINTS / (width * height)) / pixels;
    const points = pixels * (LEVELS.slice(this.level).find((l) => l.points <= most)?.points ?? 0.5);
    if (view.width !== width || view.height !== height) this.view = new View(width, height);
    renderer.setSize(Math.round(width * pixels), Math.round(height * pixels), false);
    Object.assign(this.canvas.style, { width: `${width}px`, height: `${height}px` });
    this.points = points;
    const before = this.glass.width * this.glass.height;
    this.glass.setSize(Math.round(width * points), Math.round(height * points));
    // (what was learned, for a picture of another size)
    this.cost *= (this.glass.width * this.glass.height) / before;
    const [x, y, w, h] = this.view.ground(ROUND);
    const fine = Math.min(1.5, points, Math.sqrt(MOST_PIXELS / (w * h)));
    this.ground.setSize(Math.round(w * fine), Math.round(h * fine));
    shared.area.value.set(x, y, w, h);
    Object.assign(this.high, { left: x, right: x + w, top: y + h, bottom: y });
    this.high.updateProjectionMatrix();
    this.table.position.set(x + w / 2, y + h / 2, TABLE_Z);
    this.table.scale.set(w, h, 1);
    shared.eye.value.set(...this.view.eye);
    shared.light.value.set(...this.view.light);
    shared.px.value = 1 / (this.view.far * points);
    shared.shine.value = look.shine;
    shared.table.value.set(...look.table);
    shared.pool.value.set(...look.pool);
    shared.holeDark.value.set(...look.hole[0]);
    shared.holeBright.value.set(...look.hole[1]);
    this.crowd.lights(...look.people);
    this.mark({ x: 0, y: 0, w: width, h: height });
  }

  // ---- The clock

  private wake(soon = false) {
    if (!this.awake || !this.scene || this.gone) return;
    if (soon) clearTimeout(this.timer);
    else if (this.timer) return;
    this.timer = 0;
    this.next ||= requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    this.next = 0;
    if (!this.awake || this.gone) return;
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    // (the last piece is still being worked on: nothing is queued up behind it)
    if (!this.meter.free) {
      this.next = requestAnimationFrame(this.frame);
      return;
    }
    this.lift(dt);
    if (this.dirty) this.begin();
    if (this.pieces.length) {
      this.trace();
      if (this.pieces.length || this.dirty) {
        this.next = requestAnimationFrame(this.frame);
        return;
      }
      this.finish();
    }
    this.people(now / 1000);
    this.plan(now);
  };

  /** When the next picture is needed: at once, in a moment, or not before something changes. */
  private plan(now: number) {
    if (this.lifting) this.wake(true);
    else if (!this.fine) this.later(Math.max(16, SETTLE - (now - this.changed)), () => this.refine());
    else if (!this.still && this.inSight().length)
      this.later(Math.min(PEOPLE.most, Math.max(PEOPLE.least, this.peopleMs * PEOPLE.times)), () => undefined);
  }

  private later(ms: number, act: () => void) {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      act();
      this.wake();
    }, ms);
  }

  /** After something has moved. */
  private refine() {
    if (performance.now() - this.changed >= SETTLE - 20) this.again();
  }

  private lifting = false;
  private lift(dt: number) {
    this.lifting = false;
    if (!this.scene) return;
    for (const card of this.scene.cards) {
      const slab = this.slabs.get(card.id);
      const to = card.raised && !this.still ? 1 : 0;
      if (!slab || slab.lift === to) continue;
      const moved = this.touched(null, card.id);
      const step = dt / LIFT;
      slab.lift = this.quick ? (to > slab.lift ? Math.min(to, slab.lift + step) : Math.max(to, slab.lift - step)) : to;
      slab.set(card, this.view, this.look);
      this.mark(this.touched(moved, card.id)!);
      this.lifting ||= slab.lift !== to;
      this.crowd.set(this.scene.cards, this.slabs, this.view);
    }
  }

  get quick(): boolean {
    return this.swift;
  }

  // ---- The glass

  private begin() {
    const part = (this.region = this.dirty!);
    this.dirty = null;
    const moving = performance.now() - this.changed < SETTLE && this.proven && this.quick;
    this.fine = !moving;
    const [edge, bend] = moving ? MOVING_RAYS : LEVELS[this.level].rays;
    this.shared.rays.value.set(edge, bend);
    const share = (part.w * part.h) / (this.view.width * this.view.height);
    // (nothing is known before the first picture: small pieces do no harm)
    const count = this.proven ? Math.ceil((this.cost * share) / PIECE) : 16;
    const n = this.quick ? 1 : Math.max(1, Math.min(60, count));
    const high = Math.ceil(part.h / n);
    this.pieces = [];
    for (let y = part.y; y < part.y + part.h; y += high)
      this.pieces.push({ ...part, y, h: Math.min(high, part.y + part.h - y) });
    this.took = { ms: 0, open: this.pieces.length, fine: this.fine, share };
    if (!this.groundDirty) return;
    this.groundDirty = false;
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.setRenderTarget(this.ground);
    this.renderer.render(this.below, this.high);
  }

  private trace() {
    const { renderer, glass, points, view } = this;
    const part = this.pieces.shift()!;
    const y0 = Math.floor((view.height - part.y - part.h) * points);
    const y1 = Math.ceil((view.height - part.y) * points);
    const x0 = Math.floor(part.x * points);
    glass.scissor.set(x0, y0, Math.ceil((part.x + part.w) * points) - x0, y1 - y0);
    glass.scissorTest = true;
    view.aim(this.camera, { x: 0, y: 0, w: view.width, h: view.height });
    const { took } = this;
    this.meter.begin();
    renderer.toneMapping = NoToneMapping;
    renderer.setRenderTarget(glass);
    renderer.render(this.below, this.camera);
    renderer.render(this.above, this.camera);
    this.meter.end((ms) => {
      took.ms += ms;
      if (!--took.open && !this.gone) this.judge(took);
    });
  }

  private finish() {
    const { region } = this;
    this.region = null;
    this.copy(region!);
  }

  /** A picture is finished, and it is known what it took. */
  private judge({ ms: all, share, fine }: Took) {
    this.proven = true;
    // (a small part tells little about the whole)
    if (share > 0.5) this.learn(all / share, fine);
    this.hooks?.ready(this.quick);
  }

  private learn(ms: number, fine: boolean) {
    if (!fine) {
      this.moving = this.moving === null ? ms : this.moving + (ms - this.moving) * 0.2;
      this.swift = this.moving < STILL_SWIFT;
      return;
    }
    const first = this.cost === Infinity;
    this.cost = Math.min(this.cost, ms);
    // (a guess, until cards have moved)
    if (this.moving === null) this.swift = (this.cost * MOVING_RAYS[0]) / LEVELS[this.level].rays[0] < SWIFT;
    // The first picture also took what the graphics card needs to wake up: only the second one tells the truth.
    if (first) this.again();
    else if (this.cost > TOO_LONG && this.level < LEVELS.length - 1) {
      this.level++;
      this.cost = Infinity;
      this.moving = null;
      this.keys.clear();
      if (this.scene) this.show(this.scene);
    }
  }

  /** The same picture once more, as fine as this computer can. */
  private again() {
    this.mark({ x: 0, y: 0, w: this.view.width, h: this.view.height });
    this.groundDirty = false;
    this.changed = 0;
    this.wake(true);
  }

  /** A part of the finished glass onto the page. */
  private copy({ x, y, w, h }: Part) {
    const { width, height } = this.view;
    this.ontoPage(
      { x, y, w, h },
      this.glass.texture,
      [x / width, 1 - (y + h) / height, w / width, h / height],
      [0.25 / this.canvas.width, 0.25 / this.canvas.height],
    );
  }

  private ontoPage(
    { x, y, w, h }: Part,
    from: Texture,
    part: [number, number, number, number],
    apart: [number, number],
  ) {
    const { renderer, canvas, view, toPage } = this;
    const k = canvas.width / view.width;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.setRenderTarget(null);
    renderer.setViewport(x * k, canvas.height - (y + h) * k, w * k, h * k);
    toPage.uniforms.from.value = from;
    (toPage.uniforms.part.value as Vector4).set(...part);
    (toPage.uniforms.apart.value as Vector2).set(...apart);
    this.plateMesh.material = toPage;
    renderer.render(this.plate, this.camera);
  }

  // ---- The people

  private inSight(): [string, Part][] {
    const { top, bottom } = this.seen;
    return [...this.crowd.parts]
      .map(([id, { part }]): [string, Part] => [id, part])
      .filter(([, { y, h }]) => y < bottom && y + h > top);
  }

  private people(now: number) {
    const parts = this.inSight();
    if (!parts.length) return;
    this.meter.begin();
    this.crowd.move(now, this.still);
    for (const [id, part] of parts) this.tileOf(id, this.onPixels(part));
    this.meter.end((ms) => {
      this.peopleMs += (ms - this.peopleMs) * 0.1;
    });
  }

  /** Where the picture of some people is laid down it has to fit the pixels below it. */
  private onPixels({ x, y, w, h }: Part): Part {
    const k = this.canvas.width / this.view.width;
    const block = BLOCK / k;
    const left = Math.max(0, Math.floor(x / block) * block);
    // (the pictures are counted from below)
    const up = this.view.height;
    const top = Math.max(0, up - Math.ceil((up - y) / block) * block);
    const right = Math.min(this.view.width, Math.ceil((x + w) / block) * block);
    const low = Math.min(up, up - Math.floor((up - y - h) / block) * block);
    return { x: left, y: top, w: right - left, h: low - top };
  }

  private tileOf(id: string, part: Part) {
    const { renderer, tile, points, toTile, view } = this;
    const w = Math.round(part.w * points);
    const h = Math.round(part.h * points);
    if (tile.width < w || tile.height < h) tile.setSize(Math.max(tile.width, w), Math.max(tile.height, h));
    tile.viewport.set(0, 0, w, h);
    renderer.toneMapping = NoToneMapping;
    renderer.setRenderTarget(tile);
    renderer.clear();
    toTile.uniforms.from.value = this.glass.texture;
    (toTile.uniforms.part.value as Vector4).set(
      part.x / view.width,
      1 - (part.y + part.h) / view.height,
      part.w / view.width,
      part.h / view.height,
    );
    this.plateMesh.material = toTile;
    renderer.render(this.plate, this.camera);
    this.crowd.aim(id, part);
    renderer.render(this.crowd.scene, this.crowd.camera);
    const k = this.canvas.width / view.width;
    const share = [w / tile.width, h / tile.height];
    this.ontoPage(
      part,
      tile.texture,
      [0, 0, share[0], share[1]],
      [(0.25 * share[0]) / (part.w * k), (0.25 * share[1]) / (part.h * k)],
    );
  }

  dispose() {
    this.gone = true;
    cancelAnimationFrame(this.next);
    clearTimeout(this.timer);
    this.canvas.removeEventListener("webglcontextlost", this.fail);
    this.canvas.remove();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
