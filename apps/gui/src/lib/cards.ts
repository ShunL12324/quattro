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

/** Where a card stands. One that was dropped is closed like a finished one (`done`), but no finished work. */
export type Stage = CardStatus | "dropped";
export const stageOf = (c: Card): Stage => (c.status === "done" && c.dropped != null ? "dropped" : c.status);

/** The tasks somebody works on, as the thread map draws them: no parent that only groups its subtasks, none dropped. */
export const leafCards = (cards: Card[]): Card[] => cards.filter((c) => !c.dropped && !c.children?.length);

/** A stage's cards in the order the board shows them: flagged first, then newest; closed ones by when they were closed. */
export function stageCards(cards: Card[], stage: Stage): Card[] {
  // subtasks sit inside their parent, not in a stage of their own
  const index = cardIndex(cards);
  const list = cards.filter((c) => stageOf(c) === stage && !(c.parent && index.has(c.parent)));
  return stage === "done" || stage === "dropped"
    ? list.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id)
    : list.sort((a, b) => b.flags.length - a.flags.length || b.id - a.id);
}
