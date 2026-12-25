// Launch, loading, first-run, empty-group and offline-readonly states (「银雕」 40926a7, slice D12 #card-584).
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../design";
import type { RemoteHost } from "../lib/api";
import { focusComposer } from "../lib/focus";
import { shortWhen } from "../lib/format";
import { useNewLook } from "../lib/prefs";
import { actions } from "../lib/store";
import { tip } from "../ui/tooltip";

const ORNAMENTS = {
  error: "M66 4 10 90h112ZM66 25v16m0 14v3",
  chat: "M25 70 11 85l23-2m63-62q20-9 26 12l1 19",
} as const;

function EmptyArt({ kind }: { kind: keyof typeof ORNAMENTS }) {
  const pair = kind === "chat";
  return (
    <div className={`empty-art empty-art--${kind} ${pair ? "empty-art--pair" : ""}`} aria-hidden="true">
      <svg viewBox="0 0 132 100" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
        <path d={ORNAMENTS[kind]} />
      </svg>
      {pair ? (
        <>
          <Avatar form="orbit" size="xl" />
          <Avatar form="petals" size="lg" />
        </>
      ) : (
        <Avatar form="frame" size="xl" />
      )}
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

  const copyError = () => {
    void navigator.clipboard
      ?.writeText(error)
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
        <EmptyArt kind="error" />
        <h1>{t("shell.bootFailed")}</h1>
        <p>{t("shell.bootHelp")}</p>
        <div className="boot-reason">
          <Icon name="warning" size={16} />
          {/* the whole reason, selectable, to copy into a report */}
          <pre tabIndex={0} aria-label={t("shell.bootDetail")}>
            {error}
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

export function EmptyGroup({ readonly = false }: { readonly?: boolean }) {
  const { t } = useTranslation("chat");
  // the new look has its picture above the chat, the office band
  if (useNewLook())
    return (
      <div className="chat-empty place">
        <p>{t("emptyLine")}</p>
      </div>
    );
  return (
    <div className="chat-empty place">
      <EmptyArt kind="chat" />
      <h2>{t("emptyTitle")}</h2>
      <p>{t("empty")}</p>
      {!readonly && (
        <button type="button" className="btn primary" onClick={() => focusComposer()}>
          {t("startMessage")}
        </button>
      )}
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
  const stateLabel = host.error === "revoked" ? t("rail.hostRevoked") : t(`rail.hostState.${host.state}`);
  const tone =
    host.state === "online"
      ? "connected"
      : host.state === "connecting" || host.state === "waiting_approval"
        ? "reconnecting"
        : "offline";
  const since = host.since ? shortWhen(host.since) : "";
  const title = [host.name, stateLabel, host.address].filter(Boolean).join(" · ");
  return (
    <div className="offline-note" role="status">
      <span className={`host-icon ${tone}`} aria-hidden="true">
        <Icon name="remote" size={14} />
      </span>
      <span className="offline-note-text clip" {...tip(title)}>
        {t("offline.readonly", { host: host.name, state: stateLabel })}
      </span>
      {since && <small className="offline-since">{t("offline.since", { time: since })}</small>}
    </div>
  );
}
