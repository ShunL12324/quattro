// Launch, loading, first-run and offline-readonly states extracted from App.tsx (slice D1, #card-567).
// Kept visually unchanged in D1; slice D12 restyles these screens and expands the offline banner.
import { useTranslation } from "react-i18next";

import { Icon, LogoMark } from "../design";
import type { RemoteHost } from "../lib/api";
import { actions } from "../lib/store";

export function BootFailure({ error }: { error: string }) {
  const { t } = useTranslation("app");
  return (
    <div className="blank" role="alert">
      <LogoMark size={48} />
      <h1>{t("shell.bootFailed")}</h1>
      <p className="dim">{t("shell.bootHelp")}</p>
      <div className="boot-reason">
        <Icon name="warning" size={16} />
        {/* the whole reason, selectable, to copy into a report */}
        <pre tabIndex={0} aria-label={t("shell.bootDetail")}>
          {error}
        </pre>
      </div>
    </div>
  );
}

export function LoadingGroups() {
  const { t } = useTranslation("app");
  return (
    <div className="blank blank--loading">
      <div className="blank-status" role="status">
        <Icon name="stage-active" size={16} />
        {t("shell.loadingGroups")}
      </div>
    </div>
  );
}

export function FirstGroup() {
  const { t } = useTranslation("app");
  return (
    <div className="blank">
      <LogoMark size={54} />
      <h1>{t("shell.firstGroup.title")}</h1>
      <p className="dim">{t("shell.firstGroup.body")}</p>
      <button type="button" className="btn primary" onClick={() => actions.newGroup(true)}>
        <Icon name="plus" size={16} />
        {t("newGroup.title")}
      </button>
    </div>
  );
}

/** Mount point for D12's offline read-only banner when a paired computer cannot be reached. */
export function OfflineBanner({ host }: { host: RemoteHost }) {
  const { t } = useTranslation("app");
  const stateLabel = host.error === "revoked" ? t("rail.hostRevoked") : t(`rail.hostState.${host.state}`);
  const tone =
    host.state === "online"
      ? "connected"
      : host.state === "connecting" || host.state === "waiting_approval"
        ? "reconnecting"
        : "offline";
  return (
    <div className="offline-note" role="status">
      <span className={`host-icon ${tone}`} aria-hidden="true">
        <Icon name="remote" size={14} />
      </span>
      <span className="flex clip">{t("offline.readonly", { host: host.name, state: stateLabel })}</span>
    </div>
  );
}
