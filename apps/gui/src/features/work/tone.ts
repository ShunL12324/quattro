import type { Card } from "../../lib/api";
import { cardStanding } from "../../lib/cards";
import type { RingTone } from "./TaskRing";

/** The colour of a task's ring. */
export function toneOf(card: Card): RingTone {
  const how = cardStanding(card);
  if (how === "boss" || how === "question") return "warn";
  if (how === "stuck") return "bad";
  return card.status === "doing" ? "accent" : "muted";
}
