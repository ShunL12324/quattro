// The title bar's 新版本 button: shown while a newer release waits (or downloads, or restarts).
import { useTranslation } from "react-i18next";

import { installUpdate, useUpdate } from "../lib/updater";

export function UpdateButton() {
  const { t } = useTranslation("app");
  const state = useUpdate();
  if (state.kind === "downloading" || state.kind === "restarting")
    return (
      <span className="tb-update tb-update--busy">
        {state.kind === "restarting"
          ? t("update.restarting")
          : state.percent === null
            ? t("update.downloading")
            : t("update.downloadingPercent", { percent: state.percent })}
      </span>
    );
  if (state.kind !== "ready") return null;
  return (
    <button
      type="button"
      className="tb-update"
      title={t("update.title", { version: state.update.version })}
      onClick={() => void installUpdate(state.update)}
    >
      <span className="tb-update-dot" />
      {t("update.pill", { version: state.update.version })}
    </button>
  );
}
