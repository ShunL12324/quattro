// App updates from GitHub releases (tauri-plugin-updater): one state shared by the sidebar's update
// row and the settings page. Checked on start and every hour when automatic checks are on. A click
// on "update" looks again first, so it installs the newest release and not the one found earlier.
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
const EVERY = 60 * 60 * 1000;
/** How long a click on "update" waits for the newest release before it takes the one already found. */
export const LOOK_AGAIN_MS = 5000;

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

export const updateState = () => state;
export const useUpdate = () => useSyncExternalStore(subscribe, updateState);
export const useAutoUpdate = () => useSyncExternalStore(subscribe, () => auto);

const message = (e: unknown): string => {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "message" in e && typeof e.message === "string") return e.message;
  if (typeof e === "number" || typeof e === "boolean") return String(e);
  return "";
};

const look = async () => (await import("@tauri-apps/plugin-updater")).check();
const found = (update: Update | null): UpdateState =>
  update ? { kind: "ready", update } : { kind: "latest", at: Date.now() };

/** The installer a failed attempt downloaded stays in memory until its update is closed. */
const release = (update?: Update) => void update?.close().catch(() => {});

/**
 * Looks for a newer release. `quiet`: what is shown stays until there is an answer, and a failure
 * (offline, no release yet) changes nothing.
 */
export async function checkForUpdate(quiet = false) {
  if (!updatable || state.kind === "downloading" || state.kind === "restarting" || state.kind === "checking") return;
  if (!quiet) set({ kind: "checking" });
  const before = state;
  try {
    const update = await look();
    // the user clicked something meanwhile: that decides now
    if (state !== before) return release(update ?? undefined);
    set(found(update));
    if ("update" in before) release(before.update);
  } catch (e) {
    if (!quiet && state === before) set({ kind: "failed", error: message(e) });
  }
}

/** The newest release right now, or `known` when that cannot be found out in time. */
async function newest(known: Update): Promise<Update | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Update>((resolve) => {
    timer = setTimeout(() => resolve(known), LOOK_AGAIN_MS);
  });
  try {
    return await Promise.race([look().catch(() => known), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Downloads the newest update, then installs it and restarts the app. */
export async function installUpdate() {
  const known = state.kind === "ready" || state.kind === "failed" ? state.update : undefined;
  if (!known) return; // nothing found, or a click already started it
  set({ kind: "downloading", percent: null });
  const update = await newest(known);
  if (update !== known) release(known);
  if (!update) return set(found(null));
  let total = 0;
  let got = 0;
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
