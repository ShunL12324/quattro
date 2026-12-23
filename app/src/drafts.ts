// Persistent drafts keyed per project/post/parent, kept in localStorage under a Next-only prefix
// so they never collide with the older Quattro app and survive restarts.
import { type Id } from "@quattro/contract";
import { useCallback, useSyncExternalStore } from "react";

const PREFIX = "quattro.forum.draft.v1:";

export const startDraftKey = (projectId: Id) => `start:${projectId}`;
export const postDraftKey = (postId: Id) => `post:${postId}`;
export const replyDraftKey = (postId: Id, parentId: Id) => `reply:${postId}:${parentId}`;

const listeners = new Map<string, Set<() => void>>();

function notify(key: string) {
  const set = listeners.get(key);
  if (!set) return;
  for (const fn of set) fn();
}

export function readDraft(key: string): string {
  try {
    return localStorage.getItem(PREFIX + key) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(PREFIX + key, value);
    else localStorage.removeItem(PREFIX + key);
  } catch {
    // ignore quota / storage errors
  }
  notify(key);
}

export function clearDraft(key: string): void {
  writeDraft(key, "");
}

function subscribeDraft(key: string, listener: () => void): () => void {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(key);
  };
}

export function useDraft(key: string): [string, (value: string) => void, () => void] {
  const value = useSyncExternalStore(
    useCallback((cb) => subscribeDraft(key, cb), [key]),
    () => readDraft(key),
    () => "",
  );
  const setValue = useCallback((next: string) => writeDraft(key, next), [key]);
  const clear = useCallback(() => clearDraft(key), [key]);
  return [value, setValue, clear];
}
