// A failed turn in the conversation: whose, after how long, what the engine said, on which task, and what one
// can do about it. A notice of an older daemon has neither the turn nor its task: what it lacks is left out.
import { type RefObject, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { errorText, type Message } from "../../lib/api";
import { chatMessageId } from "../../lib/focus";
import { fullTime, hhmm, runError, shownName } from "../../lib/format";
import { noticeOf, type NoticeParams } from "../../lib/notice";
import { actions, getState, useStore, useTeam } from "../../lib/store";
import { projectOf, threadTasks, threadTitle } from "../../lib/threads";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { useDuration } from "../runs/format";

const orFail = (p: Promise<unknown> | undefined) => void p?.catch((e: unknown) => actions.fail(errorText(e)));

function useFailureTarget(groupId: number, m: Message, failed: NoticeParams["turn_failed"], stands: boolean) {
  const { member, card } = failed;
  // what the member failed at after this: trying again is about the last failure, giving a task away about the last
  // one of that task; what is behind it keeps just its log
  const later = useStore((s) => {
    if (!stands) return "";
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
  return { retries: stands && !later, thread, gives };
}

function FailureCard({
  m,
  failed,
  error,
  line,
  thread,
  retries,
  gives,
  canGive,
  giveButton,
  onRetry,
  onGiveClick,
  onOpenLog,
}: {
  m: Message;
  failed: NoticeParams["turn_failed"];
  error: string;
  line: string;
  thread: string;
  retries: boolean;
  gives: "card" | "thread" | null;
  canGive: boolean;
  giveButton: RefObject<HTMLButtonElement | null>;
  onRetry: () => void;
  onGiveClick: (pos: { x: number; y: number }) => void;
  onOpenLog: () => void;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const duration = useDuration();
  const { member, seconds, card } = failed;

  return (
    <div className="turn-failure">
      <div className="turn-failure-head">
        <Icon name="error" size={15} />
        <b className="clip">
          {seconds == null
            ? t("notice.failedNow", { name: shownName(member) })
            : t("notice.failedAfter", { name: shownName(member), time: duration(seconds) })}
        </b>
        <time {...tip(fullTime(m.created_at))}>{hhmm(m.created_at)}</time>
      </div>
      {line && (
        <p className="turn-failure-error" {...tip(error, { clipped: true })}>
          {line}
        </p>
      )}
      {(card || thread) && (
        <div className="turn-failure-where">
          {card ? (
            <button type="button" className="clip" onClick={() => actions.openCard(card.id)}>
              #{card.id} {card.title}
            </button>
          ) : (
            <span className="clip">{thread}</span>
          )}
        </div>
      )}
      <div className="event-actions line">
        {retries && (
          <button type="button" className="btn mini" onClick={onRetry}>
            <Icon name="retry" size={13} />
            {t("common:action.retry")}
          </button>
        )}
        {gives && canGive && (
          <button
            ref={giveButton}
            type="button"
            className="btn mini"
            aria-haspopup="menu"
            {...tip(gives === "card" ? t("notice.giveCard") : t("notice.giveThread"))}
            onClick={(e) => onGiveClick(anchorFromElement(e.currentTarget))}
          >
            {t("notice.give")}
          </button>
        )}
        <button type="button" className="btn ghost mini" onClick={onOpenLog}>
          {t("notice.openLog")}
        </button>
      </div>
    </div>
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
  const stands = team.some((x) => x.name === member && x.status === "error");
  const { retries, thread, gives } = useFailureTarget(groupId, m, failed, stands);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [people, setPeople] = useState<{ x: number; y: number } | null>(null);
  const giveButton = useRef<HTMLButtonElement>(null);

  const error = runError(failed.error);
  const line = error.split("\n").find((l) => l.trim()) ?? "";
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
      meta: x.title || undefined,
      leading: <Avatar form={forms[x.name]} seed={`${groupId}:${x.name}`} size="sm" />,
      onSelect: () => give(x.name),
    }));
  const retry = () => orFail(getState().api?.memberAction(groupId, member, "retry"));
  const log = () => actions.showMemberLog(member, run);
  const items: Action[] = [{ id: "log", label: t("notice.log"), icon: "run", onSelect: log }];
  if (retries) items.unshift({ id: "retry", label: t("common:action.retry"), icon: "retry", onSelect: retry });
  items.push({
    id: "copy",
    label: t("message.copy"),
    icon: "copy",
    key: "C",
    separatorBefore: true,
    onSelect: () => void navigator.clipboard.writeText(error).catch(() => actions.fail(t("message.copyFailed"))),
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
        if (!isContextMenuKey(e)) return;
        e.preventDefault();
        setMenu(anchorFromElement(e.currentTarget));
      }}
    >
      <FailureCard
        m={m}
        failed={failed}
        error={error}
        line={line}
        thread={thread}
        retries={retries}
        gives={gives}
        canGive={others.length > 0}
        giveButton={giveButton}
        onRetry={retry}
        onGiveClick={setPeople}
        onOpenLog={log}
      />
      {people && (
        <ContextMenu
          label={t("notice.give")}
          items={others}
          pos={people}
          onClose={(refocus) => {
            setPeople(null);
            if (refocus) giveButton.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {menu && (
        <ContextMenu
          label={t("message.actions")}
          items={items}
          pos={menu}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) rowRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}
