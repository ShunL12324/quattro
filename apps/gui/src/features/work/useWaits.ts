import { type Card } from "../../lib/api";
import { findCard, useStore } from "../../lib/store";

/** The tasks a card waits for, by name: the first in the row, all of them on hover. */
export function useWaits(card: Card): string[] {
  const ids = card.waiting_on ?? [];
  const names = useStore((s) => JSON.stringify(ids.map((id) => findCard(s, id, card.group_id)?.title ?? `#${id}`)));
  return JSON.parse(names) as string[];
}
