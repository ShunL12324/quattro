import { type Form } from "./avatar.tsx";
import { lampSize, makeLamp } from "./shader.ts";

const maxMoving = 12;
const hz = 24;
type Portrait = { form: Form; size: number; ctx?: CanvasRenderingContext2D; texture?: WebGLTexture };
const portraits = new Map<HTMLCanvasElement, Portrait>();
const visible = new Set<HTMLCanvasElement>();
const moving = new Set<HTMLCanvasElement>();
let observer: IntersectionObserver | undefined;
let reduce: MediaQueryList;
let lamp: ReturnType<typeof makeLamp> | undefined;
let frame = 0;
let last = -1;

function stop(canvas: HTMLCanvasElement) {
  moving.delete(canvas);
  delete canvas.dataset.moving;
}
function fallback() {
  lamp = null;
  sync();
}

function draw(now: number) {
  const step = Math.floor((now * hz) / 1000);
  if (step !== last) {
    last = step;
    for (const canvas of moving) {
      const portrait = portraits.get(canvas);
      if (!portrait?.ctx || !portrait.texture || !lamp) continue;
      // as many as the screen has, also after a move to another one
      const pixels = Math.min(lampSize, Math.round(portrait.size * devicePixelRatio));
      if (canvas.width !== pixels) canvas.width = canvas.height = pixels;
      lamp.draw(portrait.ctx, portrait.texture, portrait.form, now);
      if (!canvas.dataset.moving) canvas.dataset.moving = "true";
    }
  }
  if (moving.size) frame = requestAnimationFrame(draw);
}

// Allocate GPU resources only after a working portrait enters the viewport.
// A failed decode leaves its still in place. No callbacks run while all are loading.
function start(canvas: HTMLCanvasElement) {
  const entry = portraits.get(canvas)!;
  if (entry.texture) return;
  const renderer = lamp;
  renderer?.texture(entry.form).then((texture) => {
    if (!texture || !moving.has(canvas) || portraits.get(canvas) !== entry) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    entry.ctx = ctx;
    entry.texture = texture;
    if (!frame) frame = requestAnimationFrame(draw);
  });
}

function sync() {
  cancelAnimationFrame(frame);
  frame = 0;
  const allowed = visible.size && !document.hidden && !reduce.matches;
  if (allowed && lamp === undefined) {
    try {
      lamp = makeLamp(fallback);
    } catch {
      lamp = null;
    }
  }
  for (const canvas of moving) {
    if (!allowed || !lamp || !visible.has(canvas)) stop(canvas);
  }
  if (!allowed || !lamp) return;
  for (const canvas of visible) {
    if (moving.size === maxMoving) break;
    if (moving.has(canvas)) continue;
    moving.add(canvas);
    start(canvas);
  }
  for (const canvas of moving) {
    if (portraits.get(canvas)?.texture) {
      frame = requestAnimationFrame(draw);
      break;
    }
  }
}

export function watchLight(canvas: HTMLCanvasElement, form: Form, size: number) {
  if (typeof IntersectionObserver === "undefined" || typeof matchMedia === "undefined") return;
  if (!observer) {
    reduce = matchMedia("(prefers-reduced-motion: reduce)");
    reduce.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const target = e.target as HTMLCanvasElement;
          if (e.isIntersecting && e.intersectionRatio > 0 && portraits.has(target)) visible.add(target);
          else visible.delete(target);
        }
        sync();
      },
      { threshold: 0.01 },
    );
  }
  portraits.set(canvas, { form, size });
  observer.observe(canvas);
  return () => {
    observer?.unobserve(canvas);
    visible.delete(canvas);
    portraits.delete(canvas);
    stop(canvas);
    sync();
    if (!portraits.size) {
      observer?.disconnect();
      observer = undefined;
      reduce.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    }
  };
}
