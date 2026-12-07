// Window chrome: brand and window controls (the whole bar drags the window). On macOS the window
// keeps its native traffic lights over the bar (tauri.macos.conf.json); the brand sits after them.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, LogoMark, Wordmark } from "../design";
import { inTauri } from "../lib/api";
import { isMac, win } from "./platform";
import { UpdateButton } from "./Update";

export function TitleBar() {
  const { t } = useTranslation("app");
  const [maximized, setMaximized] = useState(false);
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
    <div className={`titlebar ${inTauri && isMac ? "titlebar--mac" : ""}`} data-tauri-drag-region>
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
