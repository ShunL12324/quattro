// Launch, loading, first-run, empty-group and offline-readonly states (「银雕」 40926a7, slice D12 #card-584).
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../design";
import type { RemoteHost } from "../lib/api";
import { shortWhen } from "../lib/format";
import { actions } from "../lib/store";
import { tip } from "../ui/tooltip";

function ErrorArt() {
  return (
    <div className="empty-art empty-art--error" aria-hidden="true">
      <svg
        viewBox="0 0 88 68"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M44 9 11 60h66Z" />
        <path d="M44 27v14" />
        <circle cx="44" cy="50" r="1.5" fill="currentColor" stroke="none" />
      </svg>
    </div>
  );
}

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

export function BootFailure({
  error,
  onRetry,
  retrying = false,
}: {
  error: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const { t } = useTranslation(["app", "common"]);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const detail = error.replace(/^Error:\s*/i, "");

  const copyError = () => {
    void navigator.clipboard
      ?.writeText(detail)
      .then(() => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  };

  return (
    <div className="blank" role="alert">
      <div className="launch-content">
        <ErrorArt />
        <h1>{t("shell.bootFailed")}</h1>
        <p>{t("shell.bootHelp")}</p>
        <div className="boot-reason">
          <Icon name="warning" size={16} />
          {/* the whole reason, selectable, to copy into a report */}
          <pre tabIndex={0} aria-label={t("shell.bootDetail")}>
            {detail}
          </pre>
        </div>
        <div className="launch-actions">
          <button type="button" className="btn" onClick={copyError}>
            <Icon name={copied ? "check" : "copy"} size={15} />
            {copied ? t("shell.copiedError") : t("shell.copyError")}
          </button>
          {onRetry && (
            <button type="button" className="btn primary" disabled={retrying} aria-busy={retrying} onClick={onRetry}>
              <Icon name={retrying ? "loading" : "retry"} size={15} />
              {t("common:action.retry")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function LoadingGroups() {
  const { t } = useTranslation("app");
  return (
    <div className="blank blank--loading">
      <div className="launch-skeleton" aria-hidden="true">
        <SkeletonRow />
        <SkeletonRow narrow />
        <SkeletonRow />
      </div>
      <div className="blank-status" role="status">
        <Icon name="loading" size={16} />
        {t("shell.loadingGroups")}
      </div>
    </div>
  );
}

export function FirstGroup() {
  const { t } = useTranslation("app");
  return (
    <div className="blank">
      <div className="launch-content">
        <div className="launch-crew" aria-hidden="true">
          <Avatar form="orbit" size="lg" />
          <Avatar form="knot" size="xl" />
          <Avatar form="petals" size="lg" />
        </div>
        <h1>{t("shell.firstGroup.title")}</h1>
        <p>{t("shell.firstGroup.body")}</p>
        <button type="button" className="btn primary launch-cta" onClick={() => actions.newGroup(true)}>
          <Icon name="plus" size={16} />
          {t("newGroup.title")}
        </button>
      </div>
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
        <Icon name="remote" size={14} />
      </span>
      <span className="offline-note-text clip" {...tip(address)}>
        {text}
      </span>
    </div>
  );
}
