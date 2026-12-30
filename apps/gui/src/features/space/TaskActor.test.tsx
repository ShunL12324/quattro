// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { ActorBackend, RenderableSlot } from "./actor-backend";
import {
  actorActForJob,
  actorActForPerson,
  framingForAct,
  isJobActorAnimated,
  isPersonActorAnimated,
  resolveActorAct,
  resolveActorFigure,
} from "./actor-poses";
import { resetActorStageForTest } from "./actor-stage";
import { type Pace, People } from "./figures";
import { TaskActor } from "./TaskActor";

vi.mock("../../design", () => ({
  Avatar: ({ form, size }: { form?: string; size?: string }) => (
    <span data-avatar={form ?? ""} data-avatar-size={size ?? ""} />
  ),
}));

interface MockBackendState {
  created: number;
  disposed: number;
  syncCalls: { slots: RenderableSlot[]; dark: boolean }[];
  stepLiveCalls: { nowSec: number; still: boolean }[];
  stepOneCalls: { id: string; animated: boolean; nowSec: number; still: boolean }[];
  renderCalls: RenderableSlot[];
  nextPace: Pace;
  triggerContextLost: (() => void) | null;
}

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  private cb: IntersectionObserverCallback;
  readonly root: Element | Document | null;
  readonly observed = new Set<Element>();

  constructor(cb: IntersectionObserverCallback, init?: IntersectionObserverInit) {
    this.cb = cb;
    this.root = init?.root ?? null;
    FakeIntersectionObserver.instances.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
  emit(el: Element, isIntersecting: boolean) {
    this.cb([{ target: el, isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  private cb: ResizeObserverCallback;
  readonly observed = new Set<Element>();

  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
    FakeResizeObserver.instances.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
  emit(el: Element, width: number, height: number) {
    this.cb([{ target: el, contentRect: { width, height } as DOMRectReadOnly } as ResizeObserverEntry], this);
  }
  emitEmpty(el: Element) {
    this.cb([{ target: el } as ResizeObserverEntry], this);
  }
}

function makeMockBackend(state: MockBackendState) {
  const sourceCanvas = document.createElement("canvas");
  return (onContextLost: () => void): ActorBackend => {
    state.created++;
    state.triggerContextLost = onContextLost;
    return {
      canvas: sourceCanvas,
      sync(slots, dark) {
        state.syncCalls.push({ slots: slots.map((s) => ({ ...s })), dark });
      },
      stepLive(nowSec, still) {
        state.stepLiveCalls.push({ nowSec, still });
        return state.nextPace;
      },
      stepOne(id, animated, nowSec, still) {
        state.stepOneCalls.push({ id, animated, nowSec, still });
        return animated && !still ? state.nextPace : false;
      },
      render(slot) {
        state.renderCalls.push({ ...slot });
        return true;
      },
      dispose() {
        state.disposed++;
      },
    };
  };
}

function setupCanvas2dMock() {
  const clearRect = vi.fn();
  const drawImage = vi.fn();
  const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((kind: string) => {
    if (kind !== "2d") return null;
    return { clearRect, drawImage } as unknown as CanvasRenderingContext2D;
  });
  return { clearRect, drawImage, spy };
}

function setupRafQueue() {
  let nextId = 1;
  const queued = new Map<number, FrameRequestCallback>();
  const requestSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    queued.set(id, cb);
    return id;
  });
  const cancelSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
    queued.delete(id);
  });
  return {
    queued,
    requestSpy,
    cancelSpy,
    flush(nowMs: number) {
      const batch = [...queued.entries()];
      queued.clear();
      for (const [, cb] of batch) cb(nowMs);
    },
  };
}

function setupMatchMedia(initialMatches = false) {
  let matches = initialMatches;
  const listeners = new Set<() => void>();
  const mql = {
    get matches() {
      return matches;
    },
    media: "(prefers-reduced-motion: reduce)",
    addEventListener: (_type: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_type: string, cb: () => void) => listeners.delete(cb),
  };
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => mql,
  });
  return {
    setMatches(next: boolean) {
      matches = next;
      for (const cb of listeners) cb();
    },
  };
}

