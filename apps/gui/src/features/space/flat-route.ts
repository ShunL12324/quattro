import type { Job } from "./model";

interface TaskRow {
  kind: "task";
  key: string;
  job: Job;
  earlierIds?: number[];
}

interface BranchRow {
  kind: "branch";
  key: string;
  title: string;
  ids: number[];
  folded: boolean;
}

export type FlatRow = TaskRow | BranchRow;

export interface FlatEdge {
  /** Indexes of the visible tasks at the ends of this dependency. */
  from: number;
  to: number;
  done: boolean;
}

interface TaskNode {
  job: Job;
  parents: TaskNode[];
  children: TaskNode[];
}

export interface RouteArea {
  key: string;
  kind: "linked" | "standalone";
  done: boolean;
  ids: number[];
  headerIndex: number | null;
  members: number[];
}

function visibleGraph(jobs: readonly Job[], current: boolean) {
  const open = jobs.filter((job) => job.state !== "done");
  const included = current && open.length ? new Set(open.flatMap((job) => [job.id, ...job.after])) : null;
  const nodes = new Map<number, TaskNode>();
  for (const job of [...jobs].sort((a, b) => a.id - b.id)) {
    if (!included || included.has(job.id)) nodes.set(job.id, { job, parents: [], children: [] });
  }
  for (const node of nodes.values()) {
    for (const id of new Set(node.job.after)) {
      const parent = nodes.get(id);
      if (!parent || parent === node) continue;
      node.parents.push(parent);
      parent.children.push(node);
    }
  }
  return nodes;
}

/** Preserve stable topological order. Legacy cycles keep all their members and their real edges. */
function ordered(nodes: Map<number, TaskNode>) {
  const waiting = new Map([...nodes.values()].map((n) => [n, n.parents.length]));
  const ready = [...nodes.values()].filter((n) => !n.parents.length);
  for (let i = 0; i < ready.length; i++) {
    const node = ready[i];
    waiting.delete(node);
    for (const child of node.children) {
      const remaining = waiting.get(child)! - 1;
      waiting.set(child, remaining);
      if (remaining === 0) ready.push(child);
    }
  }
  return ready.concat([...waiting.keys()]);
}

function components(nodes: Map<number, TaskNode>) {
  const seen = new Set<TaskNode>();
  const index = new Map(ordered(nodes).map((n, i) => [n, i]));
  const groups: TaskNode[][] = [];
  const looseDone: TaskNode[] = [],
    looseOpen: TaskNode[] = [];
  for (const node of nodes.values()) {
    if (!node.children.length && !node.parents.length) {
      (node.job.state === "done" ? looseDone : looseOpen).push(node);
      continue;
    }
    if (seen.has(node)) continue;
    const group = [node];
    seen.add(node);
    for (let i = 0; i < group.length; i++) {
      for (const other of [...group[i].parents, ...group[i].children]) {
        if (seen.has(other)) continue;
        seen.add(other);
        group.push(other);
      }
    }
    groups.push(group.sort((a, b) => index.get(a)! - index.get(b)!));
  }
  return [
    ...groups.map((members) => ({ members, kind: "linked" as const })),
    ...[looseDone, looseOpen].filter((g) => g.length).map((members) => ({ members, kind: "standalone" as const })),
  ]
    .map((g) => ({
      ...g,
      done: g.members.every((n) => n.job.state === "done"),
      last: g.members.reduce((max, n) => Math.max(max, n.job.id), -Infinity),
    }))
    .sort((a, b) => Number(b.done) - Number(a.done) || a.kind.localeCompare(b.kind) || a.last - b.last);
}

export function flatRoute(
  jobs: readonly Job[],
  overrides: ReadonlyMap<string, boolean> = new Map(),
  view: "history" | "current" = "history",
) {
  const graph = visibleGraph(jobs, view === "current");
  const known = new Set(jobs.map((j) => j.id));
  const rows: FlatRow[] = [],
    edges: FlatEdge[] = [],
    areas: RouteArea[] = [];
  const positions = new Map<TaskNode, number>();
  for (const { members, kind, done } of components(graph)) {
    const ids = members.map((n) => n.job.id);
    const first = ids.reduce((a, b) => Math.min(a, b));
    const key = kind === "linked" ? `branch:${first}` : `standalone:${done ? "done" : "open"}`;
    const area: RouteArea = { key, kind, done, ids, headerIndex: null, members: [] };
    areas.push(area);
    if (done) {
      area.headerIndex = rows.length;
      const folded = overrides.get(key) ?? false;
      const part = members[0].job.part;
      const title = part && members.every((n) => n.job.part === part) ? part : members[0].job.title;
      rows.push({ kind: "branch", key, title, ids, folded });
      if (folded) continue;
    }
    for (const node of members) {
      const { job } = node;
      positions.set(node, rows.length);
      area.members.push(rows.length);
      const earlierIds = [...new Set(job.after)].filter((id) => known.has(id) && !graph.has(id));
      rows.push({ kind: "task", key: `task:${job.id}`, job, ...(earlierIds.length ? { earlierIds } : {}) });
    }
  }
  for (const [node, to] of positions) {
    for (const parent of node.parents)
      edges.push({ from: positions.get(parent)!, to, done: parent.job.state === "done" });
  }
  return { rows, edges, areas };
}
