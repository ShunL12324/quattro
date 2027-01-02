// Pure state machine and visibility helpers for thread map focus, reading-position preservation,
// and the Show pill (#card-1522).
import type { Job } from "../work/model";
import {
  isWorldRectInView,
  MIN_READABLE_FIT,
  MIN_WHOLE_SCALE,
  REVEAL_MARGIN,
  revealWorldRect,
  validSize,
  type ViewportRect,
  type ViewportSize,
  type ViewportSpace,
  type ViewportTransform,
  zoomAtPoint,
} from "./canvas-viewport-math";
import type { TreeId } from "./task-graph";

export interface CanvasFocusPill {
  kind: "new-task";
  taskId: number;
  who: string;
}

export interface FocusLayoutNode {
  x: number;
  y: number;
  width: number;
  height: number;
  id: TreeId;
}

export type PendingCameraAction =
  | { kind: "focus-task"; taskId: number; smooth: boolean; resetScale: boolean }
  | { kind: "reveal-task"; taskId: number; smooth: boolean; resetScale: boolean }
  | { kind: "home" };

export interface FocusState {
  threadKey: string;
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
}

export interface FocusPropsInput {
  threadKey: string;
  jobs: readonly Job[];
  selectedTaskId: number | null;
}

const MAX_READABLE_SHOW_SCALE = 1.25;

function isOpenJob(job: Pick<Job, "state">): boolean {
  return job.state !== "done";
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
): FocusState {
  const { knownOpen, knownState } = buildJobMaps(jobs);
  return {
    threadKey,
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
  };
}

function isInitialHydration(prevKnown: ReadonlyMap<number, boolean>, jobs: readonly Job[]): boolean {
  return prevKnown.size === 0 && jobs.length > 1 && jobs.some((job) => !isOpenJob(job));
}

function detectTransitions(prev: FocusState, jobs: readonly Job[]) {
  const newOpenIds: number[] = [];
  const newlyActiveIds: number[] = [];

  for (const job of jobs) {
    const open = isOpenJob(job);
    const wasOpen = prev.knownOpen.get(job.id);
    const prevSt = prev.knownState.get(job.id);

    if (open && (wasOpen === undefined || wasOpen === false)) {
      newOpenIds.push(job.id);
    } else if (open && prevSt === "" && ["run", "ask", "bad", "question"].includes(job.state)) {
      newlyActiveIds.push(job.id);
    }
  }
  return { newOpenIds, newlyActiveIds };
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
    return {
      ...base,
      hadOpenTasks: hasOpen,
      // A question's own box (an id below zero) is no task that somebody started.
      unseenIds: mergeUnseenIds(
        prev.unseenIds,
        knownOpen,
        newOpenIds.filter((id) => id > 0),
      ),
      anchorSeq: prev.anchorSeq + 1,
    };
  }
  const newestId = newOpenIds[newOpenIds.length - 1];
  return {
    ...base,
    hadOpenTasks: hasOpen,
    unseenIds: [],
    // The first work after a rest changes the whole map, so the camera goes where it opens.
    pending: prev.hadOpenTasks
      ? { kind: "focus-task", taskId: newestId, smooth: true, resetScale: false }
      : { kind: "home" },
    pendingSeq: prev.pendingSeq + 1,
  };
}

function reconcileFinishedAll(prev: FocusState, base: FocusState, reading: boolean): FocusState {
  if (reading) {
    return { ...base, hadOpenTasks: false, unseenIds: [], anchorSeq: prev.anchorSeq + 1 };
  }
  return {
    ...base,
    hadOpenTasks: false,
    unseenIds: [],
    pending: { kind: "home" },
    pendingSeq: prev.pendingSeq + 1,
  };
}

/** Somebody looks at something of their own choice: live updates must hold still under their eyes. */
export function isReading(state: Pick<FocusState, "exploring">, selectedTaskId: number | null): boolean {
  return state.exploring || selectedTaskId !== null;
}

/** Reconciles thread switches, live task arrivals/completions, and selection changes into the next focus state. */
export function reconcileFocusProps(prev: FocusState, input: FocusPropsInput): FocusState {
  const { threadKey, jobs, selectedTaskId } = input;
  if (threadKey !== prev.threadKey) {
    return initFocusState(threadKey, jobs, selectedTaskId, prev.pendingSeq);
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

  const reading = isReading(prev, selectedTaskId);
  const { newOpenIds, newlyActiveIds } = detectTransitions(prev, jobs);
  if (newOpenIds.length > 0) return reconcileNewOpenTasks(prev, base, knownOpen, newOpenIds, hasOpen, reading);
  if (prev.hadOpenTasks && !hasOpen) return reconcileFinishedAll(prev, base, reading);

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

/** Extracts world-space rects by stable ID. */
export function extractTaskRects(nodes: readonly FocusLayoutNode[]): Map<TreeId, ViewportRect> {
  const rects = new Map<TreeId, ViewportRect>();
  for (const node of nodes) {
    rects.set(node.id, { x: node.x, y: node.y, width: node.width, height: node.height });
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
  taskRects: ReadonlyMap<TreeId, ViewportRect>,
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

/** Computes the floating pill state (a new task out of sight). */
export function computeFocusPill(
  unseenIds: readonly number[],
  jobs: readonly Job[],
  taskRects: ReadonlyMap<TreeId, ViewportRect>,
  transform: ViewportTransform,
  space: ViewportSpace,
): CanvasFocusPill | null {
  if (!validSize(space.viewport)) return null;

  const jobById = new Map<number, Job>();
  for (const job of jobs) {
    jobById.set(job.id, job);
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

  return null;
}

const around = (rects: readonly ViewportRect[]): ViewportRect => {
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  return {
    ...{ x, y },
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
  };
};

/** Moves the camera so that a picked task is in sight, with as many of its `ends` (nearest first) as can be read. */
export function togetherTransform(
  view: ViewportTransform,
  picked: ViewportRect,
  ends: readonly ViewportRect[],
  space: ViewportSpace,
): ViewportTransform {
  const { viewport } = space;
  const height = viewport.height - (space.bottomInset ?? 0);
  const middle = (rect: ViewportRect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
  const at = middle(picked);
  const far = (rect: ViewportRect) => Math.hypot(middle(rect).x - at.x, middle(rect).y - at.y);
  let shown = picked;
  let scale = view.scale;
  for (const end of [...ends].sort((a, b) => far(a) - far(b))) {
    const both = around([shown, end]);
    const fit = Math.min(
      (viewport.width - REVEAL_MARGIN * 2) / both.width,
      (height - REVEAL_MARGIN * 2) / both.height,
      view.scale,
    );
    if (fit < Math.min(MIN_WHOLE_SCALE, view.scale)) break;
    shown = both;
    scale = fit;
  }
  const zoomed = zoomAtPoint(view, scale, { x: viewport.width / 2, y: height / 2 }, space);
  return revealWorldRect(zoomed, shown, space, REVEAL_MARGIN);
}
