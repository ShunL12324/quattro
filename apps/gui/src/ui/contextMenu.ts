// Shared keyboard helpers for opening ContextMenu on a focused row (Shift+F10 or ContextMenu key).
import type { KeyboardEvent } from "react";

/** Whether a keydown event is a keyboard context-menu trigger (Shift+F10 or the ContextMenu key). */
export function isContextMenuKey(e: KeyboardEvent): boolean {
  if (e.nativeEvent.isComposing) return false;
  return e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");
}

/** Anchor coordinates for opening a ContextMenu from a focused element via keyboard. */
export function anchorFromElement(el: HTMLElement): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + Math.min(r.width * 0.5, 160)), y: Math.round(r.bottom + 4) };
}
