// ⌘-click on a link opens it in the browser, like a plain click. The opener plugin's own script takes
// plain clicks and leaves ⌘-clicks to the webview, which has no new window to open them in.
import { invoke } from "@tauri-apps/api/core";

const OPENS = new Set(["http:", "https:", "mailto:", "tel:"]);

function onClick(e: MouseEvent) {
  if (e.defaultPrevented || e.button !== 0 || !e.metaKey) return;
  const link = e.composedPath().find((n) => n instanceof HTMLAnchorElement);
  if (!link?.href || !OPENS.has(link.protocol)) return;
  e.preventDefault();
  void invoke("plugin:opener|open_url", { url: link.href });
}

export function openCommandClicks(): () => void {
  window.addEventListener("click", onClick);
  return () => window.removeEventListener("click", onClick);
}
