// Draws the crystal map with the graphics card, in small pieces: first the light on floor and metal, then the picture.
// It stops when the picture is finished; nothing runs while the map stands still.
import { cameraRays, sameEye } from "./camera";
import { openContext } from "./context";
import type { MapCamera, MapEvents, MapRenderer, MapScene } from "./contract";
import { Gpu, type Target, type Values } from "./gpu";
import { ATLAS, BOX_ROWS, pack, type Packed } from "./scene";

/** Rays for each point of light: for the first picture, and for the finished one. */
const LIGHT = { first: 32, full: 256 };
/** Rays for each point of the picture. `least` is enough when the card needs longer than `LONG_MS` for it all. */
const PATHS = { first: 16, show: 32, least: 64, full: 384 };
const LONG_MS = 5000;
/** How long one piece of work may keep the graphics card, in milliseconds. */
const PIECE_MS = 8;
/** The first light and the first view take at most so many pieces: on a busy card each piece has to wait its turn. */
const MOST_PIECES = { light: 50, view: 100 };
/** Above this many pixels the picture is drawn coarser and stretched. */
const MAX_PIXELS = 2_600_000;
/** A card that needs longer than `coarser` for the first picture gets a coarser one. */
const FIRST_MS = { coarser: 2500, never: 8000 };
/**
 * True once this computer has drawn a picture. From then on a slow card is only a busy one, and the map waits for it.
 * Before that, the plain map takes over when there is no picture after `FIRST_MS.never`.
 */
let proven = false;

interface Wanted {
  scene: MapScene;
  camera: MapCamera;
  theme: "dark" | "light";
}
interface Piece {
  fence: WebGLSync | null;
  began: number;
  kind: "light" | "view";
  points: number;
}

/** The work for the first picture. */
const firstPoints = (packed: Packed, pixels: number) => ({
  light: LIGHT.first * ATLAS * packed.atlasRows,
  view: PATHS.first * pixels,
});

class CrystalRenderer implements MapRenderer {
  private readonly gpu: Gpu;
  private readonly boxes: WebGLTexture;
  private readonly nodes: WebGLTexture;
  /** Each pair takes turns: one is read, the other written. */
  private readonly light: [Target, Target];
  private sums: [Target, Target] | null = null;
  /** The light without its grain. */
  private readonly calm: Target;
  private glows: Target[] = [];
  /** What the canvas shows, and the picture before it, for as long as the new one is rough. */
  private shown: Target | null = null;
  private last: Target | null = null;
  /** The scene that `last` shows. */
  private lastScene: MapScene | null = null;
  /** True when `shown` holds a picture, and not only its place. */
  private filled = false;
  /** True when what it holds is mostly `last`, standing in. */
  private borrowed = false;
  /** What stands in for the picture until it is good: nothing, the last one moved to its place, or the last one alone. */
  private stand: "none" | "moved" | "held" = "none";

  private wanted: Wanted | null = null;
  private drawn: Wanted | null = null;
  /** Another map was opened since the last `begin`. */
  private anew = false;
  private size = { width: 0, height: 0, dpr: 1 };
  private sizeChanged = false;
  private coarser = 1;
  private packed: Packed | null = null;
  private part: readonly number[] = [1, 1, 0, 0];
  private lastPart: readonly number[] = [1, 1, 0, 0];
  private rays: Values = {};

  private lightTurns = 0;
  private smoothed = 0;
  private paths = 0;
  private row = 0;
  private viewMs = 0;
  /** Since when it draws without a break. */
  private since = 0;
  /** Points each millisecond: a low first guess, measured from then on. */
  private readonly speed = { light: 4000, view: 8000 };
  private measured = 0;
  private piece: Piece | null = null;
  private owed = false;

