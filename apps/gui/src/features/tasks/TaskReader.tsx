// Reading view of a task page: active holds, dropped reason, structured facts, and foldable Markdown description.
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { reduced } from "../../design/motion";
import { type Card, type Message } from "../../lib/api";
import { isConnectionLost, retryTurn } from "../../lib/failed";
import { fullTime, nameAndTitle, namedWhen, runError, shownName, triesAgainText } from "../../lib/format";
import { actions, type Teammate } from "../../lib/store";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";
import { Decision } from "../chat/Decision";
import { MarkdownBody } from "../chat/Markdown";
import { type TaskPresentation } from "./presentation";
import { TaskCheckpoints, TaskOutcome, TaskResult } from "./TaskFacts";

/** A description taller than this folds, its last lines fading out (unless only a little is hidden). */
const FOLD_H = 180;
const FOLD_SLACK = 48;

interface AnsweredAsk {
  key: string;
  message: Message;
  choice?: string;
  reply?: string;
}

export function TaskReader({
  card,
  cards,
  members,
  messages,
  asks,
  asksLoaded,
  names,
  presentation,
  state,
  displayBody,
  bodyMissing,
  bodyErr,
  retryBody,
  hasOtherContent,
  editing,
  onJumpToMessage,
  children,
}: {
  card: Card;
  cards: Card[];
  members: Teammate[];
  messages: Message[];
  asks: Message[];
  asksLoaded: boolean;
  names: Set<string>;
  presentation: TaskPresentation;
  state: string;
  displayBody: string;
  bodyMissing: boolean;
  bodyErr: unknown;
  retryBody: () => void;
  hasOtherContent: boolean;
  editing: boolean;
  onJumpToMessage: (messageId: number, chat?: number) => void;
  /** How far it is, before the long description: its subtasks. */
  children?: ReactNode;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const { dropped, shownResult, resultFirst, shownOutcome, shownCheckpoints, hasFacts, hasHolds } = presentation;
  const cardKey = `${card.group_id}:${card.id}`;
  const [answered, setAnswered] = useState<AnsweredAsk | null>(null);
  const keptAnswer = answered?.key === cardKey ? answered : null;

  return (
    <>
      {(hasHolds || !!keptAnswer) && (
        <TaskHolds
          card={card}
          cards={cards}
          members={members}
          messages={messages}
          asks={asks}
          asksLoaded={asksLoaded}
          names={names}
          presentation={presentation}
          state={state}
          keptAnswer={keptAnswer}
          onAnswered={(message, choice, reply) => setAnswered({ key: cardKey, message, choice, reply })}
          onJumpToMessage={onJumpToMessage}
        />
      )}

      {card.dropped && dropped && (
        <section className="task-history">
          <h4>{t("whyDropped")}</h4>
          <p className="task-why">{card.dropped}</p>
        </section>
      )}

      {!editing && hasFacts && (
        <div className="task-facts">
          {resultFirst && <TaskResult result={shownResult} onOpenMessage={onJumpToMessage} />}
          <TaskOutcome outcome={shownOutcome} />
          <TaskCheckpoints checkpoints={shownCheckpoints} names={names} />
          {!resultFirst && <TaskResult result={shownResult} onOpenMessage={onJumpToMessage} />}
        </div>
      )}

      {children}

      {!editing && (displayBody.trim() || bodyMissing || !hasOtherContent) && (
        <div className="task-summary">
          {displayBody.trim() ? (
            <Fold>
              <div className="md">
                <MarkdownBody text={displayBody} names={names} />
              </div>
            </Fold>
          ) : bodyMissing ? (
            bodyErr ? (
              <PaneState text={t("bodyFailed")} error={bodyErr} onRetry={retryBody} />
            ) : (
              <PaneState loading text={t("bodyLoading")} />
            )
          ) : (
            <p className="quiet">{t("noBody")}</p>
          )}
        </div>
      )}
    </>
  );
}

/** Open boss decision rendered right on the task page using the chat's Decision card. */
function TaskDecisionHold({
  card,
  askHold,
  messages,
  asks,
  asksLoaded,
  names,
  state,
  keptAnswer,
  onAnswered,
}: {
  card: Card;
  askHold: Message | undefined;
  messages: Message[];
  asks: Message[];
  asksLoaded: boolean;
  names: Set<string>;
  state: string;
  keptAnswer: AnsweredAsk | null;
  onAnswered: (message: Message, choice?: string, reply?: string) => void;
}) {
  const { t } = useTranslation("common");
  const decisionMessage = askHold ?? keptAnswer?.message;
  if (!decisionMessage) return null;
  const localAnswer = keptAnswer?.message.id === decisionMessage.id ? keptAnswer : null;
  const inAsks = asks.some((a) => a.id === decisionMessage.id);
  const replyMsg =
    !inAsks && !localAnswer
      ? messages.find(
          (m) => m.answer?.ask === decisionMessage.id || (m.reply_to === decisionMessage.id && m.sender === "boss"),
        )
      : undefined;
  const stillWaiting = !!askHold && !localAnswer && (inAsks || (!asksLoaded && !replyMsg));

  return (
    <div className="task-hold-decision" data-repeat-state={state === t("flag.needs") ? "" : undefined}>
      <Decision
        m={decisionMessage}
        groupId={card.group_id}
        waiting={stillWaiting}
        choice={localAnswer ? localAnswer.choice : replyMsg?.answer?.choice}
        reply={localAnswer ? localAnswer.reply : replyMsg?.text}
        names={names}
        onAnswered={(choice, reply) => onAnswered(decisionMessage, choice, reply)}
      />
    </div>
  );
}

function FailedTurnHold({
  card,
  failedTurn,
  state,
  sender,
}: {
  card: Card;
  failedTurn: NonNullable<TaskPresentation["failedTurn"]>;
  state: string;
  sender: string | null;
}) {
  const { t } = useTranslation(["tasks", "common", "chat"]);
  const failedError = runError(failedTurn.error);
  const retry = failedTurn.retry;
  const lost = isConnectionLost(failedTurn);
  const failedTries =
    !retry && failedTurn.tries != null ? t("chat:notice.triedTimes", { count: failedTurn.tries }) : undefined;

  return (
    <HoldCard
      tone={retry ? "" : "bad"}
      icon={retry ? "retry" : "error"}
      lead={lost ? t("chat:notice.connectionLost") : failedError}
      leadTip={lost && failedError ? failedError : undefined}
      fallback={t("common:flag.failed")}
      label={retry ? triesAgainText(retry.at, retry) : t("common:flag.failed")}
      detail={failedTries}
      state={state}
      sender={sender}
      at={failedTurn.at}
      selectableClass={retry ? "text" : "failure-text"}
      action={
        <>
          {failedTurn.run !== undefined && (
            <button
              type="button"
              className="btn ghost mini"
              onClick={() => actions.showMemberLog(failedTurn.member, failedTurn.run, card.group_id)}
            >
              {t("openLog")}
            </button>
          )}
          {lost && failedError && (
            <button
              type="button"
              className="btn ghost mini"
              onClick={() =>
                void navigator.clipboard.writeText(failedError).catch(() => actions.fail(t("chat:message.copyFailed")))
              }
            >
              {t("chat:notice.copyError")}
            </button>
          )}
          <button
            type="button"
            className={retry ? "btn ghost mini" : "btn mini"}
            onClick={() => void retryTurn(card.group_id, failedTurn.member, { runId: failedTurn.run, cardId: card.id })}
          >
            <Icon name="retry" size={14} />
            {t("common:action.retry")}
          </button>
        </>
      }
    />
  );
}

/** Active reasons why a task stands still: open boss ask, open report, failed turn, or unmet prerequisites. */
function TaskHolds({
  card,
  cards,
  members,
  messages,
  asks,
  asksLoaded,
  names,
  presentation,
  state,
  keptAnswer,
  onAnswered,
  onJumpToMessage,
}: {
  card: Card;
  cards: Card[];
  members: Teammate[];
  messages: Message[];
  asks: Message[];
  asksLoaded: boolean;
  names: Set<string>;
  presentation: TaskPresentation;
  state: string;
  keptAnswer: AnsweredAsk | null;
  onAnswered: (message: Message, choice?: string, reply?: string) => void;
  onJumpToMessage: (messageId: number, chat?: number) => void;
}) {
  const { t } = useTranslation(["tasks", "common", "chat"]);
  const { waiting, askHold, openHold, failedTurn } = presentation;
  // only show the sender (with job) below when different from the owner named above
  const otherSender = (name?: string | null) => {
    if (!name || name === card.assignee) return null;
    const m = members.find((x) => x.name === name);
    return m ? nameAndTitle(m) : shownName(name);
  };
  const shownOpenHold = openHold && openHold.message !== keptAnswer?.message.id ? openHold : undefined;

  return (
    <div className="task-holds">
      <TaskDecisionHold
        card={card}
        askHold={askHold}
        messages={messages}
        asks={asks}
        asksLoaded={asksLoaded}
        names={names}
        state={state}
        keptAnswer={keptAnswer}
        onAnswered={onAnswered}
      />

      {shownOpenHold &&
        (shownOpenHold.kind === "question" ? (
          <HoldCard
            tone="warn"
            icon="chat"
            lead={shownOpenHold.text ?? ""}
            fallback={t("open.question")}
            label={t("open.question")}
            state={state}
            sender={otherSender(shownOpenHold.by)}
            at={shownOpenHold.at}
            action={
              <button
                type="button"
                className="btn mini"
                onClick={() => onJumpToMessage(shownOpenHold.message, shownOpenHold.group_id)}
              >
                {t("openInChat")}
              </button>
            }
          />
        ) : (
          <QuietHold
            lead={shownOpenHold.text ?? ""}
            fallback={t(`open.${shownOpenHold.kind}`)}
            label={t(`open.${shownOpenHold.kind}`)}
            state={state}
            sender={otherSender(shownOpenHold.by)}
            at={shownOpenHold.at}
            onOpenInChat={() => onJumpToMessage(shownOpenHold.message, shownOpenHold.group_id)}
          />
        ))}

      {failedTurn && (
        <FailedTurnHold card={card} failedTurn={failedTurn} state={state} sender={otherSender(failedTurn.member)} />
      )}

      {waiting.length > 0 && (
        <div className="task-waits">
          {waiting.map((wid) => {
            const target = cards.find((c) => c.id === wid);
            return (
              <button key={wid} type="button" className="waiting-chip" onClick={() => actions.openCard(wid)}>
                <Icon name="clock" size={14} />
                <span className="waiting-label">{t("waitsFor")}</span>
                <span className="waiting-title clip">{target ? target.title : `#${wid}`}</span>
                {target && <span className="task-id">#{wid}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** One quiet status note (blocked, sent back, etc.) that asks nothing of the boss: no tint, no icon. */
function QuietHold({
  lead,
  fallback,
  label,
  state,
  sender,
  at,
  onOpenInChat,
}: {
  lead: string;
  fallback: string;
  label: string;
  state: string;
  sender: string | null;
  at?: string;
  onOpenInChat: () => void;
}) {
  const { t } = useTranslation("tasks");
  const trimmed = lead.trim();
  // when the title line already says the state (e.g. Blocked), leave the word out of the sentence
  const text = trimmed ? (label === state ? trimmed : t("saidOpen", { what: label, text: trimmed })) : fallback;

  return (
    <p className="task-hold-quiet">
      <span className="task-hold-text text">{text}</span>
      {sender && (
        <>
          <span className="task-hold-sep" aria-hidden="true">
            ·
          </span>
          <span className="task-hold-quiet-meta">{sender}</span>
        </>
      )}
      {at && (
        <>
          <span className="task-hold-sep" aria-hidden="true">
            ·
          </span>
          {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- keyboard focus opens the full timestamp tooltip */}
          <time className="task-time task-hold-quiet-meta" tabIndex={0} dateTime={at} {...tip(fullTime(at))}>
            {namedWhen(at)}
          </time>
        </>
      )}
      <span className="task-hold-sep" aria-hidden="true">
        ·
      </span>
      <button type="button" className="task-hold-link" onClick={onOpenInChat}>
        {t("openInChat")}
      </button>
    </p>
  );
}

/** One active hold: leads with the reason and its action, then optional distinct state, other sender with job, and local date. */
function HoldCard({
  tone,
  icon,
  lead,
  leadTip,
  fallback,
  label,
  detail,
  state,
  sender,
  at,
  action,
  selectableClass = "text",
}: {
  tone: "" | "warn" | "bad";
  icon: string;
  lead: string;
  leadTip?: string;
  fallback: string;
  label: string;
  detail?: string;
  state: string;
  sender: string | null;
  at?: string;
  action?: ReactNode;
  selectableClass?: "text" | "failure-text";
}) {
  const trimmed = lead.trim();
  const main = trimmed || fallback;
  // a card under the title says its state only when the line above the title says another one (and not already used as fallback)
  const showLabel = !!trimmed && label !== state;
  const meta = [detail, sender].filter(Boolean).join(" · ");
  const hasFoot = showLabel || Boolean(meta);

  return (
    <div className={`task-hold${tone ? ` ${tone}` : ""}`}>
      <div className="task-hold-main">
        <span className="task-hold-sign" aria-hidden="true">
          <Icon name={icon} size={14} />
        </span>
        <p className="task-hold-body">
          <span className={`task-hold-text ${selectableClass}`} {...(leadTip ? tip(leadTip) : {})}>
            {main}
          </span>
          {at && (
            // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- keyboard focus opens the full timestamp tooltip
            <time className="task-time task-hold-time" tabIndex={0} dateTime={at} {...tip(fullTime(at))}>
              {namedWhen(at)}
            </time>
          )}
        </p>
        {Boolean(action) && <span className="task-hold-actions">{action}</span>}
      </div>
      {hasFoot && (
        <div className="task-hold-foot">
          {showLabel && <span className="task-hold-label">{label}</span>}
          {meta && <span className="task-hold-meta">{meta}</span>}
        </div>
      )}
    </div>
  );
}

/** Long text folded to its first lines, fading out at the bottom; a click unfolds it, and it folds again. */
function Fold({ children }: { children: ReactNode }) {
  const { t } = useTranslation("common");
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(0);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = inner.current!;
    const measure = () => setFull(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(() => requestAnimationFrame(measure));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const tall = full > FOLD_H + FOLD_SLACK;
  const toggle = () => {
    if (open) box.current?.scrollIntoView({ block: "nearest", behavior: reduced() ? "instant" : "smooth" });
    setOpen(!open);
  };

  return (
    <div ref={box} className={`fold ${tall ? "is-tall" : ""} ${open ? "is-open" : ""}`}>
      {/* eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- clicking folded text expands it; keyboard users use the fold-toggle button below */}
      <div
        className="fold-clip"
        style={tall ? { maxHeight: open ? full : FOLD_H } : undefined}
        onClick={(e) => tall && !open && !(e.target as HTMLElement).closest("a, button") && setOpen(true)}
      >
        <div ref={inner}>{children}</div>
      </div>
      {tall && (
        <button type="button" className="fold-toggle" aria-expanded={open} onClick={toggle}>
          <Icon name="chevron-down" size={16} />
          {open ? t("action.collapse") : t("action.expand")}
        </button>
      )}
    </div>
  );
}
