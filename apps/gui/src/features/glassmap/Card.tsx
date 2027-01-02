// The words of one task, and of the goal. They are the same whether glass is drawn behind them or not.
import { memo, type MouseEvent, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import type { MapGoal, MapTask } from "./contract";
import { barOf, CARD_Z, HOLE, holesIn } from "./measures";
import type { Lens } from "./lens";
import type { Spot } from "./place";
import { stepRows } from "./steps";

const px = (n: number) => `${Math.round(n)}px`;

/** From the edge of a card to its words, more or less. */
const INSET = 18;

/** Where a card is, and how its edges lean when it is glass. It keeps its room while nothing is known about it, and is not seen. */
function boxOf(spot: Spot | undefined, width: number, lens: Lens) {
  if (!spot) return { width: px(width), visibility: "hidden" } as const;
  const lean = lens.lean(spot.y, spot.h, CARD_Z);
  const from = spot.x - lens.width / 2;
  return {
    "--lean": `${(-lean * from).toFixed(5)}rad`,
    "--lean-left": (lean * (from - spot.w / 2 + INSET)).toFixed(5),
    "--lean-right": (lean * (from + spot.w / 2 - INSET)).toFixed(5),
    width: px(spot.w),
    height: px(spot.h),
    transform: `translate(${px(spot.x - spot.w / 2)}, ${px(spot.y)})`,
    opacity: spot.seen,
  };
}

/** A click anywhere on the card, but not the end of selecting some words in it. */
const clicked = (act: () => void) => (e: MouseEvent) => {
  if ((e.target as Element).closest("button") || !getSelection()?.isCollapsed) return;
  act();
};

interface TaskCardProps {
  task: MapTask;
  spot: Spot | undefined;
  lens: Lens;
  width: number;
  words: Ref<HTMLDivElement>;
  onTask(id: number): void;
  onAnswer(id: number): void;
  onHover(id: number | null): void;
}

export const TaskCard = memo(function TaskCard(props: TaskCardProps) {
  const { task, spot, lens, width, words, onTask, onAnswer, onHover } = props;
  const { t } = useTranslation("app");
  const quiet = task.state === "done" || task.state === "later";
  const open = () => onTask(task.id);
  const asks = task.state === "waiting";
  return (
    // eslint-disable-next-line jsx-a11y-x/no-static-element-interactions, jsx-a11y-x/click-events-have-key-events -- the title in it is the button for the keyboard
    <div
      className={`gm-card is-${task.state}`}
      style={boxOf(spot, width, lens)}
      onClick={clicked(open)}
      onPointerEnter={() => onHover(task.id)}
      onPointerLeave={() => onHover(null)}
    >
      <div ref={words} className="gm-words" data-node={task.id}>
        <button type="button" className="gm-title" onClick={open}>
          {task.state === "done" && <Icon name="check" size={14} />}
          <span>{task.title}</span>
          {quiet && (
            <span className="gm-said">{t(task.state === "done" ? "glassmap.isDone" : "glassmap.isLater")}</span>
          )}
        </button>
        {!quiet && task.statusText && <p className="gm-status">{task.statusText}</p>}
        {!quiet && <Steps task={task} />}
        {!quiet && (task.people.length > 0 || asks) && (
          <div className="gm-foot">
            <People task={task} room={holesIn(width, asks)} />
            {asks && (
              <button type="button" className="gm-answer" onClick={() => onAnswer(task.id)}>
                {t("glassmap.answer")}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

function Steps({ task }: { task: MapTask }) {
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
  spot: Spot | undefined;
  lens: Lens;
  width: number;
  words: Ref<HTMLDivElement>;
}

export const GoalCard = memo(function GoalCard({ goal, spot, lens, width, words }: GoalCardProps) {
  const { t } = useTranslation("app");
  const { title, done, total, result } = goal;
  const { pieces, full } = barOf(done, total);
  // (100 only when it is true)
  const percent = total ? Math.min(done < total ? 99 : 100, Math.round((done / total) * 100)) : 0;
  return (
    <div className={`gm-card is-goal ${result ? "is-over" : ""}`} style={boxOf(spot, width, lens)}>
      <div ref={words} className="gm-words" data-node="goal">
        <h3 className="gm-title">{title}</h3>
        <p className="gm-status">{result ? result.sentence : t("glassmap.left", { count: total - done })}</p>
        <span className="gm-much">{result ? result.when : `${percent}%`}</span>
        {!result && (
          <div className="gm-bar" aria-hidden>
            {Array.from({ length: pieces }, (_, i) => (
              <i key={i} className={i < full ? "is-done" : i === full ? "is-now" : ""} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
