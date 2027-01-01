// Window chrome (design/css/window.css, Silver 40926a7): brand + rail toggle on the left and, on
// Windows, the window buttons at the right end of the header row (#610). Nothing else sits in that
// row: a lost daemon connection shows as a floating pill below it (#613), and both a new release
// and a waiting version switch sit in the rail foot. On macOS, native traffic lights sit in the
// header row (mac_titlebar.rs).
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, LogoMark, Wordmark } from "../design";
import { iconMotion } from "../design/helpers";
import { inTauri } from "../lib/api";
import { isMac, win } from "../lib/platform";
import { useStore } from "../lib/store";
import { tip } from "../ui/tooltip";

const macLights = inTauri && isMac;
/** Space between the last traffic light and the brand. */
const LIGHTS_GAP = 14;

/** The daemon connection dropped while the app was in use: said in the bar's empty middle. */
function ConnectionStatus() {
  const { t } = useTranslation("app");
  const lost = useStore((s) => s.connected === false && !!s.api);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (lost) iconMotion(ref.current?.querySelector("svg.ic-link"), true);
  }, [lost]);
  if (!lost) return null;
  return (
    <div ref={ref} className="connection-status" role="status">
      <Icon name="link" size={16} />
      <span className="clip">{t("shell.reconnecting")}</span>
    </div>
  );
}

export function TitleBar({
  railCompact,
  onToggleRail,
  lights,
}: {
  railCompact: boolean;
  onToggleRail: () => void;
  /** useTrafficLightInset, read by the window, which is styled for full screen too */
  lights: number | null;
}) {
  const { t } = useTranslation("app");
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!inTauri || isMac) return;
    let active = true;
    let timer = 0;
    const sync = async () => {
      try {
        const value = await (await win()).isMaximized();
        if (active) setMaximized(value);
      } catch {
        // window handle can fail during close or teardown
      }
    };
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void sync(), 120);
    };
    void sync();
    window.addEventListener("resize", onResize);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const runWindow = (fn: (w: Awaited<ReturnType<typeof win>>) => Promise<void>) => {
    void win()
      .then(fn)
      .catch(() => {
        // ignore window action failures during teardown
      });
  };

  const macFullscreen = macLights && lights === 0;
  return (
    <div
      className={`chrome titlebar ${macLights ? "chrome--mac" : ""} ${macFullscreen ? "chrome--fullscreen" : ""}`}
      style={
        lights === null ? undefined : ({ "--tb-pad": `${lights > 0 ? lights + LIGHTS_GAP : 16}px` } as CSSProperties)
      }
      data-tauri-drag-region
    >
      <div className="brand" data-tauri-drag-region="deep">
        <span className="brand-mark wide">
          <LogoMark size={20} />
          <Wordmark height={9} />
        </span>
        <button
          type="button"
          className="ib mini rail-toggle"
          aria-expanded={!railCompact}
          aria-label={t("titlebar.toggleRail")}
          {...tip(t("titlebar.toggleRail"))}
          onClick={onToggleRail}
        >
          <Icon name="sidebar" size={18} />
        </button>
      </div>
      <ConnectionStatus />
      {inTauri && !isMac && (
        <div className="win-btns windows">
          <button
            type="button"
            className="ib"
            {...tip(t("titlebar.minimize"))}
            aria-label={t("titlebar.minimize")}
            onClick={() => runWindow((w) => w.minimize())}
          >
            <Icon name="win-min" size={16} />
          </button>
          <button
            type="button"
            className="ib"
            {...tip(maximized ? t("titlebar.restore") : t("titlebar.maximize"))}
            aria-label={maximized ? t("titlebar.restore") : t("titlebar.maximize")}
            onClick={() => runWindow((w) => w.toggleMaximize())}
          >
            <Icon name={maximized ? "win-restore" : "win-max"} size={16} />
          </button>
          <button
            type="button"
            className="ib close"
            {...tip(t("titlebar.close"))}
            aria-label={t("titlebar.close")}
            onClick={() => runWindow((w) => w.close())}
          >
            <Icon name="win-close" size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
