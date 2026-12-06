// Window chrome: brand and window controls (the whole bar drags the window).
import { useEffect, useState } from "react";

import { Icon, LogoMark, Wordmark } from "../design";
import { inTauri } from "../lib/api";
import { isMac, win } from "./platform";
import { UpdateButton } from "./Update";

export function TitleBar() {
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
    <div className={`titlebar ${isMac ? "titlebar--mac" : ""}`} data-tauri-drag-region>
      {!isMac && (
        <div className="brand" data-tauri-drag-region>
          <LogoMark size={18} />
          <Wordmark height={9} />
        </div>
      )}
      <div className="tb-right" data-tauri-drag-region>
        <UpdateButton />
        {inTauri && !isMac && (
          <div className="win-btns">
            <button title="最小化" onClick={async () => (await win()).minimize()}>
              <Icon name="win-min" size={16} />
            </button>
            <button title={maximized ? "还原" : "最大化"} onClick={async () => (await win()).toggleMaximize()}>
              <Icon name={maximized ? "win-restore" : "win-max"} size={16} />
            </button>
            <button className="close" title="关闭窗口" onClick={async () => (await win()).close()}>
              <Icon name="win-close" size={16} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
