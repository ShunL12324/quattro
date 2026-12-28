// How the views of the side panel divide its height: a share for each, kept on this computer.
import { type RefObject, useLayoutEffect } from "react";

import { PANEL_VIEWS, type PanelView } from "../../lib/store";

const KEY = "quattro.panelShares";
export type Shares = Record<PanelView, number>;
export const DEFAULT: Shares = { members: 57, tasks: 21, project: 22 };

export function saved(): Shares {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Shares>;
    return PANEL_VIEWS.every((v) => Number.isFinite(kept[v]) && Number(kept[v]) > 0) ? (kept as Shares) : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

/** Sizes the panel's views directly on each `.panel-view` instead of mutating inherited custom
 *  properties on `:root`, so dragging a panel divider never restyles the rest of the app. */
export function apply(shares: Shares, panel?: ParentNode | null) {
  const root = panel ?? document.querySelector(".panel");
  if (!root) return;
  for (const v of PANEL_VIEWS) {
    const view = root.querySelector<HTMLElement>(`:scope > .panel-view[data-view="${v}"]`);
    if (view) view.style.flexGrow = String(shares[v]);
  }
}

export function keep(shares: Shares, panel?: ParentNode | null) {
  apply(shares, panel);
  if (shares === DEFAULT) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, JSON.stringify(shares));
}

/** Puts the kept heights in place, once the panel is there or a view turns back on. */
export function usePanelShares(panel: RefObject<HTMLElement | null>, views: Record<PanelView, boolean>) {
  const { members, tasks, project } = views;
  useLayoutEffect(() => apply(saved(), panel.current), [panel, members, tasks, project]);
}
