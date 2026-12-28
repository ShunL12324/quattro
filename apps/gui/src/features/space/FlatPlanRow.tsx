import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import {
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

type BranchRow = Extract<FlatRow, { kind: "branch" }>;

interface FlatBranchRowProps {
  row: BranchRow;
  railWidth: number;
  onToggle: (key: string, folded: boolean) => void;
}

export function FlatBranchRow({ row, railWidth, onToggle }: FlatBranchRowProps) {
  const { t } = useTranslation("app");
  const label = row.folded
    ? t("flatPlan.openBranch", { title: row.title })
    : t("flatPlan.foldBranch", { title: row.title });
  return (
    <div className="fp-row-wrap" role="listitem" data-row-key={row.key}>
      <button
        type="button"
        className={`fp-branch${row.folded ? " is-folded" : " is-open"}`}
        data-flat-branch={row.key}
        aria-expanded={!row.folded}
        aria-label={label}
        onClick={() => onToggle(row.key, !row.folded)}
      >
        <span className="fp-rail-slot" style={{ width: railWidth }} aria-hidden="true" />
        <span className="fp-branch-body">
          <span className="fp-branch-left">
            <span className="fp-branch-chev" aria-hidden="true">
              <Icon name="next" size={12} />
            </span>
            <span className="fp-branch-title" {...tip(row.title)}>
              {row.title}
            </span>
          </span>
          <span className="fp-branch-right">
            <span className="fp-branch-count">{t("flatPlan.doneCount", { count: row.ids.length })}</span>
            <span className="fp-branch-cue">{row.folded ? t("flatPlan.open") : t("flatPlan.fold")}</span>
          </span>
        </span>
      </button>
    </div>
  );
}

interface FlatTaskRowProps {
  rowKey: string;
  job: Job;
  zone: Zone;
  project: number;
  byId: ReadonlyMap<number, Job>;
  now: Now | undefined;
  railWidth: number;
  selected: boolean;
  onSelect: (key: string) => void;
  onAsk: (thread: number, at: { x: number; y: number }) => void;
}

function statusText(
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

function wideDetailLine(
  kind: JobKind,
  job: Job,
  waits: readonly string[],
  now: Now | undefined,
  t: ReturnType<typeof useTranslation<"app">>["t"],
): string {
  if (kind === "ask" || kind === "bad") return job.says || now?.words || "";
  if (kind === "run") return now?.words || job.outcome || "";
  if (kind === "wait") {
    return waits.length > 1 ? t("flatPlan.waitsFor", { names: waits.join(", ") }) : job.outcome || "";
  }
  if (kind === "done") return job.result || "";
  return job.outcome || "";
}

export function FlatTaskRow({
  rowKey,
  job,
  zone,
  project,
  byId,
  now,
  railWidth,
  selected,
  onSelect,
  onAsk,
}: FlatTaskRowProps) {
  const { t } = useTranslation("app");
  const kind = jobKind(job, byId);
  const waits = kind === "wait" ? waitingNames(job, byId) : [];
  const progress = checkpointCount(job);
  const title = stepHeading(job, t("flatPlan.offCardAsk"));
  const hasHead = showsHead(kind, job.who);
  const figure = hasHead ? figureForName(zone, job.who, job.id) : "";
  const owner = job.who ? shownName(job.who) : "";
  const status = statusText(kind, job, waits, t);
  const sub = wideDetailLine(kind, job, waits, now, t);
  const rowCls = `fp-task is-${kind}${selected ? " is-selected" : ""}`;

  return (
    <div
      className={rowCls}
      role="listitem"
      data-row-key={rowKey}
      data-flat-task=""
      data-card-id={job.id > 0 ? job.id : undefined}
      data-job-state={kind}
      data-full-title={title}
    >
      <span className="fp-rail-slot" style={{ width: railWidth }} aria-hidden="true" />
      <div className="fp-task-body">
        {hasHead && (
          <span className="fp-head-slot">
            <button
              type="button"
              className="fp-head-btn"
              aria-label={t("flatPlan.viewMember", { name: owner })}
              {...tip(owner)}
              onClick={() => actions.openMember(job.who, zone.id)}
            >
              <Avatar form={figure} seed={`${project}:${job.who}`} size="md" working={kind === "run" && !job.idle} />
            </button>
            {kind === "ask" && (
              <span className="fp-head-mark is-ask" aria-hidden="true" data-layout-ignore="">
                ?
              </span>
            )}
            {kind === "bad" && (
              <span className="fp-head-mark is-bad" aria-hidden="true" data-layout-ignore="">
                !
              </span>
            )}
          </span>
        )}
        <button type="button" className="fp-task-btn" aria-pressed={selected} onClick={() => onSelect(rowKey)}>
          <span className="fp-task-line">
            <span className="fp-task-main">
              <span className="fp-task-title" {...tip(title)}>
                {title}
              </span>
              {Boolean(owner) && kind !== "wait" && <span className="fp-task-owner">{owner}</span>}
            </span>
            <span className="fp-task-meta">
              {progress !== null && (
                <span className="fp-task-progress">
                  {progress.done}/{progress.total}
                </span>
              )}
              {kind !== "ask" && <span className={`fp-task-status is-${kind}`}>{status}</span>}
            </span>
          </span>
          {Boolean(sub) && (
            <span className={`fp-task-sub${kind === "ask" || kind === "bad" ? " is-urgent" : ""}`}>{sub}</span>
          )}
        </button>
        {kind === "ask" && (
          <button
            type="button"
            className="fp-ask-btn"
            data-flat-ask=""
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              onAsk(zone.id, { x: r.left, y: r.bottom });
            }}
          >
            {t("flatPlan.status.ask")}
          </button>
        )}
      </div>
    </div>
  );
}
