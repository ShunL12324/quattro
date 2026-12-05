// Shows a file in the system's file manager (desktop app only).
import { actions } from "./store";

export async function reveal(path: string) {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path).catch((e) => actions.fail(String((e as Error).message ?? e)));
}
