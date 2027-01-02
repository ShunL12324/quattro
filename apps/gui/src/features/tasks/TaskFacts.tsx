// Task facts from the daemon (outcome, checkpoints, result): three independent components so each can be
// shown or omitted on its own.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { fullTime, namedWhen, shownName } from "../../lib/format";
import { tip } from "../../ui/tooltip";
import { MarkdownBody } from "../chat/Markdown";
import { TaskRing } from "../work/TaskRing";
import { SHOW_TASK_FACTS, type TaskCheckpoint, type TaskResultFact } from "./facts";

export function TaskResult({
  result,
  onOpenMessage,
}: {
  result: TaskResultFact | null | undefined;
  onOpenMessage: (messageId: number, chat?: number) => void;
}) {
  const { t } = useTranslation("tasks");
  const text = result?.text?.trim();
  if (!SHOW_TASK_FACTS.result || !result || !text) return null;

  return (
    <section className="task-fact-result" aria-label={t("facts.result")}>
      <div className="task-fact-head">
        <Icon name="check" size={14} />
        <span className="task-fact-label">{t("facts.result")}</span>
        <span className="task-fact-meta">
          {shownName(result.by)}
          {" · "}
          {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- keyboard focus opens the full timestamp tooltip */}
          <time className="task-time" tabIndex={0} dateTime={result.at} {...tip(fullTime(result.at))}>
            {namedWhen(result.at)}
          </time>
        </span>
        <button type="button" className="btn mini" onClick={() => onOpenMessage(result.message, result.group_id)}>
          {t("openInChat")}
        </button>
      </div>
      <p className="task-fact-text">{text}</p>
    </section>
  );
}

export function TaskOutcome({ outcome }: { outcome: string | null | undefined }) {
  const { t } = useTranslation("tasks");
  const text = outcome?.trim();
  if (!SHOW_TASK_FACTS.outcome || !text) return null;

  return (
    <section className="task-fact-block" aria-label={t("facts.outcome")}>
      <h4>{t("facts.outcome")}</h4>
      <p className="task-outcome-text">{text}</p>
    </section>
  );
}

export function TaskCheckpoints({
  checkpoints,
  names,
}: {
  checkpoints: readonly TaskCheckpoint[] | undefined;
  names: Set<string>;
}) {
  const { t } = useTranslation("tasks");
  if (!SHOW_TASK_FACTS.checkpoints || !checkpoints || checkpoints.length === 0) return null;
  const doneCount = checkpoints.filter((c) => c.done).length;
  const seen = new Map<string, number>();
  const keyed = checkpoints.map((cp) => {
    const n = seen.get(cp.text) ?? 0;
    seen.set(cp.text, n + 1);
    return { key: `${cp.text}\0${n}`, cp };
  });

  return (
    <section className="task-fact-block" aria-label={t("facts.checkpoints")}>
      <h4 className="task-fact-title">
        {t("facts.checkpoints")}
        <span className="board-count">
          {doneCount}/{checkpoints.length}
        </span>
      </h4>
      <ul className="task-checkpoints">
        {keyed.map(({ key, cp }) => (
          <li key={key} className={`task-checkpoint ${cp.done ? "is-done" : ""}`}>
            <span className="task-check-mark" aria-hidden="true">
              {cp.done ? <Icon name="done" size={14} /> : <TaskRing percent={0} size={14} tone="muted" />}
            </span>
            <div className="task-check-text md">
              <MarkdownBody text={cp.text} names={names} />
            </div>
            {cp.at && (
              // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- keyboard focus opens the full timestamp tooltip
              <time className="task-check-at task-time" tabIndex={0} dateTime={cp.at} {...tip(fullTime(cp.at))}>
                {namedWhen(cp.at)}
              </time>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
