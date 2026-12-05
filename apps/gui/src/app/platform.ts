// Platform bits: macOS detection and the Tauri window handle.


export const isMac = navigator.userAgent.includes("Mac");

export async function win() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}
