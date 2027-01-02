// Which tasks stand side by side and which below others, and which line goes where: from the tasks and what each needs,
// without any size.
import type { MapTask, TaskState } from "./contract";

/** A task by its number, the line that the finished ones are folded to, or the goal. */
export type NodeId = number | "done" | "goal";
export interface Rank {
  kind: "done" | "open";
  ids: number[];
}
interface PlanLink {
  from: NodeId;
  to: NodeId;
  /** Between finished tasks: quieter. */
  past: boolean;
}
export interface Plan {
  /** From the top to the bottom, without the folded line and the goal. */
  ranks: Rank[];
  links: PlanLink[];
  /** How many finished ones there are, shown or not. */
  done: number;
}

/** More than so many side by side stand in two rows: nobody finds their way along them any more. */
const MOST = 8;
const FIRST: Record<TaskState, number> = { waiting: 0, failed: 1, stuck: 2, running: 3, later: 4, done: 5 };

/** What every task needs, in an order in which it comes after all of that. A circle is cut where it is found. */
function sorted(tasks: readonly MapTask[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const needs = new Map<number, number[]>();
  const order: MapTask[] = [];
  const open = new Set<number>();
  const visit = (task: MapTask) => {
    if (needs.has(task.id) || open.has(task.id)) return;
    open.add(task.id);
    const before = [...new Set(task.after)].filter((id) => id !== task.id && byId.has(id));
    for (const id of before) visit(byId.get(id)!);
    needs.set(
      task.id,
      before.filter((id) => needs.has(id)),
    );
    open.delete(task.id);
    order.push(task);
  };
  for (const task of [...tasks].sort((a, b) => a.id - b.id)) visit(task);
  return { needs, order };
}

/** Without what one of the others already needs: a line is drawn once. */
function reduced(needs: Map<number, number[]>, order: readonly MapTask[]) {
  const all = new Map<number, Set<number>>();
  for (const { id } of order) all.set(id, new Set(needs.get(id)!.flatMap((n) => [n, ...all.get(n)!])));
  return new Map(
    order.map(({ id }) => {
      const own = needs.get(id)!;
      return [id, own.filter((n) => !own.some((m) => m !== n && all.get(m)!.has(n)))];
    }),
  );
}

/** Each task in the first rank that has room, below all it needs; who comes first in `tasks` is first to choose. What has
 *  not begun and needs nothing that is shown comes after all that has. */
function inRanks(tasks: readonly MapTask[], needs: ReadonlyMap<number, number[]>): number[][] {
  const ranks: number[][] = [];
  const at = new Map<number, number>();
  const here = new Map(tasks.map((task) => [task.id, task]));
  let begun = -1;
  const put = ({ id, state }: MapTask) => {
    if (at.has(id)) return;
    const own = needs.get(id)!.filter((n) => here.has(n));
    for (const n of own) put(here.get(n)!);
    const alone = !own.length && state === "later";
    let rank = alone ? begun + 1 : 1 + Math.max(-1, ...own.map((n) => at.get(n)!));
    while ((ranks[rank]?.length ?? 0) >= MOST) rank++;
    while (ranks.length <= rank) ranks.push([]);
    ranks[rank].push(id);
    at.set(id, rank);
    if (state !== "later") begun = Math.max(begun, rank);
  };
  tasks.forEach(put);
  return ranks;
}

export function planOf(tasks: readonly MapTask[], goal: boolean, unfolded: boolean): Plan {
  const { needs: every, order } = sorted(tasks);
  const needs = reduced(every, order);
  const done = order.filter((t) => t.state === "done");
  // (the urgent ones first, each still after what it needs)
  const open = order.filter((t) => t.state !== "done").sort((a, b) => FIRST[a.state] - FIRST[b.state]);
  const ranks: Rank[] = [
    ...(unfolded ? inRanks(done, needs) : []).map((ids) => ({ kind: "done", ids }) as const),
    ...inRanks(open, needs).map((ids) => ({ kind: "open", ids }) as const),
  ];
  return { ranks, links: linksOf(ranks, needs, done.length > 0 && !unfolded, goal), done: done.length };
}

function linksOf(
  ranks: readonly Rank[],
  needs: ReadonlyMap<number, number[]>,
  folded: boolean,
  goal: boolean,
): PlanLink[] {
  const links: PlanLink[] = [];
  const rankOf = new Map(ranks.flatMap(({ ids }, i) => ids.map((id) => [id, i] as const)));
  const link = (from: NodeId, to: NodeId, past = false) => links.push({ from, to, past });
  const first = ranks.findIndex(({ kind }) => kind === "open");
  for (const [i, { ids, kind }] of ranks.entries())
    for (const id of ids) {
      // (somebody began before what they need was finished: no line goes upwards)
      const before = needs.get(id)!.filter((n) => (rankOf.get(n) ?? i) < i);
      const open = before.filter((n) => ranks[rankOf.get(n)!].kind === "open");
      // (what was finished long ago leads only to what came next: lines through the whole map tell nobody anything)
      if (kind === "done") for (const n of before) link(n, id, true);
      else if (open.length) for (const n of open) link(n, id);
      else if (i === first && folded) link("done", id);
      else if (i === first) for (const n of before) link(n, id);
    }
  if (!goal) return links;
  // Only what nobody waits for leads to the goal.
  const last = ranks.filter(({ kind }) => kind === "open" || first < 0).flatMap(({ ids }) => ids);
  const awaited = new Set(last.flatMap((id) => needs.get(id)!));
  for (const id of last) if (!awaited.has(id)) link(id, "goal");
  if (!ranks.length && folded) link("done", "goal");
  return links;
}