  private over = false;
  private paused = false;
  private timer = 0;
  private frame = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    private readonly on: MapEvents,
  ) {
    this.gpu = new Gpu(gl);
    this.boxes = this.gpu.texture(true);
    this.nodes = this.gpu.texture(true);
    this.light = [this.gpu.target(ATLAS, ATLAS, true), this.gpu.target(ATLAS, ATLAS, true)];
    this.calm = this.gpu.target(ATLAS, ATLAS, false);
    canvas.addEventListener("webglcontextlost", this.lost);
    this.go();
  }

  update(scene: MapScene, camera: MapCamera, theme: "dark" | "light", anew = false): void {
    this.wanted = { scene, camera, theme };
    this.anew ||= anew;
    this.owed = true;
    this.go();
  }

  resize(width: number, height: number, dpr: number): void {
    if (this.size.width === width && this.size.height === height && this.size.dpr === dpr) return;
    this.size = { width, height, dpr };
    this.sizeChanged = true;
    this.go();
  }

  pause(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.since = performance.now();
    if (!paused) return this.go();
    clearTimeout(this.timer);
    cancelAnimationFrame(this.frame);
    this.timer = this.frame = 0;
    // (the time until it goes on says nothing about the card)
    if (this.piece) this.gpu.gl.deleteSync(this.piece.fence);
    this.piece = null;
  }

  dispose(): void {
    this.stop();
    this.canvas.removeEventListener("webglcontextlost", this.lost);
    const { gpu } = this;
    gpu.free(...this.light, this.calm, ...(this.sums ?? []), this.shown, this.last, ...this.glows);
    for (const t of [this.boxes, this.nodes]) gpu.gl.deleteTexture(t);
    gpu.dispose();
  }

  private readonly lost = (event: Event) => {
    event.preventDefault();
    this.giveUp("the graphics context was lost");
  };

  private stop(): void {
    this.over = true;
    clearTimeout(this.timer);
    cancelAnimationFrame(this.frame);
  }

  private giveUp(reason: string, passing = false): void {
    if (this.over) return;
    this.stop();
    this.on.unavailable(reason, passing);
  }

  // ---- the clock: one piece of work at a time, and the next only when the card has finished it
  private go(ms = 0): void {
    if (!this.timer && !this.frame && !this.over && !this.paused) this.timer = window.setTimeout(this.step, ms);
  }

  private readonly step = () => {
    this.timer = 0;
    if (this.over || this.gpu.gl.isContextLost()) return;
    try {
      if (!this.gpu.ready()) return this.go(10);
    } catch (error) {
      return this.giveUp(error instanceof Error ? error.message : String(error));
    }
    if (!proven && this.drawn && performance.now() - this.since > FIRST_MS.never)
      return this.giveUp("no picture in time", true);
    if (this.piece && !this.learn(this.piece)) return this.go(1);
    this.judge();
    if (!this.wanted || !this.size.width || !this.size.height) return;
    if (this.wanted === this.drawn && !this.sizeChanged) {
      if (this.work()) this.go(1);
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.over) return;
      this.begin();
      this.go();
    });
  };

  /** Learns from a finished piece how fast the card is; false while it still works on it. */
  private learn(piece: Piece): boolean {
    const { gl } = this.gpu;
    const ms = Math.max(1, performance.now() - piece.began);
    if (piece.fence && gl.clientWaitSync(piece.fence, 0, 0) === gl.TIMEOUT_EXPIRED) return false;
    gl.deleteSync(piece.fence);
    this.piece = null;
    const before = this.speed[piece.kind];
    this.speed[piece.kind] = Math.min(before * 2, before * 0.6 + (piece.points / ms) * 0.4);
    this.measured += ms;
    if (piece.kind === "view") this.viewMs += ms;
    return true;
  }

  /** How long the first picture takes at the speed of now, in milliseconds; light that is there takes none. */
  private firstMs(packed: Packed, pixels: number): number {
    const points = firstPoints(packed, pixels);
    const light = this.lightTurns < LIGHT.first ? points.light / this.speed.light : 0;
    return light + points.view / this.speed.view;
  }

  /** Draws coarser when the first picture would take too long. */
  private judge(): void {
    if (!this.packed || this.measured < 400 || this.paths >= PATHS.first || this.coarser <= 0.5) return;
    const ms = this.firstMs(this.packed, this.canvas.width * this.canvas.height);
    if (ms < FIRST_MS.coarser) return;
    // (in large steps: each one begins the picture anew)
    this.coarser = Math.max(0.5, this.coarser * Math.min(0.7, Math.sqrt(FIRST_MS.coarser / ms)));
    this.measured = 0;
    this.sizeChanged = true;
  }

  /** Draws sharp again when the card was only busy. Far from the limit, so that it does not go back and forth. */
  private recover(): void {
    if (!this.packed || this.coarser === 1) return;
    const pixels = (this.canvas.width * this.canvas.height) / this.coarser ** 2;
    if (this.firstMs(this.packed, pixels) > FIRST_MS.coarser / 2) return;
    this.coarser = 1;
    this.measured = 0;
  }

  // ---- a new scene, camera or size
  private begin(): void {
    const { gpu, wanted: now, drawn: before, size } = this;
    if (!now) return;
    const newLight = before?.scene !== now.scene || before.theme !== now.theme;
    const moved = !newLight && sameEye(before.camera, now.camera);
    if (before) this.keep();
    else this.since = performance.now();
    if (this.anew && this.lastScene !== now.scene) this.forget();
    this.anew = false;
    if (before && before !== now) this.recover();
    this.allocate();
    this.drawn = now;
    this.sizeChanged = false;
    if (newLight) {
      const packed = pack(now.scene, now.theme);
      gpu.setData(this.boxes, packed.boxCount, BOX_ROWS, packed.boxes);
      gpu.setData(this.nodes, Math.max(1, packed.nodeCount), 2, packed.nodes);
      gpu.setFaces(packed.faces);
      gpu.clear(this.light[0]);
      this.packed = packed;
      this.lightTurns = this.smoothed = 0;
    }
    const { part, ...rays } = cameraRays(now.camera, size, this.canvas);
    this.part = part;
    this.rays = rays;
    this.restart();
    this.stand = !this.last ? "none" : moved ? "moved" : "held";
    if (this.last) this.present();
  }

  private allocate(): void {
    const { gpu, canvas, size } = this;
    const pixels = size.width * size.height * size.dpr * size.dpr;
    const scale = size.dpr * Math.min(1, Math.sqrt(MAX_PIXELS / pixels)) * this.coarser;
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    if (!this.sums || canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gpu.free(...(this.sums ?? []), ...this.glows, this.shown);
      this.shown = null;
      this.sums = [gpu.target(width, height, true), gpu.target(width, height, true)];
      this.glows = [4, 4, 16, 16].map((n) => gpu.target(Math.ceil(width / n), Math.ceil(height / n), false));
    }
    if (this.shown) return;
    this.shown = gpu.target(width, height, false);
    this.filled = false;
  }

  /** Keeps what the canvas shows now, to stand in for the next picture; one that was never seen itself is passed over. */
  private keep(): void {
    if (!this.shown || !this.filled || this.borrowed) return;
    this.gpu.free(this.last);
    this.last = this.shown;
    this.lastPart = this.part;
    this.lastScene = this.drawn?.scene ?? null;
    this.shown = null;
  }

  /** Nothing of the pictures until now may stand in for the next one. */
  private forget(): void {
    this.gpu.free(this.last);
    this.last = this.lastScene = null;
    this.filled = false;
  }

  private restart(): void {
    this.paths = this.row = this.viewMs = 0;
    if (this.sums) this.gpu.clear(this.sums[0]);
  }

  // ---- drawing
  /** Brings the picture to the canvas as it is now. */
  private present(): void {
    const { gpu, shown, last, sums, part, stand, paths } = this;
    if (!shown || !sums) return;
    const [near, near2, wide, wide2] = this.glows;
    // The same scene with finished light must not look rougher than the picture it takes the place of.
    const good = paths >= (stand === "held" && !this.owed ? PATHS.show : PATHS.first);
    const mode = !last || stand === "none" || (stand === "held" && good) ? 0 : stand === "held" ? 2 : 1;
    gpu.take("join", {
      picture: sums[0].texture,
      last: (last ?? this.calm).texture,
      part,
      lastPart: this.lastPart,
      mode,
    });
    gpu.draw(shown);
    this.filled = true;
    this.borrowed = mode > 0 && paths < PATHS.show;
    proven ||= good;
    gpu.take("bright", { picture: shown.texture, again: 0 });
    gpu.draw(near);
    gpu.take("bright", { picture: near.texture, again: 1 });
    gpu.draw(wide);
    for (const [a, b] of [
      [near, near2],
      [wide, wide2],
    ]) {
      gpu.take("blur", { picture: a.texture, dir: [1, 0] });
      gpu.draw(b);
      gpu.take("blur", { picture: b.texture, dir: [0, 1] });
      gpu.draw(a);
    }
    gpu.take("final", { picture: shown.texture, near: near.texture, wide: wide.texture, part, lt: this.lamp() });
    gpu.draw(null);
    if (this.owed && (good || mode === 1)) {
      this.owed = false;
      this.on.ready();
    }
  }

  private lamp(): number {
    return this.drawn?.theme === "light" ? 1 : 0;
  }

  /** Gives the card one piece of work; false when the picture is finished. */
  private work(): boolean {
    const { packed, canvas } = this;
    if (!packed) return false;
    const lightGoal = this.paths < PATHS.first ? LIGHT.first : LIGHT.full;
    const kind = this.lightTurns < lightGoal ? "light" : "view";
    if (kind === "view" && this.smoothed !== this.lightTurns) this.smooth(packed);
    if (kind === "view" && this.finished()) return false;
    const [width, height] = kind === "light" ? [ATLAS, packed.atlasRows] : [canvas.width, canvas.height];
    const least = firstPoints(packed, canvas.width * canvas.height)[kind] / MOST_PIECES[kind];
    const enough = Math.max(this.speed[kind] * PIECE_MS, least);
    let points = 0;
    let more = true;
    while (more && points < enough) {
      const until = Math.min(height, this.row + Math.max(4, Math.ceil((enough - points) / width)));
      this.rows(kind, packed, until);
      points += (until - this.row) * width;
      this.row = until % height;
      if (!this.row) more = kind === "light" ? this.turnLight(lightGoal) : this.turnView();
    }
    const { gl } = this.gpu;
    this.piece = { fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), began: performance.now(), kind, points };
    gl.flush();
    return true;
  }

  private finished(): boolean {
    return (
      this.paths >= PATHS.full ||
      (this.paths >= PATHS.least && !this.row && this.viewMs > LONG_MS && this.presented === this.paths)
    );
  }

  private rows(kind: "light" | "view", packed: Packed, until: number): void {
    const { gpu, sums } = this;
    const scene = { boxes: this.boxes, nodes: this.nodes, nodeCount: packed.nodeCount, lt: this.lamp() };
    if (kind === "light") {
      gpu.take("light", { ...scene, before: this.light[0].texture, turn: this.lightTurns });
      gpu.draw(this.light[1], packed.faceVertices, this.row, until);
    } else if (sums) {
      const light = this.calm.texture;
      gpu.take("view", {
        ...scene,
        ...this.rays,
        part: this.part,
        content: packed.content,
        light,
        before: sums[0].texture,
        turn: this.paths,
      });
      gpu.draw(sums[1], 0, this.row, until);
    }
  }

  /** One more ray for each point of light; false when that was the last one for now. */
  private turnLight(goal: number): boolean {
    this.light.reverse();
    return ++this.lightTurns < goal;
  }

  /** One more ray for each point of the picture; false when the canvas shows it. */
  private turnView(): boolean {
    this.sums?.reverse();
    const n = ++this.paths;
    const due =
      n >= PATHS.least
        ? n % PATHS.least === 0
        : n === PATHS.first || n === PATHS.show || (this.stand === "moved" && n % 8 === 0);
    if (!due) return true;
    this.present();
    this.presented = n;
    return false;
  }
  private presented = 0;

  /** Takes the grain out of the light. With the finished light the picture starts once more; the rough one stays until then. */
  private smooth(packed: Packed): void {
    const { gpu } = this;
    gpu.take("smooth", { light: this.light[0].texture, wide: this.lightTurns < LIGHT.full ? 2.2 : 1.3 });
    gpu.draw(this.calm, packed.faceVertices, 0, packed.atlasRows);
    if (this.smoothed) {
      this.keep();
      this.allocate();
      this.restart();
      this.stand = "held";
    }
    this.smoothed = this.lightTurns;
  }
}

/** Starts to compile at once; draws after the first `update` and `resize`. */
export function createMapRenderer(canvas: HTMLCanvasElement, on: MapEvents): MapRenderer {
  const gl = openContext(canvas);
  if (gl) return new CrystalRenderer(canvas, gl, on);
  // Later, because the caller does not hold the renderer yet.
  const timer = setTimeout(() => on.unavailable("no WebGL2 with a graphics card", false));
  return {
    update: () => undefined,
    resize: () => undefined,
    pause: () => undefined,
    dispose: () => clearTimeout(timer),
  };
}
