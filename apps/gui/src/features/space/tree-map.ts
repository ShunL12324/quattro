// The map of a thread: its tasks as a tree above the goal, with room for the words of each and for the people at work.
// The sizes are those of `flat-plan.css`.
import { measureMetaLines, readMetaFontMetrics, type TextWeight } from "./canvas-text";
import {
  clampTransform,
  fitTransform,
  MIN_HOME_SCALE,
  MIN_WHOLE_SCALE,
  revealWorldRect,
  type ViewportSpace,
  type ViewportTransform,
} from "./canvas-viewport-math";
import { nodeWords, stepHeading } from "./flat-plan-helpers";
import type { Job } from "./model";
import { isLive, type TaskGraph, taskGraph, type TreeId, type TreeNode } from "./task-graph";
import { layTree, TREE, type TreeBox, type TreeLine, type TreeSize } from "./tree-layout";

export interface TreeMapNode extends TreeBox {
  id: TreeId;
  node: TreeNode;
  /** Somebody sits on its upper edge. */
  seated: boolean;
}

export interface TreeMap {
  width: number;
  height: number;
  /** Many tasks: their words are a little smaller. */
  dense: boolean;
  graph: TaskGraph;
  nodes: TreeMapNode[];
  goal: TreeBox;
  lines: TreeLine[];
  /** What the map opens on when it is larger than the view: this task with who sits at it, seen whole, and where the
   *  work of now begins. */
  focus: { task: TreeBox; top: number } | null;
}

/** What the map says besides the words of its tasks. */
export interface TreeWords {
  uiSize: number;
  goal: string;
  /** The goal says how far the thread is. */
  counted: boolean;
  offCardAsk: string;
  /** The lead rests on the goal. */
  resting: boolean;
}

/** How large the person at a task is, and how much of them stands out above it. */
export const FIGURE = 46;
export const TREE_HEAD = Math.round(FIGURE * 0.8);

/** Below this the whole map is too small to read, so it opens on the work of now, at `scale` at least. */
const HOME = { least: 0.92, most: 1.15, above: 104 };

/** A browser may break a line a hair sooner than the measure says. */
const SLACK = 1;
const META = { above: 3, line: 4 };
const PAD = {
  dense: { x: 10, y: 15 },
  wide: { x: 12, y: 17 },
  live: { x: 13, y: 21 },
  goal: { x: 18, y: 25 },
};
const BARS = 11;
const WORDS_ABOVE = 4;
const ANSWER_ABOVE = 8;

interface TextStyle {
  size: number;
  line: number;
  weight: TextWeight;
  lines: number;
}

const isSeated = (job: Job): boolean =>
  isLive(job) && (job.state !== "handed" || Boolean(job.member)) && Boolean(job.who);

export const isAnswerable = (job: Job): boolean => job.state === "ask" && job.askId !== null;

function measures({ uiSize, offCardAsk, goal, counted, resting }: TreeWords, dense: boolean) {
  const metrics = readMetaFontMetrics(uiSize);
  const small = dense ? 0.5 : 0;
  const styles = {
    next: { size: uiSize - 0.5 - small, line: uiSize + (dense ? 3 : 4), weight: 500, lines: 3 },
    live: { size: uiSize + (dense ? -0.5 : 0.5), line: uiSize + (dense ? 4 : 5), weight: 600, lines: 3 },
    words: { size: uiSize - 0.5, line: uiSize + 4, weight: 400, lines: 4 },
    goal: { size: uiSize + 1, line: uiSize + 6, weight: 600, lines: 3 },
  } satisfies Record<string, TextStyle>;
  const meta = metrics.fontSize + META.line;
  const height = (text: string, style: TextStyle, width: number) =>
    style.line * measureMetaLines(text, width - SLACK, style.lines, style.weight, { ...metrics, fontSize: style.size });

  const live = (job: Job, title: string, width: number) => {
    const pad = dense ? PAD.dense : PAD.live;
    const room = width - pad.x * 2;
    const words = nodeWords(job, title);
    const below = words
      ? WORDS_ABOVE + height(words, styles.words, room)
      : job.state === "run" && job.checkpoints?.length
        ? BARS
        : 0;
    const answer = isAnswerable(job) ? ANSWER_ABOVE + uiSize + 13 : 0;
    return pad.y + height(title, styles.live, room) + META.above + meta + below + answer;
  };

  const node = ({ job, more }: TreeNode, width: number): TreeSize => {
    const title = stepHeading(job!, offCardAsk);
    if (isLive(job!)) return { height: live(job!, title, width), head: isSeated(job!) ? TREE_HEAD : 0 };
    const pad = dense ? PAD.dense : PAD.wide;
    return { height: pad.y + height(title, styles.next, width - pad.x * 2) + (more ? uiSize + 1 : 0), head: 0 };
  };

  const goalSize = (width: number): TreeSize => ({
    height: PAD.goal.y + height(goal, styles.goal, width - PAD.goal.x * 2) + (counted ? 5 + meta + 12 : 0),
    head: resting ? TREE_HEAD : 0,
  });
  return { node, goal: goalSize };
}

