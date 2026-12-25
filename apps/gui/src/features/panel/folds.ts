// Small helpers of the new look's side panel: what is folded and which cards are steps.
import { useState } from "react";

import { type Card } from "../../lib/api";
import { subtasks } from "../../lib/cards";

/** What was opened or folded by hand, by thread and part, as long as the app runs. */
const folds = new Map<string, boolean>();
export function useFold(key: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => folds.get(key) ?? false);
  return [
    open,
    () => {
      folds.set(key, !open);
      setOpen(!open);
    },
  ];
}

/** A step is a card without subtasks: those are what the thread's count counts. */
export const stepsOf = (cards: Card[]) => cards.filter((c) => !subtasks(c, cards).length);
