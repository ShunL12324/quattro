// A part of the task list behind a line: folded until it is asked for, or until the task that is unfolded stands in it.
import { useState } from "react";

import { type Card } from "../../lib/api";
import { actions, getState } from "../../lib/store";

/** `opened`: the row in this part that is unfolded, or that its subtask is unfolded under. Folding the part folds the
 *  task with it. */
export function usePartOpen(opened: Card | undefined): [boolean, () => void] {
  const [open, setOpen] = useState(false);
  const [was, setWas] = useState<number>();
  if (opened?.id !== was) {
    setWas(opened?.id);
    if (opened) setOpen(true);
  }
  const toggle = () => {
    const task = getState().taskDetail;
    if (open && opened && task !== null) actions.toggleCard(task);
    setOpen(!open);
  };
  return [open, toggle];
}
