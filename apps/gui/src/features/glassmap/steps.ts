// Which steps of a task are shown: all of a short list; of a long one those around the current step, and what was left
// out before and after them as a number.
import type { Doing, MapStep, MapTask } from "./contract";

/** So many rows a card shows at most, the two numbers included. */
export const MAX_ROWS = 8;
/** Steps seen before the current one. */
const BEFORE = 2;

export interface StepRow {
  key: string;
  state: MapStep["state"];
  text?: string;
  /** Instead of a text: so many steps that are not shown. */
  more?: number;
}

export function stepRows(steps: readonly MapStep[]): StepRow[] {
  const row = (step: MapStep, i: number): StepRow => ({ key: String(i), state: step.state, text: step.text });
  if (steps.length <= MAX_ROWS) return steps.map(row);
  const current = steps.findIndex((s) => s.state !== "done");
  const shown = MAX_ROWS - 2;
  const at = current < 0 ? steps.length : current;
  let from = Math.max(0, Math.min(at - BEFORE, steps.length - shown));
  let until = Math.min(steps.length, from + shown);
  // (a row that says "1 more" takes the room of that one)
  if (from === 1) from = 0;
  if (until === steps.length - 1) until = steps.length;
  const rows = steps.slice(from, until).map((s, i) => row(s, from + i));
  if (from) rows.unshift({ key: "before", state: "done", more: from });
  if (until < steps.length) rows.push({ key: "after", state: "todo", more: steps.length - until });
  return rows;
}

const AT_WORK: ReadonlySet<Doing> = new Set<Doing>(["write", "read", "run", "search", "think"]);
/** Somebody is at work on it right now: not handed in, waiting, stuck or paused. */
export const breathes = ({ state, people }: MapTask): boolean =>
  state === "running" && people.some(({ doing }) => AT_WORK.has(doing));
