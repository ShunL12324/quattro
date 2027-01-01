import { describe, expect, it } from "vitest";

import {
  fitPlaces,
  PANEL_TAB_SPECS,
  PANEL_TABS,
  panelPlaces,
  SETTINGS_SECTIONS,
  visiblePaletteTabs,
  visiblePanelTabs,
} from "./navigation";

describe("project tab definitions", () => {
  it("keeps the exact tab order and maps every tab in PANEL_TAB_SPECS", () => {
    expect(PANEL_TABS).toEqual(["changes", "graph", "files", "library", "settings"]);
    expect(Object.keys(PANEL_TAB_SPECS)).toEqual([...PANEL_TABS]);
  });

  it("shows all tabs when a project has Git roots", () => {
    expect(visiblePanelTabs({ hasChanges: true, firstChangesReadFailed: false })).toEqual([
      "changes",
      "graph",
      "files",
      "library",
      "settings",
    ]);
    expect(visiblePaletteTabs(true)).toEqual(["changes", "graph", "files", "library", "settings"]);
  });

  it("hides Git tabs when a project has no roots", () => {
    expect(visiblePanelTabs({ hasChanges: false, firstChangesReadFailed: false })).toEqual([
      "files",
      "library",
      "settings",
    ]);
    expect(visiblePaletteTabs(false)).toEqual(["files", "library", "settings"]);
  });

  it("shows Changes (not Commits) in the panel on a failed first read, while the palette still gates both on roots", () => {
    expect(visiblePanelTabs({ hasChanges: false, firstChangesReadFailed: true })).toEqual([
      "changes",
      "files",
      "library",
      "settings",
    ]);
    expect(visiblePaletteTabs(false)).toEqual(["files", "library", "settings"]);
  });

  it("preserves palette keys, icons, i18n keys, badge kinds, and refresh rules", () => {
    expect(PANEL_TABS.map((id) => ({ id, ...PANEL_TAB_SPECS[id].palette }))).toEqual([
      { id: "changes", key: "changes", icon: "diff", labelKey: "palette.changes", badgeKind: "panel" },
      { id: "graph", key: "commits", icon: "commit", labelKey: "palette.commits", badgeKind: "panel" },
      { id: "files", key: "files", icon: "folder", labelKey: "palette.files", badgeKind: "panel" },
      { id: "library", key: "library", icon: "library", labelKey: "palette.library", badgeKind: "panel" },
      { id: "settings", key: "set", icon: "dial", labelKey: "palette.groupSettings", badgeKind: "settings" },
    ]);
    expect(PANEL_TABS.filter((id) => PANEL_TAB_SPECS[id].refreshesChanges)).toEqual(["changes", "graph"]);
  });
});

describe("the tabs of the side panel", () => {
  it("has the tasks and the members before the project's tabs, commits and settings in the menu", () => {
    expect(panelPlaces([...PANEL_TABS])).toEqual({
      row: ["tasks", "members", "changes", "files", "library"],
      menu: ["graph", "settings"],
    });
  });

  it("takes from the right what has no room, but never one that is chosen", () => {
    const widths: [string, number][] = [
      ["a", 50],
      ["b", 60],
      ["c", 70],
    ];
    expect(fitPlaces(widths, ["a"], 184, 2)).toEqual(["a", "b", "c"]);
    expect(fitPlaces(widths, ["a"], 183, 2)).toEqual(["a", "b"]);
    expect(fitPlaces(widths, ["c"], 183, 2)).toEqual(["a", "c"]);
    expect(fitPlaces(widths, ["b", "c"], 20, 2)).toEqual(["b", "c"]);
  });
});

describe("app settings section definitions", () => {
  it("keeps the exact settings section order", () => {
    expect(SETTINGS_SECTIONS).toEqual([
      "appearance",
      "notifications",
      "channels",
      "remote",
      "engines",
      "statistics",
      "updates",
      "about",
    ]);
  });
});
