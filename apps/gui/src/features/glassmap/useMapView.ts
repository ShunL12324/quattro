// The hands on the map: pointer, wheel and keyboard move the view (mapView.ts).
import { type RefObject, useEffect, useLayoutEffect, useState } from "react";

import type { GlassScene } from "./glass/scene";
import { MapView, type Picture } from "./mapView";
import type { NodeId } from "./plan";

/** One step of a wheel that counts in lines, and in pages. */
const LINE = 40;

/** Listens as long as the map is there. Returns how to stop. */
function listen(el: HTMLElement, view: MapView, onMove: () => void): () => void {
  const { pan } = view;
  let pointer: number | null = null;
  let dragged = false;
  const off = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(
    kind: K,
    act: (e: HTMLElementEventMap[K]) => void,
    more: AddEventListenerOptions = {},
  ) => el.addEventListener(kind, act, { ...more, signal: off.signal });

  on("pointerdown", (e) => {
    if (e.button !== 0 || pointer !== null) return;
    pointer = e.pointerId;
    dragged = false;
    pan.press(e.clientX, e.clientY, e.timeStamp);
  });
  on("pointermove", (e) => {
    if (e.pointerId !== pointer) return;
    const before = pan.dragging;
    pan.drag(e.clientX, e.clientY, e.timeStamp);
    if (!pan.dragging) return;
    if (!before || !dragged) {
      dragged = true;
      el.setPointerCapture(pointer);
      el.classList.add("is-dragged");
      onMove();
    }
    view.wake(true);
  });
  const letGo = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    dragged = !pan.letGo(e.timeStamp);
    el.classList.remove("is-dragged");
    view.wake();
  };
  on("pointerup", letGo);
  on("pointercancel", letGo);
  on("lostpointercapture", letGo);
  // (the end of a drag is no click, whatever lies below it)
  on(
    "click",
    (e) => {
      if (!dragged || e.detail === 0) return;
      e.stopPropagation();
      e.preventDefault();
    },
    { capture: true },
  );
  on("dragstart", (e) => e.preventDefault());
  on(
    "wheel",
    (e) => {
      if (e.ctrlKey) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? LINE : e.deltaMode === 2 ? el.clientHeight : 1;
      const aside = e.shiftKey && !e.deltaX;
      if (!pan.wheel((aside ? e.deltaY : e.deltaX) * unit, (aside ? 0 : e.deltaY) * unit)) return;
      onMove();
      view.wake(true);
    },
    { passive: false },
  );
  on("focusin", (e) => {
    const target = e.target as HTMLElement;
    const id = target.closest<HTMLElement>("[data-card]")?.dataset.card;
    if (!id || id === "goal" || !target.matches(":focus-visible")) return;
    view.comeTo(id === "done" ? id : (Number(id) as NodeId));
  });
  return () => off.abort();
}

/** `picture`: null as long as it is not known how high the cards are. */
export function useMapView(
  section: RefObject<HTMLElement | null>,
  thread: number,
  show: (scene: GlassScene, moving: boolean) => boolean,
  picture: Picture | null,
  still: boolean,
  onMove: () => void,
): MapView | null {
  const [view, setView] = useState<MapView | null>(null);
  useLayoutEffect(() => {
    const el = section.current!;
    const made = new MapView(el, thread, show);
    setView(made);
    return () => made.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the first task of a thread stays the first one
  }, [section]);
  useEffect(() => (view ? listen(section.current!, view, onMove) : undefined), [view, section, onMove]);
  useLayoutEffect(() => {
    if (!view || !picture) return;
    view.pan.still = still;
    view.drawWith(show);
    view.set(picture);
  }, [view, picture, show, still]);
  return view;
}
