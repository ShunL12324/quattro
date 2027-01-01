// Recent runs section and expandable run rows for MemberWindow, showing per-run status, step
// count, token totals, duration, and live or paginated run logs.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import i18n from "../../i18n";
import { type Run } from "../../lib/api";
import { dayLabel, hhmm, runError } from "../../lib/format";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { amount, tokenSum, useRunSeconds } from "../runs/format";
import { Duration } from "../runs/RunParts";
import { RunLog } from "./RunLog";
import { type EarlierLogState, type LogErrorState, type TailLogState } from "./useMemberRuns";

const RUN_ICON: Record<Run["status"], string> = {
  running: "stage-active",
  ok: "stage-done",
  failed: "stage-blocked",
  stopped: "stop",
};

export function MemberRunList({
  runs,
  runsRead,
  runsError,
  moreRuns,
  loadingRuns,
  liveRun,
  toldRun,
  openRun,
  log,
  earlier,
  logError,
  loadingEarlier,
  onToggleLog,
  onLoadEarlier,
  onRetryLog,
  onRetryRuns,
  onLoadOlderRuns,
}: {
  runs: Run[];
  runsRead: boolean;
  runsError: unknown;
  moreRuns: boolean;
  loadingRuns: boolean;
  liveRun?: Run;
  /** The failed run whose reason the window's head already says. */
  toldRun: number | null;
  openRun: number | null;
  log: TailLogState | null;
  earlier: EarlierLogState | null;
  logError: LogErrorState | null;
  loadingEarlier: boolean;
  onToggleLog: (id: number) => void;
  onLoadEarlier: () => void;
  onRetryLog: () => void;
  onRetryRuns: () => void;
  onLoadOlderRuns: () => void;
}) {
  const { t } = useTranslation("members");
  return (
    <section className="panel-card stack runs">
      <div className="spread">
        <h2>{t("page.recentRuns")}</h2>
      </div>
      {runs.length > 0 ? (
        <div className="turn-list stack">
          {runs.map((r) => {
            const isOpen = openRun === r.id;
            const rLog = log && log.run === r.id ? log : null;
            const rEarlier = earlier && rLog && earlier.run === r.id && earlier.joins === rLog.start ? earlier : null;
            const rLogText = rLog ? (rEarlier?.text ?? "") + rLog.text : null;
            const rEarliest = rEarlier?.start ?? rLog?.start ?? null;
            const err = logError && logError.run === r.id ? logError.err : null;
            return (
              <div key={r.id} className="turn">
                <RunRow
                  run={r.status === "running" && liveRun?.id === r.id ? liveRun : r}
                  open={isOpen}
                  told={r.id === toldRun}
                  onToggle={() => onToggleLog(r.id)}
                />
                <Unfold open={isOpen}>
                  {rLogText !== null ? (
                    <RunLog
                      text={rLogText}
                      offset={rEarliest ?? 0}
                      earlier={rEarliest ? { load: onLoadEarlier, busy: loadingEarlier } : undefined}
                    />
                  ) : err ? (
                    <div className="runlog runlog--pending">
                      <PaneState text={t("page.logFailed")} error={err} onRetry={onRetryLog} />
                    </div>
                  ) : (
                    <div className="runlog runlog--pending">
                      <PaneState loading text={t("page.logLoading")} />
                    </div>
                  )}
                </Unfold>
              </div>
            );
          })}
        </div>
      ) : !runsRead ? (
        <PaneState loading text={t("page.runsLoading")} />
      ) : runsError ? (
        <PaneState text={t("page.runsFailed")} error={runsError} onRetry={onRetryRuns} />
      ) : (
        <PaneState text={t("page.noRuns")} />
      )}
      {moreRuns && (
        <button type="button" className="btn mini ghost runs-more" disabled={loadingRuns} onClick={onLoadOlderRuns}>
          <Icon name="chevron-down" size={14} />
          {t("page.olderRuns")}
        </button>
      )}
    </section>
  );
}

/** When a run started: "今天 13:42", the date before other days. */
function runWhen(iso: string) {
  const time = hhmm(iso);
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return i18n.t("common:time.today", { date: time });
  if (d.toDateString() === yesterday.toDateString()) return i18n.t("common:time.yesterday", { date: time });
  return `${dayLabel(iso)} ${time}`;
}

/** One run: when, how many steps, tokens and how long; its error when it failed, unless that is told already. Opens its log. */
function RunRow({ run, open, told, onToggle }: { run: Run; open: boolean; told: boolean; onToggle: () => void }) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const seconds = useRunSeconds(run);
  // a run that ended without an end time (cut short by a restart) has no length to show
  const timed = run.status === "running" || !!run.ended_at;
  const error = run.error && !told ? runError(run.error) : null;
  const total = run.tokens ? tokenSum(run.tokens) : 0;
  return (
    <button
      type="button"
      id={`run-${run.id}`}
      className={`run-row run-${run.status} ${error ? "has-error" : ""}`}
      aria-expanded={open}
      {...tip(t(`run.status.${run.status}`))}
      onClick={onToggle}
    >
      <span className="run-row-main">
        <span className="run-chevron" aria-hidden="true">
          <Icon name="next" size={12} />
        </span>
        <span className="run-glyph" aria-hidden="true">
          <Icon name={RUN_ICON[run.status]} size={15} />
        </span>
        <time className="run-when">{runWhen(run.started_at)}</time>
        <b className="run-steps clip fill">{t("chat:run.steps", { count: run.steps })}</b>
        {(total > 0 || timed) && (
          <span className="run-meta">
            {total > 0 ? `${amount(total)} ${t("chat:run.tokenUnit")}` : ""}
            {total > 0 && timed ? " · " : ""}
            {timed && <Duration seconds={seconds} />}
          </span>
        )}
      </span>
      {error && <span className="alert run-error">{error}</span>}
    </button>
  );
}
