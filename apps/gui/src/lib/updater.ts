// App updates from GitHub releases (tauri-plugin-updater): one state shared by the title bar's
// 新版本 button and the settings page. Checked on start and every few hours when automatic checks
// are on; installing stops the daemon first, so the new version starts its own.
import type { Update } from "@tauri-apps/plugin-updater";
import { useSyncExternalStore } from "react";

import { inTauri } from "./api";

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest"; at: number }
  | { kind: "ready"; update: Update }
  | { kind: "downloading"; percent: number | null }
  | { kind: "restarting" }
  | { kind: "failed"; error: string; update?: Update };

/** Updates work in the desktop app's release builds only. */
export const updatable = inTauri && !import.meta.env.DEV;

const AUTO_KEY = "quattro.autoUpdate";
const EVERY = 6 * 60 * 60 * 1000;

let state: UpdateState = { kind: "idle" };
let auto = localStorage.getItem(AUTO_KEY) !== "off";
const listeners = new Set<() => void>();
const set = (next: UpdateState) => {
  state = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useUpdate = () => useSyncExternalStore(subscribe, () => state);
export const useAutoUpdate = () => useSyncExternalStore(subscribe, () => auto);

const message = (e: unknown) => String((e as Error)?.message ?? e);

/** Looks for a newer release. `quiet`: a failure (offline, no release yet) leaves the state as it was. */
export async function checkForUpdate(quiet = false) {
  if (!updatable || state.kind === "downloading" || state.kind === "restarting" || state.kind === "checking") return;
  const before = state;
  set({ kind: "checking" });
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    set(update ? { kind: "ready", update } : { kind: "latest", at: Date.now() });
  } catch (e) {
    set(quiet ? before : { kind: "failed", error: message(e) });
  }
}

/** Downloads the update, stops the daemon, installs and restarts the app. */
export async function installUpdate(update: Update) {
  let total = 0;
  let got = 0;
  set({ kind: "downloading", percent: null });
  try {
    // download first: a failed download leaves the daemon (and the members' work) alone
    await update.download((e) => {
      if (e.event === "Started") total = e.data.contentLength ?? 0;
      if (e.event === "Progress" && total) {
        got += e.data.chunkLength;
        set({ kind: "downloading", percent: Math.min(99, Math.round((got / total) * 100)) });
      }
    });
    // the daemon keeps running (it runs from its own copy): after the restart the new app has it
    // hand over once the members' running turns are done
    set({ kind: "restarting" });
    await update.install();
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) {
    set({ kind: "failed", error: message(e), update });
  }
}

export function setAutoUpdate(on: boolean) {
  auto = on;
  localStorage.setItem(AUTO_KEY, on ? "on" : "off");
  listeners.forEach((l) => l());
  if (on) void checkForUpdate(true);
}

/** Starts the periodic check (once, at startup). */
export function startUpdater() {
  if (!updatable) return;
  if (auto) void checkForUpdate(true);
  setInterval(() => auto && void checkForUpdate(true), EVERY);
}
