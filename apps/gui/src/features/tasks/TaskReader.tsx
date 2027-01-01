// Reading view of a task page: active holds, dropped reason, structured facts, and foldable Markdown description.
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { reduced } from "../../design/motion";
import { type Card } from "../../lib/api";
import { retryTurn } from "../../lib/failed";
import { askPrompt, fullTime, nameAndTitle, namedWhen, plain, runError, shownName } from "../../lib/format";
import { actions, type Teammate } from "../../lib/store";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";
import { MarkdownBody } from "../chat/Markdown";
import { type TaskPresentation } from "./presentation";
import { TaskCheckpoints, TaskOutcome, TaskResult } from "./TaskFacts";

/** A description taller than this folds, its last lines fading out (unless only a little is hidden). */
const FOLD_H = 180;
const FOLD_SLACK = 48;

export function TaskReader({
  card,
  cards,
  members,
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

  return (
    <>
      {hasHolds && (
        <TaskHolds
          card={card}
          cards={cards}
          members={members}
          presentation={presentation}
          state={state}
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

/** Active reasons why a task stands still: open boss ask, open report, failed turn, or unmet prerequisites. */
function TaskHolds({
  card,
  cards,
  members,
  presentation,
  state,
  onJumpToMessage,
}: {
  card: Card;
  cards: Card[];
  members: Teammate[];
  presentation: TaskPresentation;
  state: string;
  onJumpToMessage: (messageId: number, chat?: number) => void;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const { waiting, askHold, openHold, failedTurn } = presentation;
  // only show the sender (with job) below when different from the owner named above
  const otherSender = (name?: string | null) => {
    if (!name || name === card.assignee) return null;
    const m = members.find((x) => x.name === name);
    return m ? nameAndTitle(m) : shownName(name);
  };

  return (
    <div className="task-holds">
      {askHold && (
        <HoldCard
          tone="warn"
          icon="chat"
          lead={plain(askPrompt(askHold), true)}
          fallback={t("common:flag.needs")}
          label={t("common:flag.needs")}
          state={state}
          sender={otherSender(askHold.sender)}
          at={askHold.created_at}
          action={
            <button type="button" className="btn mini" onClick={() => onJumpToMessage(askHold.id)}>
              {t("answer")}
            </button>
          }
        />
      )}

      {openHold &&
        (openHold.kind === "question" ? (
          <HoldCard
            tone="warn"
            icon="chat"
            lead={openHold.text ?? ""}
            fallback={t("open.question")}
            label={t("open.question")}
            state={state}
            sender={otherSender(openHold.by)}
            at={openHold.at}
            action={
              <button
                type="button"
                className="btn mini"
                onClick={() => onJumpToMessage(openHold.message, openHold.group_id)}
              >
                {t("openInChat")}
              </button>
            }
          />
        ) : (
          <QuietHold
            lead={openHold.text ?? ""}
            fallback={t(`open.${openHold.kind}`)}
            label={t(`open.${openHold.kind}`)}
            sender={otherSender(openHold.by)}
            at={openHold.at}
            onOpenInChat={() => onJumpToMessage(openHold.message, openHold.group_id)}
          />
        ))}

      {failedTurn && (
        <HoldCard
          tone="bad"
          icon="error"
          lead={runError(failedTurn.error)}
          fallback={t("common:flag.failed")}
          label={t("common:flag.failed")}
          state={state}
          sender={otherSender(failedTurn.member)}
          at={failedTurn.at}
          selectableClass="failure-text"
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
              <button
                type="button"
                className="btn mini"
                onClick={() =>
                  void retryTurn(card.group_id, failedTurn.member, { runId: failedTurn.run, cardId: card.id })
                }
              >
                <Icon name="retry" size={14} />
                {t("common:action.retry")}
              </button>
            </>
          }
        />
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
  sender,
  at,
  onOpenInChat,
}: {
  lead: string;
  fallback: string;
  label: string;
  sender: string | null;
  at?: string;
  onOpenInChat: () => void;
}) {
  const { t } = useTranslation("tasks");
  const trimmed = lead.trim();
  const text = trimmed ? t("saidOpen", { what: label, text: trimmed }) : fallback;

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
  fallback,
  label,
  state,
  sender,
  at,
  action,
  selectableClass = "text",
}: {
  tone: "" | "warn" | "bad";
  icon: string;
  lead: string;
  fallback: string;
  label: string;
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
  const hasFoot = showLabel || Boolean(sender);

  return (
    <div className={`task-hold${tone ? ` ${tone}` : ""}`}>
      <div className="task-hold-main">
        <span className="task-hold-sign" aria-hidden="true">
          <Icon name={icon} size={14} />
        </span>
        <p className="task-hold-body">
          <span className={`task-hold-text ${selectableClass}`}>{main}</span>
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
          {sender && <span className="task-hold-meta">{sender}</span>}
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
