import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { checkpointCount, figureForName, jobKind, stepHeading, waitingNames } from "./flat-plan-helpers";
import type { Job, Now, Zone } from "./model";

interface FlatPlanDetailProps {
  job: Job;
  zone: Zone;
  project: number;
  byId: ReadonlyMap<number, Job>;
  now: Now | undefined;
  earlierIds?: readonly number[];
  onHeightChange?: (height: number) => void;
  onClose: () => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

function keyedCheckpoints(list: readonly { text: string; done: boolean }[]) {
  const seen = new Map<string, number>();
  return list.map((cp) => {
    const n = (seen.get(cp.text) ?? 0) + 1;
    seen.set(cp.text, n);
    return { ...cp, key: n === 1 ? cp.text : `${cp.text}#${n}` };
  });
}

function DetailActions({
  canAnswer,
  job,
  threadId,
  onAsk,
}: {
  canAnswer: boolean;
  job: Job;
  threadId: number;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}) {
  const { t } = useTranslation("app");
  if (!canAnswer && job.id <= 0) return null;
  return (
    <div className="fp-detail-actions">
      {canAnswer && (
        <button
          type="button"
          className="fp-key-btn fp-detail-action is-ask"
          data-flat-ask=""
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onAsk(threadId, { x: r.left, y: r.bottom }, job.askId ?? undefined);
          }}
        >
          {t("flatPlan.answer")}
        </button>
      )}
      {job.id > 0 && (
        <button
          type="button"
          className="fp-detail-action"
          data-flat-open-card=""
          onClick={() => actions.openCard(job.id)}
        >
          {t("flatPlan.openTask")}
        </button>
      )}
    </div>
  );
}

export function FlatPlanDetail({
  job,
  zone,
  project,
  byId,
  now,
  earlierIds,
  onHeightChange,
  onClose,
  onAsk,
}: FlatPlanDetailProps) {
  const { t } = useTranslation("app");
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !onHeightChange) return;
    const report = () => onHeightChange(el.offsetHeight || 0);
    report();
    if (typeof ResizeObserver === "undefined") return () => onHeightChange(0);
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => {
      ro.disconnect();
      onHeightChange(0);
    };
  }, [onHeightChange, job.id]);

  const kind = jobKind(job, byId);
  const title = stepHeading(job, t("flatPlan.offCardAsk"));
  const waits = waitingNames(job, byId);
  const progress = checkpointCount(job);
  const owner = job.who ? shownName(job.who) : "";
  const figure = job.who ? figureForName(zone, job.who, job.id) : "";
  const status = kind === "run" && job.idle ? t("flatPlan.status.idle") : t(`flatPlan.status.${kind}`);
  const canAnswer = kind === "ask" && job.askId !== null;
  const showNow = Boolean(now?.words) && now?.words !== job.says;

  return (
    <div
      ref={ref}
      className={`fp-detail is-${kind}`}
      data-flat-detail=""
      data-canvas-no-drag=""
      data-canvas-no-wheel=""
      role="region"
      aria-label={title}
    >
      <div className="fp-detail-head">
        <div className="fp-detail-titles">
          <strong className="fp-detail-title">{title}</strong>
          <div className="fp-detail-meta">
            <span className={`fp-detail-status is-${kind}`}>{status}</span>
            {progress !== null && (
              <span className="fp-detail-progress">
                {t("flatPlan.checkpoints", { done: progress.done, total: progress.total })}
              </span>
            )}
            {Boolean(owner) && (
              <button type="button" className="fp-detail-member" onClick={() => actions.openMember(job.who, zone.id)}>
                <Avatar form={figure} seed={`${project}:${job.who}`} size="sm" />
                <span>{owner}</span>
              </button>
            )}
          </div>
        </div>
        <button type="button" className="fp-detail-close" aria-label={t("flatPlan.closeDetail")} onClick={onClose}>
          <Icon name="close" size={12} />
        </button>
      </div>

      {Boolean(job.says) && <p className="fp-detail-copy is-urgent">{job.says}</p>}
      {showNow && <p className="fp-detail-copy">{now?.words}</p>}
      {waits.length > 0 && <p className="fp-detail-copy">{t("flatPlan.waitsFor", { names: waits.join(", ") })}</p>}
      {Boolean(earlierIds?.length) && <p className="fp-detail-copy">{t("flatPlan.earlierPrereqs")}</p>}
      {Boolean(job.result) && (
        <p className="fp-detail-copy">
          <span className="fp-detail-k">{t("flatPlan.result")}:</span> {job.result}
        </p>
      )}
      {!job.result && Boolean(job.outcome) && (
        <p className="fp-detail-copy">
          <span className="fp-detail-k">{t("flatPlan.outcome")}:</span> {job.outcome}
        </p>
      )}

      {Boolean(job.checkpoints?.length) && (
        <ul className="fp-detail-checks">
          {keyedCheckpoints(job.checkpoints!).map((cp) => (
            <li key={cp.key} className={cp.done ? "is-done" : ""}>
              <span className="fp-check-dot" aria-hidden="true" />
              <span>{cp.text}</span>
            </li>
          ))}
        </ul>
      )}

      <DetailActions canAnswer={canAnswer} job={job} threadId={zone.id} onAsk={onAsk} />
    </div>
  );
}
