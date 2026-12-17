// The system's own ways of saying "Quattro has something for you" when the boss is elsewhere (#714),
// beside the banner (store.ts notify): the taskbar button flashes until the window comes up
// (Windows) or the Dock icon bounces once (Mac); and the number of messages the notification level
// lets through, waiting unread, shows as the Dock badge (Mac) or as an overlay on the taskbar
// button (Windows, which has no badge of its own).
import { inTauri } from "./api";

const isWindows = navigator.userAgent.includes("Windows");

/** Flashes the taskbar button (until the window is focused) / bounces the Dock icon once. */
export async function requestAttention() {
  if (!inTauri) return;
  const { getCurrentWindow, UserAttentionType } = await import("@tauri-apps/api/window");
  await getCurrentWindow()
    .requestUserAttention(UserAttentionType.Informational)
    .catch(() => undefined);
}

/** Shows `n` waiting messages on the app's icon (none: nothing shown). */
export async function showWaiting(n: number) {
  if (!inTauri) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const w = getCurrentWindow();
  try {
    if (isWindows) await w.setOverlayIcon(n > 0 ? await overlay(n) : undefined);
    else await w.setBadgeCount(n > 0 ? n : undefined);
  } catch {
    // an older system without badges: the banner and the rail still say it
  }
}

/** A round count for the taskbar button's corner. */
async function overlay(n: number) {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const c = canvas.getContext("2d")!;
  // the system's own alert red (the taskbar follows the system theme, not the app's)
  c.fillStyle = "#c42b1c";
  c.beginPath();
  c.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  c.fill();
  const text = n > 9 ? "9+" : String(n);
  c.fillStyle = "#fff";
  c.font = `700 ${text.length > 1 ? 17 : 21}px system-ui, sans-serif`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(text, size / 2, size / 2 + 1);
  const { Image } = await import("@tauri-apps/api/image");
  return Image.new(new Uint8Array(c.getImageData(0, 0, size, size).data), size, size);
}
