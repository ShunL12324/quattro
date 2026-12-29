// Pure state machine and visibility helpers for thread map focus, reading-position preservation,
// and the Show / Back-to-work pill (#card-1522).
import {
  isWorldRectInView,
  MIN_READABLE_FIT,
  validSize,
  type ViewportRect,
  type ViewportSize,
  type ViewportSpace,
  type ViewportTransform,
} from "./canvas-viewport-math";
import type { Job } from "./model";

export type MapViewMode = "current" | "history";

export type CanvasFocusPill = { kind: "new-task"; taskId: number; who: string } | { kind: "back-to-work" };

export interface FocusLayoutNode {
  x: number;
  y: number;
  width: number;
  height: number;
  row: { kind: "task"; job: Pick<Job, "id"> } | { kind: string };
}

export type PendingCameraAction =
  | { kind: "focus-task"; taskId: number | null; smooth: boolean; resetScale: boolean }
  | { kind: "reveal-task"; taskId: number; smooth: boolean; resetScale: boolean }
  | { kind: "view-reset"; useInitialFocus: boolean };

export interface FocusState {
  threadKey: string;
  view: MapViewMode;
  exploring: boolean;
  knownOpen: ReadonlyMap<number, boolean>;
  knownState: ReadonlyMap<number, Job["state"]>;
  hadOpenTasks: boolean;
  /** Newly arrived or reopened open task IDs not yet seen in the viewport, oldest -> newest. */
  unseenIds: number[];
  /** Pending camera command executed by useCanvasFocusLayout after layout.nodes commits. */
  pending: PendingCameraAction | null;
  pendingSeq: number;
  /** Sequence incremented whenever a live update arrives while reading so anchor preservation runs. */
  anchorSeq: number;
  /** Last selected task ID for detecting selection transitions. */
  lastSelectedId: number | null;
  /** Whether the user manually interacted after selecting lastSelectedId. */
  interactedSinceSelect: boolean;
  /** Set when the last open task finishes while watching current view. */
  finishedAll: { seq: number; ids: number[] } | null;
}

export interface FocusPropsInput {
  threadKey: string;
  jobs: readonly Job[];
  selectedTaskId: number | null;
}

const MAX_READABLE_SHOW_SCALE = 1.25;

export function isOpenJob(job: Pick<Job, "state">): boolean {
  return job.state !== "done";
}

function statePriority(state: Job["state"]): number {
  if (state === "ask") return 0;
  if (state === "bad") return 1;
  if (state === "run") return 2;
  if (state === "handed") return 3;
  if (state === "") return 4;
  return 5;
}

/** Highest-priority open task to frame when clicking Show / Back to work without a specific unseen task. */
export function pickUrgentOpenTaskId(jobs: readonly Job[]): number | null {
  let best: Job | null = null;
  for (const job of jobs) {
    if (!isOpenJob(job)) continue;
    if (!best || statePriority(job.state) < statePriority(best.state)) {
      best = job;
    }
  }
  return best?.id ?? null;
}

function buildJobMaps(jobs: readonly Job[]) {
  const knownOpen = new Map<number, boolean>();
  const knownState = new Map<number, Job["state"]>();
  for (const job of jobs) {
    knownOpen.set(job.id, isOpenJob(job));
    knownState.set(job.id, job.state);
  }
  return { knownOpen, knownState };
}

function sameJobMaps(
  prevState: ReadonlyMap<number, Job["state"]>,
  nextState: ReadonlyMap<number, Job["state"]>,
): boolean {
  if (prevState.size !== nextState.size) return false;
  for (const [id, st] of nextState) {
    if (prevState.get(id) !== st) return false;
  }
  return true;
}

export function initFocusState(
  threadKey: string,
  jobs: readonly Job[],
  selectedTaskId: number | null,
  prevPendingSeq = 0,
  prevFinishedSeq = 0,
): FocusState {
  const { knownOpen, knownState } = buildJobMaps(jobs);
  return {
    threadKey,
    view: "current",
    exploring: false,
    knownOpen,
    knownState,
    hadOpenTasks: jobs.some(isOpenJob),
    unseenIds: [],
    pending: null,
    pendingSeq: prevPendingSeq,
    anchorSeq: 0,
    lastSelectedId: selectedTaskId,
    interactedSinceSelect: false,
    finishedAll: prevFinishedSeq > 0 ? { seq: prevFinishedSeq, ids: [] } : null,
  };
}

function isInitialHydration(prevKnown: ReadonlyMap<number, boolean>, jobs: readonly Job[]): boolean {
  return prevKnown.size === 0 && jobs.length > 1 && jobs.some((job) => !isOpenJob(job));
}

