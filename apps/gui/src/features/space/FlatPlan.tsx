import "./flat-plan.css";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { reduced } from "../../design/motion";
import type { Group } from "../../lib/api";
import { plain } from "../../lib/format";
import { usePrefs } from "../../lib/prefs";
import { useStore } from "../../lib/store";
import { takesWork } from "../../lib/threads";
import { NewTaskDialog } from "../tasks/NewTaskDialog";
import { overviewStep } from "./canvas-viewport-math";
import { CanvasViewport, type CanvasViewportHandle } from "./CanvasViewport";
import { activityForJob, threadOwnerState } from "./flat-plan-helpers";
import { EmptyThread, FocusPill, PlanHeader, ThreadNotice, ZoomBar } from "./FlatPlanChrome";
import { FlatPlanDetail } from "./FlatPlanDetail";
import { FlatTaskNode, GoalNode } from "./FlatPlanNode";
import { type Job, type Now, nowReader, type Zone } from "./model";
import type { TreeId } from "./task-graph";
import { endsOf, traceOf, treeHome, type TreeMap, type TreeMapNode } from "./tree-map";
import { goalOf, treeOf } from "./tree-maps";
import { TreeLines } from "./TreeLines";
import { useCanvasFocus, useCanvasFocusLayout } from "./useCanvasFocus";

const DEFAULT_VIEWPORT = { width: 389, height: 560 };
const EMPTY_MAP_HEIGHT = 270;
const EMPTY_GROUPS: Group[] = [];

export interface FlatPlanProps {
  zone: Zone;
  project: number;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

interface PlanWorldProps {
  zone: Zone;
  project: number;
  goal: string;
  /** Who leads the thread, once nothing is left to do. */
  rests: { name: string; asleep: boolean } | null;
  map: TreeMap;
  byId: ReadonlyMap<number, Job>;
  now: Readonly<Record<string, Now>>;
  selectedId: number | null;
  tracedId: number | null;
  actorScale: number;
  observerRoot: Element | null;
  onSelectTask: (key: string) => void;
  onHoverTask: (id: number | null) => void;
  onAsk: FlatPlanProps["onAsk"];
}

interface Shown {
  place: TreeMapNode;
  /** The next on its way to the goal that is still on the map: a finished task fades out beside it. */
  beside: TreeId;
}

/**
 * The tasks on the map, and those that were finished just now: each fades out beside the task it led to.
 * All keep their order, because an element that is moved in the page jumps to its new place and starts its fade again.
 */
function useShown(map: TreeMap, byId: ReadonlyMap<number, Job>) {
  const [state, setState] = useState(() => ({ map, shown: shownOf(map) }));
  let { shown } = state;
  if (state.map !== map) {
    const was = state.map;
    const before = shown.map(({ place }) => place.id);
    shown = shownOf(map);
    // (with reduced motion nothing fades, and no end of a fade would take them away)
    for (const { place, beside: next } of reduced() ? [] : state.shown) {
      if (map.graph.has(place.id) || byId.get(place.id as number)?.state !== "done") continue;
      let beside = next;
      while (!map.graph.has(beside)) beside = was.graph.get(beside)!.next!;
      const [from, to] = [boxOf(was, beside), boxOf(map, beside)];
      const moved = { ...place, x: place.x + to.x - from.x, y: place.y + to.y - from.y };
      const ahead = new Set(before.slice(0, before.indexOf(place.id)));
      let at = shown.length;
      while (at > 0 && !ahead.has(shown[at - 1].place.id)) at--;
      shown.splice(at, 0, { place: moved, beside });
    }
    setState({ map, shown });
  }
  const onGone = useCallback(
    (id: TreeId) => setState((prev) => ({ ...prev, shown: prev.shown.filter(({ place }) => place.id !== id) })),
    [],
  );
  return { places: shown.map(({ place }) => place), onGone };
}

const shownOf = (map: TreeMap): Shown[] => map.nodes.map((place) => ({ place, beside: place.node.next! }));

const boxOf = (map: TreeMap, id: TreeId) => map.nodes.find((node) => node.id === id) ?? map.goal;

function PlanWorld(props: PlanWorldProps) {
  const { zone, project, map, byId, now, selectedId, tracedId, actorScale, observerRoot } = props;
  const trace = useMemo(() => traceOf(map, tracedId), [map, tracedId]);
  const stage = { zone, project, actorScale, observerRoot };
  const { places, onGone } = useShown(map, byId);
  return (
    <div
      className={`fp-world${trace ? " is-tracing" : ""}${map.dense ? " is-dense" : ""}`}
      style={{ width: map.width, height: map.height }}
    >
      <TreeLines map={map} byId={byId} trace={trace} />
      {places.map((place) => {
        const gone = !map.graph.has(place.id);
        const job = gone ? place.node.job! : byId.get(place.id as number)!;
        return (
          <FlatTaskNode
            key={place.id}
            {...stage}
            place={place}
            job={job}
            byId={byId}
            now={activityForJob(zone, job, now)}
            selected={job.id === selectedId}
            traced={Boolean(trace?.on.has(place.id))}
            onGone={gone ? onGone : undefined}
            onSelect={props.onSelectTask}
            onHover={props.onHoverTask}
            onAsk={props.onAsk}
          />
        );
      })}
      <GoalNode {...stage} place={map.goal} title={props.goal} rests={props.rests} />
    </div>
  );
}

function usePlanSession(zoneId: number) {
  const [zoneWas, setZoneWas] = useState(zoneId);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [viewport, setViewport] = useState(DEFAULT_VIEWPORT);
  const [actorScale, setActorScale] = useState(1);
  const [detailHeight, setDetailHeight] = useState(0);
  const [creatingTask, setCreatingTask] = useState(false);

  if (zoneWas !== zoneId) {
    setZoneWas(zoneId);
    setSelectedKey(null);
    setHoveredId(null);
    setActorScale(1);
    setDetailHeight(0);
    setCreatingTask(false);
  }

  return {
    selectedKey,
    setSelectedKey,
    hoveredId,
    setHoveredId,
    viewport,
    setViewport,
    actorScale,
    setActorScale,
    detailHeight,
    setDetailHeight,
    creatingTask,
    setCreatingTask,
  };
}

function useEscapeClear(rootRef: React.RefObject<HTMLDivElement | null>, active: boolean, onClear: () => void) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !active) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClear();
      }
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [rootRef, active, onClear]);
}

