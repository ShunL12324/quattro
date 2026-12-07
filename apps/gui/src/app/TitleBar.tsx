// Window chrome: brand and window controls (the whole bar drags the window). On macOS the window
// keeps its native traffic lights, placed in the bar by the shell (src-tauri/src/mac_titlebar.rs);
// the brand starts where they really end.
import { type CSSProperties, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, LogoMark, Wordmark } from "../design";
import { inTauri } from "../lib/api";
import { isMac, win } from "./platform";
import { UpdateButton } from "./Update";

const macLights = inTauri && isMac;
/** Space between the last traffic light and the brand. */
const LIGHTS_GAP = 14;

/** Where the traffic lights end (px from the window's left edge; 0 when hidden, as in full
 *  screen), as the shell reports it; null until known. */
function useTrafficLightInset() {
  const [inset, setInset] = useState<number | null>(null);
  useEffect(() => {
    if (!macLights) return;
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

export function TitleBar() {
  const { t } = useTranslation("app");
  const [maximized, setMaximized] = useState(false);
  const lights = useTrafficLightInset();
  useEffect(() => {
    if (!inTauri || isMac) return;
    let active = true;
    const sync = async () => {
      const value = await (await win()).isMaximized();
      if (active) setMaximized(value);
    };
    void sync();
    window.addEventListener("resize", sync);
    return () => {
      active = false;
      window.removeEventListener("resize", sync);
    };
  }, []);
  return (
    <div
      className={`titlebar ${macLights ? "titlebar--mac" : ""}`}
      style={
        lights === null ? undefined : ({ "--tb-pad": `${lights > 0 ? lights + LIGHTS_GAP : 16}px` } as CSSProperties)
      }
      data-tauri-drag-region
    >
      <div className="brand" data-tauri-drag-region>
        <LogoMark size={18} />
        <Wordmark height={9} />
      </div>
      <div className="tb-right" data-tauri-drag-region>
        <UpdateButton />
        {inTauri && !isMac && (
          <div className="win-btns">
            <button title={t("titlebar.minimize")} onClick={async () => (await win()).minimize()}>
              <Icon name="win-min" size={16} />
            </button>
            <button
              title={maximized ? t("titlebar.restore") : t("titlebar.maximize")}
              onClick={async () => (await win()).toggleMaximize()}
            >
              <Icon name={maximized ? "win-restore" : "win-max"} size={16} />
            </button>
            <button className="close" title={t("titlebar.close")} onClick={async () => (await win()).close()}>
              <Icon name="win-close" size={16} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