function detectTransitions(prev: FocusState, jobs: readonly Job[]) {
  const newOpenIds: number[] = [];
  const newlyActiveIds: number[] = [];
  const justFinishedIds: number[] = [];

  for (const job of jobs) {
    const open = isOpenJob(job);
    const wasOpen = prev.knownOpen.get(job.id);
    const prevSt = prev.knownState.get(job.id);

    if (open && (wasOpen === undefined || wasOpen === false)) {
      newOpenIds.push(job.id);
    } else if (open && prevSt === "" && (job.state === "run" || job.state === "ask" || job.state === "bad")) {
      newlyActiveIds.push(job.id);
    } else if (!open && wasOpen === true) {
      justFinishedIds.push(job.id);
    }
  }
  return { newOpenIds, newlyActiveIds, justFinishedIds };
}

function mergeUnseenIds(
  prevUnseen: readonly number[],
  nextOpen: ReadonlyMap<number, boolean>,
  addIds: readonly number[],
): number[] {
  const next: number[] = [];
  const seen = new Set<number>();
  for (const id of prevUnseen) {
    if (nextOpen.get(id) === true && !seen.has(id)) {
      seen.add(id);
      next.push(id);
    }
  }
  for (const id of addIds) {
    if (nextOpen.get(id) === true && !seen.has(id)) {
      seen.add(id);
      next.push(id);
    }
  }
  return next;
}

function reconcileNewOpenTasks(
  prev: FocusState,
  base: FocusState,
  knownOpen: ReadonlyMap<number, boolean>,
  newOpenIds: readonly number[],
  hasOpen: boolean,
  reading: boolean,
): FocusState {
  if (reading) {
    // Preserve all finished tasks on screen if the thread was previously all-done while the user was reading.
    const keepHistory = !prev.hadOpenTasks && prev.view === "current";
    return {
      ...base,
      view: keepHistory ? "history" : prev.view,
      hadOpenTasks: hasOpen,
      unseenIds: mergeUnseenIds(prev.unseenIds, knownOpen, newOpenIds),
      anchorSeq: prev.anchorSeq + 1,
    };
  }
  const newestId = newOpenIds[newOpenIds.length - 1];
  return {
    ...base,
    view: "current",
    hadOpenTasks: hasOpen,
    unseenIds: [],
    pending: { kind: "focus-task", taskId: newestId, smooth: prev.hadOpenTasks, resetScale: !prev.hadOpenTasks },
    pendingSeq: prev.pendingSeq + 1,
  };
}

function reconcileFinishedAll(
  prev: FocusState,
  base: FocusState,
  justFinishedIds: number[],
  reading: boolean,
): FocusState {
  if (reading) {
    return { ...base, hadOpenTasks: false, unseenIds: [], anchorSeq: prev.anchorSeq + 1 };
  }
  const lastFinished = justFinishedIds.length > 0 ? justFinishedIds[justFinishedIds.length - 1] : null;
  const nextSeq = lastFinished !== null ? prev.pendingSeq + 1 : prev.pendingSeq;
  return {
    ...base,
    view: "current",
    hadOpenTasks: false,
    unseenIds: [],
    pending:
      lastFinished !== null ? { kind: "reveal-task", taskId: lastFinished, smooth: false, resetScale: true } : null,
    pendingSeq: nextSeq,
    finishedAll: { seq: (prev.finishedAll?.seq ?? 0) + 1, ids: justFinishedIds },
  };
}

/** Reconciles thread switches, live task arrivals/completions, and selection changes into the next focus state. */
export function reconcileFocusProps(prev: FocusState, input: FocusPropsInput): FocusState {
  const { threadKey, jobs, selectedTaskId } = input;
  if (threadKey !== prev.threadKey) {
    return initFocusState(threadKey, jobs, selectedTaskId, prev.pendingSeq, prev.finishedAll?.seq ?? 0);
  }

  const { knownOpen, knownState } = buildJobMaps(jobs);
  const jobsChanged = !sameJobMaps(prev.knownState, knownState);
  const selectedChanged = selectedTaskId !== prev.lastSelectedId;
  if (!jobsChanged && !selectedChanged) return prev;

  const base: FocusState = {
    ...prev,
    knownOpen,
    knownState,
    lastSelectedId: selectedTaskId,
    interactedSinceSelect: selectedChanged ? false : prev.interactedSinceSelect,
  };
  if (!jobsChanged) return base;

  const hasOpen = jobs.some(isOpenJob);
  if (isInitialHydration(prev.knownOpen, jobs)) {
    return { ...base, hadOpenTasks: hasOpen, unseenIds: [] };
  }

  const reading = prev.exploring || prev.view === "history" || selectedTaskId !== null;
  const { newOpenIds, newlyActiveIds, justFinishedIds } = detectTransitions(prev, jobs);
  if (newOpenIds.length > 0) return reconcileNewOpenTasks(prev, base, knownOpen, newOpenIds, hasOpen, reading);
  if (prev.hadOpenTasks && !hasOpen) return reconcileFinishedAll(prev, base, justFinishedIds, reading);

  const prunedUnseen = mergeUnseenIds(prev.unseenIds, knownOpen, []);
  if (!reading && newlyActiveIds.length > 0) {
    return {
      ...base,
      hadOpenTasks: hasOpen,
      unseenIds: prunedUnseen,
      pending: {
        kind: "focus-task",
        taskId: newlyActiveIds[newlyActiveIds.length - 1],
        smooth: true,
        resetScale: false,
      },
      pendingSeq: prev.pendingSeq + 1,
    };
  }

  return {
    ...base,
    hadOpenTasks: hasOpen,
    unseenIds: prunedUnseen,
    anchorSeq: reading ? prev.anchorSeq + 1 : prev.anchorSeq,
  };
}