describe("actor-poses", () => {
  it("derives real poses and animation flags from Job state and live activity", () => {
    expect(actorActForJob({ state: "ask" })).toBe("ask");
    expect(isJobActorAnimated({ state: "ask" })).toBe(true);

    expect(actorActForJob({ state: "bad" })).toBe("stuck");
    expect(isJobActorAnimated({ state: "bad" })).toBe(true);

    expect(actorActForJob({ state: "run" })).toBe("write");
    expect(actorActForJob({ state: "run" }, { kind: "read", words: "Reading" })).toBe("read");
    expect(actorActForJob({ state: "run" }, { kind: "search", words: "Searching" })).toBe("read");
    expect(actorActForJob({ state: "run" }, { kind: "web", words: "Browsing" })).toBe("read");
    expect(actorActForJob({ state: "run" }, { kind: "run", words: "Running" })).toBe("run");
    expect(actorActForJob({ state: "run" }, { kind: "tool", words: "Using tool" })).toBe("run");
    expect(actorActForJob({ state: "run" }, { kind: "edit", words: "Editing" })).toBe("write");
    expect(isJobActorAnimated({ state: "run" })).toBe(true);

    expect(actorActForJob({ state: "run", idle: true })).toBe("wait");
    expect(isJobActorAnimated({ state: "run", idle: true })).toBe(false);

    expect(actorActForJob({ state: "handed" })).toBe("hand");
    expect(isJobActorAnimated({ state: "handed" })).toBe(false);

    expect(actorActForJob({ state: "done" })).toBe("stand");
    expect(isJobActorAnimated({ state: "done" })).toBe(false);

    expect(actorActForJob({ state: "" })).toBe("wait");
    expect(isJobActorAnimated({ state: "" })).toBe(false);
  });

  it("derives poses for unlinked people and resolves unknown figures deterministically", () => {
    expect(actorActForPerson({ does: "ask" })).toBe("ask");
    expect(actorActForPerson({ does: "stuck" })).toBe("stuck");
    expect(actorActForPerson({ does: "work" }, { kind: "run", words: "Testing" })).toBe("run");
    expect(actorActForPerson({ does: "wait" })).toBe("wait");
    expect(actorActForPerson({ does: "free" })).toBe("sleep");

    expect(isPersonActorAnimated({ does: "work" })).toBe(true);
    expect(isPersonActorAnimated({ does: "wait" })).toBe(false);
    expect(isPersonActorAnimated({ does: "free" })).toBe(false);

    expect(resolveActorFigure("xiaoyu")).toBe("xiaoyu");
    expect(resolveActorFigure("unknown-name", "1:alice")).toBe(resolveActorFigure("", "1:alice"));
    expect(resolveActorAct("invalid-act")).toBe("stand");
    expect(framingForAct("ask").span).toBeGreaterThan(framingForAct("write").span);
  });

  it("drives Quattro's real People rig for >64 actors via animate() without hitting the 64-shadow cap", () => {
    const people = new People();
    const acts = ["ask", "write", "stuck"] as const;
    const list = Array.from({ length: 70 }, (_, i) => ({
      id: `p-${i}`,
      figure: i % 3 === 0 ? "xiaoyu" : i % 3 === 1 ? "fang" : "hao",
      act: acts[i % 3],
      x: i * 12,
      y: 0,
      z: 0,
      h: 1,
    }));
    people.set(list);
    expect(people.animate(0, false)).toBe("work");
    // 1 unused InstancedMesh shade (count stays 0) + all 70 figure meshes positioned beyond the 64-shadow limit.
    expect(people.group.children.length).toBe(71);
    expect(people.group.children[70].position.x).toBe(69 * 12);
    // Pruning offscreen actors from People drops their meshes so animate() only steps remaining visible actors.
    people.set(list.slice(0, 1));
    expect(people.group.children.length).toBe(2);
    expect(people.animate(1.0, true)).toBe(false);
    people.dispose();
  });
});

