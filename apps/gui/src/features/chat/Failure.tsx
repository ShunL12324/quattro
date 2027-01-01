// A failed turn in the conversation: cause first, then whose turn it was, job and duration, on which
// task or thread, and one primary action (Retry when eligible, otherwise Open log) with the rest in "…".
import { type RefObject, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { errorText, type Message } from "../../lib/api";
import { retryTurn } from "../../lib/failed";
import { chatMessageId } from "../../lib/focus";
import { fullTime, hhmm, runError, shownName } from "../../lib/format";
import { noticeOf, type NoticeParams } from "../../lib/notice";
import { actions, getState, liveKey, useStore, useTeam } from "../../lib/store";
import { projectOf, threadTasks, threadTitle } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { type Action, Actions, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { useDuration } from "../runs/format";

const orFail = (p: Promise<unknown> | undefined) => void p?.catch((e: unknown) => actions.fail(errorText(e)));

function useFailureTarget(
  groupId: number,
  m: Message,
  failed: NoticeParams["turn_failed"],
  stands: boolean,
  hasRetry: boolean,
) {
  const { member, card } = failed;
  // what the member failed at after this: trying again is about the last failure, giving a task away about the last
  // one of that task; what is behind it keeps just its log
  const later = useStore((s) => {
    if (!stands && !hasRetry) return "";
    const next = (s.messages[groupId] ?? []).flatMap((x) => {
      const n = x.id > m.id ? noticeOf(x) : null;
      return n?.code === "turn_failed" && n.params.member === member ? [n.params.card?.id] : [];
    });
    return !next.length ? "" : next.includes(card?.id) ? "same" : "other";
  });
  const thread = useStore((s) => {
    const g = s.groups.find((x) => x.id === groupId);
    return g && projectOf(g) !== g.id ? threadTitle(g) : "";
  });
  // what can go to someone else: its task while that is still theirs, else the thread it answers for
  const gives = useStore<"card" | "thread" | null>((s) => {
    if (!stands || later === "same") return null;
    const c = card && s.cards[groupId]?.find((x) => x.id === card.id);
    if (c) return c.assignee === member && c.status !== "done" ? "card" : null;
    const g = s.groups.find((x) => x.id === groupId);
    return !card && g?.work?.owner === member && !g.closed_at && threadTasks(s.groups, groupId) ? "thread" : null;
  });
  return { later, retries: stands && !later, thread, gives };
}

function FailureCard({
  m,
  failed,
  cause,
  error,
  line,
  whoLabel,
  thread,
  retries,
  retrying,
  items,
  menu,
  onRetry,
  onOpenLog,
  onCloseMenu,
}: {
  m: Message;
  failed: NoticeParams["turn_failed"];
  cause: string;
  error: string;
  line: string;
  whoLabel: string;
  thread: string;
  retries: boolean;
  retrying: boolean;
  items: Action[];
  menu: { x: number; y: number } | null;
  onRetry: () => void;
  onOpenLog: () => void;
  onCloseMenu: (refocus: boolean) => void;
}) {
  const { t } = useTranslation(["chat", "common", "app"]);
  const duration = useDuration();
  const { seconds, card } = failed;

  return (
    <article className="failure-report">
      <div className="failure-cause">
        <Icon name="error" size={16} />
        <b {...(error && error !== line ? tip(error) : {})}>{cause}</b>
        <time {...tip(fullTime(m.created_at))}>{hhmm(m.created_at)}</time>
      </div>
      <div className="failure-detail">
        <span>{whoLabel}</span>
        <span className={retrying ? "failure-state retrying" : "failure-state"}>
          {retrying
            ? t("notice.retrying")
            : seconds == null
              ? t("notice.failed")
              : t("notice.failedDuration", { time: duration(seconds) })}
        </span>
      </div>
      <div className="failure-next">
        {card ? (
          <button
            type="button"
            className="failure-task"
            {...tip(`#${card.id} ${card.title}`)}
            onClick={() => actions.openCard(card.id)}
          >
            <span>#{card.id}</span>
            <span className="clip">{card.title}</span>
            <Icon name="chevron-right" size={14} />
          </button>
        ) : thread ? (
          <span className="clip fill">{thread}</span>
        ) : null}
        <div className="line">
          {retries ? (
            <button type="button" className="btn mini" onClick={onRetry}>
              <Icon name="retry" size={14} />
              {t("common:action.retry")}
            </button>
          ) : (
            <button type="button" className="btn mini" onClick={onOpenLog}>
              {t("notice.openLog")}
            </button>
          )}
          <Actions label={t("app:header.more")} items={items} compact />
        </div>
      </div>
      {menu && <ContextMenu label={t("message.actions")} items={items} pos={menu} onClose={onCloseMenu} />}
    </article>
  );
}

export function Failure({
  m,
  groupId,
  failed,
  rowRef,
}: {
  m: Message;
  groupId: number;
  failed: NoticeParams["turn_failed"];
  rowRef: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const { member, run, card } = failed;
  const team = useTeam(groupId);
  const forms = useForms(team);
  const who = team.find((x) => x.name === member);
  const stands = who?.status === "error";
  const retryEntry = useStore((s) => s.retrying?.[liveKey(groupId, member)]);
  const { later, retries: canRetry, thread, gives } = useFailureTarget(groupId, m, failed, stands, !!retryEntry);
  const retrying =
    who?.status !== "working" &&
    !!retryEntry &&
    (retryEntry.messageId === undefined ? !later : retryEntry.messageId === m.id);
  const retries = canRetry && !retrying;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const error = runError(failed.error);
  const line = error.split("\n").find((l) => l.trim()) ?? "";
  const cause = line || t("notice.failedNow", { name: shownName(member) });
  const displayName = shownName(member);
  const title = who?.title || (who?.is_lead ? t("common:role.lead") : "");
  const whoLabel =
    title && title.toLowerCase() !== displayName.toLowerCase() ? `${displayName} · ${title}` : displayName;

  const give = (to: string) => {
    const api = getState().api;
    orFail(
      gives === "card" ? api?.updateCard(groupId, card!.id, { assignee: to }) : api?.updateWork(groupId, { owner: to }),
    );
  };
  const others: Action[] = team
    .filter((x) => x.name !== member)
    .map((x) => ({
      id: x.name,
      label: shownName(x.name),
      meta: x.title || (x.is_lead ? t("common:role.lead") : undefined),
      leading: <Avatar form={forms[x.name]} seed={`${groupId}:${x.name}`} size="sm" />,
      onSelect: () => give(x.name),
    }));
  const retry = () => void retryTurn(groupId, member, { messageId: m.id, runId: run, cardId: card?.id });
  const log = () => actions.showMemberLog(member, run);

  const items: Action[] = [];
  if (retries) items.push({ id: "retry", label: t("common:action.retry"), icon: "retry", onSelect: retry });
  if (gives && others.length > 0) {
    items.push({ id: "give", label: t("notice.give"), icon: "people", children: others });
  }
  items.push({ id: "log", label: t("notice.openLog"), icon: "run", onSelect: log });
  items.push({
    id: "copy",
    label: t("notice.copyError"),
    icon: "copy",
    key: "C",
    separatorBefore: true,
    onSelect: () =>
      void navigator.clipboard.writeText(error || cause).catch(() => actions.fail(t("message.copyFailed"))),
  });

  return (
    // eslint-disable-next-line jsx-a11y-x/no-static-element-interactions -- notice row exposes context menu on right-click and ContextMenu/Shift+F10 when focused
    <div
      ref={rowRef}
      className="event-line run-notice"
      id={chatMessageId(groupId, m.id)}
      tabIndex={-1}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (e.defaultPrevented || !isContextMenuKey(e)) return;
        e.preventDefault();
        setMenu(anchorFromElement(e.currentTarget));
      }}
    >
      <FailureCard
        m={m}
        failed={failed}
        cause={cause}
        error={error}
        line={line}
        whoLabel={whoLabel}
        thread={thread}
        retries={retries}
        retrying={retrying}
        items={items}
        menu={menu}
        onRetry={retry}
        onOpenLog={log}
        onCloseMenu={(refocus) => {
          setMenu(null);
          if (refocus) rowRef.current?.focus({ preventScroll: true });
        }}
      />
    </div>
  );
}