function isTaskNode(node: FocusLayoutNode): node is FocusLayoutNode & { row: { kind: "task"; job: Pick<Job, "id"> } } {
  return node.row.kind === "task" && "job" in node.row;
}

/** Extracts world-space task card rects by stable task ID, ignoring branch/header nodes. */
export function extractTaskRects(nodes: readonly FocusLayoutNode[]): Map<number, ViewportRect> {
  const rects = new Map<number, ViewportRect>();
  for (const node of nodes) {
    if (!isTaskNode(node)) continue;
    rects.set(node.row.job.id, { x: node.x, y: node.y, width: node.width, height: node.height });
  }
  return rects;
}

/** Fallback world extent computed from layout nodes if viewport world size is unavailable. */
export function nodesExtent(nodes: readonly FocusLayoutNode[]): ViewportSize {
  let width = 0;
  let height = 0;
  for (const node of nodes) {
    width = Math.max(width, node.x + node.width);
    height = Math.max(height, node.y + node.height);
  }
  return { width, height };
}

/** Whether scale is already comfortable for smoothly gliding to a task without resetting zoom. */
export function isReadableShowScale(scale: number): boolean {
  return scale >= MIN_READABLE_FIT && scale <= MAX_READABLE_SHOW_SCALE;
}

/** Returns unseen task IDs that are currently visible inside the usable viewport so they can be cleared. */
export function visibleUnseenTaskIds(
  unseenIds: readonly number[],
  taskRects: ReadonlyMap<number, ViewportRect>,
  transform: ViewportTransform,
  space: ViewportSpace,
): number[] {
  if (unseenIds.length === 0 || !validSize(space.viewport)) return [];
  const visible: number[] = [];
  for (const id of unseenIds) {
    const rect = taskRects.get(id);
    if (rect && isWorldRectInView(transform, rect, space)) {
      visible.push(id);
    }
  }
  return visible;
}

/** Computes the floating pill state (new off-screen task or Back-to-work while browsing history). */
export function computeFocusPill(
  view: MapViewMode,
  unseenIds: readonly number[],
  jobs: readonly Job[],
  taskRects: ReadonlyMap<number, ViewportRect>,
  transform: ViewportTransform,
  space: ViewportSpace,
): CanvasFocusPill | null {
  if (!validSize(space.viewport)) return null;

  const jobById = new Map<number, Job>();
  const openJobs: Job[] = [];
  for (const job of jobs) {
    jobById.set(job.id, job);
    if (isOpenJob(job)) openJobs.push(job);
  }

  for (let i = unseenIds.length - 1; i >= 0; i--) {
    const id = unseenIds[i];
    const job = jobById.get(id);
    if (!job || !isOpenJob(job)) continue;
    const rect = taskRects.get(id);
    if (!rect || !isWorldRectInView(transform, rect, space)) {
      return { kind: "new-task", taskId: id, who: job.who };
    }
  }

  if (view === "history" && openJobs.length > 0) {
    const anyOpenVisible = openJobs.some((job) => {
      const rect = taskRects.get(job.id);
      return Boolean(rect && isWorldRectInView(transform, rect, space));
    });
    if (!anyOpenVisible) return { kind: "back-to-work" };
  }

  return null;
}

export function sameRect(a: ViewportRect, b: ViewportRect): boolean {
  return (
    Math.abs(a.x - b.x) < 0.01 &&
    Math.abs(a.y - b.y) < 0.01 &&
    Math.abs(a.width - b.width) < 0.01 &&
    Math.abs(a.height - b.height) < 0.01
  );
}