describe("TaskActor & ActorStage", () => {
  let host: HTMLDivElement;
  let root: Root;
  let state: MockBackendState;
  let raf: ReturnType<typeof setupRafQueue>;
  let mql: ReturnType<typeof setupMatchMedia>;
  let canvas2d: ReturnType<typeof setupCanvas2dMock>;
  let nowMs: number;
  let hiddenValue: boolean;

  beforeEach(() => {
    FakeIntersectionObserver.instances = [];
    FakeResizeObserver.instances = [];
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    nowMs = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    hiddenValue = false;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hiddenValue });
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.motion;

    mql = setupMatchMedia(false);
    raf = setupRafQueue();
    canvas2d = setupCanvas2dMock();

    state = {
      created: 0,
      disposed: 0,
      syncCalls: [],
      stepLiveCalls: [],
      stepOneCalls: [],
      renderCalls: [],
      nextPace: "work",
      triggerContextLost: null,
    };
    resetActorStageForTest(makeMockBackend(state));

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

  it("draws frame 0 synchronously, shares one renderer across cards, and animates at capped FPS without DOM reads", () => {
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");

    act(() => {
      root.render(
        <div>
          <TaskActor figure="xiaoyu" act="ask" size={46} />
          <TaskActor figure="fang" act="write" size={58} />
          <TaskActor figure="hao" act="stuck" size={46} />
        </div>,
      );
    });

    const canvases = host.querySelectorAll<HTMLCanvasElement>("canvas[data-task-actor]");
    expect(canvases.length).toBe(3);
    expect(canvases[0].dataset.taskActor).toBe("xiaoyu");
    expect(canvases[0].dataset.act).toBe("ask");
    expect(canvases[0].dataset.actorAct).toBe("ask");
    expect(canvases[0].dataset.actorMode).toBe("live");
    expect(canvases[0].getAttribute("aria-hidden")).toBe("true");

    // One shared WebGL backend for all three actors, frame 0 drawn synchronously on mount.
    expect(state.created).toBe(1);
    expect(state.renderCalls.length).toBe(3);
    expect(canvas2d.drawImage).toHaveBeenCalledTimes(3);
    expect(raf.queued.size).toBe(1);

    // Within 20ms (< 41.67ms for 24fps cap), rAF ticks without redrawing.
    const rendersBefore = state.renderCalls.length;
    nowMs += 20;
    raf.flush(nowMs);
    expect(state.renderCalls.length).toBe(rendersBefore);

    // After >= 42ms, all three active actors advance and blit once.
    nowMs += 30;
    raf.flush(nowMs);
    expect(state.renderCalls.length).toBe(rendersBefore + 3);

    // Zero per-frame layout measurements.
    expect(rectSpy).not.toHaveBeenCalled();
  });

  it("keeps idle/quiet actors completely still with zero ongoing rAF frames", () => {
    act(() => {
      root.render(<TaskActor figure="jun" act="wait" size={46} animated={false} />);
    });

    expect(state.created).toBe(1);
    expect(state.stepOneCalls.length).toBe(1);
    expect(state.stepOneCalls[0]?.animated).toBe(false);
    expect(state.stepOneCalls[0]?.still).toBe(true);
    expect(state.stepLiveCalls.length).toBe(0);
    expect(state.renderCalls.length).toBe(1);
    expect(raf.queued.size).toBe(0);
  });

  it("pauses offscreen actors via IntersectionObserver and resumes when they re-enter view", () => {
    const viewport = document.createElement("div");

    act(() => {
      root.render(<TaskActor figure="fang" act="write" size={48} observerRoot={viewport} />);
    });

    const canvas = host.querySelector<HTMLCanvasElement>("canvas[data-task-actor]")!;
    const io = FakeIntersectionObserver.instances.find((inst) => inst.root === viewport);
    expect(io).toBeDefined();
    expect(raf.queued.size).toBe(1);

    // Panning card out of viewport prunes it from backend sync and cancels rAF completely.
    io!.emit(canvas, false);
    expect(state.syncCalls[state.syncCalls.length - 1]?.slots).toEqual([]);
    expect(raf.queued.size).toBe(0);

    // Panning back into view re-syncs, draws immediately, and restarts rAF.
    const beforeEnter = state.renderCalls.length;
    io!.emit(canvas, true);
    expect(state.syncCalls[state.syncCalls.length - 1]?.slots.map((s) => s.figure)).toEqual(["fang"]);
    expect(state.renderCalls.length).toBe(beforeEnter + 1);
    expect(raf.queued.size).toBe(1);
  });

  it("syncs only visible actors in a mixed visible/offscreen pair and restores cleanly on re-entry", () => {
    const viewport = document.createElement("div");

    act(() => {
      root.render(
        <div>
          <TaskActor figure="xiaoyu" act="ask" size={46} observerRoot={viewport} />
          <TaskActor figure="fang" act="write" size={46} observerRoot={viewport} />
        </div>,
      );
    });

    const canvases = host.querySelectorAll<HTMLCanvasElement>("canvas[data-task-actor]");
    expect(canvases.length).toBe(2);
    const io = FakeIntersectionObserver.instances.find((inst) => inst.root === viewport)!;
    // Both get synchronous frame 0 on mount.
    expect(state.renderCalls.map((r) => r.figure)).toEqual(["xiaoyu", "fang"]);
    expect(state.syncCalls[state.syncCalls.length - 1]?.slots.map((s) => s.figure)).toEqual(["xiaoyu", "fang"]);

    // Fang moves offscreen while Xiaoyu stays visible: Fang is pruned from backend sync so People never steps it.
    io.emit(canvases[1], false);
    expect(state.syncCalls[state.syncCalls.length - 1]?.slots.map((s) => s.figure)).toEqual(["xiaoyu"]);
    expect(raf.queued.size).toBe(1);

    // Next rAF tick advances and renders ONLY Xiaoyu.
    const rendersBeforeTick = state.renderCalls.length;
    nowMs += 50;
    raf.flush(nowMs);
    expect(state.renderCalls.slice(rendersBeforeTick).map((r) => r.figure)).toEqual(["xiaoyu"]);

    // Updating Fang's act while offscreen does not re-sync or render until re-entry.
    const syncsBeforeOffscreenUpdate = state.syncCalls.length;
    const rendersBeforeOffscreenUpdate = state.renderCalls.length;
    act(() => {
      root.render(
        <div>
          <TaskActor figure="xiaoyu" act="ask" size={46} observerRoot={viewport} />
          <TaskActor figure="fang" act="stuck" size={46} observerRoot={viewport} />
        </div>,
      );
    });
    expect(state.syncCalls.length).toBe(syncsBeforeOffscreenUpdate);
    expect(state.renderCalls.length).toBe(rendersBeforeOffscreenUpdate);

    // Fang re-enters view: synced with its latest pose ("stuck"), drawn immediately, and included in next tick.
    io.emit(canvases[1], true);
    expect(state.syncCalls[state.syncCalls.length - 1]?.slots.map((s) => `${s.figure}:${s.act}`)).toEqual([
      "xiaoyu:ask",
      "fang:stuck",
    ]);
    expect(state.renderCalls[state.renderCalls.length - 1]?.figure).toBe("fang");
    expect(state.renderCalls[state.renderCalls.length - 1]?.act).toBe("stuck");

    const rendersBeforeBothTick = state.renderCalls.length;
    nowMs += 50;
    raf.flush(nowMs);
    expect(state.renderCalls.slice(rendersBeforeBothTick).map((r) => r.figure)).toEqual(["xiaoyu", "fang"]);
  });

  it("reuses one context on direct thread switches and disposes cleanly across repeat empty switches", async () => {
    // Thread A mounts
    act(() => {
      root.render(<TaskActor key="a" figure="xiaoyu" act="ask" size={46} />);
    });
    expect(state.created).toBe(1);
    expect(state.disposed).toBe(0);

    // Direct Thread A -> Thread B switch in the same commit reuses the single warm context without disposal.
    await act(async () => {
      root.render(<TaskActor key="b" figure="fang" act="write" size={46} />);
      await Promise.resolve();
    });
    expect(state.created).toBe(1);
    expect(state.disposed).toBe(0);

    // Repeat Thread -> Overview (empty) -> Thread switches dispose cleanly on empty and recreate cleanly on return.
    for (let cycle = 1; cycle <= 20; cycle++) {
      await act(async () => {
        root.render(<div />);
        await Promise.resolve();
      });
      expect(state.disposed).toBe(cycle);
      expect(raf.queued.size).toBe(0);

      act(() => {
        root.render(<TaskActor key={`t-${cycle}`} figure="hao" act="stuck" size={46} />);
      });
      expect(state.created).toBe(cycle + 1);
      expect(host.querySelector("canvas[data-task-actor='hao']")).not.toBeNull();
    }
  });

  it("pauses when tab is hidden or prefers-reduced-motion is enabled", () => {
    act(() => {
      root.render(<TaskActor figure="xiaoyu" act="ask" size={48} />);
    });
    expect(raf.queued.size).toBe(1);

    // Hidden tab stops ongoing frames.
    hiddenValue = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(raf.queued.size).toBe(0);

    // Returning tab redraws and resumes.
    const beforeReturn = state.renderCalls.length;
    hiddenValue = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(state.renderCalls.length).toBe(beforeReturn + 1);
    expect(raf.queued.size).toBe(1);

    // Enabling reduced motion stops rAF and draws a clean static pose.
    const oneBefore = state.stepOneCalls.length;
    mql.setMatches(true);
    expect(raf.queued.size).toBe(0);
    expect(state.stepOneCalls[state.stepOneCalls.length - 1]?.still).toBe(true);
    expect(state.stepOneCalls.length).toBe(oneBefore + 1);
  });

  it("responds to theme and ResizeObserver updates safely without crashing on sparse observer entries", async () => {
    act(() => {
      root.render(<TaskActor figure="fang" act="write" size={48} />);
    });
    const canvas = host.querySelector<HTMLCanvasElement>("canvas[data-task-actor]")!;
    const ro = FakeResizeObserver.instances[0];
    expect(ro).toBeDefined();

    // Sparse mock ResizeObserver entries (without contentRect) are ignored safely.
    expect(() => ro.emitEmpty(canvas)).not.toThrow();

    // Real ResizeObserver size change updates backing canvas and redraws.
    const rendersBefore = state.renderCalls.length;
    ro.emit(canvas, 60, 60);
    expect(canvas.width).toBe(60);
    expect(state.renderCalls.length).toBe(rendersBefore + 1);

    // Light theme toggle updates backend fog and redraws.
    document.documentElement.dataset.theme = "paper";
    await Promise.resolve();
    expect(state.syncCalls[state.syncCalls.length - 1]?.dark).toBe(false);

    // Explicit data-motion="reduce" stops ongoing frames.
    document.documentElement.dataset.motion = "reduce";
    await Promise.resolve();
    expect(raf.queued.size).toBe(0);
  });

  it("caps resolution on zoom and tears down the shared backend once all actors unmount", async () => {
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });

    act(() => {
      root.render(<TaskActor figure="fang" act="write" size={48} scale={1} />);
    });
    const canvas = host.querySelector<HTMLCanvasElement>("canvas[data-task-actor]")!;
    expect(canvas.width).toBe(96);

    // Zooming sharpens the backing canvas up to the 512px cap.
    act(() => {
      root.render(<TaskActor figure="fang" act="write" size={48} scale={2} />);
    });
    expect(canvas.width).toBe(192);

    // Between two steps it takes the larger one, never fewer pixels than are shown.
    act(() => {
      root.render(<TaskActor figure="fang" act="write" size={48} scale={2.1} />);
    });
    expect(canvas.width).toBe(216);

    act(() => {
      root.render(<TaskActor figure="fang" act="write" size={120} scale={3} />);
    });
    expect(canvas.width).toBe(512);

    // Unmounting all actors disposes the shared backend cleanly via idle microtask.
    await act(async () => {
      root.render(<div />);
      await Promise.resolve();
    });
    expect(state.disposed).toBe(1);
    expect(raf.queued.size).toBe(0);
  });

  it("falls back to static Avatar when WebGL fails to initialize or loses context", () => {
    resetActorStageForTest(() => {
      throw new Error("WebGL unavailable");
    });

    act(() => {
      root.render(<TaskActor figure="xiaoyu" act="ask" size={50} label="Xiaoyu asking" />);
    });

    const fallback = host.querySelector<HTMLElement>("[data-task-actor='xiaoyu']")!;
    expect(fallback.tagName).toBe("SPAN");
    expect(fallback.dataset.actorMode).toBe("fallback");
    expect(fallback.getAttribute("role")).toBe("img");
    expect(fallback.getAttribute("aria-label")).toBe("Xiaoyu asking");
    expect(fallback.querySelector("[data-avatar='xiaoyu']")).not.toBeNull();

    // Mid-session webglcontextlost also flips live canvases to static Avatar fallback.
    resetActorStageForTest(makeMockBackend(state));
    act(() => {
      root.render(<TaskActor figure="hao" act="stuck" size={48} />);
    });
    expect(host.querySelector("canvas[data-task-actor='hao']")).not.toBeNull();

    act(() => {
      state.triggerContextLost?.();
    });
    expect(host.querySelector("canvas[data-task-actor='hao']")).toBeNull();
    expect(host.querySelector("[data-task-actor='hao'][data-actor-mode='fallback']")).not.toBeNull();
    expect(state.disposed).toBe(1);
  });
});
