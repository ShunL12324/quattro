// Ordered navigation surfaces shared between the store, the panel and the command palette.
// Kept free of React, store and feature imports so every layer can derive exhaustive maps.

/** No room for the side panel beside the conversation, in a window with threads: it lies over it (app/threads.css). */
export const PANEL_LIES_OVER = "(max-width: 1040px)";

/** The side panel's tabs, in their order: the open thread's tasks, what changed, and the project's own. */
export const PANEL_PAGES = ["tasks", "changes", "files", "members", "library", "settings"] as const;
export type PanelPage = (typeof PANEL_PAGES)[number];

/** Which of the tabs have room in the row: what does not fit goes, from the right, but never the one that is
 *  `chosen`. */
export function fitPages<T extends string>(widths: [T, number][], chosen: T, room: number): T[] {
  const kept = [...widths];
  const need = () => kept.reduce((sum, [, w]) => sum + w, 0);
  while (need() > room) {
    const at = kept.map(([id]) => id !== chosen).lastIndexOf(true);
    if (at < 0) break;
    kept.splice(at, 1);
  }
  return kept.map(([id]) => id);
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
