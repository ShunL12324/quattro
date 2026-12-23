import { afterEach, expect, it, vi } from "vitest";

import { makeLamp } from "./shader.ts";

vi.mock("./shader.ts", () => ({ lampSize: 192, makeLamp: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.clearAllMocks();
});

async function rig() {
  const media = Object.assign(new EventTarget(), { matches: false });
  let changed: (entries: Partial<IntersectionObserverEntry>[]) => void;
  const pending = new Map<number, FrameRequestCallback>();
  let token = 0;
  vi.stubGlobal("matchMedia", () => media);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: typeof changed) {
        changed = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    pending.set(++token, cb);
    return token;
  });
  vi.stubGlobal("cancelAnimationFrame", (n: number) => pending.delete(n));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
  const { watchLight } = await import("./light.ts");
  const canvases = Array.from({ length: 14 }, () => document.createElement("canvas"));
  const remove = canvases.map((el) => watchLight(el, "coil", 36));
  return {
    canvases,
    pending,
    async show(visible: HTMLCanvasElement[]) {
      changed(
        canvases.map((target) => ({
          target,
          isIntersecting: visible.includes(target),
          intersectionRatio: visible.includes(target) ? 1 : 0,
        })),
      );
      await Promise.resolve();
    },
    reduce(value: boolean) {
      media.matches = value;
      media.dispatchEvent(new Event("change"));
    },
    frame(now: number) {
      const callbacks = [...pending.values()];
      pending.clear();
      callbacks.forEach((cb) => cb(now));
    },
    stop() {
      remove.forEach((fn) => fn?.());
    },
  };
}

it("shares a single light at 24 Hz and hands a slot to the next visible portrait", async () => {
  const draw = vi.fn();
  vi.mocked(makeLamp).mockReturnValue({ draw, texture: async () => ({}) as WebGLTexture });
  const r = await rig();
  const moving = () => r.canvases.filter((el) => el.dataset.moving);
  expect(makeLamp).not.toHaveBeenCalled();
  r.reduce(true);
  await r.show(r.canvases);
  expect(makeLamp).not.toHaveBeenCalled();
  r.reduce(false);
  await Promise.resolve();
  expect(makeLamp).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 165; i++) r.frame((i * 1000) / 165);
  expect(draw).toHaveBeenCalledTimes(24 * 12);
  expect(moving()).toEqual(r.canvases.slice(0, 12));
  expect(r.canvases[0].width).toBe(36);
  await r.show(r.canvases.slice(1));
  r.frame(1000);
  expect(moving()).toEqual(r.canvases.slice(1, 13));
  r.reduce(true);
  expect(moving()).toHaveLength(0);
  expect(r.pending.size).toBe(0);
  r.reduce(false);
  r.frame(1100);
  expect(moving()).toHaveLength(12);
  vi.mocked(makeLamp).mock.calls[0][0]();
  expect(moving()).toHaveLength(0);
  expect(r.pending.size).toBe(0);
  r.stop();
});

it("keeps stills and never schedules another frame when WebGL creation throws", async () => {
  vi.mocked(makeLamp).mockImplementation(() => {
    throw new Error("unavailable");
  });
  const r = await rig();
  await r.show(r.canvases);
  await r.show([]);
  await r.show(r.canvases);
  expect(makeLamp).toHaveBeenCalledTimes(1);
  expect(r.pending.size).toBe(0);
  r.stop();
});

it("ignores a texture that finishes loading after unmount", async () => {
  let finish!: (texture: WebGLTexture) => void;
  const texture = new Promise<WebGLTexture>((resolve) => {
    finish = resolve;
  });
  vi.mocked(makeLamp).mockReturnValue({ draw: vi.fn(), texture: () => texture });
  const r = await rig();
  await r.show(r.canvases);
  r.stop();
  finish({} as WebGLTexture);
  await texture;
  expect(r.pending.size).toBe(0);
});
