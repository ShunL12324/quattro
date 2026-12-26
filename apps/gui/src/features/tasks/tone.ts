import type { Card } from "../../lib/api";
import type { RingTone } from "./TaskRing";

/** The colour of a task's ring. */
export const toneOf = (card: Card): RingTone =>
  card.flags.includes("blocked") || (card.status !== "done" && card.open?.kind === "problem")
    ? "bad"
    : card.flags.includes("needs") || (card.status !== "done" && card.open?.kind === "question")
      ? "warn"
      : card.status === "doing"
        ? "accent"
        : "muted";
