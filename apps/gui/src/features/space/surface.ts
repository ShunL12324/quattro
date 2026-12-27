// WebGL + 2D overlay backing-buffer management for the 3D space: allocates padded chunked buffers
// so ANGLE/D3D11/WebGL does not reallocate swapchains on every drag pixel or window resize step,
// while clipping to exact DPR-crisp viewport coordinates and reclaiming memory only when greatly
// oversized after a long idle.
import type { WebGLRenderer } from "three";

const BUF_STEP = 256;
const HEADROOM = 128;
const RESIZE_SETTLE_MS = 140;
const SHRINK_IDLE_MS = 1500;
const TINY = 260;

const padded = (n: number) => Math.ceil((n + HEADROOM) / BUF_STEP) * BUF_STEP;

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
