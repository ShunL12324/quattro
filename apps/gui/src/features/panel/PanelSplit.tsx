// The divider between two views of the side panel: dragged, or moved with ↑/↓ when focused, it gives height from
// one to the other; Home or a double-click goes back to the default. Each view has a share of the height, kept for
// the window (like the dock's width): with a view off, the others divide its height in the same proportion. While
// dragging only CSS variables change: nothing renders again.
import { useTranslation } from "react-i18next";

import { type PanelView } from "../../lib/store";
import { apply, DEFAULT, keep, saved, type Shares } from "./shares";

/** px per ↑/↓ */
const STEP = 16;
/** The least height of a view. */
const LEAST = 120;

export function PanelSplit({ above, below }: { above: PanelView; below: PanelView }) {
  const { t } = useTranslation("panel");

  /** The shares once the divider is `dy` px further down. */
  const mover = (split: HTMLElement) => {
    const height = (v: PanelView) =>
      split.parentElement!.querySelector<HTMLElement>(`:scope > [data-view="${v}"]`)!.offsetHeight;
    const [top, both] = [height(above), height(above) + height(below)];
    const shares = saved();
    const sum = shares[above] + shares[below];
    return (dy: number): Shares => {
      const next = Math.max(LEAST, Math.min(both - LEAST, top + dy));
      const share = (sum * next) / Math.max(1, both);
      return { ...shares, [above]: share, [below]: sum - share };
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const moved = mover(el);
    el.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    let current: Shares | null = null;
    const onMove = (ev: PointerEvent) => apply((current = moved(ev.clientY - startY)));
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      if (current) keep(current);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const dir = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (!dir && e.key !== "Home") return;
    e.preventDefault();
    keep(dir ? mover(e.currentTarget)(dir * STEP) : DEFAULT);
  };

  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- WAI-ARIA focusable window splitter uses role="separator" with Arrow/Home keys
    <div
      className="panel-split"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("resizeViews", { above: t(`views.${above}`), below: t(`views.${below}`) })}
      // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- focusable WAI-ARIA window splitter requires tabIndex={0}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => keep(DEFAULT)}
    />
  );
}
