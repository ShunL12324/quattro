import { figureFor } from "../../design/figures";
import type { Group } from "../../lib/api";
import type { canvasLayout } from "./canvas-layout";
import type { FlatEdge } from "./flat-route";
import { type Job, type Now, personKey, type Zone } from "./model";

export type JobKind = "ask" | "bad" | "run" | "handed" | "ready" | "wait" | "done";

export type CanvasNode = ReturnType<typeof canvasLayout>["nodes"][number];
export type CanvasArea = ReturnType<typeof canvasLayout>["areas"][number];

/** Semantic visual state of a task on the flat plan. */
export function jobKind(job: Job, byId: ReadonlyMap<number, Job>): JobKind {
  if (job.state === "done") return "done";
  if (job.state === "ask") return "ask";
  if (job.state === "bad") return "bad";
  if (job.state === "run") return "run";
  if (job.state === "handed") return "handed";
  const hasOpenDep = job.after.some((id) => {
    const dep = byId.get(id);
    return dep !== undefined && dep.state !== "done";
  });
  return hasOpenDep ? "wait" : "ready";
}

/** Titles of unfinished prerequisites that this task currently waits on. */
export function waitingNames(job: Job, byId: ReadonlyMap<number, Job>): string[] {
  const out: string[] = [];
  for (const id of job.after) {
    const dep = byId.get(id);
    if (dep && dep.state !== "done") out.push(dep.title || `#${dep.id}`);
  }
  return out;
}

/** Checkpoint completion ratio, if the task defines checkpoints. */
export function checkpointCount(job: Job): { done: number; total: number } | null {
  const list = job.checkpoints;
  if (!list?.length) return null;
  return { done: list.filter((c) => c.done).length, total: list.length };
}

/** Resolve a member's 3D portrait form for a task or person name. */
export function figureForName(zone: Zone, name: string, cardId?: number): string {
  if (cardId !== undefined) {
    const at = zone.people.find((p) => p.at === cardId);
    if (at) return at.one.figure;
  }
  const byName = zone.people.find((p) => p.one.name === name);
  if (byName) return byName.one.figure;
  return name ? figureFor(name) : "";
}

/** Open tasks with an owner render a 3D actor (still for waiting/ready/handed, animated for active work/ask/bad). */
export function showsHead(kind: JobKind, who: string): boolean {
  return Boolean(who) && kind !== "done";
}

/** Resolve the thread's actual owner from the group record (never fabricated) and whether they are confirmed resting. */
export function threadOwnerState(zone: Zone, groups: readonly Group[]): { owner: string; resting: boolean } {
  const group = groups.find((g) => g.id === zone.id);
  const owner = group?.work?.owner ?? "";
  if (!owner) return { owner: "", resting: false };
  const person = zone.people.find((p) => p.one.name === owner);
  return { owner, resting: person?.one.does === "free" };
}

/** Live activity belongs only to the task where that owner currently sits (`zone.people.at === job.id`). */
export function activityForJob(zone: Zone, job: Job, now: Readonly<Record<string, Now>>): Now | undefined {
  if (!job.who) return undefined;
  const atHere = zone.people.some((p) => p.one.name === job.who && p.at === job.id);
  return atHere ? now[personKey(zone.id, job.who)] : undefined;
}

/** Readable title for a task or off-card question. */
export function stepHeading(job: Job, fallback: string): string {
  return job.title || job.says || fallback;
}

/** Exact note text shown on an open task card (shared between layout measurement and rendering). */
export function cardNoteText(
  kind: JobKind,
  job: Job,
  waits: readonly string[],
  now: Now | undefined,
  formatWaits: { one: (name: string) => string; more: (name: string, count: number) => string },
): string {
  if (kind === "ask" || kind === "bad") return job.says || now?.words || "";
  if (kind === "wait" && waits.length > 0) {
    if (waits.length === 1) return formatWaits.one(waits[0]);
    return formatWaits.more(waits[0], waits.length - 1);
  }
  if (kind === "run") return now?.words || job.outcome || "";
  return job.outcome || "";
}

/** Header action counts and first target task ID for ask, blocked, and working states. */
export function headerCounts(zone: Zone): {
  asks: number;
  blocked: number;
  running: number;
  firstAskId: number | null;
  firstBadId: number | null;
  firstRunId: number | null;
} {
  let asks = 0;
  let blocked = 0;
  let running = 0;
  let firstAskId: number | null = null;
  let firstBadId: number | null = null;
  let firstRunId: number | null = null;
  for (const step of zone.steps) {
    if (step.state === "ask") {
      asks++;
      if (firstAskId === null) firstAskId = step.id;
    } else if (step.state === "bad") {
      blocked++;
      if (firstBadId === null) firstBadId = step.id;
    } else if (step.state === "run") {
      running++;
      if (firstRunId === null) firstRunId = step.id;
    }
  }
  if (asks === 0 && zone.held?.is === "ask") asks = 1;
  return { asks, blocked, running, firstAskId, firstBadId, firstRunId };
}

/** Count of real completed tasks (excludes synthetic negative-ID off-card questions). */
export function completedTaskCount(zone: Zone): number {
  let count = 0;
  for (const step of zone.steps) {
    if (step.id > 0 && step.state === "done") count++;
  }
  return count;
}

/** All reachable upstream and downstream nodes and edges from a focused node (cycle-safe, path-only). */
export function relatedGraph(
  edges: readonly FlatEdge[],
  selectedIndex: number,
): { nodes: Set<number>; edges: Set<string> } {
  const nodes = new Set<number>();
  const litEdges = new Set<string>();
  if (selectedIndex < 0) return { nodes, edges: litEdges };

  const walk = (direction: "up" | "down") => {
    const visited = new Set<number>([selectedIndex]);
    const queue = [selectedIndex];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const edge of edges) {
        const hit = direction === "up" ? edge.to === curr : edge.from === curr;
        if (!hit) continue;
        litEdges.add(`${edge.from}:${edge.to}`);
        const next = direction === "up" ? edge.from : edge.to;
        if (!visited.has(next)) {
          visited.add(next);
          nodes.add(next);
          queue.push(next);
        }
      }
    }
  };

  walk("up");
  walk("down");
  return { nodes, edges: litEdges };
}

const FOCUS_RANK: Record<JobKind, number> = {
  ask: 0,
  bad: 1,
  run: 2,
  handed: 3,
  ready: 4,
  wait: 5,
  done: 6,
};

/** Highest-priority visible node for initial framing when a large map cannot fit at once. */
export function initialFocusBox(
  nodes: readonly CanvasNode[],
  byId: ReadonlyMap<number, Job>,
): { x: number; y: number; width: number; height: number } | null {
  let best: CanvasNode | null = null;
  let bestRank = Infinity;
  for (const node of nodes) {
    if (node.row.kind !== "task") continue;
    const rank = FOCUS_RANK[jobKind(node.row.job, byId)];
    if (rank < bestRank) {
      bestRank = rank;
      best = node;
    }
  }
  return best ? { x: best.x, y: best.y, width: best.width, height: best.height } : null;
}

/** Summary title for a folded linked group: prefers explicit shared part name, else the final task's title. */
export function foldedGroupTitle(ids: readonly number[], rowTitle: string, byId: ReadonlyMap<number, Job>): string {
  if (!ids.length) return rowTitle;
  const first = byId.get(ids[0]);
  if (first?.part && rowTitle === first.part) return rowTitle;
  let lastId = ids[0];
  for (const id of ids) if (id > lastId) lastId = id;
  return byId.get(lastId)?.title || rowTitle;
}
