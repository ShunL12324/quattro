// Ordered navigation surfaces shared between the store, side panel and command palette.
// Kept free of React, store and feature imports so every layer can derive exhaustive maps.

/** The project's side-panel tabs in display order (`panel:tabs.<id>`). */
export const PANEL_TABS = ["changes", "graph", "files", "library", "settings"] as const;
export type PanelTab = (typeof PANEL_TABS)[number];

/** Shared rules for one project tab across the panel, store and command palette. */
export interface PanelTabSpec {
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
    needsRepo: true,
    showOnReadError: true,
    refreshesChanges: true,
    palette: { key: "changes", icon: "diff", labelKey: "palette.changes", badgeKind: "panel" },
  },
  graph: {
    needsRepo: true,
    showOnReadError: false,
    refreshesChanges: true,
    palette: { key: "commits", icon: "commit", labelKey: "palette.commits", badgeKind: "panel" },
  },
  files: {
    needsRepo: false,
    showOnReadError: false,
    refreshesChanges: false,
    palette: { key: "files", icon: "folder", labelKey: "palette.files", badgeKind: "panel" },
  },
  library: {
    needsRepo: false,
    showOnReadError: false,
    refreshesChanges: false,
    palette: { key: "library", icon: "library", labelKey: "palette.library", badgeKind: "panel" },
  },
  settings: {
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
