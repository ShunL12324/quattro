import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { MarkdownBody } from "../../features/chat/Markdown";
import { inTauri } from "../../lib/api";
import { fullTime } from "../../lib/format";
import { checkForUpdate, installUpdate, setAutoUpdate, updatable, useAutoUpdate, useUpdate } from "../../lib/updater";
import { Help, Toggle } from "../../ui/Form";
import { PaneState } from "../../ui/PaneState";
import { Row } from "../SettingsRow";

const EMPTY_NAMES = new Set<string>();

export function UpdateSection({ version }: { version: string | null }) {
  const { t } = useTranslation("settings");
  const state = useUpdate();
  const auto = useAutoUpdate();
  const busy = state.kind === "checking" || state.kind === "downloading" || state.kind === "restarting";
  const current = version
    ? t("update.current", { version })
    : inTauri
      ? t("update.current", { version: "—" })
      : t("update.currentBrowser");

  if (!updatable) {
    return (
      <div className="stack">
        <Row title={current} help={t("update.devBuild")} />
      </div>
    );
  }

  const status =
    state.kind === "checking"
      ? t("update.status.checking")
      : state.kind === "latest"
        ? t("update.status.latest", { time: fullTime(new Date(state.at).toISOString()) })
        : state.kind === "downloading"
          ? state.percent === null
            ? t("update.status.downloading")
            : t("update.status.downloadingPercent", { percent: state.percent })
          : state.kind === "restarting"
            ? t("update.status.restarting")
            : state.kind === "ready" || state.kind === "failed"
              ? undefined
              : t("update.status.never");

  return (
    <div className="stack">
      {state.kind === "ready" && (
        <div className="update-note">
          <div className="update-note-head">
            <span className="update-note-icon">
              <Icon name="update" size="large" />
            </span>
            <div className="update-note-copy">
              <b>{t("update.status.ready", { version: state.update.version })}</b>
              <small>{t("update.note")}</small>
            </div>
            <button type="button" className="btn mini primary" onClick={() => void installUpdate()}>
              {t("update.install")}
            </button>
          </div>
          {state.update.body && (
            <div className="aset-notes">
              <MarkdownBody text={state.update.body} names={EMPTY_NAMES} />
            </div>
          )}
        </div>
      )}
      {state.kind === "failed" && (
        <PaneState
          text={
            state.update
              ? t("update.status.installFailedTitle", { version: state.update.version })
              : t("update.status.failedTitle")
          }
          error={state.error}
          onRetry={() => void (state.update ? installUpdate() : checkForUpdate())}
        />
      )}
      <Row title={current} help={status}>
        {state.kind === "ready" || state.kind === "failed" ? null : (
          <button type="button" className="btn mini" disabled={busy} onClick={() => void checkForUpdate()}>
            <Icon name="retry" size="inline" />
            {t("update.check")}
          </button>
        )}
      </Row>
      <Row
        title={
          <span className="line">
            {t("update.auto")}
            <Help label={t("update.auto")} text={`${t("update.autoHelp")}\n${t("update.note")}`} />
          </span>
        }
      >
        <Toggle on={auto} onChange={setAutoUpdate} label={t("update.auto")} />
      </Row>
    </div>
  );
}
