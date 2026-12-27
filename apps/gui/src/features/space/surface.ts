// WebGL + 2D overlay backing-buffer management for the 3D space: allocates padded chunked buffers
// so ANGLE/D3D11/WebGL does not reallocate swapchains on every drag pixel or window resize step,
// while clipping to exact DPR-crisp viewport coordinates and reclaiming memory only when greatly
// oversized after a long idle.
import { Color, DirectionalLight, HemisphereLight, Scene, WebGLRenderer } from "three";

import { type Eye, fit } from "./camera";
import { reflections } from "./glass";
import { LARGEST, MARGIN } from "./plan";
import { releasePlates } from "./route";
import { world } from "./shaders";
import type { Thread } from "./things";

// A change of project replaces the panel in the same React commit. Keep just
// the drawing surface and its lighting available for the incoming room.
export interface Stage {
  renderer: WebGLRenderer;
  env: ReturnType<typeof reflections>;
}
let spare: Stage | undefined;
function disposeStage({ renderer, env }: Stage) {
  env.dispose();
  releasePlates();
  renderer.dispose();
  renderer.forceContextLoss();
}
export function takeStage(): Stage {
  const saved = spare;
  spare = undefined;
  if (saved) {
    if (!saved.renderer.getContext().isContextLost()) return saved;
    disposeStage(saved);
  }
  const renderer = new WebGLRenderer({ antialias: true });
  try {
    return { renderer, env: reflections(renderer) };
  } catch (e) {
    renderer.dispose();
    renderer.forceContextLoss();
    throw e;
  }
}
export function releaseStage(stage: Stage, switching: boolean, releaseMeshes: () => void) {
  if (!switching || spare) {
    releaseMeshes();
    return disposeStage(stage);
  }
  spare = stage;
  // Let a synchronous replacement reuse the shader programs before the
  // outgoing meshes give up their references to them.
  setTimeout(() => {
    releaseMeshes();
    if (spare !== stage) return;
    spare = undefined;
    disposeStage(stage);
  }, 0);
}

const BUF_STEP = 256;
const HEADROOM = 128;
const RESIZE_SETTLE_MS = 140;
const SHRINK_IDLE_MS = 1500;
const TINY = 260;

const padded = (n: number) => Math.ceil((n + HEADROOM) / BUF_STEP) * BUF_STEP;

export function createScene() {
  const scene = new Scene();
  const [sky, sun] = [new HemisphereLight("#fff", "#777"), new DirectionalLight("#fff")];
  sun.position.set(-420, 900, 260);
  const ground = world();
  const far = new Color();
  scene.background = far;
  scene.add(sky, sun, sun.target, ground);
  return { scene, sky, sun, ground, far };
}

export function fitZone(
  probe: Eye,
  h: Thread,
  edge: { top: number; low: number } | undefined,
  size: { w: number; h: number },
) {
  if (!edge) return;
  const { k, x, z } = h.to;
  const { plan } = h.plot;
  // (a low panel shows from what there is to do now to the goal)
  const d = plan.low ? plan.front + plan.d / 2 : plan.d;
  const at = { x, z: z + ((d - plan.d) / 2) * k, w: plan.w * k, d: d * k };
  h.fit = fit(probe, [at], size, Math.log(LARGEST / k), [MARGIN, edge.top, MARGIN, edge.low]);
}

export class Surface {
  private buf = { w: 0, h: 0, ratio: 0 };
  private timer = 0;
  private shrinkTimer = 0;
  private lastTinyH = 0;
  readonly settled = { w: 0, h: 0 };

  constructor(
    private renderer: WebGLRenderer,
    private lines: HTMLCanvasElement,
    private pen: CanvasRenderingContext2D,
  ) {}

  get exact(): boolean {
    return this.timer === 0;
  }

  matches(w: number, h: number, ratio: number): boolean {
    return ratio === this.buf.ratio && w <= this.buf.w && h <= this.buf.h;
  }

  /** Ensures backing buffers cover (w, h) with chunked headroom and clips to exact DPR viewport. */
  fit(w: number, h: number, ratio: number, onShrink?: () => void) {
    this.cancelShrink();
    if (w > this.buf.w || h > this.buf.h || ratio !== this.buf.ratio) {
      this.resizeBuffers(padded(w), padded(h), ratio);
    }
    this.viewport(w, h);
    if (onShrink && (this.buf.w > w + BUF_STEP * 2 || this.buf.h > h + BUF_STEP * 2)) {
      this.shrinkTimer = window.setTimeout(() => {
        this.shrinkTimer = 0;
        if (this.timer) return;
        this.resizeBuffers(padded(w), padded(h), ratio);
        this.viewport(w, h);
        onShrink();
      }, SHRINK_IDLE_MS);
    }
  }

  schedule(fn: () => void) {
    this.cancelSettle();
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      fn();
    }, RESIZE_SETTLE_MS);
  }

  cancel() {
    this.cancelSettle();
    this.cancelShrink();
  }

  private cancelSettle() {
    if (!this.timer) return;
    window.clearTimeout(this.timer);
    this.timer = 0;
  }

  private cancelShrink() {
    if (!this.shrinkTimer) return;
    window.clearTimeout(this.shrinkTimer);
    this.shrinkTimer = 0;
  }

  private resizeBuffers(bw: number, bh: number, ratio: number) {
    this.buf = { w: bw, h: bh, ratio };
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(bw, bh);
    this.lines.width = Math.round(bw * ratio);
    this.lines.height = Math.round(bh * ratio);
    this.lines.style.width = `${bw}px`;
    this.lines.style.height = `${bh}px`;
    this.pen.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  private viewport(w: number, h: number) {
    if (h < TINY) {
      if (this.lastTinyH !== h) {
        this.lastTinyH = h;
        const px = `${h}px`;
        this.renderer.domElement.style.setProperty("--space-h", px);
        this.lines.style.setProperty("--space-h", px);
      }
    } else if (this.lastTinyH) {
      this.lastTinyH = 0;
      this.renderer.domElement.style.removeProperty("--space-h");
      this.lines.style.removeProperty("--space-h");
    }
    if (w === this.buf.w && h === this.buf.h) {
      this.renderer.setScissorTest(false);
      this.renderer.setViewport(0, 0, w, h);
      return;
    }
    this.renderer.setViewport(0, this.buf.h - h, w, h);
    this.renderer.setScissor(0, this.buf.h - h, w, h);
    this.renderer.setScissorTest(true);
  }
}
