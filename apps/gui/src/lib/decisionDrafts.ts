// Half-written answers to open decisions: shared by (group, message) across the chat stream, the
// cross-group Inbox and the 3D space card so scrolling or closing never drops them and simultaneous
// views stay in step.
import { useCallback, useSyncExternalStore } from "react";

import { flushSavedDrafts, loadSavedDecisionDrafts, saveDecisionDrafts } from "./savedDrafts";

export interface DecisionDraft {
  picked: string | null;
  text: string;
}

const EMPTY_DRAFT: DecisionDraft = { picked: null, text: "" };

const drafts = loadSavedDecisionDrafts();
const listeners = new Map<string, Set<() => void>>();

const draftKey = (groupId: number, messageId: number) => `${groupId}:${messageId}`;

function notify(key: string) {
  listeners.get(key)?.forEach((l) => l());
}

function subscribe(key: string, listener: () => void) {
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size) listeners.delete(key);
  };
}

function writeDraft(key: string, next: DecisionDraft) {
  const prev = drafts.get(key) ?? EMPTY_DRAFT;
  if (prev.picked === next.picked && prev.text === next.text) return;
  if (!next.picked && !next.text) drafts.delete(key);
  else drafts.set(key, next);
  saveDecisionDrafts(drafts);
  notify(key);
}

/** Shared, reactive draft for one decision across every view that renders it. */
export function useDecisionDraft(groupId: number, messageId: number): [DecisionDraft, (next: DecisionDraft) => void] {
  const key = draftKey(groupId, messageId);
  const sub = useCallback((listener: () => void) => subscribe(key, listener), [key]);
  const snap = useCallback(() => drafts.get(key) ?? EMPTY_DRAFT, [key]);
  const draft = useSyncExternalStore(sub, snap);
  const set = useCallback((next: DecisionDraft) => writeDraft(key, next), [key]);
  return [draft, set];
}

/** Drops the draft for one decision once it is answered. */
export function clearDecisionDraft(groupId: number, messageId: number) {
  const key = draftKey(groupId, messageId);
  if (!drafts.delete(key)) return;
  saveDecisionDrafts(drafts);
  flushSavedDrafts();
  notify(key);
}

/** Drops drafts for decisions of `groupId` that are no longer open (or all of them when `openIds` is empty). */
export function pruneDecisionDrafts(groupId: number, openIds: readonly number[]) {
  const prefix = `${groupId}:`;
  const open = new Set(openIds);
  const removed: string[] = [];
  for (const key of drafts.keys()) {
    if (!key.startsWith(prefix)) continue;
    const id = Number(key.slice(prefix.length));
    if (!open.has(id)) removed.push(key);
  }
  if (!removed.length) return;
  for (const key of removed) drafts.delete(key);
  saveDecisionDrafts(drafts);
  for (const key of removed) notify(key);
}
