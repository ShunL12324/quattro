// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";

import type { MapCamera, MapEvents, MapScene } from "./contract";

const mocks = vi.hoisted(() => ({
  breaks: false,
  on: null as MapEvents | null,
  renderer: { update: vi.fn(), resize: vi.fn(), pause: vi.fn(), dispose: vi.fn() },
}));
vi.mock("./context", () => ({ openContext: () => ({}) }));
vi.mock("./render", () => ({
  createMapRenderer: (_: HTMLCanvasElement, on: MapEvents) => {
    if (mocks.breaks) throw new Error("no shader");
    mocks.on = on;
    return mocks.renderer;
  },
}));

const scene = (x = 0): MapScene => ({ tiers: [], tasks: [], routes: [], goal: { x, z: 0, plates: 1, done: 0 } });
const camera = (x = 0): MapCamera => ({
  ...{ position: [0, 9, 9], target: [0, 0, 0], fov: 20 },
  ...{ picture: { width: 300, height: 400 }, view: { x, y: 0, scale: 1 } },
});
const OPENING = { shows: "1:2 true" };
const user = () => ({ ready: vi.fn(), unavailable: vi.fn() });
const start = async () => {
  const { crystalStage } = await import("./stage");
  const stage = crystalStage()!;
  const who = user();
  const place = document.createElement("div");
  stage.show(place, who);
  await vi.dynamicImportSettled();
  return { crystalStage, stage, who, place };
};

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.breaks = false;
});

it("gives way to the plain map when the renderer cannot start", async () => {
  mocks.breaks = true;
  const { crystalStage, who, place } = await start();
  expect(who.unavailable).toHaveBeenCalledOnce();
  expect(place.children).toHaveLength(0);
  expect(crystalStage()).toBeNull();
});

it("begins anew after a start that was only too slow, and not after a real failure", async () => {
  const { crystalStage, stage, who } = await start();
  mocks.on!.unavailable("no picture in time", true);
  expect(who.unavailable).toHaveBeenCalledOnce();
  expect(mocks.renderer.dispose).toHaveBeenCalledOnce();
  const next = crystalStage();
  expect(next).not.toBeNull();
  expect(next).not.toBe(stage);
  await vi.dynamicImportSettled();
  mocks.on!.unavailable("the graphics context was lost", false);
  expect(crystalStage()).toBeNull();
});

it("draws again only when the picture changes", async () => {
  const { stage } = await start();
  const { update } = mocks.renderer;
  stage.update(scene(), camera(), "dark", OPENING);
  stage.update(scene(), camera(), "dark", OPENING);
  expect(update).toHaveBeenCalledTimes(1);
  stage.update(scene(), camera(5), "dark", OPENING);
  stage.update(scene(), camera(5), "light", OPENING);
  stage.update(scene(1), camera(5), "light", OPENING);
  expect(update).toHaveBeenCalledTimes(4);
});

it("rests while nobody sees it, and draws for whoever shows it next", async () => {
  const { stage, who } = await start();
  const { update, pause } = mocks.renderer;
  stage.update(scene(), camera(), "dark", OPENING);
  expect(pause).toHaveBeenLastCalledWith(false);
  stage.leave(who);
  expect(pause).toHaveBeenLastCalledWith(true);
  const next = user();
  stage.show(document.createElement("div"), next);
  expect(pause).toHaveBeenLastCalledWith(false);
  stage.update(scene(), camera(), "dark", OPENING);
  expect(update).toHaveBeenCalledTimes(2);
  mocks.on!.ready();
  expect(next.ready).toHaveBeenCalledOnce();

  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(pause).toHaveBeenLastCalledWith(true);
});

it("says whose picture is there, and draws for each opening, also when two maps look the same", async () => {
  const { stage, who } = await start();
  const { update } = mocks.renderer;
  const [first, other, back] = [{ shows: "1:2 true" }, { shows: "1:3 true" }, { shows: "1:2 true" }];
  for (const opening of [first, other, back]) {
    stage.update(scene(), camera(), "dark", opening);
    expect(update.mock.lastCall![3]).toBe(true);
    mocks.on!.ready();
    expect(who.ready.mock.lastCall![0]).toBe(opening);
  }
  stage.update(scene(), camera(5), "dark", back);
  expect(update.mock.lastCall![3]).toBe(false);
});
