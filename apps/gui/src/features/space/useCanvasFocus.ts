// Two-phase focus hook for the thread task canvas (#card-1522):
//   1. `useCanvasFocus` owns view mode ("current" | "history"), reading state, and imperative actions.
//   2. `useCanvasFocusLayout` preserves reading anchor across live updates, runs pending reveals/resets,
//      and returns the floating pill state (`new-task` or `back-to-work`) in every direction.
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  type CanvasFocusPill,
  computeFocusPill,
  extractTaskRects,
  type FocusLayoutNode,
  type FocusState,
  initFocusState,
  isReadableShowScale,
  type MapViewMode,
  nodesExtent,
  type PendingCameraAction,
  pickUrgentOpenTaskId,
  reconcileFocusProps,
  sameRect,
  visibleUnseenTaskIds,
} from "./canvas-focus-logic";
import {
  anchorTransform,
  pickAnchorTaskId,
  REVEAL_MARGIN,
  sameTransform,
  validSize,
  type ViewportRect,
  type ViewportSize,
  type ViewportSpace,
  type ViewportTransform,
} from "./canvas-viewport-math";
import type { CanvasViewportHandle } from "./CanvasViewport";
import type { Job } from "./model";

export type { CanvasFocusPill, FocusLayoutNode, MapViewMode };

export interface RevealTaskOptions {
  openHistoryIfHidden?: boolean;
}

export interface UseCanvasFocusOptions {
  project: number;
  threadId: number;
  jobs: readonly Job[];
  selectedTaskId: number | null;
  viewportRef: RefObject<CanvasViewportHandle | null>;
  bottomInset?: number;
  onClearSelection?: () => void;
  onAllTasksFinished?: (finishedIds: number[]) => void;
}

interface CameraSnapshot {
  transform: ViewportTransform;
  viewportSize: ViewportSize;
}

interface FocusInternal {
  state: FocusState;
  jobs: readonly Job[];
  selectedTaskId: number | null;
  bottomInset: number;
  viewportRef: RefObject<CanvasViewportHandle | null>;
  camera: CameraSnapshot;
  latestTaskRectsRef: RefObject<Map<number, ViewportRect>>;
  latestTransformRef: RefObject<ViewportTransform>;
  latestViewportSizeRef: RefObject<ViewportSize>;
  onAllTasksFinishedRef: RefObject<((finishedIds: number[]) => void) | undefined>;
  pruneUnseen: (visibleIds: readonly number[]) => void;
  syncCamera: (next: CameraSnapshot) => void;
}

export interface CanvasFocusController {
  view: MapViewMode;
  resetKey: string;
  toggleHistory: () => void;
  showCurrentWork: () => void;
  revealTask: (taskId: number, options?: RevealTaskOptions) => void;
  markExploring: () => void;
  onUserInteract: () => void;
  onUserReset: () => void;
  onTransformChange: (view: ViewportTransform) => void;
  onViewportSize: (size: ViewportSize) => void;
  /** @internal Shared state channel consumed by `useCanvasFocusLayout`. */
  _internal: FocusInternal;
}

const FOCUS_REVEAL_MARGIN = 20;

function sameCamera(a: CameraSnapshot, b: CameraSnapshot): boolean {
  return (
    sameTransform(a.transform, b.transform) &&
    a.viewportSize.width === b.viewportSize.width &&
    a.viewportSize.height === b.viewportSize.height
  );
}

interface FocusActionsDeps {
  setRawState: Dispatch<SetStateAction<FocusState>>;
  setCamera: Dispatch<SetStateAction<CameraSnapshot>>;
  viewportRef: RefObject<CanvasViewportHandle | null>;
  jobsRef: RefObject<readonly Job[]>;
  bottomInsetRef: RefObject<number>;
  onClearSelectionRef: RefObject<(() => void) | undefined>;
  latestTaskRectsRef: RefObject<Map<number, ViewportRect>>;
  latestTransformRef: RefObject<ViewportTransform>;
  latestViewportSizeRef: RefObject<ViewportSize>;
}

