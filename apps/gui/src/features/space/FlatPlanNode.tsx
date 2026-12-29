import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { actorActForJob, isJobActorAnimated } from "./actor-poses";
import { isActorWebGLAvailable, subscribeActorWebGL } from "./actor-stage";
import {
  type CanvasArea,
  type CanvasNode,
  checkpointCount,
  figureForName,
  foldedGroupTitle,
  type JobKind,
  jobKind,
  showsHead,
  stepHeading,
  waitingNames,
} from "./flat-plan-helpers";
import type { FlatRow } from "./flat-route";
import type { Job, Now, Zone } from "./model";
import { TaskActor } from "./TaskActor";

type BranchRow = Extract<FlatRow, { kind: "branch" }>;

const TIGHT_CARD_WIDTH = 144;
const ACTOR_SIZE = 46;

interface FlatBranchNodeProps {
  node: CanvasNode;
  row: BranchRow;
  area: CanvasArea | undefined;
  byId: ReadonlyMap<number, Job>;
  viewportWidth: number;
  onToggle: (key: string, folded: boolean) => void;
}

export function FlatBranchNode({ node, row, area, byId, viewportWidth, onToggle }: FlatBranchNodeProps) {
  const { t } = useTranslation("app");
  const isStandalone = area?.kind === "standalone";
  const count = row.ids.length;
  const foldedTitle = foldedGroupTitle(row.ids, row.title, byId);
  const label = isStandalone
    ? t("flatPlan.standaloneTasks", { count })
    : row.folded
      ? foldedTitle
      : t("flatPlan.linkedTasks", { count });
  const ariaLabel = row.folded
    ? t("flatPlan.openBranch", { title: isStandalone ? label : foldedTitle })
    : t("flatPlan.foldBranch", { title: isStandalone ? label : foldedTitle });
  // On wide groups that exceed the viewport, keep title, count and chevron reachable at the left edge.
  const wideCap = node.width > viewportWidth - 16 ? Math.max(180, viewportWidth - 24) : undefined;

  return (
    <button
      type="button"
      className={`fp-branch fp-node${row.folded ? " is-folded" : " is-open"}`}
      style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
      data-row-key={row.key}
      data-flat-branch={row.key}
      aria-expanded={!row.folded}
      aria-label={ariaLabel}
      onClick={() => onToggle(row.key, !row.folded)}
    >
      <span className="fp-branch-inner" style={wideCap ? { maxWidth: wideCap } : undefined}>
        <span className="fp-branch-title" {...tip(label)}>
          {label}
        </span>
        {row.folded && !isStandalone && <span className="fp-branch-num">{count}</span>}
        <span className="fp-branch-chev" aria-hidden="true">
          <Icon name="next" size={12} />
        </span>
      </span>
    </button>
  );
}

interface FlatTaskNodeProps {
  node: CanvasNode;
  rowKey: string;
  job: Job;
  zone: Zone;
  project: number;
  byId: ReadonlyMap<number, Job>;
  now: Now | undefined;
  selected: boolean;
  traced: boolean;
  actorScale: number;
  observerRoot: Element | null;
  onSelect: (key: string) => void;
  onHover?: (index: number | null) => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

function statusText(kind: JobKind, job: Job, t: ReturnType<typeof useTranslation<"app">>["t"]): string {
  if (kind === "run" && job.idle) return t("flatPlan.status.idle");
  return t(`flatPlan.status.${kind}`);
}

function cardNote(
  kind: JobKind,
  job: Job,
  waits: readonly string[],
  now: Now | undefined,
  t: ReturnType<typeof useTranslation<"app">>["t"],
): string {
  if (kind === "ask" || kind === "bad") return job.says || now?.words || "";
  if (kind === "wait" && waits.length > 0) {
    if (waits.length === 1) return t("flatPlan.waitsFor", { names: waits[0] });
    return t("flatPlan.waitsForMore", { name: waits[0], count: waits.length - 1 });
  }
  if (kind === "run") return now?.words || job.outcome || "";
  return job.outcome || "";
}

function TaskActorSlot({
  job,
  zone,
  project,
  kind,
  owner,
  now,
  actorScale,
  observerRoot,
}: {
  job: Job;
  zone: Zone;
  project: number;
  kind: JobKind;
  owner: string;
  now: Now | undefined;
  actorScale: number;
  observerRoot: Element | null;
}) {
  const { t } = useTranslation("app");
  const webglAvailable = useSyncExternalStore(subscribeActorWebGL, isActorWebGLAvailable, isActorWebGLAvailable);
  if (!showsHead(kind, job.who)) {
    return <span className={`fp-state-dot is-${kind}`} aria-hidden="true" />;
  }
  const figure = figureForName(zone, job.who, job.id);
  const animated = isJobActorAnimated(job);

  return (
    <span className="fp-head-slot">
      <span
        role="button"
        tabIndex={0}
        className="fp-head-btn"
        style={{ width: ACTOR_SIZE, height: ACTOR_SIZE }}
        aria-label={t("flatPlan.viewMember", { name: owner })}
        {...tip(owner)}
        onClick={(e) => {
          e.stopPropagation();
          actions.openMember(job.who, zone.id);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            actions.openMember(job.who, zone.id);
          }
        }}
      >
        <TaskActor
          figure={figure}
          act={actorActForJob(job, now)}
          size={ACTOR_SIZE}
          scale={actorScale}
          animated={animated}
          observerRoot={observerRoot}
          seed={`${project}:${job.who}`}
          className="fp-actor-canvas"
        />
      </span>
      {!webglAvailable && kind === "ask" && (
        <span className="fp-head-mark is-ask" aria-hidden="true" data-layout-ignore="">
          ?
        </span>
      )}
      {!webglAvailable && kind === "bad" && (
        <span className="fp-head-mark is-bad" aria-hidden="true" data-layout-ignore="">
          !
        </span>
      )}
      {!webglAvailable && kind === "run" && !job.idle && (
        <span className="fp-head-mark is-run" aria-hidden="true" data-layout-ignore="" />
      )}
    </span>
  );
}

