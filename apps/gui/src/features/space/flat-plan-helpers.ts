import { figureFor } from "../../design/figures";
import type { Group } from "../../lib/api";
import { type Job, type Now, personKey, type Zone } from "./model";

export type JobKind = "ask" | "bad" | "question" | "run" | "handed" | "ready" | "wait" | "done";

/** Semantic visual state of a task on the flat plan. */
export function jobKind(job: Job, byId: ReadonlyMap<number, Job>): JobKind {
  if (job.state !== "") return job.state;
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

/** The first step that is still open; -1 when there is none. */
function currentStep(job: Job): number {
  return job.checkpoints?.findIndex((c) => !c.done) ?? -1;
}

/** What the map says below a task's state: why it stands still, or the step it is at. */
function stepText(job: Job, title: string): string {
  if (job.member === "broke" || job.state === "ask" || job.state === "bad" || job.state === "question")
    return job.says === title ? "" : job.says;
  if (job.state !== "run") return "";
  return job.checkpoints?.[currentStep(job)]?.text ?? "";
}

/** What the task map says below a task's state: why it stands still, or what it asks. How far it is stands there as points. */
export function nodeWords(job: Job, title: string): string {
  return job.state === "run" && job.member !== "broke" ? "" : stepText(job, title);
}

/** From below to above: where lines meet, the one that matters most is seen. */
const ORDER: Record<JobKind, number> = { wait: 0, ready: 0, done: 1, run: 2, handed: 2, bad: 3, question: 4, ask: 5 };

export const lineOrder = (a: { kind: JobKind }, b: { kind: JobKind }): number => ORDER[a.kind] - ORDER[b.kind];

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
  // (not every question has a place on the map: those of the Main thread that name no task have none)
  if (zone.held?.is === "ask") asks = Math.max(asks, zone.held.more + 1);
  return { asks, blocked, running, firstAskId, firstBadId, firstRunId };
}
