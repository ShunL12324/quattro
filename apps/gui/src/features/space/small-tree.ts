// The tree of a thread as it is seen among the others: the very same one, only smaller. One that would still be too high
// is cut: it shows where people work, and the goal.
import { isLive } from "./task-graph";
import { TREE, type TreeBox } from "./tree-layout";
import { TREE_HEAD, type TreeMap, type TreeMapNode } from "./tree-map";

export interface SmallTree {
  scale: number;
  width: number;
  height: number;
  /** What is seen of the tree, in its own points: from here on, and so much. */
  view: { x: number; y: number; width: number; height: number };
  /** Something above or below the view is not shown. */
  cut: { above: boolean; below: boolean };
  goal: TreeBox;
  /** Who sits at a task that is seen: the middle of their head. */
  seats: { node: TreeMapNode; x: number; y: number }[];
  head: number;
}

/** A task is this wide at most, so that small and large plans look like the same kind of map; and below `least` it is
 *  only a speck. */
const TASK = 50;
const SCALE = { least: 0.14 };
const HIGHEST = 200;
/** The goal is no higher than a task: what needs somebody stands out, not the goal. */
const GOAL = { share: 38, least: 7 };
/** From a cut tree to the goal. */
const GAP = 8;
/** Free above the work of now in a cut tree, for the heads. */
const ABOVE = 90;
/** Heads stay apart by at least so much, and stand on their task with a small part of them over it; with more of them,
 *  where the room the tree leaves for a head is too low for this one. `ring` is around a head. */
const HEAD = { least: 14, most: 22, apart: 18, over: 0.2, ring: 0.17 };

export function smallTree(map: TreeMap, room: number): SmallTree {
  const left = Math.min(...[...map.nodes, map.goal].map((box) => box.x));
  const right = Math.max(...[...map.nodes, map.goal].map((box) => box.x + box.width));
  const live = map.nodes.filter(({ node }) => isLive(node.job!));
  const own = map.nodes[0]?.width ?? TREE.wide;
  const fits = Math.max(SCALE.least, Math.min(TASK / own, HIGHEST / (map.goal.y + GOAL.share)));
  const scale = Math.min(fits, room / (right - left));
  const goalHeight = Math.max(GOAL.least, GOAL.share * scale);

  const isCut = map.goal.y * scale + goalHeight > HIGHEST + 1;
  const height = isCut ? HIGHEST : map.goal.y * scale + goalHeight;
  const goal = {
    ...{ x: (map.goal.x - left) * scale, y: height - goalHeight },
    ...{ width: map.goal.width * scale, height: goalHeight },
  };
  const seen = isCut ? (goal.y - GAP) / scale : map.goal.y;
  const first = live.length ? Math.min(...live.map((box) => box.y)) - ABOVE : 0;
  // (the task that waits for the boss is seen, also when it is far below the first one)
  const last = map.focus ? map.focus.task.y + map.focus.task.height + TREE.row - seen : 0;
  const from = isCut ? Math.max(0, Math.min(Math.max(first, last), map.goal.y - seen)) : 0;
  const head = Math.round(Math.max(HEAD.least, Math.min(HEAD.most, (own + TREE.gap) * scale - HEAD.apart)));
  const above = Math.min(head * (1 - HEAD.over), (TREE_HEAD + TREE.row / 2) * scale - head * HEAD.ring);
  const view = { x: left, y: from, width: right - left, height: seen };
  return {
    ...{ scale, width: view.width * scale, height, view, goal },
    cut: { above: from > 0, below: from + seen < map.goal.y - TREE.row },
    seats: map.nodes
      .filter((node) => node.seated && node.y >= from && node.y + node.height <= from + seen)
      .map((node) => ({
        node,
        x: (node.x + node.width / 2 - left) * scale,
        y: (node.y - from) * scale - above + head / 2,
      })),
    head,
  };
}
