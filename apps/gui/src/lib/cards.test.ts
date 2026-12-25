import { describe, expect, it } from "vitest";

import { type Card, type CardStatus } from "./api";
import { stageCards, subtasks } from "./cards";

const card = (id: number, status: CardStatus, over: Partial<Card> = {}) =>
  ({ id, status, flags: [], updated_at: `2026-12-25T10:00:${String(id).padStart(2, "0")}Z`, ...over }) as Card;
const ids = (list: Card[]) => list.map((c) => c.id);

describe("a group's cards", () => {
  const cards = [
    card(1, "doing", { children: [2, 3, 99] }),
    card(2, "todo", { parent: 1 }),
    card(3, "done", { parent: 1 }),
    card(4, "todo"),
    card(5, "todo", { flags: ["blocked"] }),
    card(6, "todo"),
    // its parent is not in the list: it stands for itself
    card(7, "todo", { parent: 98 }),
    card(8, "done"),
    card(9, "done"),
  ];

  it("puts each in its stage, flagged first, then newest, subtasks inside their parent", () => {
    expect(ids(stageCards(cards, "doing"))).toEqual([1]);
    expect(ids(stageCards(cards, "todo"))).toEqual([5, 7, 6, 4]);
    expect(ids(stageCards(cards, "done"))).toEqual([9, 8]);
  });

  it("gives a card's subtasks, without the ones that are gone", () => {
    expect(ids(subtasks(cards[0], cards))).toEqual([2, 3]);
    expect(subtasks(cards[3], cards)).toEqual([]);
  });
});