function OpenTaskCard({
  node,
  rowKey,
  job,
  zone,
  project,
  kind,
  title,
  owner,
  status,
  note,
  noteTip,
  progress,
  now,
  selected,
  actorScale,
  observerRoot,
  onSelect,
  onAsk,
}: {
  node: CanvasNode;
  rowKey: string;
  job: Job;
  zone: Zone;
  project: number;
  kind: JobKind;
  title: string;
  owner: string;
  status: string;
  note: string;
  noteTip: string;
  progress: { done: number; total: number } | null;
  now: Now | undefined;
  selected: boolean;
  actorScale: number;
  observerRoot: Element | null;
  onSelect: (key: string) => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}) {
  const { t } = useTranslation("app");
  const canAnswer = kind === "ask" && job.askId !== null;
  const compact = node.width < TIGHT_CARD_WIDTH;
  const runProgress = kind === "run" && !job.idle && progress !== null ? `${progress.done}/${progress.total}` : null;

  return (
    <>
      <button
        type="button"
        className={`fp-task-btn is-open${canAnswer ? " has-ask" : ""}`}
        aria-pressed={selected}
        onClick={() => onSelect(rowKey)}
      >
        <span className="fp-card-top">
          <TaskActorSlot
            job={job}
            zone={zone}
            project={project}
            kind={kind}
            owner={owner}
            now={now}
            actorScale={actorScale}
            observerRoot={observerRoot}
          />
          <span className="fp-card-who">
            <span className="fp-card-owner" {...tip(owner || t("space.nobody"))}>
              {owner || t("space.nobody")}
            </span>
            <span className={`fp-task-status is-${kind}`}>
              {compact && runProgress ? runProgress : status}
              {!compact && runProgress ? <span className="fp-task-progress"> {runProgress}</span> : null}
            </span>
          </span>
        </span>

        <span className="fp-task-title" {...tip(title)}>
          {title}
        </span>

        {Boolean(note) && (
          <span className={`fp-card-note${kind === "ask" || kind === "bad" ? " is-urgent" : ""}`} {...tip(noteTip)}>
            {note}
          </span>
        )}

        {progress !== null && (
          <span
            className="fp-card-meter"
            role="img"
            aria-label={t("flatPlan.checkpoints", { done: progress.done, total: progress.total })}
          >
            <span
              className="fp-card-meter-fill"
              style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
            />
          </span>
        )}
      </button>

      {canAnswer && (
        <button
          type="button"
          className="fp-key-btn fp-card-ask"
          data-flat-ask=""
          data-canvas-no-drag=""
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onAsk(zone.id, { x: r.left, y: r.bottom }, job.askId ?? undefined);
          }}
        >
          {t("flatPlan.answer")}
        </button>
      )}
    </>
  );
}

export function FlatTaskNode({
  node,
  rowKey,
  job,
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
  const kind = jobKind(job, byId);
  const waits = kind === "wait" ? waitingNames(job, byId) : [];
  const progress = checkpointCount(job);
  const title = stepHeading(job, t("flatPlan.offCardAsk"));
  const owner = job.who ? shownName(job.who) : "";
  const status = statusText(kind, job, t);
  const note = cardNote(kind, job, waits, now, t);
  const noteTip = kind === "wait" && waits.length > 0 ? t("flatPlan.waitsFor", { names: waits.join(", ") }) : note;
  const tight = kind !== "done" && node.width < TIGHT_CARD_WIDTH;
  const cls = [
    "fp-task",
    "fp-node",
    `is-${kind}`,
    tight ? "is-tight" : "",
    selected ? "is-selected" : "",
    traced ? "is-traced" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={cls}
      style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
      data-row-key={rowKey}
      data-flat-task=""
      data-card-id={job.id > 0 ? job.id : undefined}
      data-job-state={kind}
      data-full-title={title}
      data-node-related={traced ? "1" : undefined}
      onPointerEnter={onHover ? () => onHover(node.index) : undefined}
      onPointerLeave={onHover ? () => onHover(null) : undefined}
    >
      {kind === "done" ? (
        <button type="button" className="fp-task-btn is-done" aria-pressed={selected} onClick={() => onSelect(rowKey)}>
          <span className="fp-task-title" {...tip(title)}>
            {title}
          </span>
          <span className="fp-done-meta">
            <span className="fp-state-check" aria-hidden="true">
              <Icon name="check" size={12} />
            </span>
            <span className="fp-done-who" {...tip(owner || status)}>
              {owner || status}
            </span>
          </span>
        </button>
      ) : (
        <OpenTaskCard
          node={node}
          rowKey={rowKey}
          job={job}
          zone={zone}
          project={project}
          kind={kind}
          title={title}
          owner={owner}
          status={status}
          note={note}
          noteTip={noteTip}
          progress={progress}
          now={now}
          selected={selected}
          actorScale={actorScale}
          observerRoot={observerRoot}
          onSelect={onSelect}
          onAsk={onAsk}
        />
      )}
    </div>
  );
}
