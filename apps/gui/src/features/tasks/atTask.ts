// Whether the member of a task is at it right now: one rule for the list and for the task's page.
import { type Card, type Member } from "../../lib/api";
import { cardStanding, leafCards } from "../../lib/cards";
import { liveKey, useStore } from "../../lib/store";

/** The tasks that are the only one their member has in progress. */
export function solesOf(cards: Card[]): Set<number> {
  const at = new Map<string, number[]>();
  for (const c of leafCards(cards)) {
    if (c.status !== "doing" || !c.assignee || c.open?.kind === "finished") continue;
    const who = `${c.group_id}:${c.assignee}`;
    at.set(who, [...(at.get(who) ?? []), c.id]);
  }
  return new Set([...at.values()].filter((ids) => ids.length === 1).flat());
}

/** The member of a task, its running turn, and whether that turn is `here`. It changes with every step of theirs. */
export function useAtTask(card: Card, sole: boolean) {
  const m = useStore((s): Member | undefined =>
    card.assignee ? s.members[card.group_id]?.find((m) => m.name === card.assignee) : undefined,
  );
  const run = useStore((s) => (card.assignee ? s.liveRuns[liveKey(card.group_id, card.assignee)] : undefined));
  // (with several tasks in progress only the turn says which one they are at)
  if (
    m?.status === "working" &&
    cardStanding(card) !== "handed" &&
    (run?.card_id != null ? run.card_id === card.id : sole)
  )
    return { here: true as const, m, run };
  return { here: false as const, m, run };
}
