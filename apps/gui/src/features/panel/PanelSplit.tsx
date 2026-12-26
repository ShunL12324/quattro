// The divider between the tasks and the project's tabs below them: dragged, or moved with ↑/↓ when focused, it sets
// how tall the tabs are; Home or a double-click goes back to the default (half each). The height is kept for the
// window (like the dock's width) and applies to every project's panel. While dragging only a CSS variable changes:
// nothing renders again.
import { useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";

const KEY = "quattro.tabsHeight";
/** px per ↑/↓ */
const STEP = 16;
/** The least height of the tabs, and of the tasks. */
const LEAST = 140;

function saved(): number | null {
  const v = Number(localStorage.getItem(KEY));
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Sets the tabs' height for every panel (null: the default). */
function apply(px: number | null) {
  const root = document.documentElement;
  if (px === null) root.style.removeProperty("--tabs-size");
  else root.style.setProperty("--tabs-size", `${Math.round(px)}px`);
}

function keep(px: number | null) {
  apply(px);
  if (px === null) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, String(Math.round(px)));
}

/** How tall the tabs are, and how tall they may be: the tasks keep their least. */
function bounds(split: HTMLElement) {
  const tabs = split.nextElementSibling as HTMLElement;
  const tasks = split.parentElement!.querySelector<HTMLElement>(":scope > .tasks-view")!;
  const now = tabs.offsetHeight;
  return { now, max: Math.max(LEAST, now + tasks.offsetHeight - LEAST) };
}

export function PanelSplit() {
  const { t } = useTranslation("panel");
  // the kept height, once the window opens
  useLayoutEffect(() => apply(saved()), []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const { now, max } = bounds(e.currentTarget);
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    let current = now;
    const onMove = (ev: PointerEvent) => {
      current = Math.max(LEAST, Math.min(max, now - ev.clientY + startY));
      apply(current);
    };
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      if (current !== now) keep(current);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Home") {
      e.preventDefault();
      keep(null);
      return;
    }
    const dir = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    const { now, max } = bounds(e.currentTarget);
    keep(Math.max(LEAST, Math.min(max, now - dir * STEP)));
  };

  return (
    <div
      className="panel-split"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("resizeTabs")}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => keep(null)}
    />
  );
}
