// What an unfolded task says: what holds it up, why it was dropped, its facts, the start of its description, and the way
// to its question or failure in the chat.
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { reduced } from "../../design/motion";
import { type Card } from "../../lib/api";
import { failureTitle, goToFailure, isConnectionLost } from "../../lib/failed";
import { goTo, goToTask } from "../../lib/focus";
import { fullTime, nameAndTitle, namedWhen, shownName } from "../../lib/format";
import { type Teammate } from "../../lib/store";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";
import { MarkdownBody } from "../chat/Markdown";
import { ChatLink } from "../work/ChatLink";
import { type TaskPresentation } from "./presentation";
import { TaskCheckpoints, TaskOutcome, TaskResult } from "./TaskFacts";

/** A description taller than this folds, its last lines fading out (unless only a little is hidden). */
const FOLD_H = 100;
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
  editing,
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
  editing: boolean;
}) {
  const { t } = useTranslation("tasks");
  const { dropped, shownResult, resultFirst, shownOutcome, shownCheckpoints, hasFacts } = presentation;
  const openMessage = (message: number, chat = card.group_id) => void goTo(chat, message);
  const result = <TaskResult result={shownResult} onOpenMessage={openMessage} />;

  return (
    <>
      <TaskHolds card={card} cards={cards} members={members} presentation={presentation} state={state} />

      {card.dropped && dropped && (
        <section className="task-history">
          <h4>{t("whyDropped")}</h4>
          <p className="task-why">{card.dropped}</p>
        </section>
      )}

      {!editing && hasFacts && (
        <div className="task-facts">
          {resultFirst && result}
          <TaskOutcome outcome={shownOutcome} />
          <TaskCheckpoints checkpoints={shownCheckpoints} names={names} />
          {!resultFirst && result}
        </div>
      )}

      {!editing && (displayBody.trim() || bodyMissing) && (
        <div className="task-summary">
          {displayBody.trim() ? (
            <Fold>
              <div className="md">
                <MarkdownBody text={displayBody} names={names} />
              </div>
            </Fold>
          ) : bodyErr ? (
            <PaneState text={t("bodyFailed")} error={bodyErr} onRetry={retryBody} />
          ) : (
            <PaneState loading text={t("bodyLoading")} />
          )}
        </div>
      )}

      <TaskInChat card={card} presentation={presentation} />
    </>
  );
}

/** Where the boss answers or has it tried again: the question or the failure in the chat. */
function TaskInChat({ card, presentation }: { card: Card; presentation: TaskPresentation }) {
  const { t } = useTranslation(["tasks", "chat"]);
  const { askHold, failedTurn, flag } = presentation;
  return (
    <>
      {flag === "needs" && (
        <ChatLink
          tone="warn"
          onClick={() => void goTo(card.group_id, askHold?.id ?? card.asks ?? card.open?.message ?? null)}
        >
          {t("seeQuestion")}
        </ChatLink>
      )}
      {failedTurn && (
        <ChatLink
          tone={failedTurn.retry ? "" : "bad"}
          wraps
          onClick={() => void goToFailure(card.group_id, failedTurn.member)}
        >
          {(isConnectionLost(failedTurn) && t("chat:notice.connectionLost")) ||
            failureTitle(failedTurn.engine, failedTurn.error) ||
            t("seeFailure")}
        </ChatLink>
      )}
    </>
  );
}

/** What else holds it up: an open report or question of a member, and the tasks it waits for. */
function TaskHolds({
  card,
  cards,
  members,
  presentation,
  state,
}: {
  card: Card;
  cards: Card[];
  members: Teammate[];
  presentation: TaskPresentation;
  state: string;
}) {
  const { t } = useTranslation("tasks");
  const { waiting, openHold } = presentation;
  if (!openHold && !waiting.length) return null;
  // (who has the task is named over it)
  const sender = (name?: string | null) => {
    if (!name || name === card.assignee) return null;
    const m = members.find((x) => x.name === name);
    return m ? nameAndTitle(m) : shownName(name);
  };

  return (
    <div className="task-holds">
      {openHold && (
        <QuietHold
          lead={openHold.text ?? ""}
          fallback={t(`open.${openHold.kind}`)}
          label={t(`open.${openHold.kind}`)}
          state={state}
          sender={sender(openHold.by)}
          at={openHold.at}
          onOpenInChat={() => void goTo(openHold.group_id ?? card.group_id, openHold.message)}
        />
      )}

      {waiting.length > 0 && (
        <div className="task-waits">
          {waiting.map((wid) => {
            const target = cards.find((c) => c.id === wid);
            return (
              <button key={wid} type="button" className="waiting-chip" onClick={() => void goToTask(wid, card.id)}>
                <Icon name="clock" size={14} />
                <span className="waiting-label">{t("waitsFor")}</span>
                <span className="waiting-title">{target ? target.title : `#${wid}`}</span>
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

/** Long text folded to its first lines, fading out at the bottom; a click unfolds it, and it folds again. */
function Fold({ children }: { children: ReactNode }) {
  const { t } = useTranslation("tasks");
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
          {open ? t("showLess") : t("readBrief")}
          <Icon name="chevron-right" size={14} />
        </button>
      )}
    </div>
  );
}
