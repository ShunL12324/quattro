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
  /** Small action tools placed at the right end of the reader breadcrumb bar. */
  tools?: ReactNode;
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

export function getReaderState(): ReaderState {
  return state;
}

export function useReaderState(): ReaderState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}
