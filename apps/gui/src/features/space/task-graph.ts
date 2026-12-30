// Which task leads to which, as a tree that ends at the goal: every task has one line, to the task after it that is
// furthest from the goal. What else a task waits for is only counted here, and shown when somebody picks it. Finished
// work that leads to the same task is one stop, until somebody opens it.
import type { Job } from "./model";

/** A task by its number, finished work by the lowest number in it, or the goal. */
export type TreeId = number | `f${number}` | "goal";

export interface TreeNode {
  id: TreeId;
  job?: Job;
  /** Only of finished work in one stop: the tasks in it. */
  fold?: { ids: number[]; open: boolean };
  /** What it waits for, without what one of those already waits for. */
  needs: TreeId[];
  /** Where its line goes; `null` only for the goal. */
  next: TreeId | null;
  /** Whose lines come to it, the one with most tasks behind it first. */
  kids: TreeId[];
  /** Unfinished tasks it waits for whose lines go somewhere else. */
  more: number;
}

export type TaskGraph = ReadonlyMap<TreeId, TreeNode>;

type Needs = Map<TreeId, TreeId[]>;

/** From this many on, finished tasks that belong together are one stop. */
const FOLD_FROM = 2;

/** Leaves out links to tasks that are gone, and the link that closes a ring. */
function withoutRings(needs: Needs): Needs {
  const out: Needs = new Map();
  const above = new Set<TreeId>();
  const visit = (id: TreeId) => {
    if (out.has(id)) return;
    const kept: TreeId[] = [];
    out.set(id, kept);
    above.add(id);
    for (const need of new Set(needs.get(id))) {
      if (!needs.has(need) || above.has(need)) continue;
      visit(need);
      kept.push(need);
    }
    above.delete(id);
  };
  for (const id of needs.keys()) visit(id);
  return out;
}

function neededBy(needs: Needs): Needs {
  const up: Needs = new Map([...needs.keys()].map((id) => [id, []]));
  for (const [id, list] of needs) for (const need of list) up.get(need)!.push(id);
  return up;
}

/** How many tasks lie between each and the goal, on the longest way. */
function distances(up: Needs): (id: TreeId) => number {
  const known = new Map<TreeId, number>();
  const way = (id: TreeId): number => {
    const seen = known.get(id);
    if (seen !== undefined) return seen;
    const far = Math.max(0, ...up.get(id)!.map((next) => 1 + way(next)));
    known.set(id, far);
    return far;
  };
  return way;
}

/** Finished tasks that lead into each other, or to the same unfinished one. */
function finishedPieces(jobs: readonly Job[], needs: Needs): number[][] {
  const done = jobs.filter((job) => job.state === "done").map((job) => job.id);
  const root = new Map(done.map((id) => [id, id]));
  const find = (id: number): number => {
    let at = id;
    while (root.get(at) !== at) at = root.get(at)!;
    return at;
  };
  for (const id of done)
    for (const need of needs.get(id)!) if (typeof need === "number" && root.has(need)) root.set(find(need), find(id));
  const pieces = () => {
    const out = new Map<number, number[]>();
    for (const id of done) out.set(find(id), [...(out.get(find(id)) ?? []), id]);
    return out;
  };

  const up = neededBy(needs);
  const way = distances(up);
  const leads = new Map<TreeId, number>();
  for (const [piece, ids] of pieces()) {
    const after = ids.flatMap((id) => up.get(id)!).filter((id) => typeof id !== "number" || !root.has(id));
    const to = after.sort((a, b) => way(b) - way(a))[0] ?? "goal";
    if (leads.has(to)) root.set(piece, leads.get(to)!);
    else leads.set(to, piece);
  }
  return [...pieces().values()];
}

/** Without the links that another one already says. */
function reduced(needs: Needs): Needs {
  const known = new Map<TreeId, Set<TreeId>>();
  const behind = (id: TreeId): Set<TreeId> => {
    const seen = known.get(id);
    if (seen) return seen;
    const all = new Set<TreeId>();
    known.set(id, all);
    for (const need of needs.get(id)!) {
      all.add(need);
      for (const further of behind(need)) all.add(further);
    }
    return all;
  };
  return new Map(
    [...needs].map(([id, list]) => [id, list.filter((need) => !list.some((o) => o !== need && behind(o).has(need)))]),
  );
}

/** `open`: finished tasks somebody wants to see; the stop with one of them shows all of its tasks. */
export function taskGraph(jobs: readonly Job[], open: ReadonlySet<number> = new Set()): TaskGraph {
  const plain = withoutRings(new Map<TreeId, TreeId[]>(jobs.map((job) => [job.id, job.after])));
  const folds = new Map<TreeId, NonNullable<TreeNode["fold"]>>();
  const stop = new Map<TreeId, TreeId>();
  for (const ids of finishedPieces(jobs, plain)) {
    if (ids.length < FOLD_FROM) continue;
    const id: TreeId = `f${Math.min(...ids)}`;
    folds.set(id, { ids, open: ids.some((one) => open.has(one)) });
    for (const one of ids) stop.set(one, id);
  }

  const needs: Needs = new Map();
  for (const [id, fold] of folds) {
    const inside = new Set<TreeId>(fold.ids);
    const used = new Set(fold.ids.flatMap((one) => plain.get(one)!));
    const outside = [...used].filter((need) => !inside.has(need)).map((need) => stop.get(need) ?? need);
    needs.set(id, fold.open ? fold.ids.filter((one) => !used.has(one)) : outside);
  }
  for (const [id, list] of plain) {
    const own = stop.get(id);
    if (own === undefined || folds.get(own)!.open)
      needs.set(
        id,
        list.map((need) => (stop.get(need) === own ? need : (stop.get(need) ?? need))),
      );
  }

  const free = withoutRings(needs);
  const up = neededBy(free);
  free.set(
    "goal",
    [...up].filter(([, list]) => list.length === 0).map(([id]) => id),
  );
  return treeOf(reduced(free), new Map(jobs.map((job) => [job.id, job])), folds);
}

function treeOf(
  needs: Needs,
  jobs: ReadonlyMap<TreeId, Job>,
  folds: ReadonlyMap<TreeId, NonNullable<TreeNode["fold"]>>,
): TaskGraph {
  const up = neededBy(needs);
  const way = distances(up);
  const nodes = new Map<TreeId, TreeNode>();
  for (const [id, list] of needs) {
    const own = { job: jobs.get(id), fold: folds.get(id) };
    nodes.set(id, { id, ...own, needs: list, next: null, kids: [], more: 0 });
  }
  const ids = [...needs.keys()].filter((id) => id !== "goal");
  for (const id of ids.sort((a, b) => way(a) - way(b) || up.get(a)!.length - up.get(b)!.length)) {
    const next = [...up.get(id)!].sort(
      (a, b) => way(b) - way(a) || nodes.get(a)!.kids.length - nodes.get(b)!.kids.length,
    )[0];
    nodes.get(id)!.next = next;
    nodes.get(next)!.kids.push(id);
  }

  const sizes = new Map<TreeId, number>();
  const count = (id: TreeId): number => {
    const size = 1 + nodes.get(id)!.kids.reduce<number>((sum, kid) => sum + count(kid), 0);
    sizes.set(id, size);
    return size;
  };
  count("goal");
  const isDone = ({ job, fold }: TreeNode) => fold !== undefined || job?.state === "done";
  for (const node of nodes.values()) {
    node.kids.sort((a, b) => sizes.get(b)! - sizes.get(a)!);
    node.more = node.needs.map((id) => nodes.get(id)!).filter((need) => need.next !== node.id && !isDone(need)).length;
  }
  return nodes;
}
