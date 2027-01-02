// Two-phase focus hook for the thread task canvas (#card-1522):
//   1. `useCanvasFocus` owns the reading state and imperative actions.
//   2. `useCanvasFocusLayout` preserves reading anchor across live updates, runs pending reveals/resets,
//      and returns the floating pill state in every direction.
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
  isReading,
  nodesExtent,
  type PendingCameraAction,
  reconcileFocusProps,
  togetherTransform,
  visibleUnseenTaskIds,
} from "./canvas-focus-logic";
import {
  anchorTransform,
  pickAnchorTaskId,
  sameTransform,
  validSize,
  type ViewportRect,
  type ViewportSize,
  type ViewportSpace,
  type ViewportTransform,
} from "./canvas-viewport-math";
import type { CanvasViewportHandle } from "./CanvasViewport";
import type { Job } from "../work/model";
import type { TreeId } from "./task-graph";

export type { CanvasFocusPill, FocusLayoutNode };

export interface UseCanvasFocusOptions {
  project: number;
  threadId: number;
  jobs: readonly Job[];
  selectedTaskId: number | null;
  viewportRef: RefObject<CanvasViewportHandle | null>;
  bottomInset?: number;
  onClearSelection?: () => void;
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
  latestTaskRectsRef: RefObject<Map<TreeId, ViewportRect>>;
  latestTransformRef: RefObject<ViewportTransform>;
  latestViewportSizeRef: RefObject<ViewportSize>;
  pruneUnseen: (visibleIds: readonly number[]) => void;
  syncCamera: (next: CameraSnapshot) => void;
}

export interface CanvasFocusController {
  resetKey: string;
  /** The reader chose what they look at, so live updates hold still. */
  reading: boolean;
  camera: CameraSnapshot;
  showCurrentWork: () => void;
  goHome: () => void;
  revealTask: (taskId: number) => void;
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
  bottomInsetRef: RefObject<number>;
  onClearSelectionRef: RefObject<(() => void) | undefined>;
  latestTaskRectsRef: RefObject<Map<TreeId, ViewportRect>>;
  latestTransformRef: RefObject<ViewportTransform>;
  latestViewportSizeRef: RefObject<ViewportSize>;
}

