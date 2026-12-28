// The divider between two views of the side panel: dragged, or moved with ↑/↓ when focused, it gives height from
// one to the other; Home or a double-click goes back to the default. Each view has a share of the height, kept for
// the window (like the dock's width): with a view off, the others divide its height in the same proportion. While
// dragging only CSS variables change: nothing renders again.
import { useTranslation } from "react-i18next";

import { type PanelView } from "../../lib/store";
import { apply, DEFAULT, keep, saved, type Shares } from "./shares";

/** px per ↑/↓ */
const STEP = 16;
/** The least height of each view; scaled proportionally on very short frames so neither pane crushes. */
const LEAST: Record<PanelView, number> = { members: 180, tasks: 76, project: 76 };

export function PanelSplit({ above, below }: { above: PanelView; below: PanelView }) {
  const { t } = useTranslation("panel");

  /** The shares once the divider is `dy` px further down. */
  const mover = (split: HTMLElement) => {
    const height = (v: PanelView) =>
      split.parentElement!.querySelector<HTMLElement>(`:scope > [data-view="${v}"]`)!.offsetHeight;
    const [top, both] = [height(above), height(above) + height(below)];
    const shares = saved();
    if (both <= 0) return () => shares;
    const sum = shares[above] + shares[below];
    const totalMin = LEAST[above] + LEAST[below];
    const scale = both < totalMin ? both / totalMin : 1;
    const minTop = Math.floor(LEAST[above] * scale);
    const minBottom = Math.floor(LEAST[below] * scale);
    return (dy: number): Shares => {
      const next = Math.max(minTop, Math.min(both - minBottom, top + dy));
      const share = Math.max(0.01, Math.min(sum - 0.01, (sum * next) / both));
      return { ...shares, [above]: share, [below]: sum - share };
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const panel = el.parentElement;
    const moved = mover(el);
    el.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    let current: Shares | null = null;
    let pendingY: number | null = null;
    let raf = 0;
    const onMove = (ev: PointerEvent) => {
      pendingY = ev.clientY;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (pendingY !== null) {
          const y = pendingY;
          pendingY = null;
          apply((current = moved(y - startY)), panel);
        }
      });
    };
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      el.removeEventListener("lostpointercapture", onUp);
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (pendingY !== null) {
        current = moved(pendingY - startY);
        pendingY = null;
      }
      if (current) keep(current, panel);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    el.addEventListener("lostpointercapture", onUp);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const dir = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (!dir && e.key !== "Home") return;
    e.preventDefault();
    const el = e.currentTarget;
    keep(dir ? mover(el)(dir * STEP) : DEFAULT, el.parentElement);
  };

  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- WAI-ARIA focusable window splitter uses role="separator" with Arrow/Home keys
    <div
      className="panel-split"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("resizeViews", { above: t(`views.${above}`), below: t(`views.${below}`) })}
      data-split-above={above}
      data-split-below={below}
      // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- focusable WAI-ARIA window splitter requires tabIndex={0}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={(e) => keep(DEFAULT, e.currentTarget.parentElement)}
    />
  );
}
