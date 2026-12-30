// Shared lazy WebGL stage for TaskActor canvases: zero per-frame DOM reads, offscreen/hidden/idle/
// reduced-motion pausing, capped resolution and FPS, and clean teardown with static fallback.
import { type ActorBackend, type BackendFactory, createThreeBackend, type RenderableSlot } from "./actor-backend";
import { resolveActorAct, resolveActorFigure } from "./actor-poses";
import type { Act, Pace } from "./figures";
import { faster } from "./figures-poses";

const MAX_DPR = 2;
const MAX_SCALE = 2.5;
/** The largest figure of a map (94 px) at the highest zoom on a 200% display still fits. */
const MAX_BACKING_PX = 512;
const ACTIVE_FRAME_MS = 1000 / 24;
const SLOW_FRAME_MS = 1000 / 16;

export interface ActorSlotOptions {
  figure: string;
  seed?: string;
  act: Act;
  /** They sit on the ground whatever they do. */
  sits?: boolean;
  size: number;
  scale: number;
  animated: boolean;
  turn?: number;
  observerRoot?: Element | null;
}

export interface ActorHandle {
  update(next: ActorSlotOptions): void;
  dispose(): void;
}

/** In quarter steps, always up: a figure drawn smaller than it is shown looks blurred. */
function quantizeScale(scale: number): number {
  const safe = Number.isFinite(scale) ? Math.min(MAX_SCALE, Math.max(1, scale)) : 1;
  return Math.ceil(safe * 4) / 4;
}

function backingSize(cssW: number, cssH: number, dpr: number, scale: number): [number, number] {
  const safeW = Math.max(1, cssW);
  const safeH = Math.max(1, cssH);
  const mult = Math.min(dpr, MAX_DPR) * quantizeScale(scale);
  const rawW = safeW * mult;
  const rawH = safeH * mult;
  const maxDim = Math.max(rawW, rawH);
  const fit = maxDim > MAX_BACKING_PX ? MAX_BACKING_PX / maxDim : 1;
  return [Math.max(1, Math.round(rawW * fit)), Math.max(1, Math.round(rawH * fit))];
}

function readThemeDark(): boolean {
  if (typeof document === "undefined") return true;
  const theme = document.documentElement.dataset.theme;
  return theme !== "paper" && theme !== "light";
}

function readReducedMotion(query: MediaQueryList | null): boolean {
  if (typeof document !== "undefined") {
    const pref = document.documentElement.dataset.motion;
    if (pref === "reduce" || pref === "off") return true;
    if (pref === "full") return false;
  }
  return query?.matches ?? false;
}

function readDpr(): number {
  if (typeof window === "undefined") return 1;
  return Math.min(window.devicePixelRatio || 1, MAX_DPR);
}

function get2dContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    return canvas.getContext("2d");
  } catch {
    return null;
  }
}

interface Slot extends RenderableSlot {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  propSize: number;
  cssW: number;
  cssH: number;
  scale: number;
  inView: boolean;
  observerRoot: Element | null;
}

class ActorStage {
  private backend: ActorBackend;
  private slots = new Map<HTMLCanvasElement, Slot>();
  private nextId = 1;
  private raf = 0;
  private lastDrawMs = 0;
  private pace: Pace = "work";
  private dark = readThemeDark();
  private dpr = readDpr();
  private reducedMotionQuery: MediaQueryList | null = null;
  private reducedMotion = false;
  private hidden = typeof document !== "undefined" ? document.hidden : false;
  private listening = false;
  private themeObserver: MutationObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private ioByRoot = new Map<Element | null, { observer: IntersectionObserver; count: number }>();
  private disposed = false;

