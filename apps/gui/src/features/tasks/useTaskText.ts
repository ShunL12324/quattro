// The words for a card: where a thread is the task, its cards are its steps.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useStore } from "../../lib/store";
import { mainOf, threadTasks } from "../../lib/threads";

/** `t`, taking a text's `_step` wording (where it has one) in a group whose cards are steps. */
export function useStepWords<T extends object>(t: T, groupId: number | undefined): T {
  const steps = useStore(
    (s) => groupId !== undefined && threadTasks(s.groups, groupId) && mainOf(s.groups, groupId) !== groupId,
  );
  return useMemo(() => {
    if (!steps) return t;
    const say = t as unknown as (key: string, options: object) => string;
    return ((key: string, options?: object) => say(key, { context: "step", ...options })) as unknown as T;
  }, [steps, t]);
}

/** `t` for tasks (and common) in the words of that group. */
export const useTaskText = (groupId: number | undefined) =>
  useStepWords(useTranslation(["tasks", "common"]).t, groupId);
