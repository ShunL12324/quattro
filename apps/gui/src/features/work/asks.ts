// Which question to the boss belongs to which waiting task. The daemon says it (`Card.asks`) when the question was asked
// on a task. Where it does not, a task somebody marked as waiting takes a question of that member here, so that it
// always shows one: the one that names it, else the one asked nearest to when the task last changed.
import type { Card, Message } from "../../lib/api";
import { cardStanding } from "../../lib/cards";

/** The daemon's own rule for a task named in a text (`names_card`). */
const names = (text: string, id: number) => new RegExp(`#card-${id}(?!\\d)`).test(text);
const time = (at: string) => Date.parse(at) || 0;

/** The cards, each waiting one with its question. `askingAt` is the task each member is at now. No question is given to
 *  two tasks, and one that is left over belongs to none. */
export function withAsks(cards: Card[], asks: Message[], askingAt: Map<string, number>): Card[] {
  const named = new Set(cards.map((c) => c.asks));
  const free = asks.filter((a) => !named.has(a.id));
  const bare = cards.filter((c) => c.status !== "done" && c.asks == null && cardStanding(c) === "boss");
  if (!free.length || !bare.length) return cards;

  const pairs = bare
    .flatMap((card) =>
      free
        .filter((a) => a.sender === card.assignee || askingAt.get(a.sender) === card.id)
        .map((ask) => ({
          ...{ card: card.id, ask: ask.id },
          // (a task with parts is not on the map: its parts come first)
          parts: Number(!!card.children?.length),
          unnamed: Number(!names(ask.text, card.id)),
          apart: Math.abs(time(ask.created_at) - time(card.updated_at)),
        })),
    )
    .sort(
      (a, b) => a.parts - b.parts || a.unnamed - b.unnamed || a.apart - b.apart || a.card - b.card || a.ask - b.ask,
    );
  const askOf = new Map<number, number>();
  const taken = new Set<number>();
  for (const { card, ask } of pairs) {
    if (askOf.has(card) || taken.has(ask)) continue;
    askOf.set(card, ask);
    taken.add(ask);
  }
  return cards.map((c) => (askOf.has(c.id) ? { ...c, asks: askOf.get(c.id)! } : c));
}