  constructor(factory: BackendFactory, onContextLost: () => void) {
    this.backend = factory(onContextLost);
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      this.reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    }
    this.reducedMotion = readReducedMotion(this.reducedMotionQuery);
  }

  private hasTickingSlots(): boolean {
    if (this.hidden || this.reducedMotion || this.disposed) return false;
    for (const s of this.slots.values()) {
      if (s.inView && s.animated) return true;
    }
    return false;
  }

  private syncBackend() {
    // Only in-view slots are kept in People so offscreen actors never advance during People.animate().
    const visible: Slot[] = [];
    for (const s of this.slots.values()) {
      if (s.inView) visible.push(s);
    }
    this.backend.sync(visible, this.dark);
  }

  private blitSlot(slot: Slot) {
    if (slot.canvas.width !== slot.pxW) slot.canvas.width = slot.pxW;
    if (slot.canvas.height !== slot.pxH) slot.canvas.height = slot.pxH;
    if (!this.backend.render(slot)) return;
    slot.ctx.clearRect(0, 0, slot.pxW, slot.pxH);
    slot.ctx.drawImage(this.backend.canvas, 0, 0, slot.pxW, slot.pxH);
  }

  private drawSlots(targets: readonly Slot[], forceStill: boolean) {
    if (this.disposed || targets.length === 0) return;
    const nowSec = performance.now() * 0.001;
    const liveStill = forceStill || this.reducedMotion;
    for (const s of targets) {
      const nextPace = this.backend.stepOne(s.id, s.animated, nowSec, s.animated ? liveStill : true);
      if (s.animated && !liveStill && nextPace) this.pace = faster(this.pace, nextPace);
      this.blitSlot(s);
    }
  }

  private drawVisible(forceStill: boolean) {
    const visible: Slot[] = [];
    for (const s of this.slots.values()) {
      if (s.inView) visible.push(s);
    }
    this.drawSlots(visible, forceStill);
  }

  private onFrame = (nowMs: number) => {
    this.raf = 0;
    if (!this.hasTickingSlots()) return;

    const minInterval = this.pace === "slow" ? SLOW_FRAME_MS : ACTIVE_FRAME_MS;
    if (nowMs - this.lastDrawMs >= minInterval) {
      this.lastDrawMs = nowMs;
      const ticking: Slot[] = [];
      for (const s of this.slots.values()) {
        if (s.inView && s.animated) ticking.push(s);
      }
      if (ticking.length === 0) return;
      this.pace = this.backend.stepLive(nowMs * 0.001, false);
      for (const s of ticking) this.blitSlot(s);
      if (this.pace === false) return;
    }

    if (this.hasTickingSlots()) {
      this.raf = requestAnimationFrame(this.onFrame);
    }
  };

  private ensureLoop() {
    if (this.raf || this.pace === false || !this.hasTickingSlots()) return;
    this.lastDrawMs = performance.now();
    this.raf = requestAnimationFrame(this.onFrame);
  }

  private stopLoop() {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private refreshEnvironment() {
    const nextDark = readThemeDark();
    const nextReduced = readReducedMotion(this.reducedMotionQuery);
    const themeChanged = nextDark !== this.dark;
    const motionChanged = nextReduced !== this.reducedMotion;
    this.dark = nextDark;
    this.reducedMotion = nextReduced;

    if (themeChanged) this.syncBackend();
    if (this.reducedMotion) {
      this.stopLoop();
      if (motionChanged || themeChanged) this.drawVisible(true);
    } else {
      if (motionChanged || themeChanged) this.drawVisible(false);
      this.ensureLoop();
    }
  }

  private onVisibilityChange = () => {
    this.hidden = typeof document !== "undefined" ? document.hidden : false;
    if (this.hidden) {
      this.stopLoop();
    } else {
      this.drawVisible(this.reducedMotion);
      this.ensureLoop();
    }
  };

  private onReducedMotionChange = () => {
    this.refreshEnvironment();
  };

  private onWindowResize = () => {
    const nextDpr = readDpr();
    if (nextDpr === this.dpr) return;
    this.dpr = nextDpr;
    const changed: Slot[] = [];
    for (const s of this.slots.values()) {
      const [pxW, pxH] = backingSize(s.cssW, s.cssH, this.dpr, s.scale);
      if (pxW !== s.pxW || pxH !== s.pxH) {
        s.pxW = pxW;
        s.pxH = pxH;
        if (s.inView) changed.push(s);
      }
    }
    if (changed.length && !this.hidden) this.drawSlots(changed, this.reducedMotion);
  };

  private handleResizeEntries(entries: readonly ResizeObserverEntry[]) {
    const resized: Slot[] = [];
    for (const entry of entries) {
      if (!entry.contentRect) continue;
      const slot = this.slots.get(entry.target as HTMLCanvasElement);
      if (!slot) continue;
      const w = Math.round(entry.contentRect.width);
      const h = Math.round(entry.contentRect.height);
      if (w <= 0 || h <= 0) continue;
      if (w === slot.cssW && h === slot.cssH) continue;
      slot.cssW = w;
      slot.cssH = h;
      const [pxW, pxH] = backingSize(w, h, this.dpr, slot.scale);
      if (pxW !== slot.pxW || pxH !== slot.pxH) {
        slot.pxW = pxW;
        slot.pxH = pxH;
        if (slot.inView) resized.push(slot);
      }
    }
    if (resized.length && !this.hidden) this.drawSlots(resized, this.reducedMotion);
  }

  private attachGlobalListeners() {
    if (this.listening || typeof document === "undefined") return;
    this.listening = true;
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    if (typeof window !== "undefined") window.addEventListener("resize", this.onWindowResize);
    this.reducedMotionQuery?.addEventListener("change", this.onReducedMotionChange);
    if (typeof MutationObserver !== "undefined") {
      this.themeObserver = new MutationObserver(() => this.refreshEnvironment());
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme", "data-motion"],
      });
    }
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver((entries) => this.handleResizeEntries(entries));
    }
  }

  private detachGlobalListeners() {
    if (!this.listening || typeof document === "undefined") return;
    this.listening = false;
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    if (typeof window !== "undefined") window.removeEventListener("resize", this.onWindowResize);
    this.reducedMotionQuery?.removeEventListener("change", this.onReducedMotionChange);
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    for (const entry of this.ioByRoot.values()) entry.observer.disconnect();
    this.ioByRoot.clear();
  }

  private observeIntersection(canvas: HTMLCanvasElement, root: Element | null) {
    if (typeof IntersectionObserver === "undefined") return;
    let bucket = this.ioByRoot.get(root);
    if (!bucket) {
      const observer = new IntersectionObserver(
        (entries) => {
          const entered: Slot[] = [];
          let visibilityChanged = false;
          for (const entry of entries) {
            const slot = this.slots.get(entry.target as HTMLCanvasElement);
            if (!slot) continue;
            const nextInView = entry.isIntersecting;
            if (nextInView === slot.inView) continue;
            slot.inView = nextInView;
            visibilityChanged = true;
            if (nextInView) entered.push(slot);
          }
          if (visibilityChanged) this.syncBackend();
          if (entered.length && !this.hidden) this.drawSlots(entered, this.reducedMotion);
          if (this.hasTickingSlots()) this.ensureLoop();
          else this.stopLoop();
        },
        { root, threshold: 0 },
      );
      bucket = { observer, count: 0 };
      this.ioByRoot.set(root, bucket);
    }
    bucket.count++;
    bucket.observer.observe(canvas);
  }

  private unobserveIntersection(canvas: HTMLCanvasElement, root: Element | null) {
    const bucket = this.ioByRoot.get(root);
    if (!bucket) return;
    bucket.observer.unobserve(canvas);
    bucket.count--;
    if (bucket.count <= 0) {
      bucket.observer.disconnect();
      this.ioByRoot.delete(root);
    }
  }

  private updateSlot(slot: Slot, next: ActorSlotOptions) {
    const nextFigure = resolveActorFigure(next.figure, next.seed);
    const nextAct = resolveActorAct(next.act);
    const nextSize = Math.max(1, Math.round(next.size || 48));
    const nextScale = quantizeScale(next.scale);
    const nextRoot = next.observerRoot ?? null;
    const cssW = nextSize !== slot.propSize ? nextSize : slot.cssW;
    const cssH = nextSize !== slot.propSize ? nextSize : slot.cssH;
    const [nextPxW, nextPxH] = backingSize(cssW, cssH, this.dpr, nextScale);

    const modelChanged =
      nextFigure !== slot.figure ||
      nextAct !== slot.act ||
      next.sits !== slot.sits ||
      next.turn !== slot.turn ||
      next.animated !== slot.animated;
    const sizeChanged = nextPxW !== slot.pxW || nextPxH !== slot.pxH;

    slot.figure = nextFigure;
    slot.act = nextAct;
    slot.sits = next.sits;
    slot.turn = next.turn;
    slot.animated = next.animated;
    slot.propSize = nextSize;
    slot.cssW = cssW;
    slot.cssH = cssH;
    slot.scale = nextScale;
    slot.pxW = nextPxW;
    slot.pxH = nextPxH;

    if (nextRoot !== slot.observerRoot) {
      this.unobserveIntersection(slot.canvas, slot.observerRoot);
      slot.observerRoot = nextRoot;
      this.observeIntersection(slot.canvas, nextRoot);
    }

    if (modelChanged && slot.inView) this.syncBackend();
    if ((modelChanged || sizeChanged) && slot.inView && !this.hidden) {
      this.drawSlots([slot], this.reducedMotion);
    }
    if (this.hasTickingSlots()) this.ensureLoop();
    else this.stopLoop();
  }

  register(canvas: HTMLCanvasElement, opts: ActorSlotOptions): ActorHandle | null {
    const ctx = get2dContext(canvas);
    if (!ctx) return null;

    const cssSize = Math.max(1, Math.round(opts.size || 48));
    const scale = quantizeScale(opts.scale);
    const [pxW, pxH] = backingSize(cssSize, cssSize, this.dpr, scale);
    const seq = this.nextId++;
    const root = opts.observerRoot ?? null;
    const slot: Slot = {
      id: `actor-${seq}`,
      canvas,
      ctx,
      figure: resolveActorFigure(opts.figure, opts.seed),
      act: resolveActorAct(opts.act),
      sits: opts.sits,
      turn: opts.turn,
      animated: opts.animated,
      propSize: cssSize,
      cssW: cssSize,
      cssH: cssSize,
      scale,
      pxW,
      pxH,
      inView: true,
      observerRoot: root,
    };

    this.slots.set(canvas, slot);
    this.attachGlobalListeners();
    this.resizeObserver?.observe(canvas);
    this.observeIntersection(canvas, root);
    this.syncBackend();

    // Draw frame 0 synchronously so cards never flash blank on mount.
    this.drawSlots([slot], this.reducedMotion);
    if (this.hasTickingSlots()) this.ensureLoop();

    let released = false;
    return {
      update: (next) => {
        if (released || this.disposed || this.slots.get(canvas) !== slot) return;
        this.updateSlot(slot, next);
      },
      dispose: () => {
        if (released) return;
        released = true;
        if (this.slots.get(canvas) === slot) {
          const wasInView = slot.inView;
          this.slots.delete(canvas);
          this.resizeObserver?.unobserve(canvas);
          this.unobserveIntersection(canvas, slot.observerRoot);
          if (!this.disposed && wasInView) this.syncBackend();
        }
        if (!this.hasTickingSlots()) this.stopLoop();
        if (this.slots.size === 0) scheduleIdleDispose();
      },
    };
  }

  get slotCount(): number {
    return this.slots.size;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopLoop();
    this.detachGlobalListeners();
    this.slots.clear();
    this.backend.dispose();
  }
}

