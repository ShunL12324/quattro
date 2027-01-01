import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";

import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { type Action, Actions } from "../../ui/Actions";
import { figureForName, firstTasks } from "./flat-plan-helpers";
import type { Held, Zone } from "./model";
import { TaskActor } from "./TaskActor";
import type { useCanvasFocusLayout } from "./useCanvasFocus";

function heldNoticeText(held: Held, t: ReturnType<typeof useTranslation<"app">>["t"]): string {
  if (held.is === "waits") return t("flatPlan.heldWaits", { threads: held.says });
  if (held.is === "stopped") return t("flatPlan.heldStopped");
  if (held.over) return t("flatPlan.heldBrokeOff", { name: shownName(held.who) });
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
  const tone = held.is === "ask" ? "ask" : !held.over && (held.is === "failed" || held.is === "bad") ? "bad" : "wait";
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

export function EmptyThread({
  zone,
  project,
  owner,
  closed,
  result,
}: {
  zone: Zone;
  project: number;
  owner: string;
  closed: boolean;
  /** How a closed thread ended, as its owner said it. */
  result: string;
}) {
  const { t } = useTranslation("app");
  const ownerLabel = owner ? shownName(owner) : "";
  const figure = owner ? figureForName(zone, owner) : "";
  const waits = ownerLabel ? t("flatPlan.emptyOwnerSub", { name: ownerLabel }) : t("flatPlan.emptySub");

  return (
    <div className="fp-empty-view" data-flat-empty="">
      <div className="cv-dots" aria-hidden="true" />
      {Boolean(owner) && (
        <button
          type="button"
          className="fp-empty-actor"
          aria-label={t("flatPlan.viewMember", { name: ownerLabel })}
          onClick={() => actions.openMember(owner, zone.id)}
        >
          <TaskActor figure={figure} act="stand" size={76} animated={false} seed={`${project}:${owner}`} />
        </button>
      )}
      <h2 className="fp-empty-title">{t(closed ? "flatPlan.closedTitle" : "flatPlan.emptyTitle")}</h2>
      {(!closed || result) && <p className="fp-empty-sub">{closed ? result : waits}</p>}
    </div>
  );
}

/** The line below a map or the column of maps: the way back to the usual view, and the zoom. */
export function ZoomLine({
  middle,
  onZoomOut,
  onZoomIn,
  children,
}: {
  middle: { step: "all" | "back"; label: string; onClick: () => void } | null;
  onZoomOut: () => void;
  onZoomIn: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation("app");
  return (
    <div className="fp-controls">
      {middle && (
        <button type="button" data-flat-overview={middle.step} onClick={middle.onClick}>
          {middle.label}
        </button>
      )}
      <button type="button" aria-label={t("flatPlan.zoomOut")} onClick={onZoomOut}>
        −
      </button>
      <button type="button" aria-label={t("flatPlan.zoomIn")} onClick={onZoomIn}>
        +
      </button>
      {children}
    </div>
  );
}

/** The one line below the map: how much of it is seen, and the ways to what matters on it. */
export function MapControls({
  zone,
  middle,
  onZoomOut,
  onZoomIn,
  onMiddle,
  onJumpTask,
  onAsk,
}: {
  zone: Zone;
  middle: "all" | "back" | null;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onMiddle: () => void;
  onJumpTask: (taskId: number) => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}) {
  const { t } = useTranslation("app");
  const more = useRef<HTMLButtonElement>(null);
  const { firstAskId, firstBadId, firstRunId } = firstTasks(zone);
  // (a question that names no task has no place on the map: it opens itself)
  const looseAskId = firstAskId === null && zone.held?.is === "ask" ? zone.held.askId : null;
  const openAsk = (askId: number) => {
    const r = more.current?.getBoundingClientRect();
    onAsk(zone.id, { x: r?.left ?? 0, y: r?.bottom ?? 0 }, askId);
  };
  const jump = (id: "ask" | "bad" | "run", to: number | null): Action[] =>
    to === null ? [] : [{ id, label: t(`flatPlan.jump.${id}`), onSelect: () => onJumpTask(to) }];
  const loose: Action[] =
    looseAskId == null ? [] : [{ id: "ask", label: t("flatPlan.jump.ask"), onSelect: () => openAsk(looseAskId) }];
  const jumps = [...jump("ask", firstAskId), ...loose, ...jump("bad", firstBadId), ...jump("run", firstRunId)];
  return (
    <ZoomLine
      middle={
        middle && {
          step: middle,
          label: t(middle === "back" ? "flatPlan.backToNow" : "flatPlan.seeAll"),
          onClick: onMiddle,
        }
      }
      onZoomOut={onZoomOut}
      onZoomIn={onZoomIn}
    >
      {/* eslint-disable-next-line react-hooks/refs -- read only when an entry is chosen, never while drawing */}
      {jumps.length > 0 && <Actions label={t("flatPlan.jump.label")} items={jumps} compact triggerRef={more} />}
    </ZoomLine>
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
      <span className="fp-pill-text">
        {pill.who ? t("flatPlan.startedNewTask", { name: shownName(pill.who) }) : t("flatPlan.newTaskAdded")}
      </span>
      <strong className="fp-pill-action">{t("flatPlan.show")}</strong>
    </button>
  );
}
