// Main-area reader host & coordination (slice D1, #card-567).
// Details opened from right-panel tabs (tasks, changes, files, library) mount <Detail> inside
// their tab; Detail registers its header metadata here and portals its body into App's main-area
// `.reader` plane. Using useSyncExternalStore + effect registration guarantees hidden <Activity>
// tabs automatically unregister and never leak stale content into the visible reader.
import { type ReactNode, useSyncExternalStore } from "react";

export interface ReaderMeta {
  id: string;
  /** Breadcrumb label (e.g. "任务", "改动", "文件", "资料"). */
  back: string;
  onBack: () => void;
  /** Wide reader layout (e.g. diffs at up to 1240 px). */
  wide?: boolean;
  className?: string;
}

interface ReaderState {
  host: HTMLElement | null;
  entry: ReaderMeta | null;
}

let state: ReaderState = { host: null, entry: null };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

export function setReaderHost(el: HTMLElement | null) {
  if (state.host === el) return;
  state = { ...state, host: el };
  emit();
}

export function setReaderEntry(entry: ReaderMeta) {
  state = { ...state, entry };
  emit();
}

export function clearReaderEntry(id: string) {
  if (state.entry?.id !== id) return;
  state = { ...state, entry: null };
  emit();
}

// The open detail's tools (copy, more) change with its own state, so they travel apart from the
// entry: a change redraws only <ReaderTools>, not the whole shell that reads the entry.
let tools: { id: string; node: ReactNode } | null = null;
const toolListeners = new Set<() => void>();

export function setReaderTools(id: string, node: ReactNode) {
  if (tools?.id === id && tools.node === node) return;
  tools = { id, node };
  toolListeners.forEach((fn) => fn());
}

export function clearReaderTools(id: string) {
  if (tools?.id !== id) return;
  tools = null;
  toolListeners.forEach((fn) => fn());
}

export function getReaderTools(): ReactNode {
  return tools && tools.id === state.entry?.id ? tools.node : null;
}

/** The open detail's tools, for the reader's breadcrumb bar. */
export function useReaderTools(): ReactNode {
  useSyncExternalStore(subscribe, () => state);
  useSyncExternalStore(
    (cb) => {
      toolListeners.add(cb);
      return () => toolListeners.delete(cb);
    },
    () => tools,
  );
  return getReaderTools();
}

export function getReaderState(): ReaderState {
  return state;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useReaderState(): ReaderState {
  return useSyncExternalStore(subscribe, () => state);
}