let sharedStage: ActorStage | null = null;
let backendFactory: BackendFactory = createThreeBackend;
let webglAvailable = true;
let disposeScheduled = false;
const availabilityListeners = new Set<() => void>();

function markUnavailable() {
  if (!webglAvailable) return;
  webglAvailable = false;
  if (sharedStage) {
    sharedStage.dispose();
    sharedStage = null;
  }
  for (const listener of availabilityListeners) listener();
}

function scheduleIdleDispose() {
  if (disposeScheduled) return;
  disposeScheduled = true;
  // Release the shared WebGL context right after the current commit finishes unless another actor mounted.
  queueMicrotask(() => {
    disposeScheduled = false;
    if (sharedStage && sharedStage.slotCount === 0) {
      sharedStage.dispose();
      sharedStage = null;
    }
  });
}

function getStage(): ActorStage | null {
  if (!webglAvailable) return null;
  if (sharedStage) return sharedStage;
  try {
    sharedStage = new ActorStage(backendFactory, markUnavailable);
    return sharedStage;
  } catch {
    markUnavailable();
    return null;
  }
}

/** Subscribe to shared WebGL availability so TaskActor flips cleanly to static fallback on failure or context loss. */
export function subscribeActorWebGL(listener: () => void): () => void {
  availabilityListeners.add(listener);
  return () => {
    availabilityListeners.delete(listener);
  };
}

export function isActorWebGLAvailable(): boolean {
  return webglAvailable;
}

/** Register a TaskActor canvas with the lazy shared WebGL stage. Returns null when fallback should be used. */
export function registerActorCanvas(canvas: HTMLCanvasElement, opts: ActorSlotOptions): ActorHandle | null {
  const stage = getStage();
  if (!stage) return null;
  const handle = stage.register(canvas, opts);
  if (!handle) {
    markUnavailable();
    return null;
  }
  return handle;
}

/** Test-only helper to inject a mock backend or force clean teardown between test cases. */
export function resetActorStageForTest(customFactory?: BackendFactory) {
  if (sharedStage) {
    sharedStage.dispose();
    sharedStage = null;
  }
  backendFactory = customFactory ?? createThreeBackend;
  webglAvailable = true;
  disposeScheduled = false;
}
