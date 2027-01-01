// Where the tasks of a tree stand. The goal is at the bottom; everything else stands in columns of the same width above
// it. One line of work goes straight down a column, and what else leads to it joins from the left and the right, so no
// line crosses another one. It knows nothing of words and pictures: heights are given to it.
import { MIN_WHOLE_SCALE } from "./canvas-viewport-math";
import { isLive, type TaskGraph, type TreeId } from "./task-graph";

export interface TreeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TreeLine {
  from: TreeId;
  to: TreeId;
  path: string;
}

export interface TreeLayout {
  width: number;
  height: number;
  boxes: ReadonlyMap<TreeId, TreeBox>;
  lines: TreeLine[];
}

export interface TreeSize {
  height: number;
  /** How far the person at a task stands out above it. */
  head: number;
}

export interface TreeSizes {
  node: (id: TreeId, width: number) => TreeSize;
  goal: (width: number) => TreeSize;
}

/** Every distance of the tree, in one place. */
export const TREE = {
  /** From `denseFrom` tasks and stops on, all of them are narrower. */
  ...{ denseFrom: 8, dense: 136, wide: 156 },
  /** In a narrow view they are narrower still, down to this, so that two stand side by side. */
  narrow: 120,
  ...{ gap: 22, row: 28, corner: 14, edge: 14, top: 18, bottom: 18 },
  /** The goal is as wide as the tree, up to so many columns; when the tree is wider than the view, `beside` stays free
   *  on both sides of the goal. */
  goal: { least: 230, columns: 3, beside: 28 },
  /** A plan is tried with as many columns as can be read in the view, and with each of these numbers. The lowest tree
   *  that fits wins; how wide it is, and how far its main line is from the middle, count too, and `over` what does not
   *  fit. */
  ...{ columns: [3, 5, 7], cost: { width: 0.7, aside: 40, over: 3 } },
};

/** Room above a task, beside a line, and from one joining line to the next. */
const NEAR = { task: 8, line: 5, join: 18, over: 10, head: 6, beside: 12 };
/** What a side branch, a task beside the line and a wider block count for, in points of height; and a main line that
 *  ends early, or on which nobody works. */
const COST = { column: 6, beside: 10, width: 30, shortTrunk: 60, idleTrunk: 160 };
/** A free place lower than this is none. */
const NO_ROOM = 40;
/** How many ways are followed at once, and how many of each branch are kept. Once `work` places have been tried, only a
 *  few: a plan of any size is laid out in a moment. */
const SEARCH = { ways: 16, kept: 6, few: 3, trunks: 3, work: 4000 };

/** A place in a block: its column, and how far its foot is above the foot of the block. */
interface Put {
  id: TreeId;
  column: number;
  up: number;
  /** How high its line turns to the column of the task it leads to. */
  join?: number;
  /** It stands right beside the line, on this side of it. */
  beside?: Side;
}
type Side = 1 | -1;
/** What is taken of a column, from below to above. */
type Taken = [column: number, from: number, to: number];

/** A task with everything that leads to it, in columns around its own, which is 0. */
interface Block {
  /** Only put together for the one that is chosen in the end. */
  puts: () => Put[];
  taken: Taken[];
  low: number;
  high: number;
  height: number;
  cost: number;
}

/** A block that is still being built, from its task upwards. */
interface Way extends Block {
  /** How high the last branch joined, and the side on which another one may join as high. */
  at: number;
  free: Side | 0;
  /** How high a second task beside the line may stand, on the other side. */
  pair: { up: number; side: Side } | null;
}

/** How much `b` has to go up to be free of `a`; 0 when it is. */
function lift(a: readonly Taken[], b: readonly Taken[], column: number, up: number): number {
  let most = 0;
  for (const [c, from, to] of b)
    for (const [d, low, high] of a)
      if (d === c + column && from + up < high && low < to + up) most = Math.max(most, high - from);
  return most;
}

function joined(list: readonly Taken[]): Taken[] {
  const out: Taken[] = [];
  for (const [column, from, to] of [...list].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out[out.length - 1];
    if (last && last[0] === column && from < last[2] + NO_ROOM) last[2] = Math.max(last[2], to);
    else out.push([column, from, to]);
  }
  return out;
}

const mirrored = (block: Block): Block => ({
  ...block,
  low: -block.high,
  high: -block.low,
  puts: () => block.puts().map((put) => ({ ...put, column: -put.column, beside: put.beside && (-put.beside as Side) })),
  taken: block.taken.map(([column, from, to]) => [-column, from, to]),
});

