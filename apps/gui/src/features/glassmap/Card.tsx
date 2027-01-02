// The words of one task, and of the goal. They are the same whether glass is drawn behind them or not.
import { type AnimationEvent, memo, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import type { MapGoal, MapTask } from "./contract";
import { barOf, HOLE, holesIn } from "./measures";
import { breathes, stepRows } from "./steps";

/** All of them breathe together, whenever each began. */
const inStep = (e: AnimationEvent<HTMLElement>) => {
  for (const one of e.currentTarget.getAnimations()) one.startTime = 0;
};
const Breath = () => <i className="gm-breath" aria-hidden onAnimationStart={inStep} />;

const px = (n: number) => `${Math.round(n)}px`;

interface TaskCardProps {
  task: MapTask;
  width: number;
  words: Ref<HTMLDivElement>;
  onTask(id: number): void;
}

export const TaskCard = memo(function TaskCard(props: TaskCardProps) {
  const { task, width, words, onTask } = props;
  const { t } = useTranslation("app");
  const quiet = task.state === "done" || task.state === "later";
  const works = breathes(task);
  const open = () => onTask(task.id);
  return (
    // eslint-disable-next-line jsx-a11y-x/no-static-element-interactions, jsx-a11y-x/click-events-have-key-events -- the title in it is the button for the keyboard, and its click comes here
    <div className={`gm-card is-${task.state}`} data-card={task.id} style={{ width: px(width) }} onClick={open}>
      <div className="gm-face">
        <div ref={words} className="gm-words" data-node={task.id}>
          <button type="button" className="gm-title">
            {task.state === "done" && <Icon name="check" size="inline" />}
            <span>{task.title}</span>
            {quiet && (
              <span className="gm-said">{t(task.state === "done" ? "glassmap.isDone" : "glassmap.isLater")}</span>
            )}
          </button>
          {!quiet && task.statusText && (
            <div className={works && !task.steps.length ? "gm-at" : undefined}>
              <p className="gm-status">{task.statusText}</p>
              {works && !task.steps.length && <Breath />}
            </div>
          )}
          {!quiet && <Steps task={task} works={works} />}
          {!quiet && task.people.length > 0 && (
            <div className="gm-foot">
              <People task={task} room={holesIn(width)} />
            </div>
          )}
        </div>
        <span className={`gm-name ${quiet || !(works || task.steps.length) ? "" : "is-aside"}`} aria-hidden>
          {task.title}
        </span>
      </div>
    </div>
  );
});

function Steps({ task, works }: { task: MapTask; works: boolean }) {
  const { t } = useTranslation("app");
  const rows = stepRows(task.steps);
  if (!rows.length) return null;
  const textOf = (row: (typeof rows)[number]): ReactNode =>
    row.text ??
    (row.key === "before"
      ? t("glassmap.stepsBefore", { count: row.more ?? 0 })
      : t("glassmap.stepsAfter", { count: row.more ?? 0 }));
  return (
    <ol className="gm-steps">
      {rows.map((row) => (
        <li
          key={row.key}
          className={row.more ? "is-more" : `is-${row.state}`}
          aria-current={row.state === "now" ? "step" : undefined}
        >
          {works && row.state === "now" && <Breath />}
          {textOf(row)}
          {row.state === "done" && !row.more && <span className="gm-said">{t("glassmap.isDone")}</span>}
        </li>
      ))}
    </ol>
  );
}

function People({ task, room }: { task: MapTask; room: number }) {
  const shown = task.people.slice(0, room);
  const more = task.people.slice(room);
  return (
    <ul className="gm-people">
      {shown.map((who, i) => (
        <li key={who.id} style={{ left: px(HOLE.left - HOLE.r + i * HOLE.pitch) }} data-tip={who.name}>
          <span className="gm-said">{who.name}</span>
          <Avatar form={who.figure} />
        </li>
      ))}
      {more.length > 0 && (
        <li
          className="gm-more"
          style={{ left: px(HOLE.left - HOLE.r + room * HOLE.pitch) }}
          data-tip={more.map((who) => who.name).join("\n")}
        >
          +{more.length}
        </li>
      )}
    </ul>
  );
}

interface GoalCardProps {
  goal: MapGoal;
  width: number;
  words: Ref<HTMLDivElement>;
  /** There is no task yet. */
  alone: boolean;
}

export const GoalCard = memo(function GoalCard({ goal, width, words, alone }: GoalCardProps) {
  const { t } = useTranslation("app");
  const { title, done, total, result } = goal;
  const { pieces, full } = barOf(done, total);
  // (100 only when it is true)
  const percent = total ? Math.min(done < total ? 99 : 100, Math.round((done / total) * 100)) : 0;
  return (
    <div
      className={`gm-card is-goal ${result || !total ? "is-over" : ""}`}
      data-card="goal"
      style={{ width: px(width) }}
    >
      <div className="gm-face">
        <div ref={words} className="gm-words" data-node="goal">
          <h3 className="gm-title">{title}</h3>
          {(result ?? total > 0) && (
            <>
              <p className="gm-status">{result ? result.sentence : t("glassmap.left", { count: total - done })}</p>
              <span className="gm-much">{result ? result.when : `${percent}%`}</span>
            </>
          )}
          {!result && total > 0 && (
            <div className="gm-bar" aria-hidden>
              {Array.from({ length: pieces }, (_, i) => (
                <i key={i} className={i < full ? "is-done" : i === full ? "is-now" : ""} />
              ))}
            </div>
          )}
        </div>
        <span className="gm-name" aria-hidden>
          {title}
        </span>
      </div>
      {alone && <p className="gm-none">{t("glassmap.none")}</p>}
    </div>
  );
});
