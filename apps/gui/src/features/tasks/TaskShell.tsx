// The row of a task, whatever it says while it is folded: its button, its menu, and all of the task when it is unfolded.
// Every list of tasks is made of these, so that a task opens the same way wherever it stands.
import { createContext, type ReactNode, useContext } from "react";
import { useTranslation } from "react-i18next";

import { type Card } from "../../lib/api";
import { ChatGroup, InTask, type Teammate } from "../../lib/store";
import { Actions } from "../../ui/Actions";
import { tip } from "../../ui/tooltip";
import { Face } from "./Face";
import { OpenBody, OpenHead } from "./OpenTask";
import { TreeJoint } from "./TaskRing";
import { useTaskRow } from "./useTaskRow";

/** The unfolded subtask that has no row of its own in the list (a finished one, or one of a task not begun): it stands
 *  under its parent for as long as it is unfolded. */
export const Hosted = createContext<Card | null>(null);

const NONE: ReadonlySet<number> = new Set();

/** What stands under the name of a task that needs the boss. It is beside the row's button: a link of its own. */
export function UnderName({ who, where, link }: { who?: string; where?: string; link: ReactNode }) {
  if (!where)
    return (
      <small className="task-under">
        {who && <span>{who} ·</span>}
        {link}
      </small>
    );
  return (
    <div className="task-under two">
      {link}
      <small>{[who, where].filter(Boolean).join(" · ")}</small>
    </div>
  );
}

export function TaskShell({
  card,
  members,
  forms,
  soles = NONE,
  hidden,
  child = false,
  className = "",
  face = true,
  ask,
  hint,
  onPick,
  link,
  who,
  where,
  children,
  more,
}: {
  card: Card;
  members: Teammate[];
  forms: Record<string, string>;
  /** The tasks that are the only one in progress of their member. */
  soles?: ReadonlySet<number>;
  /** Subtasks it stands for in the list. */
  hidden?: Card[];
  /** Whether it stands under its parent. */
  child?: boolean;
  className?: string;
  /** Whether who has it stands before it while it is folded. */
  face?: boolean;
  /** The question it waits for. */
  ask?: number;
  hint: string;
  /** What a click does in place of unfolding it here. */
  onPick?: () => void;
  /** The way to its question or failure, under its name, after `who`. */
  link?: ReactNode;
  who?: string;
  /** The thread it is in, where the list has several: who and where then take a line of their own. */
  where?: string;
  /** What it says while it is folded. */
  children: ReactNode;
  /** What stands under it while it is folded: its subtasks. */
  more?: ReactNode;
}) {
  const { t } = useTranslation("tasks");
  const row = useTaskRow(card, members, forms, hidden);
  const hosted = useContext(Hosted);
  const open = row.open && !onPick;
  const sole = soles.has(card.id);
  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- Escape folds it from anywhere in it
    <article
      ref={row.ref}
      id={`task-${card.id}`}
      data-task={card.id}
      data-ask={ask}
      className={["task-card", child && "child", open && "is-open", row.marked && !open && "marked", className]
        .filter(Boolean)
        .join(" ")}
      onContextMenu={row.onContextMenu}
      onKeyDown={row.onKeyDown}
    >
      {child && <TreeJoint span={13} />}
      {row.form ?? (
        <div className={`task-line ${face || open ? "two" : ""} ${link && !open ? "linked" : ""}`}>
          {(face || open) && (
            <Face name={card.assignee} thread={card.group_id} form={card.assignee ? forms[card.assignee] : undefined} />
          )}
          <button
            key="body"
            ref={row.button}
            type="button"
            className="task-body"
            aria-expanded={onPick ? undefined : open}
            onClick={onPick ?? row.toggle}
            {...tip(open ? `#${card.id}` : hint)}
          >
            {open ? <OpenHead card={card} sole={sole} /> : children}
          </button>
          {link && !open && <UnderName who={who} where={where} link={link} />}
          {open && <Actions label={t("moreActions")} items={row.items()} compact />}
        </div>
      )}
      {open && (
        <ChatGroup value={card.group_id}>
          <InTask value={card.id}>
            <OpenBody card={card} sole={sole} under={child} wantsEdit={row.wantsEdit} onEditing={row.onEditing} />
          </InTask>
        </ChatGroup>
      )}
      {!open && more}
      {hosted?.parent === card.id && !open && !onPick && (
        <div className="task-children">
          <TaskShell card={hosted} members={members} forms={forms} soles={soles} child hint="">
            {null}
          </TaskShell>
        </div>
      )}
      {row.menu}
    </article>
  );
}
