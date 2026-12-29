import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { shownName } from "../../lib/format";
import { figureForName } from "./flat-plan-helpers";
import type { Zone } from "./model";
import { FIGURE_CANVAS, REST_FIGURE, SEAT_RISE, type TaskMap, WORDS_BESIDE } from "./task-map";
import { TaskActor } from "./TaskActor";

const placeOf = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => ({
  width,
  height,
  paddingLeft: WORDS_BESIDE,
  transform: `translate(${x}px, ${y}px)`,
});

/** The one stop for all finished tasks, which shows or hides them. */
export function FoldStop({
  fold,
  expanded,
  onToggle,
}: {
  fold: NonNullable<TaskMap["fold"]>;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation("app");
  return (
    <div className="fp-task is-done is-fold" style={placeOf(fold)}>
      <span className="fp-stop" aria-hidden="true">
        <Icon name="check" size={11} />
      </span>
      <button
        type="button"
        className="fp-task-btn"
        data-flat-completed=""
        data-done-count={fold.count}
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="fp-task-title">{t("flatPlan.doneStop", { count: fold.count })}</span>
        <span className="fp-fold-do">
          {t(expanded ? "flatPlan.hideDone" : "flatPlan.showDone")}
          <Icon name={expanded ? "back" : "next"} size={11} />
        </span>
      </button>
    </div>
  );
}

export function EndStop({ end }: { end: NonNullable<TaskMap["end"]> }) {
  const { t } = useTranslation("app");
  return (
    <div className="fp-task is-end" style={placeOf(end)} data-flat-end="">
      <span className="fp-stop" aria-hidden="true">
        <Icon name="flag" size={16} />
      </span>
      <span className="fp-task-title">{t("flatPlan.end")}</span>
    </div>
  );
}

/** The lead at the end of the road, once everything is finished. */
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
    <div className="fp-rest" style={{ left: rest.x, top: rest.y, width: rest.width }} data-flat-rest="">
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
