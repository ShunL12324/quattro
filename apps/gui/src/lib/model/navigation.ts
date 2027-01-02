// Ordered navigation surfaces shared between the store, the windows and the command palette.
// Kept free of React, store and feature imports so every layer can derive exhaustive maps.

/** No room for the side panel beside the conversation, in a window with threads: it lies over it (app/threads.css). */
export const PANEL_LIES_OVER = "(max-width: 1040px)";

/** What belongs to the whole project: its head opens them. */
export const PROJECT_PLACES = ["members", "library", "settings"] as const;
/** What opens in a large window over the chat (app/PlaceWindows.tsx). */
export type Place = (typeof PROJECT_PLACES)[number] | "changes";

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