export function buildTreeMap(jobs: readonly Job[], viewportWidth: number, words: TreeWords): TreeMap {
  const graph = taskGraph(jobs);
  const dense = graph.size >= TREE.denseFrom;
  const sizes = measures(words, dense);
  const { boxes, ...tree } = layTree(
    graph,
    { node: (id, width) => sizes.node(graph.get(id)!, width), goal: sizes.goal },
    viewportWidth,
  );
  const nodes = [...graph.values()]
    .filter((node) => node.id !== "goal")
    .map((node) => ({ ...boxes.get(node.id)!, id: node.id, node, seated: Boolean(node.job && isSeated(node.job)) }));
  const live = nodes.filter(({ node }) => node.job && isLive(node.job));
  live.sort((a, b) => a.y - b.y);
  const first = live.find(({ node }) => node.job!.state === "ask") ?? live[0];
  const head = first?.seated ? TREE_HEAD : 0;
  const focus = first && {
    task: { x: first.x, y: first.y - head, width: first.width, height: first.height + head },
    top: live[0].y,
  };
  return { ...tree, dense, graph, nodes, goal: boxes.get("goal")!, focus: focus ?? null };
}

/** All that decides where a task stands and how high it is. While it stays the same, nothing is laid out again. */
export function sameLayout(a: readonly Job[], b: readonly Job[]): boolean {
  const facts = (job: Job) =>
    [
      job.id,
      job.title,
      job.says,
      job.state,
      job.who,
      job.member,
      job.askId === null,
      job.checkpoints?.length,
      job.after,
    ]
      .map(String)
      .join("\0");
  return a === b || (a.length === b.length && a.every((job, i) => job === b[i] || facts(job) === facts(b[i])));
}

/** Free above the map when it starts at the top. */
const TOP = 8;

/** A card as the camera sees it, with who sits on it. */
interface Card {
  left: number;
  right: number;
  top: number;
  bottom: number;
  live: boolean;
}

/** What a view that opens on a part of the map costs: a card cut in half by far the most, then one that the fade at
 *  the edge takes; the more of them whole the better, and as little as can be for going away from where the work of now is best seen or for smaller words. */
const VIEW = {
  cut: 2000,
  cutLive: 6000,
  faded: 100,
  whole: 1,
  wholeLive: 10,
  away: 0.02,
  smaller: 60,
  air: 16,
  spare: 32,
  hair: 1,
};

function viewCost(
  cards: readonly Card[],
  { x, y, scale }: ViewportTransform,
  size: { wide: number; high: number; end: number },
): number {
  const { wide, high, end } = size;
  const first = y < -VIEW.hair ? VIEW.air - VIEW.hair : 0;
  const last = y + end * scale > high + VIEW.hair ? high - VIEW.air + VIEW.hair : high;
  let sum = 0;
  for (const { left, right, top, bottom, live } of cards) {
    const [from, to] = [left * scale + x, right * scale + x];
    const [above, below] = [top * scale + y, bottom * scale + y];
    if (to <= VIEW.hair || from >= wide - VIEW.hair || below <= VIEW.hair || above >= high - VIEW.hair) continue;
    const whole = from >= -VIEW.hair && to <= wide + VIEW.hair && above >= -VIEW.hair && below <= high + VIEW.hair;
    if (whole && (above < first - VIEW.hair || below > last + VIEW.hair)) sum += VIEW.faded;
    else if (whole) sum -= live ? VIEW.wholeLive : VIEW.whole;
    else sum += live ? VIEW.cutLive : VIEW.cut;
  }
  return sum;
}

/** The view moved up or down to where the fewest cards are cut, with `task` still whole. */
function settle(view: ViewportTransform, cards: readonly Card[], task: TreeBox, height: number, space: ViewportSpace) {
  const { scale } = view;
  const wide = space.viewport.width;
  const high = space.viewport.height - (space.bottomInset ?? 0);
  // No empty ground above the first task or below the goal, while there is more to see on the other side.
  const highest = Math.max(TOP, (high - height * scale) / 2);
  const lowest = Math.min(highest, high - height * scale);
  const from = Math.min(highest, Math.max(lowest, view.y));
  // (a little of it is fine where it keeps a card whole)
  const inMap = (y: number) => Math.min(highest + VIEW.spare, Math.max(lowest - VIEW.spare, y));
  const isTaskWhole = (y: number) => task.y * scale + y >= 0 && (task.y + task.height) * scale + y <= high;
  const stops = cards.flatMap(({ top, bottom }) => [
    VIEW.air - top * scale,
    -top * scale,
    -bottom * scale,
    high - VIEW.air - bottom * scale,
    high - bottom * scale,
    high - top * scale,
  ]);
  let best = { view: { ...view, y: from }, cost: Infinity };
  for (const y of new Set([from, ...stops.map(inMap)])) {
    if (y !== from && !isTaskWhole(y)) continue;
    const now = { ...view, y };
    const cost =
      viewCost(cards, now, { wide, high, end: height }) +
      Math.abs(y - from) * VIEW.away +
      Math.max(0, 1 - scale) * VIEW.smaller;
    if (cost < best.cost) best = { view: now, cost };
  }
  return best;
}

