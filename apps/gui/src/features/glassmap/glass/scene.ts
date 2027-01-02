// What the glass is told: cards, holes, grooves and lines in the pixels of the page, without tasks or words.
import type { Doing, MapGoal, MapPerson, MapTask, TaskState } from "../contract";
import { BAR, barOf, GROOVE, HOLE, holesIn } from "../measures";
import type { Line, Spot, Spots } from "../place";
import { stepRows } from "../steps";
import type { Sizes } from "../useSizes";

export type Tint = "clear" | "later" | "waiting" | "failed";
/** Upright beside the steps, or along the bottom of the goal. `full` pieces are lit, the next one glows. */
export type Groove =
  | { upright: true; x: number; pieces: { at: number; half: number }[]; full: number }
  | { upright: false; y: number; from: number; pitch: number; count: number; full: number };
export interface GlassPerson {
  id: string;
  figure: string;
  doing: Doing;
  /** The middle of their hole, from the left and the top of the card. */
  x: number;
  y: number;
}
export interface GlassCard extends Spot {
  id: string;
  tint: Tint;
  raised: boolean;
  groove?: Groove;
  people: GlassPerson[];
}
export interface GlassScene {
  width: number;
  height: number;
  cards: GlassCard[];
  lines: Line[];
}

const TINTS: Partial<Record<TaskState, Tint>> = {
  waiting: "waiting",
  failed: "failed",
  stuck: "failed",
  later: "later",
};

interface Given extends Pick<GlassScene, "width" | "height" | "lines"> {
  spots: Spots;
  sizes: Sizes;
  tasks: ReadonlyMap<number, MapTask>;
  goal: MapGoal | null;
  hover: number | null;
}

export function sceneOf({ width, height, lines, spots, sizes, tasks, goal, hover }: Given): GlassScene {
  const cards: GlassCard[] = [];
  for (const [id, spot] of spots) {
    if (id === "done" || id === "later" || spot.seen <= 0) continue;
    const base = { ...spot, id: String(id), raised: hover === id };
    const task = tasks.get(id as number);
    if (id === "goal") {
      if (goal) cards.push({ ...base, tint: "clear", people: [], groove: goal.result ? undefined : along(goal, spot) });
    } else if (task) cards.push({ ...base, ...cardOf(task, spot, sizes.get(id)) });
  }
  return { width, height, lines, cards };
}

function along(goal: MapGoal, spot: Spot): Groove {
  const { pieces, full } = barOf(goal.done, goal.total);
  const pitch = (spot.w - 2 * BAR.side) / pieces;
  return { upright: false, y: spot.h - BAR.bottom, from: BAR.side, pitch, count: pieces, full };
}

function cardOf(
  task: MapTask,
  spot: Spot,
  size: ReturnType<Sizes["get"]>,
): Pick<GlassCard, "tint" | "groove" | "people"> {
  const tint = TINTS[task.state] ?? "clear";
  if (task.state === "done" || task.state === "later") return { tint, people: [] };
  // (a number of steps that are not shown has no groove)
  const steps = stepRows(task.steps);
  const rows = (size?.rows ?? []).filter((_, i) => steps[i] && !steps[i].more);
  const full = steps.filter((row) => row.state === "done" && !row.more).length;
  const places = holesIn(spot.w, task.state === "waiting");
  const people = task.people.slice(0, places).map((who: MapPerson, i) => ({
    id: `${task.id}:${who.id}`,
    figure: who.figure,
    doing: who.doing,
    x: HOLE.left + i * HOLE.pitch,
    y: spot.h - HOLE.bottom,
  }));
  const pieces = rows.map(({ at, h }) => ({ at, half: (h - GROOVE.gap) / 2 }));
  return {
    tint,
    people,
    groove: pieces.length ? { upright: true, x: GROOVE.left, pieces, full } : undefined,
  };
}
