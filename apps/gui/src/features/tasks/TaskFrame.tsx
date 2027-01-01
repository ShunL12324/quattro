// What every row of a task has around it: its keys and its menu, and the field in its place while it is renamed.
import { type ReactNode } from "react";

import { type Card } from "../../lib/api";
import { type useTaskRow } from "./useTaskRow";

export function TaskFrame({
  card,
  row: { ref, onContextMenu, onKeyDown, form, menu },
  ask,
  className,
  before,
  after,
  children,
}: {
  card: Card;
  row: ReturnType<typeof useTaskRow>;
  /** The question it waits for. */
  ask?: number;
  className: (string | false)[];
  before?: ReactNode;
  after?: ReactNode;
  /** Its line, in whose place it is renamed. */
  children: ReactNode;
}) {
  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- Escape folds it from anywhere in it
    <article
      ref={ref}
      id={`task-${card.id}`}
      data-task={card.id}
      data-ask={ask}
      className={["task-card", ...className].filter(Boolean).join(" ")}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
    >
      {before}
      {form ?? children}
      {after}
      {menu}
    </article>
  );
}