/** Where the map opens: whole when that can be read, else on the task that waits for the boss, or that somebody is at.
 *  It is then as wide as the view if it can be, and on whole columns if not; and it ends between the cards, so that
 *  none of them is cut in half. */
export function treeHome({ width, height, nodes, goal, focus }: TreeMap, space: ViewportSpace): ViewportTransform {
  const whole = fitTransform(space);
  if (whole.scale >= MIN_HOME_SCALE) return whole;
  const at: TreeMap["focus"] = focus ?? { task: goal, top: goal.y };
  const { task, top } = at;
  const room = space.viewport.width;
  const show = (x: number, scale: number) =>
    revealWorldRect(clampTransform({ x, y: -(top - HOME.above) * scale, scale }, space), task, space);
  const middle = (left: number, right: number, scale: number) => show(room / 2 - ((left + right) / 2) * scale, scale);

  const views: ViewportTransform[] = [];
  if (room / width >= MIN_WHOLE_SCALE) {
    // (the free ground beside the outer columns may stay out of sight)
    const sides = Math.min(...nodes.map(({ x }) => x), goal.x);
    const most = Math.min(1, room / (width - 2 * sides));
    // (a little smaller may be what it takes to end between the cards)
    for (let scale = most; scale >= MIN_HOME_SCALE; scale -= 0.01)
      views.push({ ...middle(0, width, scale), x: (room - width * scale) / 2 });
  } else {
    views.push(middle(task.x, task.x + task.width, HOME.least));
    const lefts = [...new Set(nodes.map(({ x }) => x))].filter((left) => left <= task.x);
    const rights = [...new Set(nodes.map((node) => node.x + node.width))].filter((r) => r >= task.x + task.width);
    for (const left of lefts)
      for (const right of rights)
        // (the columns beside it stay out of sight where there is room for the gaps, else they are cut)
        for (const beside of [TREE.gap, TREE.edge]) {
          const most = Math.min(HOME.most, room / (right - left + 2 * beside));
          for (let scale = most; scale >= MIN_WHOLE_SCALE; scale -= 0.04)
            views.push(
              middle(left, right, scale),
              show(-(left - beside) * scale, scale),
              show(room - (right + beside) * scale, scale),
            );
        }
  }
  const cards = nodes.map(({ x, y, width: wide, height: high, node, seated }): Card => {
    const live = Boolean(node.job && isLive(node.job));
    return { left: x, right: x + wide, top: y - (seated ? TREE_HEAD : 0), bottom: y + high, live };
  });
  cards.push({ left: goal.x, right: goal.x + goal.width, top: goal.y, bottom: goal.y + goal.height, live: false });
  const settled = views.map((view) => settle(view, cards, task, height, space));
  return settled.reduce((best, next) => (next.cost < best.cost ? next : best)).view;
}

export interface TreeTrace {
  on: ReadonlySet<TreeId>;
  /** Waits that have no line of their own: what is waited for, and who waits. */
  also: { from: TreeId; to: TreeId; path: string }[];
}

/** One task, its way to the goal, and all it waits for or that waits for it. */
export function traceOf({ graph, nodes }: Pick<TreeMap, "graph" | "nodes">, id: TreeId | null): TreeTrace | null {
  const picked = id === null ? undefined : graph.get(id);
  if (!picked) return null;
  const on = new Set<TreeId>([picked.id, ...picked.needs]);
  for (let at = picked.next; at !== null; at = graph.get(at)!.next) on.add(at);
  const boxes = new Map(nodes.map((node) => [node.id, node]));
  const ends = otherEnds(graph, picked);
  for (const { from, to } of ends) on.add(from).add(to);
  const also = ends.flatMap(({ from, to }) => {
    const [a, b] = [boxes.get(from), boxes.get(to)];
    return a && b ? [{ from, to, path: dashed(a, b) }] : [];
  });
  return { on, also };
}

function otherEnds(graph: TaskGraph, picked: TreeNode): { from: TreeId; to: TreeId }[] {
  const { id } = picked;
  const waits = picked.needs.filter((need) => graph.get(need)!.next !== id).map((need) => ({ from: need, to: id }));
  const waited = [...graph.values()].filter((node) => node.id !== picked.next && node.needs.includes(id));
  return [...waits, ...waited.map((node) => ({ from: id, to: node.id }))].filter(({ to }) => to !== "goal");
}

/** The tasks at the far ends of the dashed lines of a picked one. */
export function endsOf(graph: TaskGraph, id: TreeId): TreeId[] {
  const picked = graph.get(id);
  return picked ? otherEnds(graph, picked).map(({ from, to }) => (from === id ? to : from)) : [];
}

function dashed(a: TreeBox, b: TreeBox): string {
  const down = b.y > a.y;
  const from = down ? a.y + a.height : a.y;
  const to = down ? b.y : b.y + b.height;
  const bend = (to - from) / 2;
  const [x, end] = [a.x + a.width / 2, b.x + b.width / 2];
  return `M${x} ${from}C${x} ${from + bend} ${end} ${to - bend} ${end} ${to}`;
}
