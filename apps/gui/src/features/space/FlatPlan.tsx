import "./flat-plan.css";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Group } from "../../lib/api";
import { usePrefs } from "../../lib/prefs";
import { useStore } from "../../lib/store";
import { takesWork } from "../../lib/threads";
import { NewTaskDialog } from "../tasks/NewTaskDialog";
import { overviewStep } from "./canvas-viewport-math";
import { CanvasViewport, type CanvasViewportHandle } from "./CanvasViewport";
import { activityForJob, relatedTasks, threadOwnerState } from "./flat-plan-helpers";
import { EmptyThread, FocusPill, PlanHeader, ThreadNotice, ZoomBar } from "./FlatPlanChrome";
import { FlatPlanDetail } from "./FlatPlanDetail";
import { FlatTaskNode } from "./FlatPlanNode";
import { type Job, type Now, nowReader, type Zone } from "./model";
import { buildTaskMap, homeTransform, type TaskMap, taskRoads } from "./task-map";
import { mapWords } from "./task-map-text";
import { TaskMapLinks } from "./TaskMapLinks";
import { EndStop, FoldStop, RestingLead } from "./TaskMapStops";
import { useCanvasFocus, useCanvasFocusLayout } from "./useCanvasFocus";

const DEFAULT_VIEWPORT = { width: 389, height: 560 };
const EMPTY_MAP_HEIGHT = 270;
/** Below this zoom only titles are left, and they are kept large enough to read. */
const FAR_SCALE = 0.8;
const EMPTY_GROUPS: Group[] = [];

export interface FlatPlanProps {
  zone: Zone;
  project: number;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

interface PlanWorldProps {
  zone: Zone;
  project: number;
  owner: string;
  ownerResting: boolean;
  map: TaskMap;
  byId: ReadonlyMap<number, Job>;
  now: Readonly<Record<string, Now>>;
  history: boolean;
  scale: number;
  selectedId: number | null;
  tracedId: number | null;
  actorScale: number;
  observerRoot: Element | null;
  onToggleHistory: () => void;
  onSelectTask: (key: string) => void;
  onHoverTask: (id: number | null) => void;
  onAsk: FlatPlanProps["onAsk"];
}

function PlanWorld({
  zone,
  project,
  owner,
  ownerResting,
  map,
  byId,
  now,
  history,
  scale,
  selectedId,
  tracedId,
  actorScale,
  observerRoot,
  onToggleHistory,
  onSelectTask,
  onHoverTask,
  onAsk,
}: PlanWorldProps) {
  const lit = useMemo(() => relatedTasks(zone.steps, tracedId), [zone.steps, tracedId]);
  const far = scale < FAR_SCALE;
  return (
    <div
      className={`fp-world${tracedId !== null ? " is-tracing" : ""}${far ? " is-far" : ""}`}
      style={
        {
          width: map.width,
          height: map.height,
          "--far": far ? `${Math.min(19, 11 / scale).toFixed(1)}px` : undefined,
        } as React.CSSProperties
      }
    >
      <TaskMapLinks map={map} lit={lit} />
      {map.fold && <FoldStop fold={map.fold} expanded={history} onToggle={onToggleHistory} />}
      {map.nodes.map((node) => (
        <FlatTaskNode
          key={node.job.id}
          node={node}
          zone={zone}
          project={project}
          byId={byId}
          now={activityForJob(zone, node.job, now)}
          selected={node.job.id === selectedId}
          traced={lit.has(node.job.id)}
          actorScale={actorScale}
          observerRoot={observerRoot}
          onSelect={onSelectTask}
          onHover={onHoverTask}
          onAsk={onAsk}
        />
      ))}
      {map.end && <EndStop end={map.end} />}
      {map.rest && (
        <RestingLead
          rest={map.rest}
          zone={zone}
          project={project}
          owner={owner}
          resting={ownerResting}
          actorScale={actorScale}
          observerRoot={observerRoot}
        />
      )}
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
  detailOpen,
  onViewportSize,
  onTransformChange,
  onClearSelected,
}: {
  viewportRef: React.RefObject<CanvasViewportHandle | null>;
  world: Omit<PlanWorldProps, "scale" | "history">;
  focus: ReturnType<typeof useCanvasFocus>;
  detailHeight: number;
  detailOpen: boolean;
  onViewportSize: (size: { width: number; height: number }) => void;
  onTransformChange: (view: { x: number; y: number; scale: number }) => void;
  onClearSelected: () => void;
}) {
  const { t } = useTranslation("app");
  const { map } = world;
  const { transform, viewportSize } = focus.camera;
  const home = useCallback((space: Parameters<typeof homeTransform>[1]) => homeTransform(map, space), [map]);
  const middle = overviewStep(transform, { world: map, viewport: viewportSize });
  return (
    <>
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
        <PlanWorld {...world} scale={transform.scale} history={focus.view === "history"} />
      </CanvasViewport>
      {!detailOpen && (
        <ZoomBar
          middle={middle}
          onZoomOut={() => viewportRef.current?.zoomOut()}
          onZoomIn={() => viewportRef.current?.zoomIn()}
          onMiddle={() => (middle === "back" ? focus.goHome() : viewportRef.current?.showAll())}
        />
      )}
    </>
  );
}

function usePlanHandlers(session: ReturnType<typeof usePlanSession>, focus: ReturnType<typeof useCanvasFocus>) {
  const { setViewport, setActorScale, setHoveredId, setSelectedKey } = session;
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
      const snapped = Math.round(Math.min(2.5, Math.max(0.5, view.scale)) * 4) / 4;
      setActorScale((prev) => (prev === snapped ? prev : snapped));
    },
    [focus, setActorScale],
  );
  const onToggleHistory = useCallback(() => {
    setHoveredId(null);
    focus.toggleHistory();
  }, [focus, setHoveredId]);
  const onSelectTask = useCallback(
    (key: string) => setSelectedKey((prev) => (prev === key ? null : key)),
    [setSelectedKey],
  );
  const onJumpTask = useCallback(
    (taskId: number) => {
      setSelectedKey(`task:${taskId}`);
      focus.revealTask(taskId, { openHistoryIfHidden: true });
    },
    [focus, setSelectedKey],
  );
  return { onViewportSize, onTransformChange, onToggleHistory, onSelectTask, onJumpTask };
}

