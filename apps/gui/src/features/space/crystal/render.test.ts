// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { MapCamera, MapScene } from "./contract";

/** A graphics card that draws `speed` points each millisecond, after the `wait` for what others draw. */
const card = vi.hoisted(() => ({ speed: 20_000, wait: 0, points: 0 }));
vi.mock("./context", () => ({
  openContext: () => {
    const calls: Record<string, unknown> = {
      getExtension: () => null,
      getProgramParameter: (_: unknown, what: string) => (what === "ACTIVE_UNIFORMS" ? 0 : true),
      isContextLost: () => false,
      scissor: (_x: number, _y: number, width: number, height: number) => void (card.points += width * height),
      fenceSync: () => {
        const until = performance.now() + card.wait + card.points / card.speed;
        card.points = 0;
        return { until };
      },
      clientWaitSync: (fence: { until: number }) => (performance.now() < fence.until ? "TIMEOUT_EXPIRED" : "DONE"),
    };
    return new Proxy(calls, { get: (_, key: string) => calls[key] ?? (/^[A-Z]/.test(key) ? key : () => ({})) });
  },
}));

const scene = (): MapScene => ({ tiers: [], tasks: [], routes: [], goal: { x: 0, z: 0, plates: 2, done: 1 } });
const camera: MapCamera = {
  ...{ position: [0, 9, 9], target: [0, 0, 0], fov: 20 },
  ...{ picture: { width: 300, height: 400 }, view: { x: 0, y: 0, scale: 1 } },
};
/** How each picture from now on comes to the canvas: `mode` 0 is by itself, else `last` stands in. */
const watch = async () => {
  const { Gpu } = await import("./gpu");
  const joins: { mode: number; last: unknown }[] = [];
  const take = Gpu.prototype.take;
  vi.spyOn(Gpu.prototype, "take").mockImplementation(function (this: InstanceType<typeof Gpu>, name, values) {
    if (name === "join") joins.push(values as unknown as (typeof joins)[number]);
    return take.call(this, name, values);
  });
  return joins;
};
const start = async () => {
  const { createMapRenderer } = await import("./render");
  const canvas = document.createElement("canvas");
  const on = { ready: vi.fn(), unavailable: vi.fn() };
  const map = createMapRenderer(canvas, on);
  map.resize(300, 400, 1);
  map.update(scene(), camera, "dark");
  return { map, on, canvas };
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  Object.assign(card, { wait: 0, points: 0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("gives way for now when a busy computer has no first picture in time", async () => {
  card.wait = 3000;
  const { on } = await start();
  await vi.advanceTimersByTimeAsync(7000);
  expect(on.unavailable).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  expect(on.ready).not.toHaveBeenCalled();
  expect(on.unavailable).toHaveBeenCalledExactlyOnceWith("no picture in time", true);
});

it("has its first picture in time when every piece of work waits for others", async () => {
  for (const wait of [10, 20, 30, 40]) {
    vi.resetModules();
    card.wait = wait;
    const { on } = await start();
    await vi.advanceTimersByTimeAsync(7900);
    expect(on.ready, `${wait} ms`).toHaveBeenCalledOnce();
    expect(on.unavailable).not.toHaveBeenCalled();
  }
});

it("does not count the time in which nobody sees it", async () => {
  card.wait = 3000;
  const { map, on } = await start();
  await vi.advanceTimersByTimeAsync(5000);
  map.pause(true);
  await vi.advanceTimersByTimeAsync(60_000);
  map.pause(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(on.unavailable).not.toHaveBeenCalled();
});

it("waits for a busy computer once it has drawn a picture, and is sharp again afterwards", async () => {
  const { map, on, canvas } = await start();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(on.ready).toHaveBeenCalledOnce();
  card.wait = 3000;
  map.update(scene(), camera, "dark");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(canvas.width).toBeLessThan(300);
  card.wait = 0;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(on.ready).toHaveBeenCalledTimes(2);
  map.update(scene(), camera, "dark");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(canvas.width).toBe(300);
  expect(on.ready).toHaveBeenCalledTimes(3);
  expect(on.unavailable).not.toHaveBeenCalled();
});

it("is over for good when the graphics context is lost", async () => {
  const { on, canvas } = await start();
  canvas.dispatchEvent(new Event("webglcontextlost"));
  expect(on.unavailable).toHaveBeenCalledExactlyOnceWith("the graphics context was lost", false);
});

it("never lets the picture of another map stand in, also when the view moves at once", async () => {
  const { map, on } = await start();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(on.ready).toHaveBeenCalledTimes(1);
  const joins = await watch();
  const other = scene();
  const moved = (x: number) => ({ ...camera, view: { x, y: 0, scale: 1 } });
  card.wait = 200;
  map.update(other, camera, "dark", true);
  for (let x = 1; x <= 5; x++) {
    await vi.advanceTimersByTimeAsync(100);
    map.update(other, moved(x), "dark");
  }
  await vi.advanceTimersByTimeAsync(100);
  expect(on.ready).toHaveBeenCalledTimes(1);
  expect(joins.filter(({ mode }) => mode)).toEqual([]);
  card.wait = 0;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(on.ready).toHaveBeenCalledTimes(2);

  // (its own picture may: it only moves)
  card.wait = 200;
  map.update(other, moved(9), "dark", true);
  await vi.advanceTimersByTimeAsync(100);
  expect(on.ready).toHaveBeenCalledTimes(3);
});

it("does not go back to the picture before a change once the new one was seen", async () => {
  const { map, on } = await start();
  await vi.advanceTimersByTimeAsync(10_000);
  const joins = await watch();
  map.update(scene(), camera, "dark");
  while (on.ready.mock.calls.length < 2) await vi.advanceTimersByTimeAsync(5);
  const old = joins[0].last;
  expect(joins[0].mode).toBe(2);
  joins.length = 0;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(joins.some(({ mode }) => mode)).toBe(true);
  expect(joins.filter(({ mode, last }) => mode && last === old)).toEqual([]);
});
