// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { computeInitialTransform, type ViewportSpace } from "./canvas-viewport-math";
import { CanvasViewport, type CanvasViewportHandle, type ViewportRect, type ViewportSize } from "./CanvasViewport";

interface MockBox {
  width: number;
  height: number;
  left: number;
  top: number;
}

let viewportBox: MockBox = { width: 400, height: 300, left: 20, top: 40 };
let activeObservers: FakeResizeObserver[] = [];

class FakeResizeObserver {
  private cb: ResizeObserverCallback;
  private targets = new Set<Element>();
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
    activeObservers.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
    this.cb([{ target } as ResizeObserverEntry], this);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
  trigger() {
    for (const target of this.targets) {
      this.cb([{ target } as ResizeObserverEntry], this);
    }
  }
}

function makeRect(box: MockBox): DOMRect {
  return {
    x: box.left,
    y: box.top,
    left: box.left,
    top: box.top,
    right: box.left + box.width,
    bottom: box.top + box.height,
    width: box.width,
    height: box.height,
    toJSON: () => ({}),
  };
}

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  viewportBox = { width: 400, height: 300, left: 20, top: 40 };
  activeObservers = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);

  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-canvas-viewport") ? viewportBox.width : 120;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-canvas-viewport") ? viewportBox.height : 48;
    },
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-canvas-viewport")) return makeRect(viewportBox);
    const custom = this.dataset.mockRect;
    if (custom) {
      const [left, top, width, height] = custom.split(",").map(Number);
      return makeRect({ left, top, width, height });
    }
    return makeRect({ left: viewportBox.left + 20, top: viewportBox.top + 20, width: 120, height: 48 });
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function getViewport(): HTMLDivElement {
  const el = host.querySelector<HTMLDivElement>("[data-canvas-viewport]");
  if (!el) throw new Error("Missing [data-canvas-viewport]");
  return el;
}

function getWorld(): HTMLDivElement {
  const el = host.querySelector<HTMLDivElement>("[data-canvas-world]");
  if (!el) throw new Error("Missing [data-canvas-world]");
  return el;
}

function pointerEvent(type: string, init: Partial<PointerEventInit> & { pointerType?: string } = {}) {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    pointerType: "mouse",
    ...init,
  });
}

function wheelEvent(init: WheelEventInit = {}) {
  const evt = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  for (const key of ["shiftKey", "ctrlKey", "metaKey", "clientX", "clientY"] as const) {
    if (init[key] !== undefined && evt[key] !== init[key]) {
      Object.defineProperty(evt, key, { value: init[key] });
    }
  }
  return evt;
}