function useFocusActions(deps: FocusActionsDeps) {
  const {
    setRawState,
    setCamera,
    viewportRef,
    jobsRef,
    bottomInsetRef,
    onClearSelectionRef,
    latestTaskRectsRef,
    latestTransformRef,
    latestViewportSizeRef,
  } = deps;

  const pruneUnseen = useCallback(
    (visibleIds: readonly number[]) => {
      if (visibleIds.length === 0) return;
      const hide = new Set(visibleIds);
      setRawState((prev) =>
        prev.unseenIds.some((id) => hide.has(id))
          ? { ...prev, unseenIds: prev.unseenIds.filter((id) => !hide.has(id)) }
          : prev,
      );
    },
    [setRawState],
  );

  const syncCamera = useCallback(
    (next: CameraSnapshot) => {
      latestTransformRef.current = next.transform;
      latestViewportSizeRef.current = next.viewportSize;
      setCamera((prev) => (sameCamera(prev, next) ? prev : next));
    },
    [latestTransformRef, latestViewportSizeRef, setCamera],
  );

  const pruneForSnapshot = useCallback(
    (transform: ViewportTransform, viewportSize: ViewportSize) => {
      const world = viewportRef.current?.getWorldSize() ?? { width: 0, height: 0 };
      const space: ViewportSpace = { world, viewport: viewportSize, padding: 0, bottomInset: bottomInsetRef.current };
      setRawState((prev) => {
        if (prev.unseenIds.length === 0) return prev;
        const visible = visibleUnseenTaskIds(prev.unseenIds, latestTaskRectsRef.current, transform, space);
        if (visible.length === 0) return prev;
        const hide = new Set(visible);
        return { ...prev, unseenIds: prev.unseenIds.filter((id) => !hide.has(id)) };
      });
    },
    [bottomInsetRef, latestTaskRectsRef, setRawState, viewportRef],
  );

  const toggleHistory = useCallback(() => {
    onClearSelectionRef.current?.();
    setRawState((prev) => {
      const nextView: MapViewMode = prev.view === "history" ? "current" : "history";
      return {
        ...prev,
        view: nextView,
        exploring: nextView === "history",
        unseenIds: nextView === "current" ? [] : prev.unseenIds,
        pending: { kind: "view-reset", useInitialFocus: nextView === "current" },
        pendingSeq: prev.pendingSeq + 1,
      };
    });
  }, [onClearSelectionRef, setRawState]);

  const showCurrentWork = useCallback(() => {
    onClearSelectionRef.current?.();
    setRawState((prev) => {
      const targetId = prev.unseenIds[prev.unseenIds.length - 1] ?? pickUrgentOpenTaskId(jobsRef.current);
      const switchingView = prev.view !== "current";
      return {
        ...prev,
        view: "current",
        exploring: false,
        unseenIds: [],
        pending: { kind: "focus-task", taskId: targetId, smooth: !switchingView, resetScale: true },
        pendingSeq: prev.pendingSeq + 1,
      };
    });
  }, [jobsRef, onClearSelectionRef, setRawState]);

  const revealTask = useCallback(
    (taskId: number, revealOptions?: RevealTaskOptions) => {
      setRawState((prev) => {
        const alreadyRendered = latestTaskRectsRef.current.has(taskId);
        const needHistory = !alreadyRendered && Boolean(revealOptions?.openHistoryIfHidden) && prev.view === "current";
        return {
          ...prev,
          view: needHistory ? "history" : prev.view,
          exploring: needHistory ? true : prev.exploring,
          pending: { kind: "reveal-task", taskId, smooth: !needHistory, resetScale: needHistory },
          pendingSeq: prev.pendingSeq + 1,
        };
      });
    },
    [latestTaskRectsRef, setRawState],
  );

  const markExploring = useCallback(() => {
    setRawState((prev) => (prev.exploring ? prev : { ...prev, exploring: true }));
  }, [setRawState]);

  const onUserInteract = useCallback(() => {
    setRawState((prev) =>
      prev.exploring && prev.interactedSinceSelect ? prev : { ...prev, exploring: true, interactedSinceSelect: true },
    );
  }, [setRawState]);

  const onUserReset = useCallback(() => {
    setRawState((prev) => (prev.view === "history" || !prev.exploring ? prev : { ...prev, exploring: false }));
  }, [setRawState]);

  const onTransformChange = useCallback(
    (nextTransform: ViewportTransform) => {
      const vpSize = viewportRef.current?.getViewportSize() ?? latestViewportSizeRef.current;
      syncCamera({ transform: nextTransform, viewportSize: vpSize });
      pruneForSnapshot(nextTransform, vpSize);
    },
    [latestViewportSizeRef, pruneForSnapshot, syncCamera, viewportRef],
  );

  const onViewportSize = useCallback(
    (nextSize: ViewportSize) => {
      const curTransform = viewportRef.current?.getTransform() ?? latestTransformRef.current;
      syncCamera({ transform: curTransform, viewportSize: nextSize });
      pruneForSnapshot(curTransform, nextSize);
    },
    [latestTransformRef, pruneForSnapshot, syncCamera, viewportRef],
  );

  return {
    pruneUnseen,
    syncCamera,
    toggleHistory,
    showCurrentWork,
    revealTask,
    markExploring,
    onUserInteract,
    onUserReset,
    onTransformChange,
    onViewportSize,
  };
}

