// A group's cards: by id, as subtasks of one, and by stage.
import { type Card, type CardStatus } from "./api";

/** Each group's cards by id, built once per board version. */
const indexes = new WeakMap<Card[], Map<number, Card>>();
export function cardIndex(cards: Card[]) {
  let index = indexes.get(cards);
  if (!index) indexes.set(cards, (index = new Map(cards.map((c) => [c.id, c]))));
  return index;
}

/** A card's subtasks, in the order they were made. */
export function subtasks(card: Card, cards: Card[]): Card[] {
  const index = cardIndex(cards);
  return (card.children ?? []).flatMap((id) => index.get(id) ?? []);
}

/** The steps a member could be at work on: not finished or handed in, waiting on no other. Once one is begun, those
 *  only given out are not among them. */
export function stepsAtHand(cards: Card[], name: string): Card[] {
  const open = cards.filter(
    (c) =>
      c.assignee === name &&
      c.status !== "done" &&
      c.open?.kind !== "finished" &&
      !c.waiting_on?.length &&
      !subtasks(c, cards).length,
  );
  const begun = open.filter((c) => c.status === "doing");
  return begun.length ? begun : open;
}

/** A stage's cards in the order the 任务 tab shows them: flagged first, then newest; finished ones by when they finished. */
export function stageCards(cards: Card[], status: CardStatus): Card[] {
  // subtasks sit inside their parent, not in a stage of their own
  const index = cardIndex(cards);
  const list = cards.filter((c) => c.status === status && !(c.parent && index.has(c.parent)));
  return status === "done"
    ? list.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id)
    : list.sort((a, b) => b.flags.length - a.flags.length || b.id - a.id);
}
