// How the views of the side panel that are shown together divide its height: each has a share, kept for the window
// once a divider was dragged. A view that is alone has all of it.
import { type RefObject, useLayoutEffect } from "react";

import { PANEL_VIEWS, type PanelView } from "../../lib/store";

const KEY = "quattro.panelHeights";
export type Shares = Record<PanelView, number>;
export const DEFAULT: Shares = { tasks: 40, members: 30, project: 30 };
/** The least height of each view; scaled proportionally on very short frames so none crushes. */
export const LEAST: Record<PanelView, number> = { tasks: 180, members: 120, project: 120 };

export function saved(): Shares {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Shares> | null;
    return PANEL_VIEWS.every((v) => Number.isFinite(kept?.[v]) && Number(kept?.[v]) > 0) ? (kept as Shares) : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

/** Sizes each `.panel-view` itself instead of a custom property on `:root`, so dragging a divider never restyles the
 *  rest of the app. */
export function apply(shares: Shares, panel: ParentNode | null) {
  for (const v of PANEL_VIEWS) {
    const view = panel?.querySelector<HTMLElement>(`:scope > .panel-view[data-view="${v}"]`);
    if (view) view.style.flexGrow = String(shares[v]);
  }
}

export function keep(shares: Shares, panel: ParentNode | null) {
  if (shares === DEFAULT) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, JSON.stringify(shares));
  apply(shares, panel);
}

/** (a view is drawn first when it is first shown, the members each time: the shares are set again as one comes) */
export function usePanelShares(
  panel: RefObject<HTMLElement | null>,
  { tasks, members, project }: Record<PanelView, boolean>,
) {
  useLayoutEffect(() => apply(saved(), panel.current), [panel, tasks, members, project]);
}
