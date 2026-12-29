import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { actorActForJob, isJobActorAnimated } from "./actor-poses";
import { isActorWebGLAvailable, subscribeActorWebGL } from "./actor-stage";
import { checkpointCount, figureForName, type JobKind, jobKind, stepHeading, stepText } from "./flat-plan-helpers";
import type { Job, Now, Zone } from "./model";
import { FIGURE_CANVAS, type MapNode, SEAT_RISE, SEAT_TOP, WORDS_BESIDE, WORDS_BESIDE_SEAT } from "./task-map";
import { TaskActor } from "./TaskActor";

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
  const { job, figure: size } = node;
  const owner = shownName(job.who);
  const open = () => actions.openMember(job.who, zone.id);
  const mark = job.member === "broke" ? "bad" : !job.member && (kind === "ask" || kind === "bad") ? kind : null;

  return (
    <button
      type="button"
      className="fp-figure"
      style={{ width: size, height: size * SEAT_RISE, left: -size / 2, top: size * SEAT_TOP }}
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
      style={{
        width: node.width,
        height: node.height,
        transform: `translate(${node.x}px, ${node.y}px)`,
        paddingLeft: node.figure ? node.figure / 2 + WORDS_BESIDE_SEAT : WORDS_BESIDE,
      }}
      data-row-key={key}
      data-flat-task=""
      data-card-id={job.id > 0 ? job.id : undefined}
      data-job-state={kind}
      data-full-title={title}
      data-node-related={traced ? "1" : undefined}
      onPointerEnter={() => onHover(job.id)}
      onPointerLeave={() => onHover(null)}
    >
      {node.figure > 0 ? (
        <Person
          node={node}
          zone={zone}
          project={project}
          kind={kind}
          now={now}
          actorScale={actorScale}
          observerRoot={observerRoot}
        />
      ) : (
        <span className="fp-stop" aria-hidden="true">
          {kind === "done" && <Icon name="check" size={11} />}
        </span>
      )}
      <button
        type="button"
        className="fp-task-btn"
        aria-pressed={selected}
        aria-label={live ? undefined : `${title}, ${status}`}
        onClick={() => onSelect(key)}
      >
        <span className="fp-task-title" {...tip(title, { clipped: true })}>
          {title}
        </span>
        {live && (
          <span className="fp-task-meta">
            <b>{status}</b>
            {count && ` ${count.done}/${count.total}`}
            {owner && <span>{owner}</span>}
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
