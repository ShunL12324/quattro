import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { actorActForJob, isJobActorAnimated } from "./actor-poses";
import { isActorWebGLAvailable, subscribeActorWebGL } from "./actor-stage";
import {
  checkpointCount,
  figureForName,
  type JobKind,
  jobKind,
  nodeWords,
  statusKey,
  stepHeading,
} from "./flat-plan-helpers";
import type { Job, Now, Zone } from "./model";
import type { TreeId } from "./task-graph";
import { TaskActor } from "./TaskActor";
import type { TreeBox } from "./tree-layout";
import { FIGURE, isAnswerable, type TreeMapNode } from "./tree-map";

/** The picture of a person is larger than their place, for hands and props. */
const FIGURE_CANVAS = FIGURE * 1.3;

const placeOf = ({ x, y, width, height }: TreeBox) => ({ width, height, transform: `translate(${x}px, ${y}px)` });

interface Stage {
  zone: Zone;
  project: number;
  actorScale: number;
  observerRoot: Element | null;
}

function Person({ job, kind, now, ...stage }: Stage & { job: Job; kind: JobKind; now: Now | undefined }) {
  const { t } = useTranslation("app");
  const webglAvailable = useSyncExternalStore(subscribeActorWebGL, isActorWebGLAvailable, isActorWebGLAvailable);
  const { zone, project, actorScale, observerRoot } = stage;
  const owner = shownName(job.who);
  const mark = job.member === "broke" ? "bad" : !job.member && (kind === "ask" || kind === "bad") ? kind : null;

  return (
    <button
      type="button"
      className="fp-figure"
      aria-label={t("flatPlan.viewMember", { name: owner })}
      {...tip(owner)}
      onClick={() => actions.openMember(job.who, zone.id)}
    >
      <TaskActor
        figure={figureForName(zone, job.who, job.id)}
        act={actorActForJob(job, now)}
        sits
        size={FIGURE_CANVAS}
        scale={actorScale}
        animated={isJobActorAnimated(job)}
        observerRoot={observerRoot}
        seed={`${project}:${job.who}`}
      />
      {!webglAvailable && mark && (
        <span className={`fp-head-mark is-${mark}`} aria-hidden="true" data-layout-ignore="">
          {mark === "ask" ? "?" : "!"}
        </span>
      )}
    </button>
  );
}

/** What a task says below its title. */
function TaskWords({ job, kind, title, more }: { job: Job; kind: JobKind; title: string; more: number }) {
  const { t } = useTranslation("app");
  if (kind === "done") return null;
  if (kind === "wait" || kind === "ready")
    return more > 0 && <span className="fp-task-more">{t("flatPlan.needsMore", { count: more })}</span>;
  const words = nodeWords(job, title);
  const count = kind === "run" && !words ? checkpointCount(job) : null;
  return (
    <>
      <span className="fp-task-meta">
        <b>{t(`flatPlan.status.${statusKey(job, kind)}`)}</b>
        {Boolean(job.who) && <span>{shownName(job.who)}</span>}
      </span>
      {Boolean(words) && (
        <span className="fp-task-step" {...tip(words, { clipped: true })}>
          {words}
        </span>
      )}
      {count && (
        <span className="fp-task-points" role="img" aria-label={t("flatPlan.checkpoints", { ...count })}>
          {job.checkpoints!.map((point, i) => (
            // eslint-disable-next-line @eslint-react/no-array-index-key -- points have no name of their own
            <i key={i} className={point.done ? "is-done" : undefined} />
          ))}
        </span>
      )}
    </>
  );
}

