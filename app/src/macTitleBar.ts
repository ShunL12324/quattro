import { getCurrentWindow } from "@tauri-apps/api/window";

import { getPrefs } from "./prefs.ts";

/** The native title bar is see-through and shows the window's own colour: it is kept that of the page around it. */
export function matchTitleBar() {
  const root = document.documentElement;
  const paint = () => {
    const { theme } = getPrefs();
    const base = getComputedStyle(root).getPropertyValue("--base").trim();
    const window = getCurrentWindow();
    void window.setTheme(theme === "system" ? null : theme).catch(console.error);
    if (/^#[0-9a-f]{6}$/i.test(base)) void window.setBackgroundColor(base as `#${string}`).catch(console.error);
  };
  paint();
  new MutationObserver(paint).observe(root, { attributeFilter: ["data-theme"] });
}
