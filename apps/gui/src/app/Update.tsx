// The title bar's 新版本 button: shown while a newer release waits (or downloads, or restarts).
import { installUpdate, useUpdate } from "../lib/updater";

export function UpdateButton() {
  const state = useUpdate();
  if (state.kind === "downloading" || state.kind === "restarting")
    return (
      <span className="tb-update tb-update--busy">
        {state.kind === "restarting" ? "正在重启" : `下载中${state.percent === null ? "" : ` ${state.percent}%`}`}
      </span>
    );
  if (state.kind !== "ready") return null;
  return (
    <button
      type="button"
      className="tb-update"
      title={`更新到 ${state.update.version} 并重启 Quattro（成员正在进行的回合会被中断）`}
      onClick={() => void installUpdate(state.update)}
    >
      <span className="tb-update-dot" />
      新版本 {state.update.version}
    </button>
  );
}
