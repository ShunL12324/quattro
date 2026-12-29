// A click on a desktop notification (src-tauri/src/notify.rs) opens its thread at the message. The app
// has brought the window up by then, or was started by the click.
import { inTauri } from "../lib/api";
import { jumpToMessage } from "../lib/focus";
import { actions, getState } from "../lib/store";
import { closeDialogs } from "../ui/dialogLayers";

async function follow() {
  const { invoke } = await import("@tauri-apps/api/core");
  const place = await invoke<{ group: number; message: number } | null>("clicked_notification");
  // (a thread closed or removed since: the window is up, and that is all)
  if (!place || !getState().groups.some((g) => g.id === place.group)) return;
  // a text being written in a dialog is worth more than the jump
  if (!closeDialogs()) return;
  await actions.open(place.group);
  await jumpToMessage(place.group, place.message, true);
}

/** Follows clicks from now on (the projects are loaded), and one that came before. */
export function followClicks(): () => void {
  if (!inTauri) return () => {};
  let stopped = false;
  let stop: (() => void) | undefined;
  void import("@tauri-apps/api/event").then(async ({ listen }) => {
    const unlisten = await listen("notification-clicked", () => void follow());
    if (stopped) return unlisten();
    stop = unlisten;
    await follow();
  });
  return () => {
    stopped = true;
    stop?.();
  };
}
