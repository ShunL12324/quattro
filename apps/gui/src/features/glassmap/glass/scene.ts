// What the glass is told: cards, holes, grooves and lines in the pixels of the page, without tasks or words.
import type { Doing, MapGoal, MapPerson, MapTask, TaskState } from "../contract";
import { type Curve, type GoalReach, larger, type Line, toGoal } from "../lines";
import { BAR, barOf, GROOVE, HOLE, holesIn } from "../measures";
import type { Spot, Spots } from "../place";
import { FLAT, type Pose } from "../pose";
import { bottomOf, type Edges, edgesAt, goalAt, type Point2, type Room } from "../sight";
import { stepRows } from "../steps";
import type { Sizes } from "../useSizes";

export type Tint = "clear" | "later" | "waiting" | "failed";
/** Upright beside the steps, or along the bottom of the goal. `full` pieces are lit, the next one glows. */
type Groove =
  | { upright: true; x: number; pieces: { at: number; half: number }[]; full: number }
  | { upright: false; y: number; from: number; pitch: number; count: number; full: number };
interface GlassPerson {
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
  /** How large it is seen; grooves and people are given in its own pixels. */
  zoom: number;
  pose: Pose;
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
  /** Where the map is, how large it is seen, and how much there is beyond its edges. */
  at: Point2;
  zoom: number;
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
}

export function modelOf({ lines, spots, sizes, tasks }: Given): GlassMapModel {
  const cards: GlassCard[] = [];
  for (const [id, spot] of spots) {
    const task = tasks.get(id as number);
    if (task && spot.seen > 0)
      cards.push({ ...spot, id: String(id), zoom: 1, pose: FLAT, near: true, ...cardOf(task, spot, sizes.get(id)) });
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

/** How somebody looks at the map. */
interface Look {
  at: Point2;
  zoom: number;
  /** Cards lie on whole pixels of the page. */
  sharp: boolean;
  poseOf(id: string): Pose;
}

/** What is seen of the map; `room` is as large as it is seen, the model as it is at zoom 1. */
export function sceneAt(
  model: GlassMapModel,
  room: Room,
  { at, zoom, sharp, poseOf }: Look,
  goal: MapGoal | null,
): GlassScene {
  const { width, height } = room;
  const bottom = bottomOf(room);
  const reach = REACH * Math.max(1, zoom);
  const fit = sharp ? Math.round : (n: number) => n;
  const cards = model.cards.map((card): GlassCard => {
    const [w, h] = [card.w * zoom, card.h * zoom];
    const x = fit(card.x * zoom - w / 2 - at.x) + w / 2;
    const y = fit(card.y * zoom - at.y);
    const near = Math.abs(x - width / 2) < width / 2 + w / 2 + reach && y < bottom + reach && y + h > -reach;
    return { ...card, x, y, w, h, zoom, near, pose: poseOf(card.id) };
  });
  if (goal) {
    const spot = goalAt(room);
    const groove = goal.result ? undefined : along(goal, spot);
    const still = { zoom: 1, pose: FLAT, near: true, held: true, people: [] };
    cards.push({ ...spot, ...still, id: "goal", tint: "clear", groove });
  }
  const scene: GlassScene = { width, height, at, zoom, edges: edgesAt(room, at), bottom, cards, lines: [] };
  const reached = goalReach(scene, model);
  const moved = (line: Line): Line => ({
    ...line,
    pieces: line.pieces.map((points) => points.map(([x, y]) => [x - at.x, y - at.y]) as unknown as Curve),
  });
  scene.lines = model.lines
    .map((line) => larger(toGoal(line, reached), zoom))
    .filter((line) => lineNear(line, at, width, bottom))
    .map(moved);
  return scene;
}

/** The last line meets the upper edge of the goal so far from its corners at least. */
const INWARD = 34;
/** Between which two places of the map that is, and how far below the end of the map. */
export function goalReach({ cards, at, zoom }: GlassScene, { lines }: GlassMapModel): GoalReach {
  const goal = cards.find((card) => card.held);
  const last = lines.find((line) => line.goal === "last");
  if (!goal || !last) return { left: -Infinity, right: Infinity, down: 0 };
  const half = Math.max(0, goal.w / 2 - INWARD);
  const end = last.pieces[0][3][1];
  return {
    left: (at.x + goal.x - half) / zoom,
    right: (at.x + goal.x + half) / zoom,
    down: Math.max(0, (at.y + goal.y) / zoom - end),
  };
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
  const places = holesIn(spot.w);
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
