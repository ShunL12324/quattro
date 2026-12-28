import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { actorActForJob, isJobActorAnimated } from "./actor-poses";
import { isActorWebGLAvailable, subscribeActorWebGL } from "./actor-stage";
import {
  type CanvasNode,
  checkpointCount,
  figureForName,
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

interface FlatBranchNodeProps {
  node: CanvasNode;
  row: BranchRow;
  related: boolean;
  onToggle: (key: string, folded: boolean) => void;
}

export function FlatBranchNode({ node, row, related, onToggle }: FlatBranchNodeProps) {
  const { t } = useTranslation("app");
  const label = row.folded
    ? t("flatPlan.openBranch", { title: row.title })
    : t("flatPlan.foldBranch", { title: row.title });
  const countText =
    node.width >= 156
      ? t("flatPlan.doneCount", { count: row.ids.length })
      : t("flatPlan.progress", { done: row.ids.length, total: row.ids.length });
  const showCue = !row.folded || node.width >= 132;
  const cls = `fp-branch fp-node${row.folded ? " is-folded" : " is-open"}${related ? " is-related" : ""}`;

  return (
    <button
      type="button"
      className={cls}
      style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
      data-row-key={row.key}
      data-flat-branch={row.key}
      data-node-related={related ? "1" : undefined}
      aria-expanded={!row.folded}
      aria-label={label}
      onClick={() => onToggle(row.key, !row.folded)}
    >
      <span className="fp-branch-left">
        <span className={row.folded ? "fp-branch-check" : "fp-branch-chev"} aria-hidden="true">
          <Icon name={row.folded ? "check" : "next"} size={12} />
        </span>
        <span className="fp-branch-title" {...tip(row.title)}>
          {row.title}
        </span>
      </span>
      <span className="fp-branch-right">
        <span className="fp-branch-count">{countText}</span>
        {showCue && <span className="fp-branch-cue">{row.folded ? t("flatPlan.open") : t("flatPlan.fold")}</span>}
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
  related: boolean;
  actorScale: number;
  observerRoot: Element | null;
  onSelect: (key: string) => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

function statusLabel(
  kind: JobKind,
  job: Job,
  waits: readonly string[],
  t: ReturnType<typeof useTranslation<"app">>["t"],
): string {
  if (kind === "wait" && waits.length > 0) {
    const first = waits[0];
    return waits.length > 1
      ? `${t("flatPlan.waitsFor", { names: first })} +${waits.length - 1}`
      : t("flatPlan.waitsFor", { names: first });
  }
  if (kind === "run" && job.idle) return t("flatPlan.status.idle");
  return t(`flatPlan.status.${kind}`);
}

function activeNote(kind: JobKind, job: Job, now: Now | undefined): string {
  if (kind === "ask" || kind === "bad") return job.says || now?.words || "";
  if (kind === "run") return now?.words || job.outcome || "";
  return "";
}

function quietMeta(kind: JobKind, job: Job, status: string, now: Now | undefined): string {
  if (kind === "ask" || kind === "bad") return job.says || now?.words || status;
  return status;
}

function actorSizeForWidth(width: number): number {
  if (width >= 164) return 54;
  if (width >= 126) return 48;
  if (width >= 114) return 44;
  return 42;
}

function ActiveTaskCard({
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
  progress: { done: number; total: number } | null;
  now: Now | undefined;
  selected: boolean;
  actorScale: number;
  observerRoot: Element | null;
  onSelect: (key: string) => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}) {
  const { t } = useTranslation("app");
  const webglAvailable = useSyncExternalStore(subscribeActorWebGL, isActorWebGLAvailable, isActorWebGLAvailable);
  const figure = figureForName(zone, job.who, job.id);
  const actorSize = actorSizeForWidth(node.width);
  const animated = isJobActorAnimated(job);
  const compact = node.width < 132;
  const compactRunProgress = compact && kind === "run" && !job.idle && progress !== null;
  const canAnswer = kind === "ask" && job.askId !== null;

  return (
    <>
      <div className="fp-card-head">
        <span className="fp-head-slot">
          <button
            type="button"
            className="fp-head-btn"
            style={{ width: actorSize, height: actorSize }}
            aria-label={t("flatPlan.viewMember", { name: owner })}
            {...tip(owner)}
            onClick={() => actions.openMember(job.who, zone.id)}
          >
            <TaskActor
              figure={figure}
              act={actorActForJob(job, now)}
              size={actorSize}
              scale={actorScale}
              animated={animated}
              observerRoot={observerRoot}
              seed={`${project}:${job.who}`}
              className="fp-actor-canvas"
            />
          </button>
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
        <div className="fp-card-who">
          <span className="fp-card-owner" {...tip(owner)}>
            {owner}
          </span>
          {canAnswer ? (
            <button
              type="button"
              className="fp-ask-btn"
              data-flat-ask=""
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                onAsk(zone.id, { x: r.left, y: r.bottom }, job.askId ?? undefined);
              }}
            >
              {t("flatPlan.answer")}
            </button>
          ) : compactRunProgress ? (
            <span className="fp-task-status is-run">
              {progress.done}/{progress.total}
            </span>
          ) : (
            <span className="fp-card-status-row">
              <span className={`fp-task-status is-${kind}`}>{status}</span>
              {progress !== null && !compact && (
                <span className="fp-task-progress">
                  {progress.done}/{progress.total}
                </span>
              )}
            </span>
          )}
        </div>
      </div>

      <button type="button" className="fp-task-btn is-active" aria-pressed={selected} onClick={() => onSelect(rowKey)}>
        <span className="fp-task-title" {...tip(title)}>
          {title}
        </span>
        {Boolean(note) && (
          <span className={`fp-card-note${kind === "ask" || kind === "bad" ? " is-urgent" : ""}`} {...tip(note)}>
            {note}
          </span>
        )}
        {progress !== null && (
          <span className="fp-card-meter" aria-hidden="true">
            <span
              className="fp-card-meter-fill"
              style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
            />
          </span>
        )}
      </button>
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
  related,
  actorScale,
  observerRoot,
  onSelect,
  onAsk,
}: FlatTaskNodeProps) {
  const { t } = useTranslation("app");
  const kind = jobKind(job, byId);
  const waits = kind === "wait" ? waitingNames(job, byId) : [];
  const progress = checkpointCount(job);
  const title = stepHeading(job, t("flatPlan.offCardAsk"));
  const hasHead = showsHead(kind, job.who);
  const isChip = !hasHead && node.height <= 42;
  const owner = job.who ? shownName(job.who) : "";
  const status = statusLabel(kind, job, waits, t);
  const subMeta = quietMeta(kind, job, status, now);
  const subMetaTip =
    kind === "wait" && waits.length > 0 ? t("flatPlan.waitsFor", { names: waits.join(", ") }) : subMeta;
  const cls = [
    "fp-task",
    "fp-node",
    `is-${kind}`,
    hasHead ? "is-card" : isChip ? "is-chip" : "is-quiet",
    selected ? "is-selected" : "",
    related ? "is-related" : "",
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
      data-node-related={related ? "1" : undefined}
    >
      {hasHead ? (
        <ActiveTaskCard
          node={node}
          rowKey={rowKey}
          job={job}
          zone={zone}
          project={project}
          kind={kind}
          title={title}
          owner={owner}
          status={status}
          note={activeNote(kind, job, now)}
          progress={progress}
          now={now}
          selected={selected}
          actorScale={actorScale}
          observerRoot={observerRoot}
          onSelect={onSelect}
          onAsk={onAsk}
        />
      ) : isChip ? (
        <button type="button" className="fp-task-btn is-chip" aria-pressed={selected} onClick={() => onSelect(rowKey)}>
          <span className="fp-state-check" aria-hidden="true">
            <Icon name="check" size={11} />
          </span>
          <span className="fp-task-title" {...tip(title)}>
            {title}
          </span>
        </button>
      ) : (
        <div className="fp-quiet-wrap">
          <button
            type="button"
            className="fp-task-btn is-quiet"
            aria-pressed={selected}
            onClick={() => onSelect(rowKey)}
          >
            <span className="fp-quiet-top">
              {kind === "done" ? (
                <span className="fp-state-check" aria-hidden="true">
                  <Icon name="check" size={11} />
                </span>
              ) : (
                <span className={`fp-state-dot is-${kind}`} aria-hidden="true" />
              )}
              <span className="fp-task-title" {...tip(title)}>
                {title}
              </span>
              {progress !== null && (
                <span className="fp-task-progress">
                  {progress.done}/{progress.total}
                </span>
              )}
            </span>
            <span className="fp-quiet-sub">
              <span className="fp-quiet-meta" {...tip(subMetaTip)}>
                {subMeta}
              </span>
              {Boolean(owner) && (
                <span className="fp-quiet-owner" {...tip(owner)}>
                  {owner}
                </span>
              )}
            </span>
          </button>
          {kind === "ask" && job.askId !== null && (
            <button
              type="button"
              className="fp-ask-btn is-inline"
              data-flat-ask=""
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                onAsk(zone.id, { x: r.left, y: r.bottom }, job.askId ?? undefined);
              }}
            >
              {t("flatPlan.answer")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
