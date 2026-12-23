// File attachments, clipboard path insertion, `quattro:file/ID` formatting/parsing, opening non-image
// files with the computer, and shared lightbox state for clicking images in texts.
import { type Id } from "@quattro/contract";
import { useSyncExternalStore } from "react";

import { isTauri, MAX_UPLOAD_BYTES } from "./connection.ts";

export { MAX_UPLOAD_BYTES as MAX_FILE_BYTES };

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
const QUATTRO_FILE_RE = /^quattro:file\/(\d+)$/;

export function isImageName(name: string): boolean {
  return IMAGE_EXT_RE.test(name.trim());
}

/** Parses `quattro:file/<id>` into its numeric `Id`, or `null` for any other URL. */
export function parseQuattroFileUrl(href: string): Id | null {
  const m = QUATTRO_FILE_RE.exec(href.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function escapeLabel(name: string): string {
  return name.replace(/\[/g, "(").replace(/\]/g, ")").replace(/\\/g, "");
}

/** Formats an uploaded file for insertion into Markdown text. */
export function formatFileMarkdown(file: { id: Id; name: string }): string {
  const label = escapeLabel(file.name || "file");
  const prefix = isImageName(file.name) ? "!" : "";
  return `${prefix}[${label}](quattro:file/${file.id})`;
}

/** Appends uploaded file references to a draft body (works even when the text is empty). */
export function appendFilesToBody(body: string, files: readonly { id: Id; name: string }[]): string {
  const trimmed = body.trim();
  if (!files.length) return trimmed;
  const lines = files.map(formatFileMarkdown).join("\n");
  return trimmed ? `${trimmed}\n\n${lines}` : lines;
}

/** Quotes file paths that contain whitespace and joins them with spaces. */
export function pathsText(paths: readonly string[]): string {
  return paths.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(" ");
}

/** Reads file/folder paths copied in Explorer or Finder (empty when clipboard holds no files, or in browser). */
export async function clipboardFiles(): Promise<string[]> {
  if (!isTauri()) return [];
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const paths = await invoke<string[]>("clipboard_files");
    return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === "string" && p.length > 0) : [];
  } catch {
    return [];
  }
}

/** Opens a non-image file with the computer's default app (via Tauri `open_file`), or browser download fallback. */
export async function openComputerFile(fileId: Id, name: string, fallbackUrl: string | null): Promise<void> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke<string>("open_file", { fileId, name });
    return;
  }
  if (!fallbackUrl || typeof document === "undefined") return;
  const a = document.createElement("a");
  a.href = fallbackUrl;
  a.download = name || `file-${fileId}`;
  a.target = "_blank";
  a.rel = "noreferrer";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ---------------------------------------------------------------- shared image viewer state

export interface OpenImage {
  readonly src: string;
  readonly alt: string;
}

let activeImage: OpenImage | null = null;
const imageListeners = new Set<() => void>();

function emitImage() {
  for (const fn of [...imageListeners]) fn();
}

export function openImage(src: string, alt = ""): void {
  activeImage = { src, alt };
  emitImage();
}

export function closeImage(): void {
  if (activeImage === null) return;
  activeImage = null;
  emitImage();
}

export function getOpenImage(): OpenImage | null {
  return activeImage;
}

export function useOpenImage(): OpenImage | null {
  return useSyncExternalStore(
    (cb) => {
      imageListeners.add(cb);
      return () => imageListeners.delete(cb);
    },
    getOpenImage,
    () => null,
  );
}
