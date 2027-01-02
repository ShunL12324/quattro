// Chat-specific loading, empty-group and offline-readonly states (moved out of app/Launch.tsx).
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { RemoteHost } from "../../lib/api";
import { shortWhen } from "../../lib/format";
import { tip } from "../../ui/tooltip";

function SkeletonRow({ narrow = false }: { narrow?: boolean }) {
  return (
    <div className={`skeleton ${narrow ? "narrow" : ""}`}>
      <i className="skeleton-avatar" />
      <span className="skeleton-lines">
        <i />
        <i />
      </span>
    </div>
  );
}

export function EmptyGroup() {
  const { t } = useTranslation("chat");
  return (
    <div className="chat-empty place">
      <p>{t("emptyLine")}</p>
    </div>
  );
}

export function ChatLoading() {
  return (
    <div className="chat-loading" aria-hidden="true">
      <SkeletonRow />
      <SkeletonRow narrow />
      <SkeletonRow />
      <SkeletonRow narrow />
    </div>
  );
}

/** Read-only banner above the composer when a paired computer cannot be reached. */
export function OfflineBanner({ host }: { host: RemoteHost }) {
  const { t } = useTranslation("app");
  const stateLabel = (host.error === "revoked" ? t("rail.hostRevoked") : t(`rail.hostState.${host.state}`))
    .toLowerCase()
    .replace(/…$/, "");
  const tone =
    host.state === "online"
      ? "connected"
      : host.state === "connecting" || host.state === "waiting_approval"
        ? "reconnecting"
        : "offline";
  const since = host.since ? shortWhen(host.since) : "";
  const address = host.address && host.address !== host.name ? host.address : "";
  const text = since
    ? t("offline.readonlySince", { host: host.name, state: stateLabel, time: since })
    : t("offline.readonly", { host: host.name, state: stateLabel });
  return (
    <div className="offline-note" role="status">
      <span className={`host-icon ${tone}`} aria-hidden="true">
        <Icon name="remote" size="inline" />
      </span>
      <span className="offline-note-text clip" {...tip(address)}>
        {text}
      </span>
    </div>
  );
}
