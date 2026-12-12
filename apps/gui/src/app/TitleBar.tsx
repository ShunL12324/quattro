// Window chrome (design/js/pages/shell.js `chrome`): brand, the reconnect status in the middle, the update
// hint and window controls (the whole bar drags the window). On macOS the window keeps its native traffic
// lights, placed in the bar by the shell (src-tauri/src/mac_titlebar.rs); the brand starts where they end.
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, LogoMark, Wordmark } from "../design";
import { iconMotion } from "../design/helpers";
import { inTauri } from "../lib/api";
import { useStore } from "../lib/store";
import { isMac, win } from "./platform";
import { UpdateButton } from "./Update";

const macLights = inTauri && isMac;
/** Space between the last traffic light and the brand. */
const LIGHTS_GAP = 14;

/** How long a version switch may take before the title bar mentions it. */
const SWITCH_QUIET_MS = 10_000;

/** A version switch that takes a while (members finishing their turn): a quiet pill, the details on hover.
 *  A quick switch says nothing. */
function SwitchHint() {
  const { t } = useTranslation("app");
  const draining = useStore((s) => s.draining && s.connected !== false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!draining) return;
    const timer = setTimeout(() => setShown(true), SWITCH_QUIET_MS);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [draining]);
  if (!shown) return null;
  return (
    <span className="tb-update tb-update--busy tb-switch" role="status" title={t("shell.draining")}>
      <span className="tb-update-dot" />
      {t("shell.drainingShort")}
    </span>
  );
}

/** The daemon connection dropped while the app was in use: said in the bar's empty middle, the link
 *  icon moving until it is back. Nothing else on screen changes. */
function ConnectionStatus() {
  const { t } = useTranslation("app");
  const lost = useStore((s) => s.connected === false && !!s.api);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (lost) iconMotion(ref.current?.querySelector("svg.ic-link"), true);
  }, [lost]);
  if (!lost) return null;
  return (
    <div ref={ref} className="connection-status" role="status" data-tauri-drag-region>
      <Icon name="link" size={16} />
      <span className="clip">{t("shell.reconnecting")}</span>
    </div>
  );
}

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
        lights === null ? undefined : ({ "--tb-pad": `${lights > 0 ? lights + LIGHTS_GAP : 20}px` } as CSSProperties)
      }
      data-tauri-drag-region
    >
      <span className="brand" data-tauri-drag-region>
        <LogoMark size={20} />
        <Wordmark height={9} />
      </span>
      <ConnectionStatus />
      <div className="tb-right" data-tauri-drag-region>
        <SwitchHint />
        <UpdateButton />
        {inTauri && !isMac && (
          <div className="win-btns">
            <button
              className="tool"
              title={t("titlebar.minimize")}
              aria-label={t("titlebar.minimize")}
              onClick={async () => (await win()).minimize()}
            >
              <Icon name="win-min" size={18} />
            </button>
            <button
              className="tool"
              title={maximized ? t("titlebar.restore") : t("titlebar.maximize")}
              aria-label={maximized ? t("titlebar.restore") : t("titlebar.maximize")}
              onClick={async () => (await win()).toggleMaximize()}
            >
              <Icon name={maximized ? "win-restore" : "win-max"} size={18} />
            </button>
            <button
              className="tool close"
              title={t("titlebar.close")}
              aria-label={t("titlebar.close")}
              onClick={async () => (await win()).close()}
            >
              <Icon name="win-close" size={18} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
