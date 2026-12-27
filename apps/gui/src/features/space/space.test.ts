// @vitest-environment happy-dom
import type * as Three from "three";
import { WebGLRenderTarget } from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { afterEach, beforeEach, expect, it, type Mock, vi } from "vitest";

import { type Calls, mountSpace } from "./space";

const drawer = vi.hoisted(() => ({
  dispose: vi.fn(),
  forceContextLoss: vi.fn(),
  setSize: vi.fn(),
  setViewport: vi.fn(),
  setScissor: vi.fn(),
  setScissorTest: vi.fn(),
}));
const light = vi.hoisted(() => ({ dispose: vi.fn(), fromScene: vi.fn() }));
// (there is no graphics card here: what draws is a stand-in, what is given back is real)
vi.mock("three", async (original) => ({
  ...(await original<typeof Three>()),
  WebGLRenderer: class {
    domElement = document.createElement("canvas");
    dispose = drawer.dispose;
    forceContextLoss = drawer.forceContextLoss;
    renderLists = { dispose: vi.fn() };
    getContext() {
      return { isContextLost: () => false };
    }
    setPixelRatio() {}
    getPixelRatio() {
      return devicePixelRatio;
    }
    setSize = drawer.setSize;
    setViewport = drawer.setViewport;
    setScissor = drawer.setScissor;
    setScissorTest = drawer.setScissorTest;
  },
  PMREMGenerator: class {
    dispose = light.dispose;
    fromScene = light.fromScene;
  },
}));

const calls = { dark: true, home: 1, say: {} } as unknown as Calls;
let host: HTMLElement;
let gone: Mock<() => void>;
let room: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  gone = vi.fn();
  room = vi.spyOn(RoomEnvironment.prototype, "dispose");
  light.fromScene.mockImplementation(() => {
    const target = new WebGLRenderTarget(1, 1);
    target.addEventListener("dispose", gone);
    return target;
  });
});
afterEach(() => vi.restoreAllMocks());

function nothingLeft() {
  expect(drawer.dispose).toHaveBeenCalledTimes(1);
  expect(drawer.forceContextLoss).toHaveBeenCalledTimes(1);
  expect(host.childElementCount).toBe(0);
}

it("gives back the light it reflects, and the room that light was made from", () => {
  const space = mountSpace(host, calls);
  expect(room).toHaveBeenCalledTimes(1);
  expect(light.dispose).toHaveBeenCalledTimes(1);
  expect(gone).not.toHaveBeenCalled();
  space.stop();
  expect(gone).toHaveBeenCalledTimes(1);
  nothingLeft();
});

it("hands the renderer to a replacement panel and releases it if no replacement comes", () => {
  vi.useFakeTimers();
  try {
    const first = mountSpace(host, calls);
    const canvas = host.querySelector(".space-picture");
    expect(canvas).not.toBeNull();
    first.stop(true);
    expect(host.childElementCount).toBe(0);
    const next = mountSpace(host, { ...calls, home: 2 });
    vi.runAllTimers();
    expect(host.querySelector(".space-picture")).toBe(canvas);
    expect(light.fromScene).toHaveBeenCalledTimes(1);
    expect(gone).not.toHaveBeenCalled();
    next.stop(true);
    vi.runAllTimers();
    expect(gone).toHaveBeenCalledTimes(1);
    nothingLeft();
  } finally {
    vi.useRealTimers();
  }
});

it("does not clear the new room when the observer reports the size used on mount", () => {
  let notify!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(onSize: () => void) {
        notify = onSize;
      }
      observe() {}
      disconnect() {}
    },
  );
  try {
    const width = vi.spyOn(host, "clientWidth", "get").mockReturnValue(432);
    vi.spyOn(host, "clientHeight", "get").mockReturnValue(736);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ setTransform: vi.fn() } as never);
    const space = mountSpace(host, calls);
    notify();
    expect(drawer.setSize).toHaveBeenCalledTimes(1);
    expect(drawer.setViewport).toHaveBeenCalledTimes(1);
    width.mockReturnValue(480);
    notify();
    // Stays within the padded backing buffer (no WebGL swapchain reallocation), updating only viewport.
    expect(drawer.setSize).toHaveBeenCalledTimes(1);
    expect(drawer.setViewport).toHaveBeenCalledTimes(2);
    expect(drawer.setViewport).toHaveBeenLastCalledWith(0, expect.any(Number), 480, 736);
    width.mockReturnValue(900);
    notify();
    expect(drawer.setSize).toHaveBeenCalledTimes(2);
    space.stop();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("leaves nothing behind when the light cannot be made", () => {
  light.fromScene.mockImplementation(() => {
    throw new Error("no light");
  });
  expect(() => mountSpace(host, calls)).toThrow("no light");
  expect(room).toHaveBeenCalledTimes(1);
  nothingLeft();
});

it("leaves nothing behind when it fails at its first size", () => {
  vi.spyOn(host, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(host, "clientHeight", "get").mockReturnValue(600);
  const watched = vi.spyOn(ResizeObserver.prototype, "disconnect");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  expect(() => mountSpace(host, calls)).toThrow();
  expect(gone).toHaveBeenCalledTimes(1);
  expect(watched).toHaveBeenCalled();
  nothingLeft();
});
