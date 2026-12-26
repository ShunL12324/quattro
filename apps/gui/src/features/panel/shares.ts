// How the views of the side panel divide its height: a share for each, kept on this computer.
import { useLayoutEffect } from "react";

import { PANEL_VIEWS, type PanelView } from "../../lib/store";

const KEY = "quattro.panelShares";
export type Shares = Record<PanelView, number>;
export const DEFAULT: Shares = { members: 38, tasks: 32, project: 30 };

export function saved(): Shares {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Shares>;
    return PANEL_VIEWS.every((v) => Number(kept[v]) > 0) ? (kept as Shares) : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

export function apply(shares: Shares) {
  for (const v of PANEL_VIEWS) document.documentElement.style.setProperty(`--share-${v}`, String(shares[v]));
}

export function keep(shares: Shares) {
  apply(shares);
  if (shares === DEFAULT) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, JSON.stringify(shares));
}

/** Puts the kept heights in place, once the panel is there. */
export function usePanelShares() {
  useLayoutEffect(() => apply(saved()), []);
}
