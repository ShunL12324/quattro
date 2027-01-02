// What the glass is told: cards, holes, grooves and lines in the pixels of the page, without tasks or words.
import type { Doing, MapGoal, MapPerson, MapTask, TaskState } from "../contract";
import { BAR, barOf, GROOVE, HOLE, holesIn } from "../measures";
import { type Curve, type Line, toGoal } from "../lines";
import type { Spot, Spots } from "../place";
import { bottomOf, type Edges, edgesAt, goalAt, type Point2, type Room } from "../sight";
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
  /** In sight, or its shadow. */
  near: boolean;
  /** It does not move with the map. */
  held?: boolean;
  groove?: Groove;
  people: GlassPerson[];
}
/** The whole map, in its own pixels; the goal is at its place in the view. */
export interface GlassMapModel {
  cards: GlassCard[];
  lines: Line[];
}
/** What is seen of it, in the pixels of the view. */
export interface GlassScene {
  width: number;
  height: number;
  /** Where the map is, and how much there is beyond its edges. */
  at: Point2;
  edges: Edges;
  bottom: number;
  cards: GlassCard[];
  lines: Line[];
}

const TINTS: Partial<Record<TaskState, Tint>> = {
  waiting: "waiting",
  failed: "failed",
  stuck: "failed",
  later: "later",
};

interface Given {
  lines: Line[];
  spots: Spots;
  sizes: Sizes;
  tasks: ReadonlyMap<number, MapTask>;
  hover: number | null;
}

export function modelOf({ lines, spots, sizes, tasks, hover }: Given): GlassMapModel {
  const cards: GlassCard[] = [];
  for (const [id, spot] of spots) {
    const task = tasks.get(id as number);
    if (task && spot.seen > 0)
      cards.push({ ...spot, id: String(id), raised: hover === id, near: true, ...cardOf(task, spot, sizes.get(id)) });
  }
  return { lines, cards };
}

/** A card changes the picture this far around it: its shadow. */
const REACH = 110;
const lineNear = ({ pieces }: Line, { x, y }: Point2, width: number, bottom: number): boolean =>
  pieces.some((points) => {
    const [xs, ys] = [points.map((p) => p[0] - x), points.map((p) => p[1] - y)];
    return Math.max(...xs) > -9 && Math.min(...xs) < width + 9 && Math.max(...ys) > -9 && Math.min(...ys) < bottom + 9;
  });

/** What is seen of the map from `at`. */
export function sceneAt(model: GlassMapModel, room: Room, at: Point2, goal: MapGoal | null): GlassScene {
  const { width, height } = room;
  const bottom = bottomOf(room, at);
  const cards = model.cards.map((card): GlassCard => {
    const [x, y] = [card.x - at.x, card.y - at.y];
    const beside = Math.abs(x - width / 2) < width / 2 + card.w / 2 + REACH;
    return { ...card, x, y, near: beside && y < bottom + REACH && y + card.h > -REACH };
  });
  if (goal) {
    const spot = goalAt(room, at);
    const groove = goal.result ? undefined : along(goal, spot);
    cards.push({ ...spot, id: "goal", tint: "clear", raised: false, near: true, held: true, people: [], groove });
  }
  const moved = (line: Line): Line => ({
    ...line,
    pieces: line.pieces.map((points) => points.map(([x, y]) => [x - at.x, y - at.y]) as unknown as Curve),
  });
  const lines = model.lines
    .map((line) => toGoal(line, at.x + width / 2))
    .filter((line) => lineNear(line, at, width, bottom))
    .map(moved);
  return { width, height, at, edges: edgesAt(room, at), bottom, cards, lines };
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