function MapView({
  viewportRef,
  world,
  focus,
  detailHeight,
  onViewportSize,
  onTransformChange,
  onClearSelected,
}: {
  viewportRef: React.RefObject<CanvasViewportHandle | null>;
  world: PlanWorldProps;
  focus: ReturnType<typeof useCanvasFocus>;
  detailHeight: number;
  onViewportSize: (size: { width: number; height: number }) => void;
  onTransformChange: (view: { x: number; y: number; scale: number }) => void;
  onClearSelected: () => void;
}) {
  const { t } = useTranslation("app");
  const { map } = world;
  const home = useCallback((space: Parameters<typeof treeHome>[1]) => treeHome(map, space), [map]);
  return (
    <CanvasViewport
      ref={viewportRef}
      worldWidth={map.width}
      worldHeight={map.height}
      resetKey={focus.resetKey}
      home={home}
      followHome={!focus.reading}
      bottomInset={detailHeight}
      ariaLabel={t("flatPlan.label")}
      className="fp-viewport"
      onViewportSize={onViewportSize}
      onTransformChange={onTransformChange}
      onBackgroundClick={onClearSelected}
      onUserInteract={focus.onUserInteract}
      onUserReset={focus.onUserReset}
    >
      <PlanWorld {...world} />
    </CanvasViewport>
  );
}

