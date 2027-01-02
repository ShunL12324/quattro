// A failed turn in the conversation scales to what it asks of the boss:
// - When Retry still stands: a compact two-line card (~60px) with Retry and "…" centred at the right.
// - Otherwise (trying again, superseded by a newer turn, or recovered): one quiet line aligned with
//   folded member notices, with no card surface and no red.
// Click or Enter opens the full record (whole reason, duration, log, and actions) in place.
import { type RefObject, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import i18n from "../../i18n";
import { errorText, type Member, type Message } from "../../lib/api";
import { isConnectionLost, retryTurn } from "../../lib/failed";
import { repairTitle } from "../../lib/failed";
import { chatMessageId } from "../../lib/focus";
import { fullTime, hhmm, runError, shownName, triesAgainText } from "../../lib/format";
import { noticeOf, type NoticeParams } from "../../lib/notice";
import { actions, getState, liveKey, useStore, useTeam } from "../../lib/store";
import { goToTask } from "../../lib/taskPlace";
import { projectOf, threadTasks, threadTitle } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { type Action, Actions, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { useDuration, useRecovered } from "../runs/format";

const orFail = (p: Promise<unknown> | undefined) => void p?.catch((e: unknown) => actions.fail(errorText(e)));

function useFailureTarget(groupId: number, m: Message, failed: NoticeParams["turn_failed"], stands: boolean) {
  const { member, card } = failed;
  // what the member failed at after this: trying again is about the last failure, giving a task away about the last
  // one of that task; what is behind it keeps just its log
  const later = useStore((s) => {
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

function FailureOwner({
  whoLabel,
  card,
  thread,
  tries,
}: {
  whoLabel: string;
  card?: NoticeParams["turn_failed"]["card"];
  thread: string;
  tries?: string;
}) {
  return (
    <div className="failure-owner">
      <span className="failure-who clip">{whoLabel}</span>
      {card ? (
        <>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            className="failure-task"
            {...tip(`#${card.id} ${card.title}`)}
            onClick={() => void goToTask(card.id)}
          >
            <span className="clip">{card.title}</span>
            <Icon name="chevron-right" size={14} />
          </button>
        </>
      ) : thread ? (
        <>
          <span aria-hidden="true">·</span>
          <span className="clip">{thread}</span>
        </>
      ) : null}
      {tries && (
        <>
          <span aria-hidden="true">·</span>
          <span className="failure-tries">{tries}</span>
        </>
      )}
    </div>
  );
}

function FailureNotice({
  m,
  failed,
  cause,
  summary,
  error,
  line,
  displayName,
  whoLabel,
  thread,
  compact,
  canRetryNow,
  retrying,
  autoRetry,
  quietState,
  triesLabel,
  open,
  items,
  menu,
  onToggle,
  onRetry,
  onOpenLog,
  onCloseMenu,
}: {
  m: Message;
  failed: NoticeParams["turn_failed"];
  cause: string;
  summary: string;
  error: string;
  line: string;
  displayName: string;
  whoLabel: string;
  thread: string;
  compact: boolean;
  canRetryNow: boolean;
  retrying: boolean;
  autoRetry: boolean;
  quietState: string;
  triesLabel?: string;
  open: boolean;
  items: Action[];
  menu: { x: number; y: number } | null;
  onToggle: () => void;
  onRetry: () => void;
  onOpenLog: () => void;
  onCloseMenu: (refocus: boolean) => void;
}) {
  const { t } = useTranslation(["chat", "common", "app"]);
  const duration = useDuration();
  const { seconds, card } = failed;
  const durationLabel = seconds == null ? t("notice.failed") : t("notice.failedDuration", { time: duration(seconds) });
  const causeTip =
    summary !== cause ? (error ? tip(error) : {}) : tip(error || cause, { clipped: !error || error === line });

  if (!compact) {
    return (
      <article className="failure-report failure-quiet">
        <button type="button" className="failure-line" aria-expanded={open} onClick={onToggle}>
          <Icon name={retrying || autoRetry ? "retry" : "error"} size={16} />
          <b>{displayName}</b>
          <span className="failure-summary clip" {...causeTip}>
            {summary}
          </span>
          <span className={retrying ? "failure-state retrying" : "failure-state"}>{quietState}</span>
          <time {...tip(fullTime(m.created_at))}>{hhmm(m.created_at)}</time>
        </button>
        {open && (
          <div className="failure-record">
            <p className="failure-full">{error || cause}</p>
            <FailureOwner whoLabel={whoLabel} card={card} thread={thread} />
            <div className="failure-record-foot">
              <span className="failure-state">{[durationLabel, triesLabel].filter(Boolean).join(" · ")}</span>
              <div className="line">
                {canRetryNow && (
                  <button type="button" className="btn mini" onClick={onRetry}>
                    <Icon name="retry" size={14} />
                    {t("common:action.retry")}
                  </button>
                )}
                <button type="button" className={canRetryNow ? "btn ghost mini" : "btn mini"} onClick={onOpenLog}>
                  {t("notice.openLog")}
                </button>
                <Actions label={t("app:header.more")} items={items} compact />
              </div>
            </div>
          </div>
        )}
        {menu && <ContextMenu label={t("message.actions")} items={items} pos={menu} onClose={onCloseMenu} />}
      </article>
    );
  }

  return (
    <article className="failure-report failure-compact">
      <div className="failure-body">
        <button type="button" className="failure-cause" aria-expanded={open} onClick={onToggle}>
          <Icon name="error" size={16} />
          <b className="clip" {...causeTip}>
            {summary}
          </b>
          <time {...tip(fullTime(m.created_at))}>{hhmm(m.created_at)}</time>
        </button>
        <FailureOwner whoLabel={whoLabel} card={card} thread={thread} tries={triesLabel} />
      </div>
      <div className="failure-actions">
        <button type="button" className="btn mini" onClick={onRetry}>
          <Icon name="retry" size={14} />
          {t("common:action.retry")}
        </button>
        <Actions label={t("app:header.more")} items={items} compact />
      </div>
      {open && (
        <div className="failure-record">
          {error && (error !== line || summary !== cause) && <p className="failure-full">{error}</p>}
          <div className="failure-record-foot">
            <span className="failure-state">{durationLabel}</span>
            <div className="line">
              <button type="button" className="btn mini" onClick={onOpenLog}>
                {t("notice.openLog")}
              </button>
            </div>
          </div>
        </div>
      )}
      {menu && <ContextMenu label={t("message.actions")} items={items} pos={menu} onClose={onCloseMenu} />}
    </article>
  );
}

function quietStatus({
  trying,
  autoRetry,
  recovered,
  t,
}: {
  trying: boolean;
  autoRetry: Member["retry"] | null;
  /** undefined: not read yet, and nothing is said until then */
  recovered: boolean | undefined;
  t: (key: string) => string;
}) {
  if (trying) return t("notice.retrying");
  if (autoRetry) return triesAgainText(autoRetry.at, autoRetry);
  if (recovered === undefined) return "";
  return recovered ? t("notice.recovered") : t("notice.failed");
}

function memberWhoLabel(member: string, who: { title?: string; is_lead?: boolean } | undefined, leadWord: string) {
  const displayName = shownName(member);
  const title = who?.title || (who?.is_lead ? leadWord : "");
  return title && title.toLowerCase() !== displayName.toLowerCase() ? `${displayName} · ${title}` : displayName;
}

/** The failure in one line: what is to be repaired where that is known, else its cause. Only of the newest failure is
 *  the engine known: the one its member has now. */
function summaryOf(
  failed: NoticeParams["turn_failed"],
  who: Pick<Member, "engine"> | undefined,
  newest: boolean,
  cause: string,
) {
  if (isConnectionLost(failed)) return i18n.t("chat:notice.connectionLost");
  return (newest && who && repairTitle(who.engine, failed.error)) || cause;
}

function isRetryingNotice(
  status: string | undefined,
  retryEntry: { messageId?: number } | undefined,
  messageId: number,
  later: string,
) {
  if (status === "working" || !retryEntry) return false;
  return retryEntry.messageId === undefined ? !later : retryEntry.messageId === messageId;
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
  const { later, retries: canRetry, thread, gives } = useFailureTarget(groupId, m, failed, stands);
  const retrying = isRetryingNotice(who?.status, retryEntry, m.id, later);
  // only the member's newest failure can tell what came of it; an older one just failed
  const tells = !later && !!who && run !== undefined;
  const since = useRecovered(groupId, member, who?.status, run, tells);
  const recovered = tells ? since : false;
  // (an automatic try, or one the app was reloaded in, is a turn like any other)
  const trying = retrying || (tells && who.status === "working" && recovered === false);
  // read member.retry live (never the message's params), and only on the member's newest failure notice
  const autoRetry = canRetry && !retrying && who?.retry ? who.retry : null;
  const canRetryNow = canRetry && !retrying;
  const compact = canRetryNow && !autoRetry;
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const error = runError(failed.error);
  const line = error.split("\n").find((l) => l.trim()) ?? "";
  const displayName = shownName(member);
  const cause = line || t("notice.failedNow", { name: displayName });
  const summary = autoRetry ? t("notice.connectionLost") : summaryOf(failed, who, !later, cause);
  const whoLabel = memberWhoLabel(member, who, t("common:role.lead"));
  const quietState = quietStatus({ trying, autoRetry, recovered: stands ? false : recovered, t: (k) => t(k as never) });
  const triesLabel = failed.tries != null ? t("notice.triedTimes", { count: failed.tries }) : undefined;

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
  const retry = () => {
    setOpen(false);
    void retryTurn(groupId, member, { messageId: m.id, runId: run, cardId: card?.id });
  };
  const log = () => actions.showMemberLog(member, run);

  const items: Action[] = [];
  if (canRetryNow) items.push({ id: "retry", label: t("common:action.retry"), icon: "retry", onSelect: retry });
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
    // eslint-disable-next-line jsx-a11y-x/no-static-element-interactions -- notice row exposes context menu on right-click and ContextMenu/Shift+F10 when focused, and Enter toggles the expanded record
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
        if (e.defaultPrevented) return;
        if (isContextMenuKey(e)) {
          e.preventDefault();
          setMenu(anchorFromElement(e.currentTarget));
        } else if (e.target === e.currentTarget && e.key === "Enter") {
          e.preventDefault();
          setOpen((v) => !v);
        }
      }}
    >
      <FailureNotice
        m={m}
        failed={failed}
        cause={cause}
        summary={summary}
        error={error}
        line={line}
        displayName={displayName}
        whoLabel={whoLabel}
        thread={thread}
        compact={compact}
        canRetryNow={canRetryNow}
        retrying={trying}
        autoRetry={!!autoRetry}
        quietState={quietState}
        triesLabel={triesLabel}
        open={open}
        items={items}
        menu={menu}
        onToggle={() => setOpen((v) => !v)}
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