function usePlanMap(zone: Zone, viewport: { width: number; height: number }, history: boolean): TaskMap {
  const { t } = useTranslation("app");
  const { uiSize } = usePrefs();
  const roads = useMemo(() => taskRoads(zone.steps, viewport.width), [zone.steps, viewport.width]);
  const words = useMemo(() => mapWords(uiSize, t("flatPlan.offCardAsk")), [uiSize, t]);
  return useMemo(
    () => buildTaskMap(roads, { viewportHeight: viewport.height, history, words }),
    [roads, words, viewport.height, history],
  );
}

export function FlatPlan({ zone, project, onAsk }: FlatPlanProps) {
  const { t } = useTranslation(["app", "tasks"]);
  const { t: tr } = useTranslation("chat");
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<CanvasViewportHandle>(null);
  const [observerRoot, setObserverRoot] = useState<Element | null>(null);

  const session = usePlanSession(zone.id);
  const { setSelectedKey } = session;
  const groups = useStore((s) => s.groups) ?? EMPTY_GROUPS;
  const canCreateTask = takesWork(groups, zone.id);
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
  const map = usePlanMap(zone, session.viewport, focus.view === "history");
  const pill = useCanvasFocusLayout(focus, map.nodes);

  const selectedJob = map.nodes.find((n) => n.job.id === selectedTaskId)?.job ?? null;
  const earlierIds = selectedJob?.after.filter(
    (id) => byId.get(id)?.state === "done" && !map.nodes.some((n) => n.job.id === id),
  );
  const hovered = map.nodes.some((n) => n.job.id === session.hoveredId) ? session.hoveredId : null;
  const hasCanvas = map.nodes.length > 0;
  const mapContentHeight = hasCanvas ? Math.ceil(map.height) : EMPTY_MAP_HEIGHT;

  useLayoutEffect(() => {
    const el = hasCanvas ? (bodyRef.current?.querySelector("[data-canvas-viewport]") ?? null) : null;
    setObserverRoot((prev) => (prev === el ? prev : el));
  }, [hasCanvas]);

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
        onJumpTask={handlers.onJumpTask}
        onAsk={onAsk}
      />
      <ThreadNotice zone={zone} onAsk={onAsk} />

      <div ref={bodyRef} className="fp-body">
        {hasCanvas ? (
          <MapView
            viewportRef={viewportRef}
            world={{
              zone,
              project,
              owner: threadOwner,
              ownerResting,
              map,
              byId,
              now,
              selectedId: selectedJob?.id ?? null,
              tracedId: selectedJob?.id ?? hovered,
              actorScale: session.actorScale,
              observerRoot,
              onToggleHistory: handlers.onToggleHistory,
              onSelectTask: handlers.onSelectTask,
              onHoverTask: session.setHoveredId,
              onAsk,
            }}
            focus={focus}
            detailHeight={session.detailHeight}
            detailOpen={selectedJob !== null}
            onViewportSize={handlers.onViewportSize}
            onTransformChange={handlers.onTransformChange}
            onClearSelected={clearSelected}
          />
        ) : (
          <EmptyThread
            zone={zone}
            project={project}
            owner={threadOwner}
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
