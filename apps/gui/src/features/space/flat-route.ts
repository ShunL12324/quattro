import type { Job } from "./model";

interface TaskRow {
  kind: "task";
  key: string;
  job: Job;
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
  /** Endpoints are indexes in the visible rows, including branch headers. */
  from: number;
  to: number;
  lane: number;
  done: boolean;
}

interface TaskNode {
  job: Job;
  before: number[];
  next: number[];
}

/** Put newly unblocked children beside their branch. Data refreshes keep the same order regardless of input order. */
function orderedNodes(jobs: readonly Job[]) {
  const nodes = new Map<number, TaskNode>();
  for (const job of [...jobs].sort((a, b) => a.id - b.id)) nodes.set(job.id, { job, before: [], next: [] });
  const ready: TaskNode[] = [];
  const pending = new Map<number, number>();
  for (const node of nodes.values()) {
    node.before = [...new Set(node.job.after)].filter((id) => id !== node.job.id && nodes.has(id));
    for (const id of node.before) nodes.get(id)!.next.push(node.job.id);
    pending.set(node.job.id, node.before.length);
    if (!node.before.length) ready.push(node);
  }
  ready.reverse();
  const order: TaskNode[] = [];
  while (ready.length) {
    const node = ready.pop()!;
    order.push(node);
    pending.delete(node.job.id);
    const children = node.next;
    for (let i = children.length - 1; i >= 0; i--) {
      const id = children[i];
      const remaining = pending.get(id)! - 1;
      pending.set(id, remaining);
      if (!remaining) ready.push(nodes.get(id)!);
    }
  }
  // Legacy or expanded parent dependencies can contain a cycle. Keep its tasks and explicit links visible.
  const sortable = order.length;
  for (const id of pending.keys()) order.push(nodes.get(id)!);
  return { order, sortable };
}

/** A fold has one entry. Every subsequent member follows only members inside it.
 *  This prevents a join from making a prerequisite of one independent branch look like a prerequisite of another. */
function completedBranches(order: TaskNode[], sortable: number) {
  const partSizes = new Map<string, number>();
  for (const { job } of order) if (job.part) partSizes.set(job.part, (partSizes.get(job.part) ?? 0) + 1);
  const groups = new Map<number, Pick<BranchRow, "ids" | "title">>();
  let i = 0;
  while (i < sortable) {
    const first = order[i++].job;
    if (first.id <= 0 || first.state !== "done") continue;
    const ids = new Set([first.id]);
    while (i < sortable) {
      const { job, before } = order[i];
      if (job.id <= 0 || job.state !== "done" || job.part !== first.part) break;
      if (!before.length || !before.every((id) => ids.has(id))) break;
      ids.add(job.id);
      i++;
    }
    if (ids.size > 1) {
      const title = first.part && partSizes.get(first.part) === ids.size ? first.part : first.title;
      groups.set(first.id, { ids: [...ids], title });
    }
  }
  return groups;
}

function visibleRows(order: TaskNode[], sortable: number, overrides: ReadonlyMap<string, boolean>) {
  const branches = completedBranches(order, sortable);
  const rows: FlatRow[] = [];
  const position = new Map<number, number>();
  const long = order.filter(({ job }) => job.id > 0).length > 8;
  for (const { job } of order) {
    if (position.has(job.id)) continue;
    const branch = branches.get(job.id);
    if (branch) {
      const key = `branch:${job.id}`;
      const folded = overrides.get(key) ?? long;
      const index = rows.length;
      rows.push({ kind: "branch", key, ...branch, folded });
      if (folded) {
        for (const id of branch.ids) position.set(id, index);
        continue;
      }
    }
    position.set(job.id, rows.length);
    rows.push({ kind: "task", key: `task:${job.id}`, job });
  }
  return { rows, position };
}

function visibleEdges(order: TaskNode[], position: Map<number, number>) {
  const edges = new Map<string, FlatEdge>();
  for (const { job, next } of order) {
    const from = position.get(job.id)!;
    for (const id of next) {
      const to = position.get(id)!;
      if (from !== to) edges.set(`${from}:${to}`, { from, to, lane: 0, done: job.state === "done" });
    }
  }
  return [...edges.values()];
}

/** A fork can share its starting rail, a join its ending rail. No overlapping independent rails share a lane. */
function assignLanes(edges: FlatEdge[]) {
  const outgoing = new Map<number, number>();
  const incoming = new Map<number, number>();
  for (const { from, to } of edges) {
    outgoing.set(from, (outgoing.get(from) ?? 0) + 1);
    incoming.set(to, (incoming.get(to) ?? 0) + 1);
  }
  const rails = new Map<string, { low: number; high: number; edges: FlatEdge[] }>();
  for (const edge of edges) {
    const { from, to } = edge;
    const key = outgoing.get(from)! >= incoming.get(to)! ? `from:${from}` : `to:${to}`;
    const rail = rails.get(key) ?? { low: Infinity, high: -Infinity, edges: [] };
    rail.low = Math.min(rail.low, from, to);
    rail.high = Math.max(rail.high, from, to);
    rail.edges.push(edge);
    rails.set(key, rail);
  }
  const ends: number[] = [];
  for (const rail of [...rails.values()].sort((a, b) => a.low - b.low || a.high - b.high)) {
    // One step may end a dependency and start the next on the same rail.
    const free = ends.findIndex((end) => end <= rail.low);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = rail.high;
    for (const edge of rail.edges) edge.lane = lane;
  }
  return ends.length;
}

export function flatRoute(jobs: readonly Job[], overrides: ReadonlyMap<string, boolean> = new Map()) {
  const { order, sortable } = orderedNodes(jobs);
  const { rows, position } = visibleRows(order, sortable, overrides);
  const edges = visibleEdges(order, position);
  return { rows, edges, lanes: assignLanes(edges) };
}

/** Measured row centers support wrapped labels and inline details. A rail always stays left of every task. */
export function flatPath(edge: FlatEdge, centers: readonly number[], nodeX: number, laneGap: number) {
  const start = centers[edge.from];
  const end = centers[edge.to];
  const x = nodeX - (edge.lane + 1) * laneGap;
  const radius = Math.min(4, (nodeX - x) / 2, Math.abs(end - start) / 2);
  const turn = radius * Math.sign(end - start);
  return `M${nodeX} ${start} H${x + radius} Q${x} ${start} ${x} ${start + turn} V${end - turn} Q${x} ${end} ${x + radius} ${end} H${nodeX}`;
}