function usePlanHandlers(session: ReturnType<typeof usePlanSession>, focus: ReturnType<typeof useCanvasFocus>) {
  const { setViewport, setActorScale, setSelectedKey } = session;
  const onViewportSize = useCallback(
    (size: { width: number; height: number }) => {
      focus.onViewportSize(size);
      if (size.width <= 0 || size.height <= 0) return;
      const [width, height] = [Math.floor(size.width), Math.floor(size.height)];
      setViewport((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    },
    [focus, setViewport],
  );
  const onTransformChange = useCallback(
    (view: { x: number; y: number; scale: number }) => {
      focus.onTransformChange(view);
      const snapped = Math.ceil(Math.min(2.5, Math.max(0.5, view.scale)) * 4) / 4;
      setActorScale((prev) => (prev === snapped ? prev : snapped));
    },
    [focus, setActorScale],
  );
  const onSelectTask = useCallback(
    (key: string) => setSelectedKey((prev) => (prev === key ? null : key)),
    [setSelectedKey],
  );
  const onJumpTask = useCallback(
    (taskId: number) => {
      setSelectedKey(`task:${taskId}`);
      focus.revealTask(taskId);
    },
    [focus, setSelectedKey],
  );
  return { onViewportSize, onTransformChange, onSelectTask, onJumpTask };
}

/** The lead sits on the goal once all of it is done. */
function restingLead(zone: Zone, owner: string | null | undefined, asleep: boolean) {
  const allDone = zone.total > 0 && zone.steps.every((step) => step.state === "done");
  return allDone && owner ? { name: owner, asleep } : null;
}

export function FlatPlan({ zone, project, onAsk }: FlatPlanProps) {
  const { t } = useTranslation(["app", "tasks"]);
  const { t: tr } = useTranslation("chat");
  const { uiSize } = usePrefs();
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<CanvasViewportHandle>(null);
  const [observerRoot, setObserverRoot] = useState<Element | null>(null);

  const session = usePlanSession(zone.id);
  const { setSelectedKey } = session;
  const groups = useStore((s) => s.groups) ?? EMPTY_GROUPS;
  const canCreateTask = takesWork(groups, zone.id);
  const closedGroup = groups.find((g) => g.id === zone.id && g.closed_at);
  const { owner: threadOwner, resting: ownerResting } = useMemo(() => threadOwnerState(zone, groups), [zone, groups]);
  const hasRealTasks = useMemo(() => zone.steps.some((s) => s.id > 0), [zone.steps]);

  const clearSelected = useCallback(() => setSelectedKey(null), [setSelectedKey]);
  const selectedTaskId = session.selectedKey?.startsWith("task:") ? Number(session.selectedKey.slice(5)) : null;

  const focus = useCanvasFocus({
    project,
    threadId: zone.id,
    jobs: zone.steps,
    selectedTaskId: selectedTaskId !== null && Number.isFinite(selectedTaskId) ? selectedTaskId : null,
    viewportRef,
    bottomInset: session.detailHeight,
    onClearSelection: clearSelected,
  });

  useEscapeClear(rootRef, session.selectedKey !== null, clearSelected);

  const now = useStore(
    useMemo(
      () => nowReader({ zones: [zone], links: [] }, (kind) => tr(`run.now.${kind}`), t("app:office.failed")),
      [zone, t, tr],
    ),
  );
  const byId = useMemo(() => new Map(zone.steps.map((s) => [s.id, s])), [zone.steps]);
  const rests = restingLead(zone, threadOwner, ownerResting);
  const goal = goalOf(zone);
  const map = treeOf(zone, session.viewport.width, {
    uiSize,
    offCardAsk: t("flatPlan.offCardAsk"),
    resting: rests !== null,
  });
  const pill = useCanvasFocusLayout(
    focus,
    map.nodes,
    useCallback((id: number) => endsOf(map.graph, id), [map.graph]),
  );

  const selectedJob = byId.get(selectedTaskId ?? NaN) ?? null;
  const earlierIds = selectedJob?.after.filter((id) => byId.get(id)?.state === "done");
  const hasCanvas = zone.steps.length > 0;
  const mapContentHeight = hasCanvas ? Math.ceil(map.height) : EMPTY_MAP_HEIGHT;

  useLayoutEffect(() => {
    const el = hasCanvas ? (bodyRef.current?.querySelector("[data-canvas-viewport]") ?? null) : null;
    setObserverRoot((prev) => (prev === el ? prev : el));
  }, [hasCanvas]);

  const { transform, viewportSize } = focus.camera;
  const middle = overviewStep(transform, { world: map, viewport: viewportSize });
  const onNewTask = () => session.setCreatingTask(true);
  const handlers = usePlanHandlers(session, focus);

  return (
    <div
      ref={rootRef}
      className="flat-plan"
      data-flat-view="plan"
      data-thread-id={zone.id}
      data-map-content-height={mapContentHeight}
      data-detail-height={session.detailHeight}
    >
      <PlanHeader
        zone={zone}
        project={project}
        owner={threadOwner}
        ownerResting={ownerResting}
        result={closedGroup?.result ? plain(closedGroup.result) : null}
        onJumpTask={handlers.onJumpTask}
        onAsk={onAsk}
      >
        {hasCanvas && (
          <ZoomBar
            middle={middle}
            onZoomOut={() => viewportRef.current?.zoomOut()}
            onZoomIn={() => viewportRef.current?.zoomIn()}
            onMiddle={() => (middle === "back" ? focus.goHome() : viewportRef.current?.showAll())}
          />
        )}
      </PlanHeader>
      <ThreadNotice zone={zone} onAsk={onAsk} />

      <div ref={bodyRef} className="fp-body">
        {hasCanvas ? (
          <MapView
            viewportRef={viewportRef}
            world={{
              zone,
              project,
              goal,
              rests,
              map,
              byId,
              now,
              selectedId: selectedJob?.id ?? null,
              tracedId: selectedJob?.id ?? session.hoveredId,
              actorScale: session.actorScale,
              observerRoot,
              onSelectTask: handlers.onSelectTask,
              onHoverTask: session.setHoveredId,
              onAsk,
            }}
            focus={focus}
            detailHeight={session.detailHeight}
            onViewportSize={handlers.onViewportSize}
            onTransformChange={handlers.onTransformChange}
            onClearSelected={clearSelected}
          />
        ) : (
          <EmptyThread
            zone={zone}
            project={project}
            owner={threadOwner}
            closed={closedGroup !== undefined}
            canCreate={canCreateTask}
            onNewTask={onNewTask}
          />
        )}

        {hasCanvas && !hasRealTasks && canCreateTask && (
          <div className="fp-empty-action" data-canvas-no-drag="">
            <button type="button" className="fp-key-btn" data-flat-new-task="" onClick={onNewTask}>
              {t("tasks:newTask")}
            </button>
          </div>
        )}

        {pill !== null && <FocusPill pill={pill} aboveDetail={selectedJob !== null} onShow={focus.showCurrentWork} />}

        {selectedJob !== null && (
          <FlatPlanDetail
            job={selectedJob}
            zone={zone}
            project={project}
            byId={byId}
            now={activityForJob(zone, selectedJob, now)}
            earlierIds={earlierIds}
            onHeightChange={session.setDetailHeight}
            onClose={clearSelected}
            onAsk={onAsk}
          />
        )}
      </div>

      {session.creatingTask && <NewTaskDialog groupId={zone.id} onClose={() => session.setCreatingTask(false)} />}
    </div>
  );
}
