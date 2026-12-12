// Files copied in Explorer or Finder and pasted into the composer become their paths, not uploads
// (the team library's paste-files-as-paths): the members work on this computer and open them
// where they are. The web view's pasted `File`s carry no location, so the desktop shell reads the
// clipboard's file list (src-tauri/src/clipboard.rs).
import { inTauri } from "./api";

/** The paths of the files and folders on the clipboard (none outside the desktop app). */
export async function clipboardFiles(): Promise<string[]> {
  if (!inTauri) return [];
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string[]>("clipboard_files");
}

/** Paths as one piece of text: space-separated, quoted where they contain spaces. */
export const pathsText = (paths: string[]) => paths.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(" ");

/**
 * `text` with `piece` in place of its `start`..`end` selection, set apart from the words around it
 * by a space; and where the caret goes after it.
 */
export function insertPiece(text: string, start: number, end: number, piece: string) {
  const before = text.slice(0, start),
    after = text.slice(end);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const tail = /^\s/.test(after) ? "" : " ";
  const next = before + lead + piece + tail + after;
  return { text: next, caret: next.length - after.length };
}