export function useCanvasFocus(options: UseCanvasFocusOptions): CanvasFocusController {
  const {
    project,
    threadId,
    jobs,
    selectedTaskId,
    viewportRef,
    bottomInset = 0,
    onClearSelection,
    onAllTasksFinished,
  } = options;

  const threadKey = `${project}:${threadId}`;
  const [rawState, setRawState] = useState<FocusState>(() => initFocusState(threadKey, jobs, selectedTaskId));
  const [camera, setCamera] = useState<CameraSnapshot>({
    transform: { x: 0, y: 0, scale: 1 },
    viewportSize: { width: 0, height: 0 },
  });

  // Render-time prop reconciliation ensures view switches (such as preserving history when a new task
  // arrives on an all-done thread while reading) take effect on the very same render before flatRoute.
  const state = reconcileFocusProps(rawState, { threadKey, jobs, selectedTaskId });
  if (state !== rawState) setRawState(state);

  const jobsRef = useRef(jobs);
  const bottomInsetRef = useRef(bottomInset);
  const onClearSelectionRef = useRef(onClearSelection);
  const onAllTasksFinishedRef = useRef(onAllTasksFinished);
  const latestTaskRectsRef = useRef<Map<number, ViewportRect>>(new Map());
  const latestTransformRef = useRef<ViewportTransform>(camera.transform);
  const latestViewportSizeRef = useRef<ViewportSize>(camera.viewportSize);

  useLayoutEffect(() => {
    jobsRef.current = jobs;
    bottomInsetRef.current = bottomInset;
    onClearSelectionRef.current = onClearSelection;
    onAllTasksFinishedRef.current = onAllTasksFinished;
  });

  const actions = useFocusActions({
    setRawState,
    setCamera,
    viewportRef,
    jobsRef,
    bottomInsetRef,
    onClearSelectionRef,
    latestTaskRectsRef,
    latestTransformRef,
    latestViewportSizeRef,
  });

  const internal = useMemo<FocusInternal>(
    () => ({
      state,
      jobs,
      selectedTaskId,
      bottomInset,
      viewportRef,
      camera,
      latestTaskRectsRef,
      latestTransformRef,
      latestViewportSizeRef,
      onAllTasksFinishedRef,
      pruneUnseen: actions.pruneUnseen,
      syncCamera: actions.syncCamera,
    }),
    [state, jobs, selectedTaskId, bottomInset, viewportRef, camera, actions.pruneUnseen, actions.syncCamera],
  );

  return useMemo<CanvasFocusController>(
    () => ({
      view: state.view,
      resetKey: threadKey,
      toggleHistory: actions.toggleHistory,
      showCurrentWork: actions.showCurrentWork,
      revealTask: actions.revealTask,
      markExploring: actions.markExploring,
      onUserInteract: actions.onUserInteract,
      onUserReset: actions.onUserReset,
      onTransformChange: actions.onTransformChange,
      onViewportSize: actions.onViewportSize,
      _internal: internal,
    }),
    [
      state.view,
      threadKey,
      actions.toggleHistory,
      actions.showCurrentWork,
      actions.revealTask,
      actions.markExploring,
      actions.onUserInteract,
      actions.onUserReset,
      actions.onTransformChange,
      actions.onViewportSize,
      internal,
    ],
  );
}

interface LayoutSnapshot {
  threadKey: string;
  rects: Map<number, ViewportRect>;
  transform: ViewportTransform;
  viewportSize: ViewportSize;
  bottomInset: number;
}