const movedPuts = (block: Block, column: number, up: number): Put[] =>
  block.puts().map((put) => ({
    ...put,
    column: put.column + column,
    up: put.up + up,
    join: put.join === undefined ? undefined : put.join + up,
  }));

const movedTaken = (block: Block, column: number, up: number): Taken[] =>
  block.taken.map(([c, from, to]) => [c + column, from + up, to + up]);

/** A block whose taken places are only worked out when it is chosen. */
type Sketch = Omit<Block, "taken"> & { taken: () => Taken[] };

/** The lowest ones, without those that another one beats in every way. */
function best(list: Sketch[], count: number): Block[] {
  const out: Block[] = [];
  for (const block of list.sort((a, b) => a.height + a.cost - b.height - b.cost)) {
    if (out.some((other) => other.low >= block.low && other.high <= block.high)) continue;
    out.push({ ...block, taken: block.taken() });
    if (out.length === count) break;
  }
  return out;
}

/** Both ways round, unless it is the same. */
const turns = (block: Block): Block[] => (block.low || block.high ? [block, mirrored(block)] : [block]);

type Place = Omit<Way, "puts" | "taken">;

/** The best places for one more branch, best first. A way is only put together when its place is among them. */
class Offers {
  private readonly list: { score: number; make: () => Way }[] = [];

  /** Asked before the costly look whether the place is free. */
  wants(place: Place): boolean {
    return this.list.length < SEARCH.ways || this.score(place) < this.list[this.list.length - 1].score;
  }

  add(place: Place, make: () => Pick<Way, "puts" | "taken">) {
    const score = this.score(place);
    let at = this.list.length;
    while (at && this.list[at - 1].score > score) at--;
    this.list.splice(at, 0, { score, make: () => ({ ...place, ...make() }) });
    if (this.list.length > SEARCH.ways) this.list.pop();
  }

  take(count: number): Way[] {
    return this.list.slice(0, count).map(({ make }) => make());
  }

  private score = (place: Place) => place.height + place.cost + (place.high - place.low) * COST.width;
}

/** Every good shape of the tree with at most `most` columns. */
class Search {
  private work = 0;
  private readonly known = new Map<TreeId, Block[]>();
  private readonly busy = new Map<TreeId, boolean>();

  constructor(
    private readonly graph: TaskGraph,
    private readonly sizes: ReadonlyMap<TreeId, TreeSize>,
    private readonly most: number,
  ) {}

  blocks(id: TreeId): Block[] {
    const seen = this.known.get(id);
    if (seen) return seen;
    const kids = this.kids(id);
    const found = kids.length ? best(this.trees(id, kids), this.isLong ? SEARCH.few : SEARCH.kept) : [this.alone(id)];
    this.known.set(id, found);
    return found;
  }

  private get isLong() {
    return this.work > SEARCH.work;
  }

  private kids(id: TreeId) {
    return this.graph.get(id)!.kids;
  }

  /** Somebody works on it, or on what leads to it. */
  private isBusy(id: TreeId): boolean {
    const { job, kids } = this.graph.get(id)!;
    const now = this.busy.get(id) ?? ((job !== undefined && isLive(job)) || kids.some((kid) => this.isBusy(kid)));
    this.busy.set(id, now);
    return now;
  }

  private alone(id: TreeId): Block {
    const { height, head } = this.sizes.get(id)!;
    const top = height + head;
    return {
      puts: () => [{ id, column: 0, up: 0 }],
      taken: [[0, 0, top + NEAR.task]],
      ...{ low: 0, high: 0, height: top, cost: 0 },
    };
  }

  /** The task with each of its first kids straight above it, and the others joining that line. */
  private trees(id: TreeId, kids: readonly TreeId[]): Sketch[] {
    const { height } = this.sizes.get(id)!;
    const isAnyLong = kids.some((kid) => this.kids(kid).length);
    const isAnyBusy = kids.some((kid) => this.isBusy(kid));
    const all: Sketch[] = [];
    for (const trunk of kids.slice(0, SEARCH.trunks)) {
      const rest = kids.filter((kid) => kid !== trunk);
      const isShort = isAnyLong && !this.kids(trunk).length;
      const isIdle = isAnyBusy && !this.isBusy(trunk);
      const cost = (isShort ? COST.shortTrunk : 0) + (isIdle ? COST.idleTrunk : 0);
      for (const order of rest.length > 1 ? [rest, [...rest].reverse()] : [rest]) {
        if (all.length && this.isLong) break;
        let ways: Way[] = [
          {
            puts: () => [{ id, column: 0, up: 0 }],
            taken: [[0, 0, height + NEAR.task]],
            ...{ low: 0, high: 0, height, cost, at: height, free: 0, pair: null },
          },
        ];
        for (const kid of order) {
          const blocks = this.blocks(kid).flatMap(turns);
          const offers = new Offers();
          for (const way of ways) {
            this.joining(offers, way, kid, height, blocks);
            this.beside(offers, way, kid);
          }
          ways = offers.take(this.isLong ? SEARCH.few : SEARCH.ways);
        }
        const trunks = this.blocks(trunk).flatMap(turns);
        for (const way of ways) for (const block of trunks) all.push(...this.topped(way, block, id));
      }
    }
    return all;
  }

