// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CanvasViewport, type CanvasViewportHandle } from "./CanvasViewport";

const VIEWPORT_BOX = { width: 400, height: 300, left: 20, top: 40 };

function makeRect(): DOMRect {
  return {
    x: VIEWPORT_BOX.left,
    y: VIEWPORT_BOX.top,
    left: VIEWPORT_BOX.left,
    top: VIEWPORT_BOX.top,
    right: VIEWPORT_BOX.left + VIEWPORT_BOX.width,
    bottom: VIEWPORT_BOX.top + VIEWPORT_BOX.height,
    width: VIEWPORT_BOX.width,
    height: VIEWPORT_BOX.height,
    toJSON: () => ({}),
  };
}

class StubResizeObserver {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(target: Element) {
    this.cb([{ target } as ResizeObserverEntry], this);
  }
  unobserve() {}
  disconnect() {}
}

function pointerEvent(type: string, init: Partial<PointerEventInit> & { pointerType?: string } = {}) {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    pointerType: "touch",
    ...init,
  });
}

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);

  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-canvas-viewport") ? VIEWPORT_BOX.width : 120;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-canvas-viewport") ? VIEWPORT_BOX.height : 48;
    },
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => makeRect());
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CanvasViewport pointer capture transfer", () => {
  it("keeps touch and pen drags alive across child-to-viewport capture transfer and stops on real viewport capture loss", async () => {
    const ref = createRef<CanvasViewportHandle>();

    await act(async () => {
      root.render(
        <CanvasViewport ref={ref} worldWidth={1200} worldHeight={900} resetKey={1}>
          <button type="button" data-flat-task="" aria-label="t1" />
        </CanvasViewport>,
      );
    });

    const vp = host.querySelector<HTMLDivElement>("[data-canvas-viewport]")!;
    const world = host.querySelector<HTMLDivElement>("[data-canvas-world]")!;
    const childBtn = host.querySelector<HTMLButtonElement>("[data-flat-task]")!;

    const captured = new Set<number>();
    const setCap = vi.fn((id: number) => {
      captured.add(id);
    });
    const releaseCap = vi.fn((id: number) => {
      captured.delete(id);
    });
    Object.defineProperties(vp, {
      setPointerCapture: { configurable: true, value: setCap },
      releasePointerCapture: { configurable: true, value: releaseCap },
      hasPointerCapture: { configurable: true, value: (id: number) => captured.has(id) },
    });

    const verifyTransfer = async (target: HTMLElement, pointerType: "touch" | "pen", pointerId: number) => {
      setCap.mockClear();
      releaseCap.mockClear();
      const start = ref.current!.getTransform();

      // Child down -> threshold move takes capture on viewport -> child dispatches bubbling lostpointercapture.
      await act(async () => {
        target.dispatchEvent(
          pointerEvent("pointerdown", { pointerType, pointerId, clientX: 240, clientY: 220, buttons: 1 }),
        );
        target.dispatchEvent(
          pointerEvent("pointermove", { pointerType, pointerId, clientX: 210, clientY: 200, buttons: 1 }),
        );
        target.dispatchEvent(pointerEvent("lostpointercapture", { pointerType, pointerId }));
      });
      expect(setCap).toHaveBeenCalledWith(pointerId);
      expect(releaseCap).not.toHaveBeenCalledWith(pointerId);
      expect(captured.has(pointerId)).toBe(true);
      expect(vp.getAttribute("data-dragging")).toBe("1");
      expect(ref.current!.getTransform().x).toBeCloseTo(start.x - 30, 1);
      expect(ref.current!.getTransform().y).toBeCloseTo(start.y - 20, 1);

      // Second move continues panning smoothly after the bubbling child loss.
      await act(async () => {
        vp.dispatchEvent(
          pointerEvent("pointermove", { pointerType, pointerId, clientX: 160, clientY: 165, buttons: 1 }),
        );
      });
      const afterSecondMove = ref.current!.getTransform();
      expect(afterSecondMove.x).toBeCloseTo(start.x - 80, 1);
      expect(afterSecondMove.y).toBeCloseTo(start.y - 55, 1);

      // Real lostpointercapture on the viewport itself ends the drag and blocks further movement.
      await act(async () => {
        vp.dispatchEvent(pointerEvent("lostpointercapture", { pointerType, pointerId }));
        vp.dispatchEvent(pointerEvent("pointermove", { pointerType, pointerId, clientX: 90, clientY: 90, buttons: 1 }));
      });
      expect(vp.getAttribute("data-dragging")).toBeNull();
      expect(ref.current!.getTransform()).toEqual(afterSecondMove);
    };

    await verifyTransfer(childBtn, "touch", 21);
    await verifyTransfer(world, "pen", 22);
    await verifyTransfer(childBtn, "pen", 23);
    await verifyTransfer(world, "touch", 24);
  });
});
