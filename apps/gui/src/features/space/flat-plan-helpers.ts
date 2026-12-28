import { figureFor } from "../../design/figures";
import type { canvasLayout } from "./canvas-layout";
import type { FlatEdge } from "./flat-route";
import { type Job, type Now, personKey, type Zone } from "./model";

export type JobKind = "ask" | "bad" | "run" | "handed" | "ready" | "wait" | "done";

export type CanvasNode = ReturnType<typeof canvasLayout>["nodes"][number];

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

/** Live 3D characters appear on tasks actively worked, asking, or blocked with an owner. */
export function showsHead(kind: JobKind, who: string): boolean {
  return Boolean(who) && (kind === "ask" || kind === "bad" || kind === "run");
}

/** Resting owners on empty or all-done threads stay visible quietly; active unlinked people belong to MemberList. */
export function restingPeople(zone: Zone): Zone["people"] {
  const restingThread = zone.steps.length === 0 || (zone.total > 0 && zone.done === zone.total);
  if (!restingThread) return [];
  const stepIds = new Set(zone.steps.map((s) => s.id));
  return zone.people.filter((p) => p.one.does === "free" && (p.at === null || !stepIds.has(p.at)));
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

/** Urgent thread header counts (questions waiting for you, blocked/failed tasks). */
export function urgentCounts(zone: Zone): { asks: number; blocked: number } {
  let asks = 0;
  let blocked = 0;
  for (const step of zone.steps) {
    if (step.state === "ask") asks++;
    else if (step.state === "bad") blocked++;
  }
  if (asks === 0 && zone.held?.is === "ask") asks = 1;
  if (blocked === 0 && (zone.held?.is === "bad" || zone.held?.is === "failed")) blocked = 1;
  return { asks, blocked };
}

/** All reachable upstream and downstream nodes and edges from a selected node (cycle-safe). */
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
