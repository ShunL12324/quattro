// What a member waits for from the boss: the question, and the way to its answer (the member list and its window).
import type { Member } from "../../lib/api";
import { goTo } from "../../lib/focus";
import { actions, getState, useStore } from "../../lib/store";

/** The question a member waits on the boss with; null when it waits for nothing from the boss. `text` is empty when
 *  what it asked is not known here: then there is nothing to go to in the open thread, and `otherwise` is done. */
export function useAsked(
  groupId: number,
  m: Member | undefined,
  otherwise: () => void,
): { text: string; answer: () => void } | null {
  const waiting = m?.status === "idle" && m.waiting?.kind === "boss" ? m.waiting : null;
  // a decision without a card: the question it asked
  const ask = useStore((s) =>
    waiting?.card === null ? (s.asks[groupId] ?? []).filter((a) => a.sender === m!.name).pop() : undefined,
  );
  if (!waiting) return null;
  return {
    text: waiting.what || ask?.text || "",
    answer: () => {
      if (waiting.card != null) return actions.openCard(waiting.card);
      if (!ask && getState().active === groupId) return otherwise();
      actions.closeMember();
      void goTo(groupId, ask?.id);
    },
  };
}
