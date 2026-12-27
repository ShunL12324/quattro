// Opens a file of this computer with the system's default app, or shows it in the file manager
// (desktop app only); opens a file that is not on this computer (a paired computer's, through the
// local daemon).
import { ApiError, errorText, inTauri } from "./api";
import { actions } from "./store";

/**
 * Opens a file served at `url` by the local daemon (a paired computer's file reaches this one only
 * that way): the desktop app downloads it into Downloads and opens it as `openLocal` does, never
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

/**
 * Opens a file of this computer with the app the system opens it with, if its type is harmless; any
 * other (a program, a script, an unknown type) is shown in its folder instead.
 */
export async function openLocal(path: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("open_file", { path }).catch((e) => actions.fail(errorText(e)));
}

/** Opens an http(s) web URL in the system browser (or a new tab in a plain browser). */
export async function openExternalUrl(url: string) {
  if (!/^https?:\/\//i.test(url)) return;
  if (inTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url).catch((e) => actions.fail(errorText(e)));
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/** Opens a folder of this computer directly in Explorer / Finder (desktop app only). */
export async function openFolder(path: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("open_folder", { path }).catch((e) => actions.fail(errorText(e)));
}

export async function reveal(path: string) {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path).catch((e) => actions.fail(errorText(e)));
}
