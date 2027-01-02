// The row of a task, whatever it says while it is folded: its button, its menu, and all of the task when it is unfolded.
// Every list of tasks is made of these, so that a task opens the same way wherever it stands.
import { type ReactNode, useContext } from "react";
import { useTranslation } from "react-i18next";

import { type Card } from "../../lib/api";
import { ChatGroup, InTaskContext, type Teammate } from "../../lib/store";
import { Actions } from "../../ui/Actions";
import { tip } from "../../ui/tooltip";
import { TreeJoint } from "../work/TaskRing";
import { Face } from "./Face";
import { HostedContext } from "./hosted";
import { OpenBody, OpenHead } from "./OpenTask";
import { TaskFrame } from "./TaskFrame";
import { useTaskRow } from "./useTaskRow";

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
  const hosted = useContext(HostedContext);
  const { open, button, toggle, items } = row;
  const sole = soles.has(card.id);
  const way = open ? null : link;
  return (
    <TaskFrame
      card={card}
      row={row}
      ask={ask}
      className={[child && "child", open && "is-open", row.marked && !open && "marked", className]}
      before={child && <TreeJoint span={13} />}
      after={
        <>
          {open ? (
            <ChatGroup value={card.group_id}>
              <InTaskContext value={card.id}>
                <OpenBody card={card} sole={sole} under={child} wantsEdit={row.wantsEdit} onEditing={row.onEditing} />
              </InTaskContext>
            </ChatGroup>
          ) : (
            more
          )}
          {hosted?.parent === card.id && !open && (
            <div className="task-children">
              <TaskShell card={hosted} members={members} forms={forms} soles={soles} child hint="">
                {null}
              </TaskShell>
            </div>
          )}
        </>
      }
    >
      <div className={`task-line ${face || open ? "two" : ""} ${way ? "linked" : ""}`}>
        {(face || open) && (
          <Face name={card.assignee} thread={card.group_id} form={card.assignee ? forms[card.assignee] : undefined} />
        )}
        <button
          key="body"
          ref={button}
          type="button"
          className="task-body"
          aria-expanded={open}
          onClick={toggle}
          {...tip(open ? undefined : hint)}
        >
          {open ? <OpenHead card={card} sole={sole} /> : children}
        </button>
        {way ? <UnderName who={who} where={where} link={way} /> : null}
        {open && <Actions label={t("moreActions")} items={items()} compact />}
      </div>
    </TaskFrame>
  );
}
