// The divider between the members (top of the side panel) and the tabs below: dragged, or moved with
// ↑/↓ when focused, it sets how tall the member list is; Home or a double-click goes back to the
// default. The height is kept for the window (like the dock's width) and applies to every group's
// panel. While dragging only a CSS variable changes: nothing renders again.
import { useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";

const KEY = "quattro.teamHeight";
/** px per ↑/↓ */
const STEP = 16;

function saved(): number | null {
  const v = Number(localStorage.getItem(KEY));
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Sets the member list's height for every panel (null: the default, by the number of members). */
function apply(px: number | null) {
  const root = document.documentElement;
  if (px === null) {
    root.style.removeProperty("--team-size");
    delete root.dataset.teamSized;
  } else {
    root.style.setProperty("--team-size", `${Math.round(px)}px`);
    // the members may then take what the tabs leave (design/css/tasks.css)
    root.dataset.teamSized = "";
  }
}

function keep(px: number | null) {
  apply(px);
  if (px === null) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, String(Math.round(px)));
}

/** How tall the member list may be in this panel: room for two members, and for the tabs' own minimum. */
function bounds(split: HTMLElement) {
  const panel = split.closest<HTMLElement>(".panel");
  const surface = panel?.querySelector<HTMLElement>(".team-surface");
  const list = surface?.querySelector<HTMLElement>(".team-list");
  if (!panel || !surface || !list) return null;
  const style = getComputedStyle(list);
  const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const row = list.querySelector<HTMLElement>(".member")?.offsetHeight || 36;
  const title = surface.firstElementChild instanceof HTMLElement ? surface.firstElementChild.offsetHeight : 0;
  const tabs = parseFloat(getComputedStyle(panel).getPropertyValue("--tabs-min")) || 180;
  const min = 2 * row + pad;
  const max = Math.max(min, panel.clientHeight - title - tabs);
  return { list, min, max };
}

export function PanelSplit() {
  const { t } = useTranslation("panel");
  // the kept height, once the window opens
  useLayoutEffect(() => apply(saved()), []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const b = bounds(e.currentTarget);
    if (!b) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startH = b.list.getBoundingClientRect().height;
    let current = startH;
    const onMove = (ev: PointerEvent) => {
      current = Math.max(b.min, Math.min(b.max, startH + ev.clientY - startY));
      apply(current);
    };
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      if (current !== startH) keep(current);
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
    const b = dir ? bounds(e.currentTarget) : null;
    if (!b) return;
    e.preventDefault();
    const h = b.list.getBoundingClientRect().height;
    keep(Math.max(b.min, Math.min(b.max, h + dir * STEP)));
  };

  return (
    <div
      className="panel-split"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("resizeMembers")}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => keep(null)}
    />
  );
}
