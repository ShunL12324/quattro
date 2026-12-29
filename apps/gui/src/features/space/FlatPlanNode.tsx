import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { actorActForJob, isJobActorAnimated } from "./actor-poses";
import { isActorWebGLAvailable, subscribeActorWebGL } from "./actor-stage";
import {
  checkpointCount,
  currentStep,
  figureForName,
  type JobKind,
  jobKind,
  stepHeading,
  stepText,
} from "./flat-plan-helpers";
import type { Job, Now, Zone } from "./model";
import { FIGURE_CANVAS, type MapNode, SEAT_RISE } from "./task-map";
import { TaskActor } from "./TaskActor";

const PIECE_GAP = 3;
/** Shorter pieces cannot be told apart: such a task is one line, filled by its share. */
const PIECE_MIN = 6;
/** Half of a person: they stay on their task's path at both ends. */
const SEAT_HALF = 0.45;

interface FlatTaskNodeProps {
  node: MapNode;
  zone: Zone;
  project: number;
  byId: ReadonlyMap<number, Job>;
  now: Now | undefined;
  selected: boolean;
  traced: boolean;
  actorScale: number;
  observerRoot: Element | null;
  onSelect: (key: string) => void;
  onHover: (id: number | null) => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

function Track({ job, width }: { job: Job; width: number }) {
  const steps = job.checkpoints ?? [];
  const pieces = (width - PIECE_GAP * (steps.length - 1)) / steps.length;
  if (steps.length > 1 && pieces >= PIECE_MIN) {
    return (
      <span className="fp-track" aria-hidden="true">
        {steps.map((step, i) => (
          // eslint-disable-next-line @eslint-react/no-array-index-key -- steps are told apart by their place only
          <i key={i} className={step.done || job.state === "done" ? "is-ok" : undefined} />
        ))}
      </span>
    );
  }
  const share = job.state === "done" ? 1 : steps.length ? steps.filter((s) => s.done).length / steps.length : 0;
  return (
    <span className="fp-track" aria-hidden="true">
      <i>
        <b style={{ width: `${share * 100}%` }} />
      </i>
    </span>
  );
}

function Person({
  node,
  zone,
  project,
  kind,
  now,
  actorScale,
  observerRoot,
}: Pick<FlatTaskNodeProps, "node" | "zone" | "project" | "now" | "actorScale" | "observerRoot"> & { kind: JobKind }) {
  const { t } = useTranslation("app");
  const webglAvailable = useSyncExternalStore(subscribeActorWebGL, isActorWebGLAvailable, isActorWebGLAvailable);
  const { job, figure: size, width } = node;
  const owner = shownName(job.who);
  const total = job.checkpoints?.length ?? 0;
  const step = currentStep(job);
  const share = total === 0 ? 0 : step < 0 ? 1 : (step + 0.5) / total;
  const middle = Math.max(SEAT_HALF * size, Math.min(width - SEAT_HALF * size, width * share));
  const open = () => actions.openMember(job.who, zone.id);
  const mark = job.member === "broke" ? "bad" : !job.member && (kind === "ask" || kind === "bad") ? kind : null;

  return (
    <button
      type="button"
      className="fp-figure"
      style={{ width: size, height: size * SEAT_RISE, marginLeft: middle - size / 2 }}
      aria-label={t("flatPlan.viewMember", { name: owner })}
      {...tip(owner)}
      onClick={open}
    >
      <TaskActor
        figure={figureForName(zone, job.who, job.id)}
        act={actorActForJob(job, now)}
        sits
        size={size * FIGURE_CANVAS}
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

export function FlatTaskNode({
  node,
  zone,
  project,
  byId,
  now,
  selected,
  traced,
  actorScale,
  observerRoot,
  onSelect,
  onHover,
  onAsk,
}: FlatTaskNodeProps) {
  const { t } = useTranslation("app");
  const { job, live } = node;
  const key = `task:${job.id}`;
  const kind = jobKind(job, byId);
  const title = stepHeading(job, t("flatPlan.offCardAsk"));
  const status = t(`flatPlan.status.${kind === "run" && job.idle ? "idle" : kind}`);
  const count = checkpointCount(job);
  const owner = job.who ? shownName(job.who) : "";
  const steps = stepText(job, title);
  // Without steps, the line says what the member does right now. It keeps its place while nothing is known.
  const activity = kind === "run" && !steps;
  const says = activity ? now?.words : steps;

  return (
    <div
      className={`fp-task is-${kind}${live ? " is-live" : ""}${selected ? " is-selected" : ""}${traced ? " is-traced" : ""}`}
      style={{ width: node.width, height: node.height, transform: `translate(${node.x}px, ${node.y}px)` }}
      data-row-key={key}
      data-flat-task=""
      data-card-id={job.id > 0 ? job.id : undefined}
      data-job-state={kind}
      data-full-title={title}
      data-node-related={traced ? "1" : undefined}
      onPointerEnter={() => onHover(job.id)}
      onPointerLeave={() => onHover(null)}
    >
      {node.figure > 0 && (
        <Person
          node={node}
          zone={zone}
          project={project}
          kind={kind}
          now={now}
          actorScale={actorScale}
          observerRoot={observerRoot}
        />
      )}
      <button
        type="button"
        className="fp-task-btn"
        aria-pressed={selected}
        aria-label={live ? undefined : `${title}, ${status}`}
        onClick={() => onSelect(key)}
      >
        <Track job={job} width={node.width} />
        <span className="fp-task-title" {...tip(title, { clipped: true })}>
          {title}
        </span>
        {live && (
          <span className="fp-task-meta">
            <b>{status}</b>
            {count && ` ${count.done}/${count.total}`}
            {owner && ` · ${owner}`}
          </span>
        )}
        {Boolean(says) && (
          <span className={`fp-task-step${activity ? " is-activity" : ""}`} {...tip(says, { clipped: true })}>
            {says}
          </span>
        )}
      </button>
      {kind === "ask" && job.askId !== null && (
        <button
          type="button"
          className="fp-task-answer"
          data-flat-ask=""
          data-canvas-no-drag=""
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onAsk(zone.id, { x: r.left, y: r.bottom }, job.askId ?? undefined);
          }}
        >
          {t("flatPlan.answer")}
          <Icon name="next" size={12} />
        </button>
      )}
    </div>
  );
}
