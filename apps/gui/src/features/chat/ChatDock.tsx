// Footer states below the conversation stream: jump-to-latest shortcut, closed-thread bar,
// pause banner, and the composer wrapper with its group subscriptions.
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { type Card, errorText } from "../../lib/api";
import { plain } from "../../lib/format";
import { isPaused } from "../../lib/pause";
import { actions, EMPTY, useStore, useTeam, workingMembers } from "../../lib/store";
import { projectOf, threadTitle } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { tip } from "../../ui/tooltip";
import { OfflineBanner } from "./ChatStates";
import { Composer } from "./Composer";

/** Floating shortcut above the composer's top-right to jump back to the newest message (design/css/find.css). */
export function JumpLatest({
  show,
  unread,
  mention,
  onClick,
}: {
  show: boolean;
  unread: number;
  mention: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation("chat");
  const ariaLabel = unread
    ? mention
      ? t("latest.ariaNewMention", { count: unread })
      : t("latest.ariaNew", { count: unread })
    : t("latest.label");
  return (
    <button type="button" className="jump-latest" hidden={!show} aria-label={ariaLabel} onClick={onClick}>
      <Icon name="end" size={16} />
      {unread > 0 ? <span>{t("latest.newCount", { count: unread })}</span> : t("latest.label")}
      {unread > 0 && mention && <span className="latest-mention">{t("latest.mention")}</span>}
    </button>
  );
}

/** How the thread ended, when its owner said so, and below it that it is closed. */
function ClosedWords({ result, text }: { result: string | null | undefined; text: string }) {
  const ended = result ? plain(result) : "";
  return (
    <span className="fill">
      {ended && (
        <span className="closed-thread-result" {...tip(ended, { clipped: true })}>
          {ended}
        </span>
      )}
      <span className="closed-thread-text">{text}</span>
    </span>
  );
}

/** A closed thread takes no messages: in the composer's place, that it is done and the way to open it again. */
function ClosedThread({ groupId, offline }: { groupId: number; offline: boolean }) {
  const { t } = useTranslation("chat");
  const api = useStore((s) => s.api);
  const [busy, setBusy] = useState(false);
  // a merged thread cannot be reopened; the link to the thread it goes on in stands in Reopen's place
  const mergedId = useStore((s) => s.groups.find((x) => x.id === groupId)?.merged_into ?? null);
  const merged = useStore((s) => (mergedId != null ? s.groups.find((x) => x.id === mergedId) : undefined));
  const result = useStore((s) => s.groups.find((x) => x.id === groupId)?.result);
  const told = useStore((s) => {
    const g = s.groups.find((x) => x.id === groupId);
    const from = s.groups.find((x) => x.id === g?.origin?.thread && !x.closed_at);
    return from ?? s.groups.find((x) => x.id === g?.project);
  });
  const reopen = () => {
    setBusy(true);
    void api
      ?.closeThread(groupId, false)
      .catch((e) => actions.fail(errorText(e)))
      .finally(() => setBusy(false));
  };
  if (mergedId != null) {
    const target = merged ?? told;
    const linkText = target
      ? t(merged ? "closedThread.goesOn" : "closedThread.back", { thread: threadTitle(target) })
      : "";
    return (
      <div className="closed-thread">
        <Icon name="done" size={16} />
        <ClosedWords result={result} text={t("closedThread.merged")} />
        {target && (
          <span className="closed-thread-do">
            <button
              type="button"
              className={merged ? "btn mini closed-thread-link" : "btn ghost mini closed-thread-link"}
              {...tip(linkText, { clipped: true })}
              onClick={() => void actions.open(target.id)}
            >
              <span className="clip">{linkText}</span>
              {merged && <Icon name="arrow-right" size={14} />}
            </button>
          </span>
        )}
      </div>
    );
  }
  const backText = told ? t("closedThread.back", { thread: threadTitle(told) }) : "";
  return (
    <div className="closed-thread">
      <Icon name="done" size={16} />
      <ClosedWords result={result} text={t("closedThread.text")} />
      <span className="closed-thread-do">
        {told && (
          <button
            type="button"
            className="btn ghost mini closed-thread-link"
            {...tip(backText, { clipped: true })}
            onClick={() => void actions.open(told.id)}
          >
            <span className="clip">{backText}</span>
          </button>
        )}
        <button type="button" className="btn mini" disabled={busy || offline} onClick={reopen}>
          <Icon name="restore" size={14} />
          {t("closedThread.reopen")}
        </button>
      </span>
    </div>
  );
}

/** Above the composer while the boss has paused this project or everything: what is written waits. */
function PausedNote({ groupId }: { groupId: number }) {
  const { t } = useTranslation("chat");
  const all = useStore((s) => !!s.pause.all);
  const project = useStore((s) => {
    const g = s.groups.find((x) => x.id === groupId);
    return g ? projectOf(g) : groupId;
  });
  return (
    <div className="composer-notice">
      <Icon name="pause" size={14} />
      <span className="fill">{t(all ? "byBoss.all" : "byBoss.project")}</span>
      <button type="button" className="btn mini" onClick={() => void actions.goOn(all ? null : project)}>
        <Icon name="play" size={14} />
        {t("byBoss.goOn")}
      </button>
    </div>
  );
}

/** The composer with what it reads of the group (members, cards, paused, remote offline), so their changes render it alone. */
export function ChatComposer({ groupId, jumpLatest }: { groupId: number; jumpLatest?: ReactNode }) {
  const { t } = useTranslation(["chat", "common"]);
  const members = useTeam(groupId);
  const cards = useStore<Card[]>((s) => s.cards[groupId] ?? EMPTY);
  const forms = useForms(members);
  const byBoss = useStore((s) => isPaused(s.pause, s.groups, groupId));
  const offlineHost = useStore((s) => {
    const h = s.groups.find((g) => g.id === groupId)?.host;
    if (h === undefined) return undefined;
    const host = s.hosts.find((x) => x.id === h);
    return host && host.state !== "online" ? host : undefined;
  });
  const working = workingMembers(members);
  const closed = useStore((s) => !!s.groups.find((g) => g.id === groupId)?.closed_at);
  // opened again here: who was stopped when it closed stays so until spoken to, which is said once
  const [reopened, setReopened] = useState(false);
  if (closed && !reopened) setReopened(true);
  const stopped = reopened ? members.filter((m) => m.status === "stopped").map((m) => m.name) : [];
  const still = stopped.length
    ? t("closedThread.stopped", { count: stopped.length, names: stopped.join(t("common:listSeparator")) })
    : null;
  if (closed)
    return (
      <div className="compose-area">
        {offlineHost && <OfflineBanner host={offlineHost} />}
        <div className="dock">
          {jumpLatest}
          <ClosedThread groupId={groupId} offline={!!offlineHost} />
        </div>
      </div>
    );
  return (
    <div className="compose-area">
      {offlineHost && <OfflineBanner host={offlineHost} />}
      <Composer
        groupId={groupId}
        members={members}
        cards={cards}
        forms={forms}
        before={jumpLatest}
        remoteHost={offlineHost}
        notice={
          byBoss ? (
            <PausedNote groupId={groupId} />
          ) : still && !working.length && !offlineHost ? (
            <div className="composer-notice">{still}</div>
          ) : null
        }
      />
    </div>
  );
}
