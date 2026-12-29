import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { figureForName, headerCounts } from "./flat-plan-helpers";
import type { Held, Zone } from "./model";
import { FIGURE_CANVAS, REST_FIGURE, SEAT_RISE, type TaskMap } from "./task-map";
import { TaskActor } from "./TaskActor";
import type { useCanvasFocusLayout } from "./useCanvasFocus";

/** How far down the resting lead's picture their feet are. */
const REST_FEET = 0.6;

function heldNoticeText(held: Held, t: ReturnType<typeof useTranslation<"app">>["t"]): string {
  if (held.is === "waits") return t("flatPlan.heldWaits", { threads: held.says });
  if (held.is === "stopped") return t("flatPlan.heldStopped");
  if (held.is === "failed") return held.says || t("flatPlan.heldFailed");
  return held.says || t("space.blocked");
}

export function ThreadNotice({
  zone,
  onAsk,
}: {
  zone: Zone;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}) {
  const { t } = useTranslation("app");
  const { held } = zone;
  // (a task says itself what holds it up; that somebody's turn broke off is no state of their task)
  if (!held || (held.at !== null && held.is !== "failed")) return null;
  if (held.is === "ask" && zone.steps.some((s) => s.state === "ask")) return null;
  if (held.is === "handed") return null;
  const tone = held.is === "ask" ? "ask" : held.is === "failed" || held.is === "bad" ? "bad" : "wait";
  return (
    <div className={`fp-notice is-${tone}`}>
      <span className="fp-notice-text">{heldNoticeText(held, t)}</span>
      {held.is === "ask" && held.askId !== null && (
        <button
          type="button"
          className="fp-ask-btn"
          data-flat-ask=""
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onAsk(zone.id, { x: r.left, y: r.bottom }, held.askId ?? undefined);
          }}
        >
          {t("flatPlan.answer")}
        </button>
      )}
    </div>
  );
}

export function PlanHeader({
  zone,
  project,
  owner,
  ownerResting,
  onJumpTask,
  onAsk,
}: {
  zone: Zone;
  project: number;
  owner: string;
  ownerResting: boolean;
  onJumpTask: (taskId: number) => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}) {
  const { t } = useTranslation("app");
  const titleText = zone.name || zone.goal || "";
  const goalText = zone.goal && zone.goal !== titleText ? zone.goal : null;
  const ownerLabel = owner ? shownName(owner) : "";
  const { asks, blocked, running, firstAskId, firstBadId, firstRunId } = headerCounts(zone);
  const showBlocked = blocked > 0 && firstBadId !== null;
  const hasCounts = asks > 0 || showBlocked || running > 0;
  const showResting = ownerResting && Boolean(ownerLabel) && zone.held?.is !== "failed" && zone.held?.is !== "bad";

  return (
    <header className="fp-head">
      <div className="fp-head-bar">
        <button type="button" className="fp-back" data-flat-back="" onClick={() => void actions.open(project)}>
          <Icon name="back" size={12} />
          <span>{t("space.back")}</span>
        </button>
        {hasCounts ? (
          <span className="fp-head-counts">
            {asks > 0 && (
              <button
                type="button"
                className="fp-head-count-btn is-ask"
                onClick={(e) => {
                  if (firstAskId !== null) onJumpTask(firstAskId);
                  else if (zone.held?.is === "ask" && zone.held.askId !== null) {
                    const r = e.currentTarget.getBoundingClientRect();
                    onAsk(zone.id, { x: r.left, y: r.bottom }, zone.held.askId ?? undefined);
                  }
                }}
              >
                {t("flatPlan.countAsk", { count: asks })}
              </button>
            )}
            {showBlocked && (
              <button type="button" className="fp-head-count-btn is-bad" onClick={() => onJumpTask(firstBadId)}>
                {t("flatPlan.countBad", { count: blocked })}
              </button>
            )}
            {running > 0 && (
              <button
                type="button"
                className="fp-head-count-btn is-run"
                disabled={firstRunId === null}
                onClick={() => firstRunId !== null && onJumpTask(firstRunId)}
              >
                {t("flatPlan.countRun", { count: running })}
              </button>
            )}
          </span>
        ) : showResting ? (
          <button
            type="button"
            className="fp-head-resting"
            aria-label={t("flatPlan.viewMember", { name: ownerLabel })}
            onClick={() => actions.openMember(owner, zone.id)}
          >
            {t("flatPlan.restingOwner", { name: ownerLabel })}
          </button>
        ) : null}
      </div>
      <h1 className="fp-head-title" {...tip(titleText)}>
        {titleText}
      </h1>
      {goalText !== null && (
        <p className="fp-head-goal" {...tip(goalText)}>
          {goalText}
        </p>
      )}
    </header>
  );
}