export interface FlatTaskNodeProps extends Stage {
  place: TreeMapNode;
  job: Job;
  byId: ReadonlyMap<number, Job>;
  now: Now | undefined;
  selected: boolean;
  traced: boolean;
  /** It is finished, and fades out. */
  onGone?: (id: TreeId) => void;
  onSelect: (key: string) => void;
  onHover: (id: number | null) => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

export function FlatTaskNode(props: FlatTaskNodeProps) {
  const { place, job, zone, project, byId, now, selected, traced, actorScale, observerRoot } = props;
  const { t } = useTranslation("app");
  const key = `task:${job.id}`;
  const kind = jobKind(job, byId);
  const live = kind !== "wait" && kind !== "ready";
  const title = stepHeading(job, t("flatPlan.offCardAsk"));

  return (
    <div
      className={`fp-task is-${kind}${live ? " is-live" : ""}${selected ? " is-selected" : ""}${traced ? " is-traced" : ""}${props.onGone ? " is-leaving" : ""}`}
      style={placeOf(place)}
      inert={props.onGone !== undefined}
      onAnimationEnd={(e) => e.target === e.currentTarget && props.onGone?.(place.id)}
      data-row-key={key}
      data-flat-task={props.onGone ? undefined : ""}
      data-card-id={job.id > 0 ? job.id : undefined}
      data-job-state={kind}
      data-full-title={title}
      data-node-related={traced ? "1" : undefined}
      // (only a pointer that moves points: the map can come to lie under one that rests)
      onPointerMove={(e) => (e.movementX || e.movementY) && props.onHover(job.id)}
      onPointerLeave={() => props.onHover(null)}
    >
      <div className="fp-card">
        <button
          type="button"
          className="fp-task-btn"
          aria-pressed={selected}
          aria-label={live ? undefined : `${title}, ${t(`flatPlan.status.${kind}`)}`}
          onClick={() => props.onSelect(key)}
        >
          <span className="fp-task-title" {...tip(title, { clipped: true })}>
            {title}
          </span>
          <TaskWords job={job} kind={kind} title={title} more={place.node.more} />
        </button>
        {isAnswerable(job) && (
          <button
            type="button"
            className="fp-task-answer"
            data-flat-ask=""
            data-canvas-no-drag=""
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              props.onAsk(zone.id, { x: r.left, y: r.bottom }, job.askId ?? undefined);
            }}
          >
            {t("flatPlan.answer")}
          </button>
        )}
      </div>
      {place.seated && <Person {...{ job, kind, now, zone, project, actorScale, observerRoot }} />}
    </div>
  );
}

/** What all of it is for, and how far it is. Once everything is finished, the lead sits here. */
export function GoalNode({
  place,
  title,
  rests,
  ...stage
}: Stage & { place: TreeBox; title: string; rests: { name: string; asleep: boolean } | null }) {
  const { t } = useTranslation("app");
  const { zone, project, actorScale, observerRoot } = stage;
  const { done, total } = zone;
  return (
    <div className="fp-goal" style={placeOf(place)} data-flat-goal="">
      <h2 className="fp-goal-title" {...tip(title, { clipped: true })}>
        {title}
      </h2>
      {total > 0 && (
        <>
          <p className="fp-goal-sum" data-flat-sum="">
            <b>{t("flatPlan.sumDone", { done, count: total })}</b>
            <span>{done < total ? t("flatPlan.sumLeft", { count: total - done }) : t("flatPlan.allDone")}</span>
          </p>
          <div className="fp-goal-bar" aria-hidden="true">
            <i style={{ width: `${(done / total) * 100}%` }} />
          </div>
        </>
      )}
      {rests && (
        <button
          type="button"
          className="fp-figure"
          data-flat-rest=""
          aria-label={t("flatPlan.viewMember", { name: shownName(rests.name) })}
          {...tip(t("flatPlan.restingOwner", { name: shownName(rests.name) }))}
          onClick={() => actions.openMember(rests.name, zone.id)}
        >
          <TaskActor
            figure={figureForName(zone, rests.name)}
            seed={`${project}:${rests.name}`}
            act={rests.asleep ? "sleep" : "wait"}
            sits
            size={FIGURE_CANVAS}
            scale={actorScale}
            animated={false}
            observerRoot={observerRoot}
          />
        </button>
      )}
    </div>
  );
}
