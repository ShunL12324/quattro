// The system's own ways of saying "Quattro has something for you" when the boss is elsewhere (#714),
// beside the banner (store.ts notify): the taskbar button flashes until the window comes up
// (Windows) or the Dock icon bounces once (Mac); and the number of messages the notification level
// lets through, waiting unread, shows as the Dock badge (Mac) or as an overlay on the taskbar
// button (Windows, which has no badge of its own).
import { inTauri } from "./api";

const isWindows = navigator.userAgent.includes("Windows");

// Whether the window has the system's focus. The page's own document.hasFocus() stays true in
// WebView2 while the window is minimized or behind another, so the desktop app follows the
// window's focus events; a plain browser (the UX test servers) has the page's.
let focused = document.hasFocus();
const comeBack = new Set<() => void>();
const changed = (now: boolean) => {
  const back = now && !focused;
  focused = now;
  if (back) comeBack.forEach((f) => f());
};
if (inTauri) {
  void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
    const w = getCurrentWindow();
    await w.onFocusChanged(({ payload }) => changed(payload));
    // a window opened behind others (or on a locked screen) never says it lost the focus
    changed(await w.isFocused());
  });
} else {
  window.addEventListener("focus", () => changed(true));
  window.addEventListener("blur", () => changed(false));
}

/** The boss is at the window: it has the focus and shows. */
export const atWindow = () => focused && !document.hidden;

/** Runs `f` each time the window gets the focus back. */
export function whenBack(f: () => void) {
  comeBack.add(f);
}

/** Flashes the taskbar button (until the window is focused) / bounces the Dock icon once. */
export async function requestAttention() {
  if (!inTauri) return;
  const { getCurrentWindow, UserAttentionType } = await import("@tauri-apps/api/window");
  await getCurrentWindow()
    .requestUserAttention(UserAttentionType.Informational)
    .catch(() => undefined);
}

let waitingSeq = 0;
let waitingChain: Promise<void> = Promise.resolve();

/** Shows `n` waiting messages on the app's icon (none: nothing shown). */
export function showWaiting(n: number): Promise<void> {
  if (!inTauri) return Promise.resolve();
  const seq = ++waitingSeq;
  const run = async () => {
    if (seq !== waitingSeq) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      if (seq !== waitingSeq) return;
      const w = getCurrentWindow();
      if (isWindows) {
        const icon = n > 0 ? await overlay(n) : undefined;
        if (seq !== waitingSeq) return;
        await w.setOverlayIcon(icon);
      } else {
        await w.setBadgeCount(n > 0 ? n : undefined);
      }
    } catch {
      // an older system without badges: the banner and the rail still say it
    }
  };
  waitingChain = waitingChain.then(run, run);
  return waitingChain;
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
