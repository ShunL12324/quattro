// Right-dock width persistence and live pointer resize: drags mutate only non-inherited
// `--dock-live` on the 3 layout elements (.columns, .dock-toggle, .dock-resize) coalesced to
// one rAF per frame, avoiding full-tree inherited custom-property recalculation on `.desktop`.
import type { PointerEvent as ReactPointerEvent } from "react";

const DOCK_KEY = "quattro.dockWidth";
export const DOCK_MIN = 252;
export const DOCK_MAX = 1000; // (--dock-max in window.css)

export function loadDockWidth(): number | null {
  const raw = Number(localStorage.getItem(DOCK_KEY));
  return Number.isFinite(raw) && raw >= DOCK_MIN && raw <= DOCK_MAX ? raw : null;
}

export function persistDockWidth(w: number | null) {
  if (w === null) localStorage.removeItem(DOCK_KEY);
  else localStorage.setItem(DOCK_KEY, String(Math.round(w)));
}

export function beginDockResize(
  e: ReactPointerEvent<HTMLDivElement>,
  app: HTMLElement | null,
  railCompact: boolean,
  dockWidth: number | null,
  onCommit: (width: number) => void,
) {
  e.preventDefault();
  const el = e.currentTarget;
  el.setPointerCapture(e.pointerId);
  const dockEl = app?.querySelector<HTMLElement>(".side-dock");
  const columnsEl = app?.querySelector<HTMLElement>(":scope > .columns");
  const toggleEl = app?.querySelector<HTMLElement>(":scope > .dock-toggle");
  const railEl = app?.querySelector<HTMLElement>(".rail");
  const threadEl = app?.querySelector<HTMLElement>(".thread-pane");
  const targets = [columnsEl, toggleEl, el].filter((node): node is HTMLElement => node !== null);
  const railW = railEl ? railEl.getBoundingClientRect().width : railCompact ? 60 : 216;
  const threadW = threadEl ? threadEl.getBoundingClientRect().width : 0;
  const reserve = threadW > 0 ? threadW + 400 : 494;
  const maxW = Math.max(DOCK_MIN, Math.min(DOCK_MAX, Math.floor(window.innerWidth - railW - reserve)));
  const startX = e.clientX;
  const startW = dockEl ? dockEl.getBoundingClientRect().width : (dockWidth ?? 320);
  const clampWidth = (clientX: number) => Math.max(DOCK_MIN, Math.min(maxW, Math.round(startW + (startX - clientX))));

  let current = startW;
  let pendingX: number | null = null;
  let raf = 0;

  const onMove = (ev: PointerEvent) => {
    pendingX = ev.clientX;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (pendingX === null) return;
      current = clampWidth(pendingX);
      pendingX = null;
      const px = `${current}px`;
      for (const target of targets) target.style.setProperty("--dock-live", px);
    });
  };
  const onUp = () => {
    el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerup", onUp);
    el.removeEventListener("pointercancel", onUp);
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    if (pendingX !== null) {
      current = clampWidth(pendingX);
      pendingX = null;
    }
    for (const target of targets) target.style.removeProperty("--dock-live");
    onCommit(current);
  };
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", onUp);
  el.addEventListener("pointercancel", onUp);
}
