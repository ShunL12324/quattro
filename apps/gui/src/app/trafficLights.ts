import { useEffect, useState } from "react";

import { inTauri } from "../lib/api";
import { isMac } from "../lib/platform";

/** Where the traffic lights end (px from the window's left edge; 0 when hidden, as in full
 *  screen), as the shell reports it; null until known. */
export function useTrafficLightInset() {
  const [inset, setInset] = useState<number | null>(null);
  useEffect(() => {
    if (!inTauri || !isMac) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const { invoke } = await import("@tauri-apps/api/core");
      const stop = await listen<number>("titlebar-inset", (e) => setInset(e.payload));
      if (!active) return stop();
      unlisten = stop;
      const value = await invoke<number>("titlebar_inset");
      if (active) setInset(value);
    })();
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
  return inset;
}