  /** Every place where a branch can come down into the line from the side. */
  private joining(offers: Offers, way: Way, kid: TreeId, foot: number, blocks: readonly Block[]) {
    const { corner } = TREE;
    const top = (side: Side) => way.taken.reduce((most, [c, , to]) => (c * side > 0 ? Math.max(most, to) : most), 0);
    const over = { [-1]: top(-1) + NEAR.over, 1: top(1) + NEAR.over };
    for (const block of blocks)
      for (const side of [1, -1] as const) {
        const inner = side > 0 ? -block.low : block.high;
        const outer = side > 0 ? block.high : -block.low;
        const isSame = way.free === side;
        const first = isSame ? way.at : way.at + (way.at === foot ? corner : NEAR.join);
        for (const at of over[side] > first ? [first, over[side]] : [first])
          for (let distance = inner + 1; distance + outer < this.most; distance++) {
            const column = side * distance;
            const low = Math.min(way.low, block.low + column);
            const high = Math.max(way.high, block.high + column);
            if (high - low >= this.most) break;
            this.work++;
            const up = at + corner + 2;
            const height = Math.max(way.height, up + block.height);
            const cost = way.cost + block.cost + distance * COST.column;
            const free = isSame || at !== first ? 0 : (-side as Side);
            const place: Place = { low, high, height, cost, at, free, pair: null };
            if (!offers.wants(place)) continue;
            const line: Taken[] = [[column, at - NEAR.line, up]];
            for (let i = 1; i < distance; i++) line.push([side * i, at - NEAR.line, at + NEAR.line]);
            if (lift(way.taken, block.taken, column, up) || lift(way.taken, line, 0, 0)) continue;
            const joins = (put: Put) => (put.id === kid ? { ...put, join: at } : put);
            offers.add(place, () => ({
              puts: () => [...way.puts(), ...movedPuts(block, column, up).map(joins)],
              taken: joined([...way.taken, ...movedTaken(block, column, up), ...line]),
            }));
          }
      }
  }

  /** A task that nothing leads to may stand right beside the line, and a second one across from it. */
  private beside(offers: Offers, way: Way, kid: TreeId) {
    if (this.kids(kid).length) return;
    const { height: own, head } = this.sizes.get(kid)!;
    for (const side of [1, -1] as const) {
      const paired = way.pair?.side === -side ? way.pair : null;
      const up = paired?.up ?? way.at + NEAR.beside;
      const place: Taken[] = [[side, up - NEAR.head, up + own + head + NEAR.head]];
      const low = Math.min(way.low, side);
      const high = Math.max(way.high, side);
      if (high - low >= this.most || lift(way.taken, place, 0, 0)) continue;
      const height = Math.max(way.height, up + own + head);
      const at = Math.max(way.at, up + own - NEAR.task);
      const pair = paired ? null : { up, side };
      offers.add({ low, high, height, cost: way.cost + COST.beside, at, free: 0, pair }, () => ({
        puts: () => [...way.puts(), { id: kid, column: side, up, beside: side }],
        taken: joined([...way.taken, ...place]),
      }));
    }
  }

  /** The way with what goes straight on above it, as low as it fits. */
  private topped(way: Way, block: Block, id: TreeId): Sketch[] {
    const low = Math.min(way.low, block.low);
    const high = Math.max(way.high, block.high);
    if (high - low >= this.most) return [];
    this.work++;
    const { height, head } = this.sizes.get(id)!;
    const { row, corner } = TREE;
    let up = Math.max(height + Math.max(row, head + NEAR.head), way.at + (way.at === height ? row : corner));
    for (let more = lift(way.taken, block.taken, 0, up); more; more = lift(way.taken, block.taken, 0, up))
      up = Math.max(more, up + 1);
    return [
      {
        puts: () => [...way.puts(), ...movedPuts(block, 0, up)],
        taken: () => joined([...way.taken, [0, height, up], ...movedTaken(block, 0, up)]),
        ...{ low, high, height: Math.max(way.height, up + block.height), cost: way.cost + block.cost },
      },
    ];
  }
}

