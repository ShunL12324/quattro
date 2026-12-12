// Shows a file in the system's file manager (desktop app only); opens a file that is not on this
// computer (a paired computer's, through the local daemon).
import { ApiError, errorText, inTauri } from "./api";
import { actions } from "./store";

/**
 * Opens a file served at `url` by the local daemon (a paired computer's file reaches this one only
 * that way): the desktop app downloads it into Downloads and opens it with the system's app, never
 * handing the URL (it carries the local token) to a browser. In a browser: a new tab.
 */
export async function openDownload(url: string, name: string) {
  if (!inTauri) {
    window.open(url, "_blank", "noreferrer");
    return;
  }
  try {
    const res = await fetch(url);
    if (!res.ok) throw ApiError.from(await res.text());
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_download", bytes, { headers: { "x-name": encodeURIComponent(name) } });
  } catch (e) {
    actions.fail(errorText(e));
  }
}

export async function reveal(path: string) {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path).catch((e) => actions.fail(String((e as Error).message ?? e)));
}