function runPendingCameraAction(
  vp: CanvasViewportHandle,
  action: PendingCameraAction,
  taskRects: ReadonlyMap<number, ViewportRect>,
  jobs: readonly Job[],
) {
  if (action.kind === "view-reset") {
    vp.reset(action.useInitialFocus ? undefined : null, { smooth: false });
    return;
  }
  const targetId = action.taskId ?? pickUrgentOpenTaskId(jobs);
  const rect = targetId !== null ? taskRects.get(targetId) : undefined;
  if (!rect) {
    if (action.resetScale) vp.reset(null, { smooth: action.smooth });
    return;
  }
  const curScale = vp.getTransform().scale;
  const needScaleReset = action.resetScale && (!action.smooth || !isReadableShowScale(curScale));
  if (needScaleReset || (!action.smooth && !isReadableShowScale(curScale))) {
    vp.reset(rect, { smooth: action.smooth });
    return;
  }
  vp.revealRect(rect, { margin: FOCUS_REVEAL_MARGIN, smooth: action.smooth });
}

function preserveAnchorIfMoved(
  vp: CanvasViewportHandle,
  prev: LayoutSnapshot,
  taskRects: ReadonlyMap<number, ViewportRect>,
  selectedTaskId: number | null,
  space: ViewportSpace,
) {
  if (prev.rects.size === 0) return;
  const prevSpace: ViewportSpace = {
    world: space.world,
    viewport: validSize(prev.viewportSize) ? prev.viewportSize : space.viewport,
    padding: 0,
    bottomInset: prev.bottomInset,
  };
  const anchorId = pickAnchorTaskId(prev.rects, prev.transform, prevSpace, selectedTaskId);
  const prevRect = anchorId !== null ? prev.rects.get(anchorId) : undefined;
  const nextRect = anchorId !== null ? taskRects.get(anchorId) : undefined;
  if (prevRect && nextRect && !sameRect(prevRect, nextRect)) {
    vp.setTransform(anchorTransform(prev.transform, prevRect, nextRect, space));
  }
}

interface LayoutStepRefs {
  prevSnapshotRef: RefObject<LayoutSnapshot | null>;
  appliedPendingSeqRef: RefObject<number>;
  notifiedFinishedSeqRef: RefObject<number>;
  postFinishFollowIdRef: RefObject<number | null>;
  revealedSelectionRef: RefObject<{ threadKey: string; id: number | null; inset: number }>;
}

interface CameraAdjustmentInput {
  vp: CanvasViewportHandle;
  internal: FocusInternal;
  taskRects: Map<number, ViewportRect>;
  prev: LayoutSnapshot | null;
  sameThread: boolean;
  space: ViewportSpace;
  refs: LayoutStepRefs;
}

function applyCameraAdjustment({ vp, internal, taskRects, prev, sameThread, space, refs }: CameraAdjustmentInput) {
  const { state, jobs, selectedTaskId } = internal;
  const reading = state.exploring || state.view === "history" || selectedTaskId !== null;
  if (state.pending !== null && state.pendingSeq !== refs.appliedPendingSeqRef.current) {
    refs.appliedPendingSeqRef.current = state.pendingSeq;
    runPendingCameraAction(vp, state.pending, taskRects, jobs);
    return;
  }
  if (!sameThread || !prev || !validSize(space.viewport) || !validSize(space.world)) return;
  if (reading) {
    refs.postFinishFollowIdRef.current = null;
    preserveAnchorIfMoved(vp, prev, taskRects, selectedTaskId, space);
    return;
  }
  const followId = refs.postFinishFollowIdRef.current;
  if (followId === null) return;
  refs.postFinishFollowIdRef.current = null;
  const prevRect = prev.rects.get(followId);
  const nextRect = taskRects.get(followId);
  if (nextRect && (!prevRect || !sameRect(prevRect, nextRect))) {
    vp.reset(nextRect, { smooth: false });
  }
}