describe("CanvasViewport", () => {
  it("reports usable viewport size, fits ordinary maps at scale 1, and opens a new thread at its home", async () => {
    const onViewportSize = vi.fn<(s: ViewportSize) => void>();
    const ref = createRef<CanvasViewportHandle>();

    await act(async () => {
      root.render(
        <CanvasViewport
          ref={ref}
          worldWidth={400}
          worldHeight={280}
          resetKey={1}
          ariaLabel="Task map"
          onViewportSize={onViewportSize}
        >
          <button type="button" data-flat-task="" />
        </CanvasViewport>,
      );
    });

    expect(onViewportSize).toHaveBeenCalledWith({ width: 400, height: 300 });
    expect(getViewport().getAttribute("aria-label")).toBe("Task map");
    expect(getViewport().getAttribute("data-scale")).toBe("1.000");
    expect(getWorld().style.getPropertyValue("--canvas-scale")).toBe("1.0000");
    // The style sheet makes the transform out of these; an inline 3D transform would blur a zoomed map (#card-1632).
    expect(getWorld().style.getPropertyValue("--cam-scale")).toBe("1");
    expect(getWorld().style.transform).toBe("");
    expect(ref.current?.getTransform().scale).toBe(1);

    // Switch to an oversized thread with urgent work near (650, 900).
    const urgent: ViewportRect = { x: 650, y: 900, width: 180, height: 110 };
    const home = (space: ViewportSpace) => computeInitialTransform(space, urgent);
    await act(async () => {
      root.render(
        <CanvasViewport ref={ref} worldWidth={1200} worldHeight={1600} resetKey={2} home={home}>
          <button type="button" data-flat-task="" />
        </CanvasViewport>,
      );
    });

    const view = ref.current!.getTransform();
    expect(view.scale).toBeGreaterThanOrEqual(0.72);
    const centerX = view.x + (urgent.x + urgent.width / 2) * view.scale;
    const centerY = view.y + (urgent.y + urgent.height / 2) * view.scale;
    expect(centerX).toBeCloseTo(200, 1);
    expect(centerY).toBeCloseTo(150, 1);
  });

  it("handles wheel zoom at the cursor with and without Ctrl, sideways and Shift-wheel horizontal pan, and Safari gesture pinch without leaking to sibling panes", async () => {
    const ref = createRef<CanvasViewportHandle>();
    const siblingWheel = vi.fn();

    await act(async () => {
      root.render(
        <div>
          <div data-sibling="" onWheel={siblingWheel} />
          <CanvasViewport ref={ref} worldWidth={1200} worldHeight={1000} resetKey={10}>
            <div data-canvas-no-wheel="" />
          </CanvasViewport>
        </div>,
      );
    });

    const vp = getViewport();
    const start = ref.current!.getTransform();

    // A wheel tilted sideways moves the map (prevents default to keep outer panel still).
    const panEvt = wheelEvent({ deltaX: 40, deltaY: 0 });
    await act(async () => {
      vp.dispatchEvent(panEvt);
    });
    expect(panEvt.defaultPrevented).toBe(true);
    expect(ref.current!.getTransform().x).toBeCloseTo(start.x - 40, 1);
    expect(ref.current!.getTransform().y).toBeCloseTo(start.y, 1);

    // Shift + vertical wheel pans horizontally.
    const beforeShift = ref.current!.getTransform();
    const shiftEvt = wheelEvent({ deltaY: 50, shiftKey: true });
    await act(async () => {
      vp.dispatchEvent(shiftEvt);
    });
    expect(ref.current!.getTransform().x).toBeCloseTo(beforeShift.x - 50, 1);
    expect(ref.current!.getTransform().y).toBeCloseTo(beforeShift.y, 1);

    // The plain wheel zooms anchored at cursor client (220, 140) -> local (200, 100).
    const beforeZoom = ref.current!.getTransform();
    const localAnchorX = 220 - viewportBox.left;
    const localAnchorY = 140 - viewportBox.top;
    const worldX = (localAnchorX - beforeZoom.x) / beforeZoom.scale;
    const worldY = (localAnchorY - beforeZoom.y) / beforeZoom.scale;

    const zoomEvt = wheelEvent({ deltaY: -120, clientX: 220, clientY: 140 });
    await act(async () => {
      vp.dispatchEvent(zoomEvt);
    });
    expect(zoomEvt.defaultPrevented).toBe(true);
    const afterZoom = ref.current!.getTransform();
    expect(afterZoom.scale).toBeGreaterThan(beforeZoom.scale);
    expect((localAnchorX - afterZoom.x) / afterZoom.scale).toBeCloseTo(worldX, 1);
    expect((localAnchorY - afterZoom.y) / afterZoom.scale).toBeCloseTo(worldY, 1);

    // Scrolling back zooms out again, and with Ctrl (a trackpad pinch) it is the same.
    await act(async () => {
      vp.dispatchEvent(wheelEvent({ deltaY: 120, clientX: 220, clientY: 140 }));
    });
    expect(ref.current!.getTransform().scale).toBeCloseTo(beforeZoom.scale, 3);
    await act(async () => {
      vp.dispatchEvent(wheelEvent({ deltaY: -120, ctrlKey: true, clientX: 220, clientY: 140 }));
    });
    expect(ref.current!.getTransform().scale).toBeCloseTo(afterZoom.scale, 3);

    // Safari/WKWebView gesture pinch zooms at pointer and cancels native page zoom.
    const gStart = Object.assign(new Event("gesturestart", { bubbles: true, cancelable: true }), {
      scale: 1,
      clientX: 220,
      clientY: 140,
    });
    const gChange = Object.assign(new Event("gesturechange", { bubbles: true, cancelable: true }), {
      scale: 1.3,
      clientX: 220,
      clientY: 140,
    });
    const gEnd = Object.assign(new Event("gestureend", { bubbles: true, cancelable: true }), {
      scale: 1.3,
      clientX: 220,
      clientY: 140,
    });
    await act(async () => {
      vp.dispatchEvent(gStart);
      vp.dispatchEvent(gChange);
      vp.dispatchEvent(gEnd);
    });
    expect(gStart.defaultPrevented).toBe(true);
    expect(gChange.defaultPrevented).toBe(true);
    expect(ref.current!.getTransform().scale).toBeCloseTo(afterZoom.scale * 1.3, 2);

    // Sibling pane receives its own wheel events untouched.
    const sibEvt = new WheelEvent("wheel", { deltaY: 30, bubbles: true, cancelable: true });
    await act(async () => {
      host.querySelector("[data-sibling]")!.dispatchEvent(sibEvt);
    });
    expect(sibEvt.defaultPrevented).toBe(false);
    expect(siblingWheel).toHaveBeenCalledTimes(1);
  });

  it("distinguishes click vs drag to prevent accidental task activation and supports background clicks", async () => {
    const ref = createRef<CanvasViewportHandle>();
    const onTaskClick = vi.fn();
    const onBackgroundClick = vi.fn();

    await act(async () => {
      root.render(
        <CanvasViewport
          ref={ref}
          worldWidth={1000}
          worldHeight={800}
          resetKey={20}
          onBackgroundClick={onBackgroundClick}
        >
          <button type="button" data-flat-task="" onClick={onTaskClick} />
          <div data-canvas-no-drag="">
            <button type="button" data-no-drag-btn="" />
          </div>
        </CanvasViewport>,
      );
    });

    const vp = getViewport();
    const taskBtn = host.querySelector<HTMLButtonElement>("[data-flat-task]")!;

    // 1. Short click (< 6px movement) on task activates it without panning.
    const pos0 = ref.current!.getTransform();
    await act(async () => {
      taskBtn.dispatchEvent(pointerEvent("pointerdown", { clientX: 100, clientY: 100 }));
      taskBtn.dispatchEvent(pointerEvent("pointermove", { clientX: 102, clientY: 101 }));
      taskBtn.dispatchEvent(pointerEvent("pointerup", { clientX: 102, clientY: 101 }));
      taskBtn.click();
    });
    expect(onTaskClick).toHaveBeenCalledTimes(1);
    expect(ref.current!.getTransform()).toEqual(pos0);

    // 2. Dragging past threshold starting on a task pans canvas and suppresses trailing click.
    await act(async () => {
      taskBtn.dispatchEvent(pointerEvent("pointerdown", { clientX: 200, clientY: 200, buttons: 1 }));
      taskBtn.dispatchEvent(pointerEvent("pointermove", { clientX: 140, clientY: 160, buttons: 1 }));
    });
    expect(vp.getAttribute("data-dragging")).toBe("1");
    expect(ref.current!.getTransform().x).toBeCloseTo(pos0.x - 60, 1);
    expect(ref.current!.getTransform().y).toBeCloseTo(pos0.y - 40, 1);

    await act(async () => {
      taskBtn.dispatchEvent(pointerEvent("pointerup", { clientX: 140, clientY: 160, buttons: 0 }));
      taskBtn.click();
    });
    expect(vp.getAttribute("data-dragging")).toBeNull();
    expect(onTaskClick).toHaveBeenCalledTimes(1);

    // Wait for next task so click suppression resets, then clean click works again.
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 5);
      });
      taskBtn.click();
    });
    expect(onTaskClick).toHaveBeenCalledTimes(2);

    // 3. Clean click on empty background triggers onBackgroundClick; dragging background does not.
    await act(async () => {
      vp.dispatchEvent(pointerEvent("pointerdown", { clientX: 300, clientY: 250, buttons: 1 }));
      vp.dispatchEvent(pointerEvent("pointerup", { clientX: 300, clientY: 250, buttons: 0 }));
    });
    expect(onBackgroundClick).toHaveBeenCalledTimes(1);

    await act(async () => {
      vp.dispatchEvent(pointerEvent("pointerdown", { clientX: 300, clientY: 250, buttons: 1 }));
      vp.dispatchEvent(pointerEvent("pointermove", { clientX: 250, clientY: 210, buttons: 1 }));
      vp.dispatchEvent(pointerEvent("pointerup", { clientX: 250, clientY: 210, buttons: 0 }));
    });
    expect(onBackgroundClick).toHaveBeenCalledTimes(1);

    // 4. Drag starting on [data-canvas-no-drag] does not pan.
    const beforeNoDrag = ref.current!.getTransform();
    const noDragBtn = host.querySelector<HTMLButtonElement>("[data-no-drag-btn]")!;
    await act(async () => {
      noDragBtn.dispatchEvent(pointerEvent("pointerdown", { clientX: 150, clientY: 150, buttons: 1 }));
      noDragBtn.dispatchEvent(pointerEvent("pointermove", { clientX: 80, clientY: 80, buttons: 1 }));
      noDragBtn.dispatchEvent(pointerEvent("pointerup", { clientX: 80, clientY: 80, buttons: 0 }));
    });
    expect(ref.current!.getTransform()).toEqual(beforeNoDrag);

    // 5. Press near edge, leave before capture, release outside OS window, return with buttons=0 -> no ghost drag.
    const beforeEdge = ref.current!.getTransform();
    await act(async () => {
      vp.dispatchEvent(pointerEvent("pointerdown", { clientX: 22, clientY: 42, buttons: 1 }));
      // Pointer returns later with no buttons held down.
      vp.dispatchEvent(pointerEvent("pointermove", { clientX: 180, clientY: 180, buttons: 0 }));
    });
    expect(vp.getAttribute("data-dragging")).toBeNull();
    expect(ref.current!.getTransform()).toEqual(beforeEdge);
    expect(onBackgroundClick).toHaveBeenCalledTimes(1);

    // 6. Press near edge, release on window outside viewport -> clears pending drag without firing background click.
    await act(async () => {
      vp.dispatchEvent(pointerEvent("pointerdown", { clientX: 22, clientY: 42, buttons: 1 }));
      window.dispatchEvent(pointerEvent("pointerup", { clientX: 5, clientY: 5, buttons: 0 }));
      vp.dispatchEvent(pointerEvent("pointermove", { clientX: 180, clientY: 180, buttons: 1 }));
    });
    expect(vp.getAttribute("data-dragging")).toBeNull();
    expect(ref.current!.getTransform()).toEqual(beforeEdge);
    expect(onBackgroundClick).toHaveBeenCalledTimes(1);

    // 7. Losing pointer capture mid-drag ends the drag cleanly and blocks further ghost movement.
    await act(async () => {
      vp.dispatchEvent(pointerEvent("pointerdown", { clientX: 200, clientY: 180, buttons: 1 }));
      vp.dispatchEvent(pointerEvent("pointermove", { clientX: 160, clientY: 160, buttons: 1 }));
    });
    expect(vp.getAttribute("data-dragging")).toBe("1");
    const afterPartialDrag = ref.current!.getTransform();
    await act(async () => {
      vp.dispatchEvent(pointerEvent("lostpointercapture", { pointerId: 1 }));
      vp.dispatchEvent(pointerEvent("pointermove", { clientX: 80, clientY: 80, buttons: 1 }));
    });
    expect(vp.getAttribute("data-dragging")).toBeNull();
    expect(ref.current!.getTransform()).toEqual(afterPartialDrag);
  });

  it("supports touchscreen 1-finger pan and 2-finger pinch zoom", async () => {
    const ref = createRef<CanvasViewportHandle>();

    await act(async () => {
      root.render(
        <CanvasViewport ref={ref} worldWidth={1200} worldHeight={900} resetKey={30}>
          <div />
        </CanvasViewport>,
      );
    });

    const vp = getViewport();
    const start = ref.current!.getTransform();

    // 1-finger touch pan
    await act(async () => {
      vp.dispatchEvent(
        pointerEvent("pointerdown", { pointerType: "touch", pointerId: 10, clientX: 200, clientY: 200 }),
      );
      vp.dispatchEvent(
        pointerEvent("pointermove", { pointerType: "touch", pointerId: 10, clientX: 150, clientY: 140 }),
      );
      vp.dispatchEvent(pointerEvent("pointerup", { pointerType: "touch", pointerId: 10, clientX: 150, clientY: 140 }));
    });
    const afterPan = ref.current!.getTransform();
    expect(afterPan.x).toBeCloseTo(start.x - 50, 1);
    expect(afterPan.y).toBeCloseTo(start.y - 60, 1);

    // 2-finger touch pinch zoom (spread apart)
    await act(async () => {
      vp.dispatchEvent(
        pointerEvent("pointerdown", { pointerType: "touch", pointerId: 11, clientX: 170, clientY: 190 }),
      );
      vp.dispatchEvent(
        pointerEvent("pointerdown", { pointerType: "touch", pointerId: 12, clientX: 270, clientY: 190 }),
      );
      vp.dispatchEvent(
        pointerEvent("pointermove", { pointerType: "touch", pointerId: 12, clientX: 340, clientY: 190 }),
      );
      vp.dispatchEvent(pointerEvent("pointerup", { pointerType: "touch", pointerId: 11, clientX: 170, clientY: 190 }));
      vp.dispatchEvent(pointerEvent("pointerup", { pointerType: "touch", pointerId: 12, clientX: 340, clientY: 190 }));
    });
    expect(ref.current!.getTransform().scale).toBeGreaterThan(afterPan.scale * 1.4);
  });

  it("handles keyboard arrows, plus/minus/reset, ignores inputs, and auto-pans focused off-screen tasks into view", async () => {
    const ref = createRef<CanvasViewportHandle>();

    await act(async () => {
      root.render(
        <CanvasViewport ref={ref} worldWidth={1200} worldHeight={900} resetKey={40}>
          <button type="button" data-offscreen="" data-mock-rect="560,400,120,48" />
          <input type="text" data-input="" />
        </CanvasViewport>,
      );
    });

    const vp = getViewport();
    const initial = ref.current!.getTransform();

    // ArrowRight / ArrowDown pan the map; Shift increases step.
    await act(async () => {
      vp.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
      vp.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
    const afterArrows = ref.current!.getTransform();
    expect(afterArrows.x).toBeCloseTo(initial.x - 64, 1);
    expect(afterArrows.y).toBeCloseTo(initial.y - 160, 1);

    // Ctrl+Plus zooms in and cancels browser zoom; Minus zooms out; 0 resets to initial view.
    const plusEvt = new KeyboardEvent("keydown", { key: "+", ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => {
      vp.dispatchEvent(plusEvt);
    });
    expect(plusEvt.defaultPrevented).toBe(true);
    expect(ref.current!.getTransform().scale).toBeGreaterThan(afterArrows.scale);

    await act(async () => {
      vp.dispatchEvent(new KeyboardEvent("keydown", { key: "-", bubbles: true, cancelable: true }));
    });
    expect(ref.current!.getTransform().scale).toBeCloseTo(afterArrows.scale, 2);

    await act(async () => {
      vp.dispatchEvent(new KeyboardEvent("keydown", { key: "0", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(ref.current!.getTransform()).toEqual(initial);

    // Keys typed inside an input do not move the canvas.
    const input = host.querySelector<HTMLInputElement>("[data-input]")!;
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }));
    });
    expect(ref.current!.getTransform()).toEqual(initial);

    // Clicking a partly visible task must NOT pan it out from under the pointer on focusin before click.
    const farBtn = host.querySelector<HTMLButtonElement>("[data-offscreen]")!;
    const onFarClick = vi.fn();
    farBtn.addEventListener("click", onFarClick);
    await act(async () => {
      farBtn.dispatchEvent(pointerEvent("pointerdown", { clientX: 410, clientY: 320, buttons: 1 }));
      farBtn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      farBtn.dispatchEvent(pointerEvent("pointerup", { clientX: 410, clientY: 320, buttons: 0 }));
      farBtn.click();
    });
    expect(ref.current!.getTransform()).toEqual(initial);
    expect(onFarClick).toHaveBeenCalledTimes(1);

    // Keyboard focus (Tab) still auto-pans an off-screen task into view without changing scale.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      farBtn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    const afterFocus = ref.current!.getTransform();
    expect(afterFocus.scale).toBe(initial.scale);
    expect(afterFocus.x).toBeLessThan(initial.x);
    expect(afterFocus.y).toBeLessThan(initial.y);
  });

  it("keeps position across live updates, folds, resizes, and hidden 0x0 collapse, and resets on thread switch", async () => {
    const ref = createRef<CanvasViewportHandle>();

    await act(async () => {
      root.render(
        <CanvasViewport ref={ref} worldWidth={1000} worldHeight={800} resetKey={100}>
          <div />
        </CanvasViewport>,
      );
    });

    // User zooms in and pans to a specific area.
    await act(async () => {
      ref.current!.zoomIn();
      getViewport().dispatchEvent(new WheelEvent("wheel", { deltaX: 140, bubbles: true, cancelable: true }));
    });
    const userPos = ref.current!.getTransform();
    expect(userPos.scale).toBeGreaterThan(0.9);

    // Live update / branch unfold grows worldHeight on the same thread -> position and scale stay preserved.
    await act(async () => {
      root.render(
        <CanvasViewport ref={ref} worldWidth={1000} worldHeight={1100} resetKey={100}>
          <div />
        </CanvasViewport>,
      );
    });
    expect(ref.current!.getTransform()).toEqual(userPos);

    // Folding panel to 0x0 and reopening preserves position.
    viewportBox = { ...viewportBox, width: 0, height: 0 };
    await act(async () => {
      for (const obs of activeObservers) obs.trigger();
    });
    viewportBox = { ...viewportBox, width: 400, height: 300 };
    await act(async () => {
      for (const obs of activeObservers) obs.trigger();
    });
    expect(ref.current!.getTransform()).toEqual(userPos);

    // Resizing viewport preserves scale, the middle from side to side, and the top.
    viewportBox = { ...viewportBox, width: 520, height: 360 };
    await act(async () => {
      for (const obs of activeObservers) obs.trigger();
    });
    const afterResize = ref.current!.getTransform();
    expect(afterResize.scale).toBe(userPos.scale);
    expect(afterResize.x).toBeCloseTo(userPos.x + 60, 1);
    expect(afterResize.y).toBe(userPos.y);

    // Switching to another thread (`resetKey` changes) resets camera cleanly.
    await act(async () => {
      root.render(
        <CanvasViewport ref={ref} worldWidth={520} worldHeight={300} resetKey={200}>
          <div />
        </CanvasViewport>,
      );
    });
    const switched = ref.current!.getTransform();
    expect(switched.scale).toBe(1);
    expect(switched.x).toBe(0);
  });

  it("fires onUserInteract only on user input, updates vertical scroll fades, glides smoothly, and keeps 1,298 px dense groups left-aligned", async () => {
    const ref = createRef<CanvasViewportHandle>();
    const onUserInteract = vi.fn();
    const onUserReset = vi.fn();
    viewportBox = { width: 389, height: 321, left: 20, top: 40 };

    await act(async () => {
      root.render(
        <CanvasViewport
          ref={ref}
          worldWidth={1298}
          worldHeight={920}
          resetKey="1:30"
          bottomInset={80}
          onUserInteract={onUserInteract}
          onUserReset={onUserReset}
        >
          <div />
        </CanvasViewport>,
      );
    });

    const vp = getViewport();
    // Wide 1,298 px dense group starts left-aligned at readable scale and exposes bottom fade.
    expect(ref.current!.getTransform().x).toBe(0);
    expect(ref.current!.getTransform().scale).toBeGreaterThanOrEqual(0.72);
    expect(vp.style.getPropertyValue("--ft")).toBe("0px");
    expect(vp.style.getPropertyValue("--fl")).toBe("0px");
    expect(vp.style.getPropertyValue("--fb")).toBe("16px");
    expect(onUserInteract).not.toHaveBeenCalled();

    // Programmatic revealRect/shiftBy/setTransform/reset must NOT fire onUserInteract.
    await act(async () => {
      ref.current!.revealRect({ x: 900, y: 600, width: 160, height: 80 }, { smooth: true });
    });
    expect(onUserInteract).not.toHaveBeenCalled();
    expect(vp.getAttribute("data-gliding")).toBe("1");
    expect(vp.style.getPropertyValue("--ft")).toBe("16px");

    await act(async () => {
      ref.current!.shiftBy({ x: -20, y: -20 });
      ref.current!.reset();
    });
    expect(onUserInteract).not.toHaveBeenCalled();

    // User wheel pan cancels glide and fires onUserInteract; ArrowRight pans across the 1,298 px width.
    await act(async () => {
      ref.current!.revealRect({ x: 900, y: 600, width: 160, height: 80 }, { smooth: true });
      vp.dispatchEvent(wheelEvent({ deltaX: 80, deltaY: 0 }));
    });
    expect(vp.getAttribute("data-gliding")).toBeNull();
    expect(onUserInteract).toHaveBeenCalledTimes(1);

    // Pressing `0` fires onUserReset without marking another pan interaction.
    await act(async () => {
      vp.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }));
    });
    expect(onUserReset).toHaveBeenCalledTimes(1);
    expect(ref.current!.getTransform().x).toBe(0);
  });
});