export function layTree(graph: TaskGraph, sizes: TreeSizes, viewportWidth: number): TreeLayout {
  // (as wide as the whole tree may be and still be read)
  const readable = viewportWidth / MIN_WHOLE_SCALE;
  const inside = readable - TREE.edge * 2;
  const pair = Math.floor((inside - TREE.gap) / 2);
  const own = Math.min(graph.size >= TREE.denseFrom ? TREE.dense : TREE.wide, Math.max(TREE.narrow, pair));
  const pitch = own + TREE.gap;
  // (the goal hangs below the tree: how high it is depends on how wide the tree gets)
  const size = new Map<TreeId, TreeSize>([["goal", { height: 0, head: sizes.goal(TREE.goal.least).head }]]);
  for (const id of graph.keys()) if (id !== "goal") size.set(id, sizes.node(id, own));

  const lastTry = TREE.columns[TREE.columns.length - 1];
  const fitting = Math.max(2, Math.min(lastTry, Math.floor((inside + TREE.gap) / pitch)));
  const tries = [...new Set([fitting, ...TREE.columns])];
  let chosen: { block: Block; cost: number; over: number } | null = null;
  for (let i = 0; i < tries.length || !chosen; i++) {
    // (more columns than fit are only for a plan that cannot do with fewer)
    if (chosen?.over === 0 && tries[i] > fitting) break;
    for (const block of new Search(graph, size, tries[i] ?? lastTry + i).blocks("goal")) {
      const width = (block.high - block.low) * pitch;
      const over = Math.max(0, width + own - inside);
      const aside = Math.abs(block.low + block.high) * TREE.cost.aside;
      const cost = block.height + width * TREE.cost.width + aside + over * TREE.cost.over;
      if (!chosen || (over === 0) > (chosen.over === 0) || ((over === 0) === (chosen.over === 0) && cost < chosen.cost))
        chosen = { block, cost, over };
    }
  }

  const { block } = chosen;
  const puts = block.puts();
  const span = (block.high - block.low) * pitch + own;
  const { least, columns, beside } = TREE.goal;
  const width = Math.max(span, least) + TREE.edge * 2;
  const room = width > readable ? viewportWidth - beside * 2 : Infinity;
  const goal = Math.round(Math.max(least, Math.min(span, (columns - 1) * pitch + own, room)));
  const foot = sizes.goal(goal).height;
  const floor = TREE.top + block.height;
  const middle = width / 2 - ((block.low + block.high) / 2) * pitch;
  const center = new Map(puts.map((put) => [put.id, Math.round(middle + put.column * pitch)]));
  const boxes = new Map<TreeId, TreeBox>();
  for (const { id, up } of puts) {
    const { height } = size.get(id)!;
    boxes.set(id, { x: center.get(id)! - own / 2, y: Math.round(floor - up - height), width: own, height });
  }
  // (under the main line, as far as the tree reaches there)
  const left = Math.max(TREE.edge, Math.min(width - TREE.edge - goal, center.get("goal")! - goal / 2));
  boxes.set("goal", { x: Math.round(left), y: Math.round(floor), width: goal, height: foot });

  const lines = puts.flatMap((put): TreeLine[] => {
    const { next } = graph.get(put.id)!;
    if (next === null) return [];
    const from = { ...boxes.get(put.id)!, center: center.get(put.id)! };
    const to = { y: boxes.get(next)!.y, center: center.get(next)! };
    return [{ from: put.id, to: next, path: pathOf(put, from, to, floor) }];
  });
  return { width, height: Math.round(floor) + foot + TREE.bottom, boxes, lines };
}

function pathOf(put: Put, from: TreeBox & { center: number }, to: { y: number; center: number }, floor: number) {
  const { corner } = TREE;
  const foot = from.y + from.height;
  const side = Math.sign(to.center - from.center);
  const into = (y: number) => `H${to.center - side * corner}Q${to.center} ${y} ${to.center} ${y + corner}V${to.y}`;
  if (put.beside) {
    const y = Math.round(from.y + from.height / 2);
    return `M${side > 0 ? from.x + from.width : from.x} ${y}${into(y)}`;
  }
  if (put.join === undefined) return `M${to.center} ${foot}V${to.y}`;
  const y = Math.round(floor - put.join);
  return `M${from.center} ${foot}V${y - corner}Q${from.center} ${y} ${from.center + side * corner} ${y}${into(y)}`;
}