export function EmptyThread({
  zone,
  project,
  owner,
  canCreate,
  onNewTask,
}: {
  zone: Zone;
  project: number;
  owner: string;
  canCreate: boolean;
  onNewTask: () => void;
}) {
  const { t } = useTranslation(["app", "tasks"]);
  const ownerLabel = owner ? shownName(owner) : "";
  const figure = owner ? figureForName(zone, owner) : "";

  return (
    <div className="fp-empty-view" data-flat-empty="">
      <div className="cv-dots" aria-hidden="true" />
      {Boolean(owner) && (
        <button
          type="button"
          className="fp-empty-actor"
          aria-label={t("app:flatPlan.viewMember", { name: ownerLabel })}
          onClick={() => actions.openMember(owner, zone.id)}
        >
          <TaskActor figure={figure} act="stand" size={76} animated={false} seed={`${project}:${owner}`} />
        </button>
      )}
      <h2 className="fp-empty-title">{t("app:flatPlan.emptyTitle")}</h2>
      <p className="fp-empty-sub">
        {ownerLabel ? t("app:flatPlan.emptyOwnerSub", { name: ownerLabel }) : t("app:flatPlan.emptySub")}
      </p>
      {canCreate && (
        <button type="button" className="fp-key-btn" data-flat-new-task="" onClick={onNewTask}>
          {t("tasks:newTask")}
        </button>
      )}
    </div>
  );
}

/** The one line on the map that stands for all finished tasks. */
export function DoneLabel({
  done,
  expanded,
  onToggle,
}: {
  done: NonNullable<TaskMap["done"]>;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation("app");
  const text = (
    <>
      <Icon name="check" size={13} />
      <span>
        {t("flatPlan.status.done")} {done.count}
      </span>
    </>
  );
  const at = { left: done.x, top: done.y };
  if (!done.opens) {
    return (
      <span className="fp-done" style={at} data-flat-completed="" data-done-count={done.count}>
        {text}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="fp-done"
      style={at}
      data-flat-completed=""
      data-done-count={done.count}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {text}
      <Icon name={expanded ? "back" : "next"} size={12} />
    </button>
  );
}

/** The lead after the last task, once everything is finished. */
export function RestingLead({
  rest,
  zone,
  project,
  owner,
  resting,
  actorScale,
  observerRoot,
}: {
  rest: NonNullable<TaskMap["rest"]>;
  zone: Zone;
  project: number;
  owner: string;
  resting: boolean;
  actorScale: number;
  observerRoot: Element | null;
}) {
  const { t } = useTranslation("app");
  return (
    <div
      className="fp-rest"
      style={{ left: rest.x, top: rest.line - REST_FIGURE * REST_FEET, width: rest.width }}
      data-flat-rest=""
    >
      {Boolean(owner) && (
        <span className="fp-figure" style={{ width: REST_FIGURE, height: REST_FIGURE * SEAT_RISE }}>
          <TaskActor
            figure={figureForName(zone, owner)}
            seed={`${project}:${owner}`}
            act={resting ? "sleep" : "wait"}
            sits
            size={REST_FIGURE * FIGURE_CANVAS}
            scale={actorScale}
            animated={false}
            observerRoot={observerRoot}
          />
        </span>
      )}
      <h2>{t("flatPlan.allDone")}</h2>
      {Boolean(owner) && resting && <p>{t("flatPlan.restUntil", { name: shownName(owner) })}</p>}
    </div>
  );
}

export function ZoomBar({
  middle,
  onZoomOut,
  onZoomIn,
  onMiddle,
}: {
  middle: "all" | "back" | null;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onMiddle: () => void;
}) {
  const { t } = useTranslation("app");
  return (
    <div className="fp-zoom" data-canvas-no-drag="">
      <button type="button" aria-label={t("flatPlan.zoomOut")} onClick={onZoomOut}>
        −
      </button>
      {middle !== null && (
        <button type="button" data-flat-overview={middle} onClick={onMiddle}>
          {t(middle === "back" ? "flatPlan.backToNow" : "flatPlan.seeAll")}
        </button>
      )}
      <button type="button" aria-label={t("flatPlan.zoomIn")} onClick={onZoomIn}>
        +
      </button>
    </div>
  );
}

export function FocusPill({
  pill,
  aboveDetail,
  onShow,
}: {
  pill: NonNullable<ReturnType<typeof useCanvasFocusLayout>>;
  aboveDetail: boolean;
  onShow: () => void;
}) {
  const { t } = useTranslation("app");
  return (
    <button
      type="button"
      className={`fp-pill${aboveDetail ? " is-top" : ""}`}
      data-flat-pill=""
      data-pill-kind={pill.kind}
      data-canvas-no-drag=""
      onClick={onShow}
    >
      {pill.kind === "new-task" ? (
        <>
          <span className="fp-pill-text">
            {pill.who ? t("flatPlan.startedNewTask", { name: shownName(pill.who) }) : t("flatPlan.newTaskAdded")}
          </span>
          <strong className="fp-pill-action">{t("flatPlan.show")}</strong>
        </>
      ) : (
        <strong className="fp-pill-action">{t("flatPlan.backToWork")}</strong>
      )}
    </button>
  );
}
