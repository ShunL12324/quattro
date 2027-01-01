// Reading view of a task page: active holds, dropped reason, structured facts, and foldable Markdown description.
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { reduced } from "../../design/motion";
import { type Card } from "../../lib/api";
import { askPrompt, fullTime, plain, shortWhen, shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";
import { MarkdownBody } from "../chat/Markdown";
import { type TaskPresentation } from "./presentation";
import { TaskCheckpoints, TaskOutcome, TaskResult } from "./TaskFacts";

/** A description taller than this folds, its last lines fading out (unless only a little is hidden). */
const FOLD_H = 180;
const FOLD_SLACK = 48;

const OPEN_ICON = {
  finished: "check",
  question: "chat",
  problem: "warning",
  sent_back: "retry",
} as const;

export function TaskReader({
  card,
  cards,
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
  presentation,
  state,
  onJumpToMessage,
}: {
  card: Card;
  cards: Card[];
  presentation: TaskPresentation;
  state: string;
  onJumpToMessage: (messageId: number, chat?: number) => void;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const { waiting, askHold, openHold, failedTurn } = presentation;
  // a card under the title says its state only when the line above the title says another one
  const holdLabel = (label: string) => label !== state && <span className="task-hold-label">{label}</span>;

  return (
    <div className="task-holds">
      {askHold && (
        <div className="task-hold warn">
          <div className="task-hold-head">
            <Icon name="chat" size={14} />
            {holdLabel(t("common:flag.needs"))}
            <span className="task-hold-meta">
              {shownName(askHold.sender)}
              {" · "}
              <time dateTime={askHold.created_at} {...tip(fullTime(askHold.created_at))}>
                {shortWhen(askHold.created_at)}
              </time>
            </span>
            <button type="button" className="btn mini" onClick={() => onJumpToMessage(askHold.id)}>
              {t("answer")}
            </button>
          </div>
          <p className="task-hold-text">{plain(askPrompt(askHold), true)}</p>
        </div>
      )}

      {openHold && (
        <div
          className={`task-hold ${openHold.kind === "problem" ? "bad" : openHold.kind === "question" ? "warn" : ""}`}
        >
          <div className="task-hold-head">
            <Icon name={OPEN_ICON[openHold.kind]} size={14} />
            {holdLabel(t(`open.${openHold.kind}`))}
            <span className="task-hold-meta">
              {shownName(openHold.by)}
              {" · "}
              <time dateTime={openHold.at} {...tip(fullTime(openHold.at))}>
                {shortWhen(openHold.at)}
              </time>
            </span>
            <button
              type="button"
              className="btn mini"
              onClick={() => onJumpToMessage(openHold.message, openHold.group_id)}
            >
              {t("openInChat")}
            </button>
          </div>
          {openHold.text && <p className="task-hold-text">{openHold.text}</p>}
        </div>
      )}

      {failedTurn && (
        <div className="task-hold bad">
          <div className="task-hold-head">
            <Icon name="warning" size={14} />
            {holdLabel(t("common:flag.blocked"))}
            <span className="task-hold-meta">
              {failedTurn.member ? `${shownName(failedTurn.member)} · ` : ""}
              <time dateTime={failedTurn.at} {...tip(fullTime(failedTurn.at))}>
                {shortWhen(failedTurn.at)}
              </time>
            </span>
            {failedTurn.member && failedTurn.run !== undefined && (
              <button
                type="button"
                className="btn mini"
                onClick={() => actions.showMemberLog(failedTurn.member, failedTurn.run, card.group_id)}
              >
                {t("openLog")}
              </button>
            )}
          </div>
          {failedTurn.error && <p className="task-hold-text">{failedTurn.error}</p>}
        </div>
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
