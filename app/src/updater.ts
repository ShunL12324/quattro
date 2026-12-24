// The app updates itself (tauri-plugin-updater): looks on opening and every few hours, says so on the rail and in
// the settings, and does nothing until the boss clicks. Which versions there are is told by a list of its own on
// GitHub (tauri.conf.json), which the Quattro before this one never reads.
import type { Update } from "@tauri-apps/plugin-updater";
import { useSyncExternalStore } from "react";

import { isTauri } from "./connection.ts";

export type UpdateState =
  | { kind: "idle" | "checking" | "latest" | "none-yet" | "restarting" | "check-failed" }
  | { kind: "ready" | "install-failed"; update: Update }
  | { kind: "downloading"; update: Update; percent: number | null };

/** What the plugin says when GitHub answered, but has no list: nothing was released yet. */
const NO_LIST = "Could not fetch a valid release JSON";

const EVERY = 6 * 60 * 60_000;

let state: UpdateState = { kind: "idle" };
const listeners = new Set<() => void>();
const set = (next: UpdateState) => {
  state = next;
  for (const fn of [...listeners]) fn();
};

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const useUpdate = (): UpdateState => useSyncExternalStore(subscribe, () => state);

/** Only an app that was installed can be updated. */
export const isUpdatable = (): boolean => isTauri() && !import.meta.env.DEV;

/** `quiet`: nobody asked, so a failure (no network) is not told. */
export async function checkForUpdate(quiet = false): Promise<void> {
  if (state.kind === "checking" || state.kind === "downloading" || state.kind === "restarting") return;
  const before = state;
  if (!quiet) set({ kind: "checking" });
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    // (the boss may have clicked meanwhile)
    if (quiet && state !== before) return;
    set(update ? { kind: "ready", update } : { kind: "latest" });
  } catch (err) {
    console.error("checking for updates:", err);
    if (!quiet) set({ kind: String(err).includes(NO_LIST) ? "none-yet" : "check-failed" });
  }
}

/** Downloads the version and starts it. The core runs on from its own copy, and hands its runs over to the new one. */
export async function installUpdate(update: Update): Promise<void> {
  if (state.kind === "downloading" || state.kind === "restarting") return;
  let [total, got] = [0, 0];
  set({ kind: "downloading", update, percent: null });
  try {
    await update.download((e) => {
      if (e.event === "Started") total = e.data.contentLength ?? 0;
      if (e.event !== "Progress" || !total) return;
      got += e.data.chunkLength;
      const percent = Math.min(99, Math.floor((got / total) * 100));
      if (state.kind === "downloading" && state.percent !== percent) set({ kind: "downloading", update, percent });
    });
    set({ kind: "restarting" });
    // (on Windows the app ends in here, and the installer opens the new one)
    await update.install();
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (err) {
    console.error("updating:", err);
    set({ kind: "install-failed", update });
  }
}

/** Looks now and then, for as long as the app is open. */
export function startUpdater(): void {
  if (!isUpdatable()) return;
  void checkForUpdate(true);
  setInterval(() => void checkForUpdate(true), EVERY);
}

export function _resetUpdaterForTests(): void {
  set({ kind: "idle" });
}
