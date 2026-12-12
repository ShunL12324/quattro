// Shows a file in the system's file manager (desktop app only); opens a file that is not on this
// computer (a paired computer's, through the local daemon).
import { ApiError, inTauri } from "./api";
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
    const source = new URL(url);
    source.searchParams.delete("token");
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_download", { resource: source.pathname + source.search, name });
  } catch (e) {
    actions.fail(ApiError.from(String(e)).message);
  }
}

export async function reveal(path: string) {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path).catch((e) => actions.fail(String((e as Error).message ?? e)));
}