function syncLayoutCamera(
  internal: FocusInternal,
  taskRects: Map<number, ViewportRect>,
  fallbackWorld: ViewportSize,
  refs: LayoutStepRefs,
) {
  const { state, selectedTaskId, bottomInset, viewportRef, camera } = internal;
  internal.latestTaskRectsRef.current = taskRects;

  const prev = refs.prevSnapshotRef.current;
  const sameThread = prev !== null && prev.threadKey === state.threadKey;
  if (!sameThread) refs.postFinishFollowIdRef.current = null;

  if (state.finishedAll && state.finishedAll.seq !== refs.notifiedFinishedSeqRef.current) {
    refs.notifiedFinishedSeqRef.current = state.finishedAll.seq;
    if (state.finishedAll.ids.length > 0) {
      refs.postFinishFollowIdRef.current = state.finishedAll.ids[state.finishedAll.ids.length - 1];
      internal.onAllTasksFinishedRef.current?.(state.finishedAll.ids);
    }
  }

  const vp = viewportRef.current;
  if (!vp) {
    refs.prevSnapshotRef.current = {
      threadKey: state.threadKey,
      rects: taskRects,
      transform: camera.transform,
      viewportSize: camera.viewportSize,
      bottomInset,
    };
    return;
  }

  const world = validSize(vp.getWorldSize()) ? vp.getWorldSize() : fallbackWorld;
  const vpSize = vp.getViewportSize();
  const space: ViewportSpace = { world, viewport: vpSize, padding: 0, bottomInset };
  applyCameraAdjustment({ vp, internal, taskRects, prev, sameThread, space, refs });

  const prevSel = refs.revealedSelectionRef.current;
  const selChanged = prevSel.threadKey !== state.threadKey || selectedTaskId !== prevSel.id;
  if (selectedTaskId !== null && !state.interactedSinceSelect && (selChanged || bottomInset > prevSel.inset)) {
    const selRect = taskRects.get(selectedTaskId);
    if (selRect && validSize(vpSize)) vp.revealRect(selRect, { margin: REVEAL_MARGIN, smooth: true });
  }
  refs.revealedSelectionRef.current = { threadKey: state.threadKey, id: selectedTaskId, inset: bottomInset };

  const liveTransform = vp.getTransform();
  const liveSize = vp.getViewportSize();
  internal.latestTransformRef.current = liveTransform;
  internal.latestViewportSizeRef.current = liveSize;
  refs.prevSnapshotRef.current = {
    threadKey: state.threadKey,
    rects: taskRects,
    transform: liveTransform,
    viewportSize: liveSize,
    bottomInset,
  };

  const liveSpace: ViewportSpace = { world, viewport: liveSize, padding: 0, bottomInset };
  const visibleUnseen = visibleUnseenTaskIds(state.unseenIds, taskRects, liveTransform, liveSpace);
  const cameraDrifted = !sameCamera(camera, { transform: liveTransform, viewportSize: liveSize });
  if (visibleUnseen.length > 0 || cameraDrifted) {
    queueMicrotask(() => {
      if (cameraDrifted) internal.syncCamera({ transform: liveTransform, viewportSize: liveSize });
      if (visibleUnseen.length > 0) internal.pruneUnseen(visibleUnseen);
    });
  }
}

/**
 * Second phase of `useCanvasFocus`: call right after `canvasLayout(...)` with `layout.nodes`.
 * Preserves the reader's anchor card across live updates, executes queued reveals/resets,
 * reveals newly selected cards above `bottomInset`, and computes the floating pill state.
 */
export function useCanvasFocusLayout(
  focus: CanvasFocusController,
  nodes: readonly FocusLayoutNode[],
): CanvasFocusPill | null {
  const internal = focus._internal;
  const taskRects = useMemo(() => extractTaskRects(nodes), [nodes]);
  const fallbackWorld = useMemo(() => nodesExtent(nodes), [nodes]);

  const prevSnapshotRef = useRef<LayoutSnapshot | null>(null);
  const appliedPendingSeqRef = useRef(0);
  const notifiedFinishedSeqRef = useRef(0);
  const postFinishFollowIdRef = useRef<number | null>(null);
  const revealedSelectionRef = useRef<{ threadKey: string; id: number | null; inset: number }>({
    threadKey: "",
    id: null,
    inset: 0,
  });

  useLayoutEffect(() => {
    syncLayoutCamera(internal, taskRects, fallbackWorld, {
      prevSnapshotRef,
      appliedPendingSeqRef,
      notifiedFinishedSeqRef,
      postFinishFollowIdRef,
      revealedSelectionRef,
    });
  });

  const space: ViewportSpace = {
    world: fallbackWorld,
    viewport: internal.camera.viewportSize,
    padding: 0,
    bottomInset: internal.bottomInset,
  };
  return computeFocusPill(
    internal.state.view,
    internal.state.unseenIds,
    internal.jobs,
    taskRects,
    internal.camera.transform,
    space,
  );
}
