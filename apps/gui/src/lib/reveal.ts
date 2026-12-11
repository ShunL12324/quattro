// Shows a file in the system's file manager (desktop app only); opens a URL in the browser.
import { actions } from "./store";

/** Opens a URL in the system's browser (in a browser: a new tab). */
export function openExternal(url: string) {
  if (!("__TAURI_INTERNALS__" in window)) {
    window.open(url, "_blank", "noreferrer");
    return;
  }
  void import("@tauri-apps/plugin-opener")
    .then((m) => m.openUrl(url))
    .catch((e) => actions.fail(String((e as Error).message ?? e)));
}

export async function reveal(path: string) {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path).catch((e) => actions.fail(String((e as Error).message ?? e)));
}
