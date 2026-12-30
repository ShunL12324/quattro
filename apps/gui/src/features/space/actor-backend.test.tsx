// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type Mesh, type Object3D, type PerspectiveCamera, type Scene, type SkinnedMesh } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { type ActorRendererLike, createThreeBackend, type RenderableSlot } from "./actor-backend";
import { framingForAct } from "./actor-poses";
import { resetActorStageForTest } from "./actor-stage";
import { People } from "./figures";
import { TaskActor } from "./TaskActor";

const TAN_HALF_FOV = Math.tan((22 * Math.PI) / 360);
const ELEVATION = 0.27;

interface RenderSnapshot {
  visibleMeshes: Mesh[];
  width: number;
  height: number;
  aspect: number;
  camX: number;
  camY: number;
  camZ: number;
}

function collectVisibleMeshes(root: Object3D): Mesh[] {
  const out: Mesh[] = [];
  const walk = (node: Object3D) => {
    if (!node.visible) return;
    if ((node as Mesh).isMesh) out.push(node as Mesh);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

function makeFakeThreeRenderer(options?: { throwOnRender?: boolean }) {
  const domElement = document.createElement("canvas");
  const snapshots: RenderSnapshot[] = [];
  const setSizeCalls: [number, number, boolean | undefined][] = [];
  let disposed = 0;
  let forceLost = 0;
  let width = 0;
  let height = 0;

  const renderer: ActorRendererLike = {
    domElement,
    setClearColor() {
      // noop
    },
    setPixelRatio() {
      // noop
    },
    setSize(w, h, updateStyle) {
      width = w;
      height = h;
      domElement.width = w;
      domElement.height = h;
      setSizeCalls.push([w, h, updateStyle]);
    },
    render(scene: Scene, camera: PerspectiveCamera) {
      snapshots.push({
        visibleMeshes: collectVisibleMeshes(scene),
        width,
        height,
        aspect: camera.aspect,
        camX: camera.position.x,
        camY: camera.position.y,
        camZ: camera.position.z,
      });
      if (options?.throwOnRender) throw new Error("render boom");
    },
    dispose() {
      disposed++;
    },
    forceContextLoss() {
      forceLost++;
      domElement.dispatchEvent(new Event("webglcontextlost"));
    },
  };

  return {
    renderer,
    snapshots,
    setSizeCalls,
    get disposed() {
      return disposed;
    },
    get forceLost() {
      return forceLost;
    },
  };
}

describe("createThreeBackend isolation, framing, scaling, and disposal", () => {
  it("isolates strictly one character mesh per render across 9 live + 3 still actors (O(N), never N^2)", () => {
    const fake = makeFakeThreeRenderer();
    const onLost = vi.fn();
    const backend = createThreeBackend(onLost, () => fake.renderer);

    const liveSlots: RenderableSlot[] = Array.from({ length: 9 }, (_, i) => ({
      id: `live-${i}`,
      figure: i % 3 === 0 ? "xiaoyu" : i % 3 === 1 ? "fang" : "hao",
      act: i % 3 === 0 ? "ask" : i % 3 === 1 ? "write" : "stuck",
      animated: true,
      pxW: 92,
      pxH: 92,
    }));
    const stillSlots: RenderableSlot[] = Array.from({ length: 3 }, (_, i) => ({
      id: `still-${i}`,
      figure: "jun",
      act: "wait",
      animated: false,
      pxW: 92,
      pxH: 92,
    }));

    backend.sync([...liveSlots, ...stillSlots], true);
    backend.stepLive(0, false);
    for (const s of stillSlots) backend.stepOne(s.id, false, 0, true);

    const renderedMeshes = new Set<Mesh>();
    for (const s of [...liveSlots, ...stillSlots]) {
      expect(backend.render(s)).toBe(true);
    }

    // Exactly 12 renders, each with strictly 1 visible SkinnedMesh (never 9 live meshes or foot shadows).
    expect(fake.snapshots.length).toBe(12);
    for (const snap of fake.snapshots) {
      expect(snap.visibleMeshes.length).toBe(1);
      const mesh = snap.visibleMeshes[0] as SkinnedMesh;
      expect(mesh.isSkinnedMesh).toBe(true);
      expect(mesh.position.x).toBe(0);
      expect(mesh.position.y).toBe(0);
      expect(mesh.position.z).toBe(0);
      renderedMeshes.add(mesh);
    }
    // Every character got its own distinct mesh, and none leaked visible after render().
    expect(renderedMeshes.size).toBe(12);
    for (const mesh of renderedMeshes) expect(mesh.visible).toBe(false);

    // Unknown/pruned slot returns false without invoking renderer.render().
    expect(backend.render({ id: "missing", figure: "fang", act: "write", animated: true, pxW: 48, pxH: 48 })).toBe(
      false,
    );
    expect(fake.snapshots.length).toBe(12);

    backend.dispose();
  });

  it("restores mesh visibility even if renderer.render throws and releases context cleanly on dispose", () => {
    const fake = makeFakeThreeRenderer({ throwOnRender: true });
    const onLost = vi.fn();
    const backend = createThreeBackend(onLost, () => fake.renderer);

    const slot: RenderableSlot = { id: "a", figure: "xiaoyu", act: "ask", animated: true, pxW: 96, pxH: 96 };
    backend.sync([slot], true);
    backend.stepOne(slot.id, true, 0, false);

    expect(() => backend.render(slot)).toThrow("render boom");
    expect(fake.snapshots[0].visibleMeshes.length).toBe(1);
    expect(fake.snapshots[0].visibleMeshes[0].visible).toBe(false);

    // Dispose removes webglcontextlost listener before forceContextLoss so intentional teardown does not flip fallback.
    backend.dispose();
    expect(fake.disposed).toBe(1);
    expect(fake.forceLost).toBe(1);
    expect(onLost).not.toHaveBeenCalled();
    expect(fake.renderer.domElement.width).toBe(0);
    expect(fake.renderer.domElement.height).toBe(0);
  });

  it("computes exact camera framing and scaling for square, zoomed, and tall non-square canvases", () => {
    const fake = makeFakeThreeRenderer();
    const backend = createThreeBackend(vi.fn(), () => fake.renderer);

    const cases: RenderableSlot[] = [
      { id: "ask-1x", figure: "xiaoyu", act: "ask", animated: true, pxW: 46, pxH: 46 },
      { id: "ask-2x", figure: "xiaoyu", act: "ask", animated: true, pxW: 92, pxH: 92 },
      { id: "write", figure: "fang", act: "write", animated: true, pxW: 58, pxH: 58 },
      { id: "stuck-tall", figure: "hao", act: "stuck", animated: true, pxW: 192, pxH: 256 },
    ];
    backend.sync(cases, false);
    for (const s of cases) {
      backend.stepOne(s.id, true, 0, false);
      expect(backend.render(s)).toBe(true);
    }

    for (let i = 0; i < cases.length; i++) {
      const slot = cases[i];
      const snap = fake.snapshots[i];
      const frame = framingForAct(slot.act);
      const aspect = slot.pxW / slot.pxH;
      const expectedSpan = aspect < 1 ? frame.span / aspect : frame.span;
      const expectedDz = expectedSpan / (2 * TAN_HALF_FOV);

      expect(snap.width).toBe(slot.pxW);
      expect(snap.height).toBe(slot.pxH);
      expect(snap.aspect).toBeCloseTo(aspect, 6);
      expect(snap.camX).toBeCloseTo(frame.cx, 6);
      expect(snap.camY).toBeCloseTo(frame.cy + expectedDz * ELEVATION, 6);
      expect(snap.camZ).toBeCloseTo(expectedDz, 6);
    }

    // Zooming a square ask card from 46px to 92px keeps identical framing while doubling resolution.
    expect(fake.snapshots[0].camZ).toBeCloseTo(fake.snapshots[1].camZ, 6);
    // Tall 192x256 (aspect 0.75) pulls the camera back by 1/0.75 so horizontal props never clip.
    const stuckSquareDz = framingForAct("stuck").span / (2 * TAN_HALF_FOV);
    expect(fake.snapshots[3].camZ).toBeCloseTo(stuckSquareDz / 0.75, 6);

    backend.dispose();
  });
});

describe("ActorStage initial setup and aspect-preserving scaling with real createThreeBackend", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((kind: string) => {
      if (kind !== "2d") return null;
      return { clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
    });
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(() => 1);
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => undefined);
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    resetActorStageForTest();
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("submits strictly 1 visible mesh per render and O(N) steps during initial 9-card mount", () => {
    const fake = makeFakeThreeRenderer();
    const animateOneSpy = vi.spyOn(People.prototype, "animateOne");
    const animateSpy = vi.spyOn(People.prototype, "animate");
    resetActorStageForTest((onLost) => createThreeBackend(onLost, () => fake.renderer));

    act(() => {
      root.render(
        <div>
          {Array.from({ length: 9 }, (_, i) => (
            <TaskActor
              key={i}
              figure={i % 3 === 0 ? "xiaoyu" : i % 3 === 1 ? "fang" : "hao"}
              act={i % 3 === 0 ? "ask" : i % 3 === 1 ? "write" : "stuck"}
              size={46}
              scale={1.5}
            />
          ))}
        </div>,
      );
    });

    // Initial setup of 9 cards = 9 single-mesh draws and 9 single-figure steps (never N^2 or N*(N+1)/2).
    expect(fake.snapshots.length).toBe(9);
    for (const snap of fake.snapshots) {
      expect(snap.visibleMeshes.length).toBe(1);
      expect(snap.width).toBe(138); // 46 * dpr(2) * scale(1.5)
      expect(snap.height).toBe(138);
    }
    expect(animateOneSpy).toHaveBeenCalledTimes(9);
    expect(animateSpy).not.toHaveBeenCalled();
  });

  it("preserves non-square aspect ratio when capping zoomed ResizeObserver canvases at 512px", () => {
    let resizeCb: ResizeObserverCallback | null = null;
    class CapturingResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCb = cb;
      }
      observe() {
        // noop
      }
      unobserve() {
        // noop
      }
      disconnect() {
        // noop
      }
    }
    vi.stubGlobal("ResizeObserver", CapturingResizeObserver);

    const fake = makeFakeThreeRenderer();
    resetActorStageForTest((onLost) => createThreeBackend(onLost, () => fake.renderer));

    act(() => {
      root.render(<TaskActor figure="hao" act="stuck" size={90} scale={2.5} />);
    });
    const canvas = host.querySelector<HTMLCanvasElement>("canvas[data-task-actor]")!;
    expect(resizeCb).not.toBeNull();

    // Non-square 90x120 at dpr=2, scale=2.5 (raw 450x600) clamps uniformly to 384x512 (exact 0.75 aspect).
    resizeCb!(
      [
        {
          target: canvas,
          contentRect: { width: 90, height: 120 } as DOMRectReadOnly,
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    );
    const last = fake.snapshots[fake.snapshots.length - 1];
    expect(canvas.width).toBe(384);
    expect(canvas.height).toBe(512);
    expect(last.width).toBe(384);
    expect(last.height).toBe(512);
    expect(last.aspect).toBeCloseTo(0.75, 6);
  });
});
