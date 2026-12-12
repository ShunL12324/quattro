import { type Card } from "../../lib/api";

/** The icon of a card's stage (design/js/lib/icons.js `stage-*`). */
export const stageIcon = (c: Card) =>
  c.status === "done" ? "stage-done" : c.status === "doing" ? "stage-active" : "stage-queued";
