import { figureFor } from "../../design/figures";
import { type Job, type Now, personKey, type Zone } from "./model";

export type JobKind = "ask" | "bad" | "run" | "handed" | "ready" | "wait" | "done";

export interface RailMetrics {
  nodeX: number;
  laneGap: number;
  railWidth: number;
}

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

/** Small 3D heads appear only beside people actively working, asking, or blocked. */
export function showsHead(kind: JobKind, who: string): boolean {
  return Boolean(who) && (kind === "ask" || kind === "bad" || kind === "run");
}

/** Active people in the thread who are not tied to a visible task row (plus resting owner on empty/finished plans). */
export function unlinkedPeople(zone: Zone): Zone["people"] {
  const stepIds = new Set(zone.steps.map((s) => s.id));
  const allDone = zone.total > 0 && zone.done === zone.total;
  return zone.people.filter((p) => {
    const linked = p.at !== null && stepIds.has(p.at);
    if (linked) return false;
    return p.one.does !== "free" || zone.steps.length === 0 || allDone;
  });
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

/** Left dependency rail geometry that never clips even on many-lane plans. */
export function railMetrics(lanes: number, wide: boolean): RailMetrics {
  const baseGap = wide ? 10 : 8;
  const maxRail = wide ? 92 : 64;
  const padLeft = wide ? 12 : 10;
  const padRight = wide ? 14 : 10;
  const laneCount = Math.max(0, lanes);
  const laneGap =
    laneCount > 0 ? Math.min(baseGap, Math.max(4, Math.floor((maxRail - padLeft - padRight) / laneCount))) : baseGap;
  const nodeX = padLeft + Math.max(1, laneCount) * laneGap + 4;
  return { nodeX, laneGap, railWidth: nodeX + padRight };
}
