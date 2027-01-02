// The hands on the map: pointer, wheel and keyboard move the view (mapView.ts).
import { type RefObject, useEffect, useLayoutEffect, useState } from "react";

import { MapView, type Picture, type Show } from "./mapView";

/** One step of a wheel that counts in lines. */
const LINE = 40;
/** How much closer one pixel of the wheel comes, and one of two fingers that pull apart; no event counts more than this. */
const CLOSER = { wheel: 0.0016, pinch: 0.01, most: 240 };
const KEYS: Record<string, number> = { "+": 1.25, "=": 1.25, "-": 0.8 };

/** Listens as long as the map is there. Returns how to stop. */
function listen(el: HTMLElement, view: MapView): () => void {
  const { pan } = view;
  let pointer: number | null = null;
  let dragged = false;
  const off = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(
    kind: K,
    act: (e: HTMLElementEventMap[K]) => void,
    more: AddEventListenerOptions = {},
  ) => el.addEventListener(kind, act, { ...more, signal: off.signal });

  // (the card itself stays where it is, only what is in it turns: so nothing flickers at its edge)
  const pointAt = (e: PointerEvent) => {
    const card = (e.target as Element).closest<HTMLElement>("[data-card]");
    const id = card?.dataset.card;
    if (!card || !id || !Number.isFinite(Number(id))) {
      view.point(null);
      return;
    }
    const { left, top, width, height } = card.getBoundingClientRect();
    const part = (n: number) => Math.min(1, Math.max(-1, n * 2 - 1));
    view.point(id, part((e.clientX - left) / width), -part((e.clientY - top) / height));
  };
  on("pointerdown", (e) => {
    if (e.button !== 0 || pointer !== null) return;
    pointer = e.pointerId;
    dragged = false;
    pan.press(e.clientX, e.clientY, e.timeStamp);
  });
  const move = (e: PointerEvent) => {
    if (e.pointerId !== pointer) {
      if (e.pointerType === "mouse" && !e.buttons) pointAt(e);
      return;
    }
    const before = pan.dragging;
    pan.drag(e.clientX, e.clientY, e.timeStamp);
    if (!pan.dragging) return;
    if (!before || !dragged) {
      dragged = true;
      el.setPointerCapture(pointer);
      el.classList.add("is-dragged");
      view.take();
    }
    view.wake("all");
  };
  on("pointermove", move);
  on("pointerenter", (e) => view.mouse(e.pointerType === "mouse"));
  on("pointerleave", () => view.mouse(false));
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
  // (a quick drag from the edge is outside before the map has hold of the pointer: it counts all the same)
  const outside = (act: (e: PointerEvent) => void) => (e: PointerEvent) => {
    if (e.pointerId === pointer && !el.contains(e.target as Node)) act(e);
  };
  window.addEventListener("pointermove", outside(move), { signal: off.signal });
  window.addEventListener("pointerup", outside(letGo), { signal: off.signal });
  window.addEventListener("pointercancel", outside(letGo), { signal: off.signal });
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
      e.preventDefault();
      const unit = e.deltaMode === 1 ? LINE : e.deltaMode === 2 ? el.clientHeight : 1;
      // (what goes sideways means another place, everything else another size)
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        view.aside(e.deltaX * unit);
        return;
      }
      const far = Math.min(CLOSER.most, Math.max(-CLOSER.most, e.deltaY * unit));
      const box = el.getBoundingClientRect();
      const towards = { x: e.clientX - box.left, y: e.clientY - box.top };
      view.zoomBy(Math.exp(-far * (e.ctrlKey ? CLOSER.pinch : CLOSER.wheel)), towards);
    },
    { passive: false },
  );
  on("focusin", (e) => {
    const target = e.target as HTMLElement;
    const id = target.closest<HTMLElement>("[data-card]")?.dataset.card;
    if (!id || id === "goal" || !target.matches(":focus-visible")) return;
    view.comeTo(id === "done" ? id : Number(id));
  });
  on("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || !(e.key in KEYS || e.key === "0")) return;
    e.preventDefault();
    if (e.key === "0") view.home();
    else view.zoomBy(KEYS[e.key]);
  });
  return () => off.abort();
}

/** `picture`: null as long as it is not known how high the cards are. */
export function useMapView(
  section: RefObject<HTMLElement | null>,
  thread: number | null,
  show: Show,
  picture: Picture | null,
  motion: { still: boolean; turns: boolean },
): MapView {
  const { still, turns } = motion;
  // (the first task of a thread stays the first one)
  const [view] = useState(() => new MapView(thread));
  useLayoutEffect(() => {
    view.attach(section.current!);
    return () => view.stop();
  }, [view, section]);
  useEffect(() => listen(section.current!, view), [view, section]);
  useLayoutEffect(() => {
    if (!picture) return;
    view.drawWith(show, still, turns);
    view.set(picture);
  }, [view, picture, show, still, turns]);
  return view;
}
