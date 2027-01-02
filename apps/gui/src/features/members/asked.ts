// What a member waits for from the boss: the question, and the way to its answer (the member list and its window).
import type { Member } from "../../lib/api";
import { goTo } from "../../lib/focus";
import { askPrompt, plain } from "../../lib/format";
import { actions, findCard, getState, useStore } from "../../lib/store";
import { goToTask } from "../../lib/taskPlace";

/** The question a member waits on the boss with, or has asked and works on meanwhile; null when there is none. `text` is empty when
 *  what it asked is not known here: then there is nothing to go to in the open thread, and `otherwise` is done. */
export function useAsked(
  groupId: number,
  m: Member | undefined,
  otherwise: () => void,
): { text: string; answer: () => void } | null {
  const waiting = m?.status === "idle" && m.waiting?.kind === "boss" ? m.waiting : null;
  const working = m?.status === "working";
  // a decision without a card: the question it asked (of who works on, the daemon says no wait)
  const ask = useStore((s) =>
    working || waiting?.card === null ? (s.asks[groupId] ?? []).filter((a) => a.sender === m!.name).pop() : undefined,
  );
  if (!waiting && !(working && ask)) return null;
  return {
    text: waiting?.what || (ask && plain(askPrompt(ask))) || "",
    answer: () => {
      const s = getState();
      // (the question of a task stands in the chat too; where it is not known, the task is next to it)
      const asks = waiting?.card == null ? ask?.id : findCard(s, waiting.card)?.asks;
      if (waiting?.card == null && !ask && s.active === groupId) return otherwise();
      actions.closeMember();
      if (waiting?.card != null && asks == null) return void goToTask(waiting.card);
      void goTo(groupId, asks);
    },
  };
}
