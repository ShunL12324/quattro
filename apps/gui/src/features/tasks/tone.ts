import type { Card } from "../../lib/api";
import type { RingTone } from "./TaskRing";

/** The colour of a task's ring. */
export const toneOf = (card: Card): RingTone =>
  card.flags.includes("blocked")
    ? "bad"
    : card.flags.includes("needs")
      ? "warn"
      : card.status === "doing"
        ? "accent"
        : "muted";