function useFocusActions(deps: FocusActionsDeps) {
  const {
    setRawState,
    setCamera,
    viewportRef,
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

  const showCurrentWork = useCallback(() => {
    onClearSelectionRef.current?.();
    setRawState((prev) => {
      const targetId = prev.unseenIds[prev.unseenIds.length - 1];
      return {
        ...prev,
        exploring: false,
        unseenIds: [],
        pending:
          targetId === undefined
            ? { kind: "home" }
            : { kind: "focus-task", taskId: targetId, smooth: true, resetScale: true },
        pendingSeq: prev.pendingSeq + 1,
      };
    });
  }, [onClearSelectionRef, setRawState]);

  const goHome = useCallback(() => {
    setRawState((prev) => ({
      ...prev,
      exploring: false,
      pending: { kind: "home" },
      pendingSeq: prev.pendingSeq + 1,
    }));
  }, [setRawState]);

  const revealTask = useCallback(
    (taskId: number) => {
      setRawState((prev) => ({
        ...prev,
        pending: { kind: "reveal-task", taskId, smooth: true, resetScale: false },
        pendingSeq: prev.pendingSeq + 1,
      }));
    },
    [setRawState],
  );

  const onUserInteract = useCallback(() => {
    setRawState((prev) =>
      prev.exploring && prev.interactedSinceSelect ? prev : { ...prev, exploring: true, interactedSinceSelect: true },
    );
  }, [setRawState]);

  const onUserReset = useCallback(() => {
    setRawState((prev) => (prev.exploring ? { ...prev, exploring: false } : prev));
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
    showCurrentWork,
    goHome,
    revealTask,
    onUserInteract,
    onUserReset,
    onTransformChange,
    onViewportSize,
  };
}

export function useCanvasFocus(options: UseCanvasFocusOptions): CanvasFocusController {
  const { project, threadId, jobs, selectedTaskId, viewportRef, bottomInset = 0, onClearSelection } = options;

  const threadKey = `${project}:${threadId}`;
  const [rawState, setRawState] = useState<FocusState>(() => initFocusState(threadKey, jobs, selectedTaskId));
  const [camera, setCamera] = useState<CameraSnapshot>({
    transform: { x: 0, y: 0, scale: 1 },
    viewportSize: { width: 0, height: 0 },
  });

  // Reconciled while rendering, so that a change takes effect before the layout of the same render.
  const state = reconcileFocusProps(rawState, { threadKey, jobs, selectedTaskId });
  if (state !== rawState) setRawState(state);

  const bottomInsetRef = useRef(bottomInset);
  const onClearSelectionRef = useRef(onClearSelection);
  const latestTaskRectsRef = useRef<Map<TreeId, ViewportRect>>(new Map());
  const latestTransformRef = useRef<ViewportTransform>(camera.transform);
  const latestViewportSizeRef = useRef<ViewportSize>(camera.viewportSize);

  useLayoutEffect(() => {
    bottomInsetRef.current = bottomInset;
    onClearSelectionRef.current = onClearSelection;
  });

  const actions = useFocusActions({
    setRawState,
    setCamera,
    viewportRef,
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
      pruneUnseen: actions.pruneUnseen,
      syncCamera: actions.syncCamera,
    }),
    [state, jobs, selectedTaskId, bottomInset, viewportRef, camera, actions.pruneUnseen, actions.syncCamera],
  );

  return useMemo<CanvasFocusController>(
    () => ({
      resetKey: threadKey,
      reading: isReading(state, selectedTaskId),
      camera,
      showCurrentWork: actions.showCurrentWork,
      goHome: actions.goHome,
      revealTask: actions.revealTask,
      onUserInteract: actions.onUserInteract,
      onUserReset: actions.onUserReset,
      onTransformChange: actions.onTransformChange,
      onViewportSize: actions.onViewportSize,
      _internal: internal,
    }),
    [
      state,
      threadKey,
      selectedTaskId,
      camera,
      actions.showCurrentWork,
      actions.goHome,
      actions.revealTask,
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
  rects: Map<TreeId, ViewportRect>;
  world: ViewportSize;
  transform: ViewportTransform;
  viewportSize: ViewportSize;
  bottomInset: number;
}

function runPendingCameraAction(
  vp: CanvasViewportHandle,
  action: PendingCameraAction,
  taskRects: ReadonlyMap<TreeId, ViewportRect>,
) {
  if (action.kind === "home") {
    vp.reset(undefined, { smooth: true });
    return;
  }
  const rect = taskRects.get(action.taskId);
  if (!rect) {
    if (action.resetScale) vp.reset(undefined, { smooth: action.smooth });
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
  taskRects: ReadonlyMap<TreeId, ViewportRect>,
  selectedTaskId: number | null,
  space: ViewportSpace,
) {
  if (prev.rects.size === 0 || prev.rects === taskRects) return;
  const prevSpace: ViewportSpace = {
    world: space.world,
    viewport: validSize(prev.viewportSize) ? prev.viewportSize : space.viewport,
    padding: 0,
    bottomInset: prev.bottomInset,
  };
  const stay = new Map([...prev.rects].filter(([id]) => taskRects.has(id)));
  const anchorId = pickAnchorTaskId<TreeId>(stay, prev.transform, prevSpace, selectedTaskId);
  const prevRect = anchorId !== null ? prev.rects.get(anchorId) : undefined;
  const nextRect = anchorId !== null ? taskRects.get(anchorId) : undefined;
  if (prevRect && nextRect) {
    // As fast as the tasks glide to their places, so this one stands still.
    vp.setTransform(anchorTransform(prev.transform, prevRect, nextRect, space), { smooth: true });
  }
}

/** The tasks that a picked one waits for, or that wait for it, without a line of their own. */
type EndsOf = (id: number) => readonly TreeId[];
const NO_ENDS: EndsOf = () => [];

/** A task is done and gone from a map that is larger than the view. */
function finishedInPart({ rects, world, transform, viewportSize }: LayoutSnapshot, now: ReadonlyMap<TreeId, unknown>) {
  const whole =
    world.width * transform.scale <= viewportSize.width && world.height * transform.scale <= viewportSize.height;
  return !whole && [...rects.keys()].some((id) => !now.has(id));
}

interface LayoutStepRefs {
  prevSnapshotRef: RefObject<LayoutSnapshot | null>;
  appliedPendingSeqRef: RefObject<number>;
  revealedSelectionRef: RefObject<{ threadKey: string; id: number | null; inset: number }>;
}

interface CameraAdjustmentInput {
  vp: CanvasViewportHandle;
  internal: FocusInternal;
  taskRects: Map<TreeId, ViewportRect>;
  prev: LayoutSnapshot | null;
  sameThread: boolean;
  space: ViewportSpace;
  refs: LayoutStepRefs;
  parts: boolean;
}

function applyCameraAdjustment({
  vp,
  internal,
  taskRects,
  prev,
  sameThread,
  space,
  refs,
  parts,
}: CameraAdjustmentInput) {
  const { state, selectedTaskId } = internal;
  if (state.pending !== null && state.pendingSeq !== refs.appliedPendingSeqRef.current) {
    refs.appliedPendingSeqRef.current = state.pendingSeq;
    runPendingCameraAction(vp, state.pending, taskRects);
    return;
  }
  if (!sameThread || !prev || !validSize(space.viewport) || !validSize(space.world)) return;
  if (isReading(state, selectedTaskId) || (!parts && finishedInPart(prev, taskRects)))
    preserveAnchorIfMoved(vp, prev, taskRects, selectedTaskId, space);
}

function syncLayoutCamera(
  internal: FocusInternal,
  taskRects: Map<TreeId, ViewportRect>,
  fallbackWorld: ViewportSize,
  refs: LayoutStepRefs,
  endsOf: EndsOf,
  parts: boolean,
) {
  const { state, selectedTaskId, bottomInset, viewportRef, camera } = internal;
  internal.latestTaskRectsRef.current = taskRects;

  const prev = refs.prevSnapshotRef.current;
  const sameThread = prev !== null && prev.threadKey === state.threadKey;

  const vp = viewportRef.current;
  if (!vp) {
    refs.prevSnapshotRef.current = {
      threadKey: state.threadKey,
      rects: taskRects,
      world: fallbackWorld,
      transform: camera.transform,
      viewportSize: camera.viewportSize,
      bottomInset,
    };
    return;
  }

  const world = validSize(vp.getWorldSize()) ? vp.getWorldSize() : fallbackWorld;
  const vpSize = vp.getViewportSize();
  const space: ViewportSpace = { world, viewport: vpSize, padding: 0, bottomInset };
  applyCameraAdjustment({ vp, internal, taskRects, prev, sameThread, space, refs, parts });

  const prevSel = refs.revealedSelectionRef.current;
  const selChanged = prevSel.threadKey !== state.threadKey || selectedTaskId !== prevSel.id;
  if (selectedTaskId !== null && !state.interactedSinceSelect && (selChanged || bottomInset > prevSel.inset)) {
    const selRect = taskRects.get(selectedTaskId);
    if (selRect && validSize(vpSize)) {
      const ends = endsOf(selectedTaskId).flatMap((id) => taskRects.get(id) ?? []);
      vp.setTransform(togetherTransform(vp.getTransform(), selRect, ends, space), { smooth: true });
    }
  }
  refs.revealedSelectionRef.current = { threadKey: state.threadKey, id: selectedTaskId, inset: bottomInset };

  const liveTransform = vp.getTransform();
  const liveSize = vp.getViewportSize();
  internal.latestTransformRef.current = liveTransform;
  internal.latestViewportSizeRef.current = liveSize;
  refs.prevSnapshotRef.current = {
    threadKey: state.threadKey,
    rects: taskRects,
    world,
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
 * Second phase of `useCanvasFocus`: call right after `buildTreeMap(...)` with its nodes.
 * Preserves the reader's anchor card across live updates, executes queued reveals/resets,
 * reveals newly selected cards above `bottomInset`, and computes the floating pill state.
 * `parts`: the map draws only some of the tasks, by the room there is, so one that is gone need not be finished.
 */
export function useCanvasFocusLayout(
  focus: CanvasFocusController,
  nodes: readonly FocusLayoutNode[],
  endsOf: EndsOf = NO_ENDS,
  parts = false,
): CanvasFocusPill | null {
  const internal = focus._internal;
  const taskRects = useMemo(() => extractTaskRects(nodes), [nodes]);
  const fallbackWorld = useMemo(() => nodesExtent(nodes), [nodes]);

  const prevSnapshotRef = useRef<LayoutSnapshot | null>(null);
  const appliedPendingSeqRef = useRef(0);
  const revealedSelectionRef = useRef<{ threadKey: string; id: number | null; inset: number }>({
    threadKey: "",
    id: null,
    inset: 0,
  });

  useLayoutEffect(() => {
    const refs = { prevSnapshotRef, appliedPendingSeqRef, revealedSelectionRef };
    syncLayoutCamera(internal, taskRects, fallbackWorld, refs, endsOf, parts);
  });

  const space: ViewportSpace = {
    world: fallbackWorld,
    viewport: internal.camera.viewportSize,
    padding: 0,
    bottomInset: internal.bottomInset,
  };
  return computeFocusPill(internal.state.unseenIds, internal.jobs, taskRects, internal.camera.transform, space);
}
