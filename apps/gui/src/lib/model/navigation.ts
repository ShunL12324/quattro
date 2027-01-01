// Ordered navigation surfaces shared between the store, side panel and command palette.
// Kept free of React, store and feature imports so every layer can derive exhaustive maps.

/** No room for the side panel beside the conversation, in a window with threads: it lies over it (app/threads.css). */
export const PANEL_LIES_OVER = "(max-width: 1040px)";

/** The project's side-panel tabs in the command palette's order (`panel:tabs.<id>`). */
export const PANEL_TABS = ["changes", "graph", "files", "library", "settings"] as const;
export type PanelTab = (typeof PANEL_TABS)[number];

/** Shared rules for one project tab across the panel, store and command palette. */
export interface PanelTabSpec {
  /** Whether the tab stands in the panel's "…" menu, not in its row. */
  inMenu: boolean;
  /** Whether the tab requires Git roots (`roots.length > 0`) to appear. */
  needsRepo: boolean;
  /** Whether the side panel still shows the tab after a failed first changes read so it can explain why. */
  showOnReadError: boolean;
  /** Whether opening the tab refreshes the project's working changes. */
  refreshesChanges: boolean;
  /** Command palette entry metadata (keeps existing row keys, icons, i18n keys and badge groups). */
  palette: {
    key: string;
    icon: string;
    labelKey: "palette.changes" | "palette.commits" | "palette.files" | "palette.library" | "palette.groupSettings";
    badgeKind: "panel" | "settings";
  };
}

export const PANEL_TAB_SPECS: Record<PanelTab, PanelTabSpec> = {
  changes: {
    inMenu: false,
    needsRepo: true,
    showOnReadError: true,
    refreshesChanges: true,
    palette: { key: "changes", icon: "diff", labelKey: "palette.changes", badgeKind: "panel" },
  },
  graph: {
    inMenu: true,
    needsRepo: true,
    showOnReadError: false,
    refreshesChanges: true,
    palette: { key: "commits", icon: "commit", labelKey: "palette.commits", badgeKind: "panel" },
  },
  files: {
    inMenu: false,
    needsRepo: false,
    showOnReadError: false,
    refreshesChanges: false,
    palette: { key: "files", icon: "folder", labelKey: "palette.files", badgeKind: "panel" },
  },
  library: {
    inMenu: false,
    needsRepo: false,
    showOnReadError: false,
    refreshesChanges: false,
    palette: { key: "library", icon: "library", labelKey: "palette.library", badgeKind: "panel" },
  },
  settings: {
    inMenu: true,
    needsRepo: false,
    showOnReadError: false,
    refreshesChanges: false,
    palette: { key: "set", icon: "dial", labelKey: "palette.groupSettings", badgeKind: "settings" },
  },
};

/** Tabs shown in the project side panel, in order. */
export function visiblePanelTabs({
  hasChanges,
  firstChangesReadFailed,
}: {
  hasChanges: boolean;
  firstChangesReadFailed: boolean;
}): PanelTab[] {
  return PANEL_TABS.filter((id) => {
    const spec = PANEL_TAB_SPECS[id];
    return !spec.needsRepo || hasChanges || (spec.showOnReadError && firstChangesReadFailed);
  });
}

/** What the side panel can show: the open thread's tasks, the project's members, and the project's tabs. */
export type PanelPlace = "tasks" | "members" | PanelTab;

/** The project's places: its head opens them, not the panel's tabs. */
export const PROJECT_PLACES = ["members", "library"] as const;
export type ProjectPlace = (typeof PROJECT_PLACES)[number];
export const isProjectPlace = (place: PanelPlace): place is ProjectPlace => place === "members" || place === "library";

/** The panel's tabs in their order: those with a place in the row, then those of its "…" menu. `together`: what is
 *  shown under each other, where the project's places have a tab too. */
export function panelPlaces(tabs: PanelTab[], together: PanelPlace[] = []): { row: PanelPlace[]; menu: PanelTab[] } {
  const here = (id: PanelPlace) => !isProjectPlace(id) || together.includes(id);
  return {
    row: (["tasks", "members", ...tabs.filter((id) => !PANEL_TAB_SPECS[id].inMenu)] as const).filter(here),
    menu: tabs.filter((id) => PANEL_TAB_SPECS[id].inMenu),
  };
}

/** Which of the tabs have room in the row: what does not fit goes, from the right, but never one that is `chosen`.
 *  `widths` are in the row's order, `room` is what the row has beside its menu. */
export function fitPlaces<T extends string>(widths: [T, number][], chosen: T[], room: number, gap: number): T[] {
  const kept = [...widths];
  const need = () => kept.reduce((sum, [, w]) => sum + w + gap, -gap);
  while (need() > room) {
    const at = kept.map(([id]) => !chosen.includes(id)).lastIndexOf(true);
    if (at < 0) break;
    kept.splice(at, 1);
  }
  return kept.map(([id]) => id);
}

/** Tabs offered in the command palette, in order (both Git commands require roots). */
export function visiblePaletteTabs(hasChanges: boolean): PanelTab[] {
  return PANEL_TABS.filter((id) => !PANEL_TAB_SPECS[id].needsRepo || hasChanges);
}

/** App settings sections in display order (`settings:sections.<id>`). */
export const SETTINGS_SECTIONS = [
  "appearance",
  "notifications",
  "channels",
  "remote",
  "engines",
  "statistics",
  "updates",
  "about",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
