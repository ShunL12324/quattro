// Small helpers of the new look's side panel: what is folded, times in words, and which cards are steps.
import { useState } from "react";
import { useTranslation } from "react-i18next";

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

/** "8 min", "2 h 5 min"; under a minute "1 min" would be wrong: "just now". */
export function useSpan() {
  const { t } = useTranslation("panel");
  return (seconds: number) => {
    const minutes = Math.floor(Math.max(0, seconds) / 60);
    const h = Math.floor(minutes / 60);
    const min = minutes % 60;
    if (h >= 48) return t("span.days", { count: Math.floor(h / 24) });
    return h ? t("span.hours", { h, min }) : minutes ? t("span.minutes", { min }) : t("span.now");
  };
}

/** A step is a card without subtasks: those are what the thread's count counts. */
export const stepsOf = (cards: Card[]) => cards.filter((c) => !subtasks(c, cards).length);
