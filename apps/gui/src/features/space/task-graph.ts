// Which task leads to which, as a tree that ends at the goal: every unfinished task has one line, to the task after it
// that is furthest from the goal. What else a task waits for is only counted here, and shown when somebody picks it.
// Finished tasks are not in it: only the goal says how many they are.
import type { Job } from "./model";

/** A task by its number, or the goal. */
export type TreeId = number | "goal";

export interface TreeNode {
  id: TreeId;
  job?: Job;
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

export type Needs = Map<TreeId, TreeId[]>;

const LIVE: ReadonlySet<Job["state"]> = new Set<Job["state"]>(["ask", "bad", "question", "run", "handed"]);

/** Somebody is on it, or was stopped on it. */
export const isLive = (job: Pick<Job, "state">): boolean => LIVE.has(job.state);

/** Leaves out links to tasks that are gone, and the link that closes a ring. */
export function withoutRings(needs: Needs): Needs {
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

export function neededBy(needs: Needs): Needs {
  const up: Needs = new Map([...needs.keys()].map((id) => [id, []]));
  for (const [id, list] of needs) for (const need of list) up.get(need)!.push(id);
  return up;
}

/** How many tasks lie between each and the goal, on the longest way. */
export function distances(up: Needs): (id: TreeId) => number {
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

/** Without the links that another one already says. */
export function reduced(needs: Needs): Needs {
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

/** Without some tasks (the finished ones): what one of them needed is needed by the task after it. */
export function without(needs: Needs, done: ReadonlySet<TreeId>): Needs {
  const known = new Map<TreeId, TreeId[]>();
  const open = (id: TreeId): TreeId[] => {
    const seen = known.get(id);
    if (seen) return seen;
    const list = [...new Set(needs.get(id)!.flatMap((need) => (done.has(need) ? open(need) : [need])))];
    known.set(id, list);
    return list;
  };
  return new Map([...needs.keys()].filter((id) => !done.has(id)).map((id) => [id, open(id)]));
}

export function taskGraph(jobs: readonly Job[]): TaskGraph {
  const all = withoutRings(new Map<TreeId, TreeId[]>(jobs.map((job) => [job.id, job.after])));
  const needs = without(all, new Set(jobs.filter((job) => job.state === "done").map((job) => job.id)));
  const last = [...neededBy(needs)].filter(([, list]) => list.length === 0).map(([id]) => id);
  needs.set("goal", last);
  return treeOf(reduced(needs), new Map(jobs.map((job) => [job.id, job])));
}

function treeOf(needs: Needs, jobs: ReadonlyMap<TreeId, Job>): TaskGraph {
  const up = neededBy(needs);
  const way = distances(up);
  const nodes = new Map<TreeId, TreeNode>();
  for (const [id, list] of needs) {
    nodes.set(id, { id, job: jobs.get(id), needs: list, next: null, kids: [], more: 0 });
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
  for (const node of nodes.values()) {
    node.kids.sort((a, b) => sizes.get(b)! - sizes.get(a)!);
    node.more = node.needs.filter((id) => nodes.get(id)!.next !== node.id).length;
  }
  return nodes;
}
