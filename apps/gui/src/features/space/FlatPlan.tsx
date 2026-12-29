import "./flat-plan.css";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Group } from "../../lib/api";
import { usePrefs } from "../../lib/prefs";
import { useStore } from "../../lib/store";
import { takesWork } from "../../lib/threads";
import { NewTaskDialog } from "../tasks/NewTaskDialog";
import { canvasLayout } from "./canvas-layout";
import { CanvasViewport, type CanvasViewportHandle } from "./CanvasViewport";
import {
  activityForJob,
  cardNoteText,
  completedTaskCount,
  initialFocusBox,
  jobKind,
  relatedGraph,
  stepHeading,
  threadOwnerState,
  waitingNames,
} from "./flat-plan-helpers";
import { flatRoute } from "./flat-route";
import { CompletedLine, EmptyThread, FocusPill, PlanHeader, ThreadNotice } from "./FlatPlanChrome";
import { FlatPlanDetail } from "./FlatPlanDetail";
import { FlatPlanEdges, type HoveredEdge } from "./FlatPlanEdges";
import { FlatBranchNode, FlatTaskNode } from "./FlatPlanNode";
import { type Now, nowReader, type Zone } from "./model";
import { useCanvasFocus, useCanvasFocusLayout } from "./useCanvasFocus";

const DEFAULT_WIDTH = 389;
const EMPTY_MAP_HEIGHT = 270;
const EMPTY_GROUPS: Group[] = [];

export interface FlatPlanProps {
  zone: Zone;
  project: number;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

function PlanWorld({
  zone,
  project,
  route,
  layout,
  byId,
  now,
  selectedKey,
  litNodes,
  litEdges,
  tracing,
  viewportWidth,
  actorScale,
  observerRoot,
  onToggleBranch,
  onSelectTask,
  onHoverTask,
  onHoverEdge,
  onAsk,
}: {
  zone: Zone;
  project: number;
  route: ReturnType<typeof flatRoute>;
  layout: ReturnType<typeof canvasLayout>;
  byId: ReadonlyMap<number, Zone["steps"][number]>;
  now: Readonly<Record<string, Now>>;
  selectedKey: string | null;
  litNodes: ReadonlySet<number>;
  litEdges: ReadonlySet<string>;
  tracing: boolean;
  viewportWidth: number;
  actorScale: number;
  observerRoot: Element | null;
  onToggleBranch: (key: string, folded: boolean) => void;
  onSelectTask: (key: string) => void;
  onHoverTask: (index: number | null) => void;
  onHoverEdge: (edge: HoveredEdge | null) => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}) {
  const areaByKey = useMemo(() => new Map(layout.areas.map((a) => [a.key, a])), [layout.areas]);
  return (
    <div className={`fp-world${tracing ? " is-tracing" : ""}`} style={{ width: layout.width, height: layout.height }}>
      <div className="fp-areas" aria-hidden="true">
        {layout.areas.map((area) => (
          <div
            key={area.key}
            className={`fp-area${area.kind === "standalone" && !area.done ? " is-bare" : ""}${area.done ? " is-done" : ""}`}
            data-flat-area={area.key}
            data-area-kind={area.kind}
            style={{ left: area.x, top: area.y, width: area.width, height: area.height }}
          />
        ))}
      </div>
      <FlatPlanEdges
        width={layout.width}
        height={layout.height}
        rows={route.rows}
        nodes={layout.nodes}
        edges={layout.edges}
        litEdges={litEdges}
        onHoverEdge={onHoverEdge}
      />
      <div className="fp-cards">
        {layout.nodes.map((node) =>
          node.row.kind === "branch" ? (
            <FlatBranchNode
              key={node.row.key}
              node={node}
              row={node.row}
              area={areaByKey.get(node.row.key)}
              byId={byId}
              viewportWidth={viewportWidth}
              onToggle={onToggleBranch}
            />
          ) : (
            <FlatTaskNode
              key={node.row.key}
              node={node}
              rowKey={node.row.key}
              job={node.row.job}
              zone={zone}
              project={project}
              byId={byId}
              now={activityForJob(zone, node.row.job, now)}
              selected={node.row.key === selectedKey}
              traced={litNodes.has(node.index)}
              actorScale={actorScale}
              observerRoot={observerRoot}
              onSelect={onSelectTask}
              onHover={onHoverTask}
              onAsk={onAsk}
            />
          ),
        )}
      </div>
    </div>
  );
}

function useTraceState(
  route: ReturnType<typeof flatRoute>,
  selectedIndex: number,
  hoveredTaskIndex: number | null,
  hoveredEdge: HoveredEdge | null,
) {
  return useMemo(() => {
    const validEdge =
      hoveredEdge && route.edges.some((e) => e.from === hoveredEdge.from && e.to === hoveredEdge.to)
        ? hoveredEdge
        : null;
    const hasHoveredCard = hoveredTaskIndex !== null && hoveredTaskIndex < route.rows.length;
    const focusNode = hasHoveredCard ? hoveredTaskIndex : validEdge === null ? selectedIndex : -1;
    const related = relatedGraph(route.edges, focusNode);
    const cardTracing = focusNode >= 0 && related.nodes.size > 0;
    const wireTracing = !cardTracing && validEdge !== null;
    const litEdges = cardTracing
      ? related.edges
      : wireTracing && validEdge
        ? new Set([`${validEdge.from}:${validEdge.to}`])
        : new Set<string>();
    const litNodes = cardTracing
      ? new Set([...related.nodes, focusNode])
      : wireTracing && validEdge
        ? new Set([validEdge.from, validEdge.to])
        : new Set<number>();
    return { tracing: cardTracing || wireTracing, litEdges, litNodes };
  }, [route.edges, route.rows.length, selectedIndex, hoveredTaskIndex, hoveredEdge]);
}

function usePlanSession(zoneId: number) {
  const [zoneWas, setZoneWas] = useState(zoneId);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [hoveredTaskIndex, setHoveredTaskIndex] = useState<number | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<HoveredEdge | null>(null);
  const [viewportWidth, setViewportWidth] = useState(DEFAULT_WIDTH);
  const [actorScale, setActorScale] = useState(1);
  const [detailHeight, setDetailHeight] = useState(0);
  const [creatingTask, setCreatingTask] = useState(false);

  if (zoneWas !== zoneId) {
    setZoneWas(zoneId);
    setOverrides(new Map());
    setSelectedKey(null);
    setHoveredTaskIndex(null);
    setHoveredEdge(null);
    setActorScale(1);
    setDetailHeight(0);
    setCreatingTask(false);
  }

  return {
    overrides,
    setOverrides,
    selectedKey,
    setSelectedKey,
    hoveredTaskIndex,
    setHoveredTaskIndex,
    hoveredEdge,
    setHoveredEdge,
    viewportWidth,
    setViewportWidth,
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

function PlanBody({
  bodyRef,
  viewportRef,
  zone,
  project,
  owner,
  canCreateTask,
  hasCanvas,
  hasRealTasks,
  route,
  layout,
  byId,
  now,
  focus,
  focusBox,
  pill,
  selectedKey,
  selectedJob,
  selectedRow,
  litNodes,
  litEdges,
  tracing,
  viewportWidth,
  actorScale,
  observerRoot,
  detailHeight,
  onViewportSize,
  onTransformChange,
  onClearSelected,
  onToggleBranch,
  onSelectTask,
  onHoverTask,
  onHoverEdge,
  onDetailHeight,
  onNewTask,
  onAsk,
}: {
  bodyRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.RefObject<CanvasViewportHandle | null>;
  zone: Zone;
  project: number;
  owner: string;
  canCreateTask: boolean;
  hasCanvas: boolean;
  hasRealTasks: boolean;
  route: ReturnType<typeof flatRoute>;
  layout: ReturnType<typeof canvasLayout>;
  byId: ReadonlyMap<number, Zone["steps"][number]>;
  now: Readonly<Record<string, Now>>;
  focus: ReturnType<typeof useCanvasFocus>;
  focusBox: ReturnType<typeof initialFocusBox>;
  pill: ReturnType<typeof useCanvasFocusLayout>;
  selectedKey: string | null;
  selectedJob: Zone["steps"][number] | null;
  selectedRow: ReturnType<typeof flatRoute>["rows"][number] | null;
  litNodes: ReadonlySet<number>;
  litEdges: ReadonlySet<string>;
  tracing: boolean;
  viewportWidth: number;
  actorScale: number;
  observerRoot: Element | null;
  detailHeight: number;
  onViewportSize: (size: { width: number; height: number }) => void;
  onTransformChange: (view: { x: number; y: number; scale: number }) => void;
  onClearSelected: () => void;
  onToggleBranch: (key: string, folded: boolean) => void;
  onSelectTask: (key: string) => void;
  onHoverTask: (index: number | null) => void;
  onHoverEdge: (edge: HoveredEdge | null) => void;
  onDetailHeight: (height: number) => void;
  onNewTask: () => void;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}) {
  const { t } = useTranslation(["app", "tasks"]);
  return (
    <div ref={bodyRef} className="fp-body">
      {!hasCanvas ? (
        <EmptyThread zone={zone} project={project} owner={owner} canCreate={canCreateTask} onNewTask={onNewTask} />
      ) : (
        <CanvasViewport
          ref={viewportRef}
          worldWidth={layout.width}
          worldHeight={layout.height}
          resetKey={focus.resetKey}
          initialFocus={focusBox}
          bottomInset={detailHeight}
          ariaLabel={t("app:flatPlan.label")}
          className="fp-viewport"
          onViewportSize={onViewportSize}
          onTransformChange={onTransformChange}
          onBackgroundClick={onClearSelected}
          onUserInteract={focus.onUserInteract}
          onUserReset={focus.onUserReset}
        >
          <PlanWorld
            zone={zone}
            project={project}
            route={route}
            layout={layout}
            byId={byId}
            now={now}
            selectedKey={selectedKey}
            litNodes={litNodes}
            litEdges={litEdges}
            tracing={tracing}
            viewportWidth={viewportWidth}
            actorScale={actorScale}
            observerRoot={observerRoot}
            onToggleBranch={onToggleBranch}
            onSelectTask={onSelectTask}
            onHoverTask={onHoverTask}
            onHoverEdge={onHoverEdge}
            onAsk={onAsk}
          />
        </CanvasViewport>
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
          earlierIds={selectedRow?.kind === "task" ? selectedRow.earlierIds : undefined}
          onHeightChange={onDetailHeight}
          onClose={onClearSelected}
          onAsk={onAsk}
        />
      )}
    </div>
  );
}

function usePlanHandlers(
  session: ReturnType<typeof usePlanSession>,
  focus: ReturnType<typeof useCanvasFocus>,
  route: ReturnType<typeof flatRoute>,
) {
  const { setViewportWidth, setActorScale, setOverrides, setHoveredTaskIndex, setHoveredEdge, setSelectedKey } =
    session;
  const onViewportSize = useCallback(
    (size: { width: number; height: number }) => {
      focus.onViewportSize(size);
      if (size.width > 0) {
        setViewportWidth((prev) => (Math.abs(prev - size.width) < 1 ? prev : Math.floor(size.width)));
      }
    },
    [focus, setViewportWidth],
  );
  const onTransformChange = useCallback(
    (view: { x: number; y: number; scale: number }) => {
      focus.onTransformChange(view);
      const snapped = Math.round(Math.min(2.5, Math.max(0.5, view.scale)) * 4) / 4;
      setActorScale((prev) => (prev === snapped ? prev : snapped));
    },
    [focus, setActorScale],
  );
  const onToggleBranch = useCallback(
    (key: string, folded: boolean) => {
      focus.markExploring();
      setOverrides((prev) => new Map(prev).set(key, folded));
    },
    [focus, setOverrides],
  );
  const onToggleHistory = useCallback(() => {
    setHoveredTaskIndex(null);
    setHoveredEdge(null);
    focus.toggleHistory();
  }, [focus, setHoveredTaskIndex, setHoveredEdge]);
  const onSelectTask = useCallback(
    (key: string) => setSelectedKey((prev) => (prev === key ? null : key)),
    [setSelectedKey],
  );
  const onJumpTask = useCallback(
    (taskId: number) => {
      const foldedOwner = route.rows.find((r) => r.kind === "branch" && r.folded && r.ids.includes(taskId));
      if (foldedOwner) setOverrides((prev) => new Map(prev).set(foldedOwner.key, false));
      setSelectedKey(`task:${taskId}`);
      focus.revealTask(taskId, { openHistoryIfHidden: true });
    },
    [route.rows, focus, setOverrides, setSelectedKey],
  );
  return { onViewportSize, onTransformChange, onToggleBranch, onToggleHistory, onSelectTask, onJumpTask };
}

function usePlanLayout(
  route: ReturnType<typeof flatRoute>,
  viewportWidth: number,
  uiSize: number,
  byId: ReadonlyMap<number, Zone["steps"][number]>,
  zone: Zone,
  now: Readonly<Record<string, Now>>,
) {
  const { t } = useTranslation("app");
  return useMemo(() => {
    const offCardAsk = t("flatPlan.offCardAsk");
    const formatWaits = {
      one: (names: string) => t("flatPlan.waitsFor", { names }),
      more: (name: string, count: number) => t("flatPlan.waitsForMore", { name, count }),
    };
    return canvasLayout(route, viewportWidth > 0 ? viewportWidth : DEFAULT_WIDTH, {
      uiSize,
      titleFor: (job) => stepHeading(job, offCardAsk),
      noteFor: (job) => {
        const kind = jobKind(job, byId);
        const waits = kind === "wait" ? waitingNames(job, byId) : [];
        return cardNoteText(kind, job, waits, activityForJob(zone, job, now), formatWaits);
      },
    });
  }, [route, viewportWidth, uiSize, byId, zone, now, t]);
}

export function FlatPlan({ zone, project, onAsk }: FlatPlanProps) {
  const { t } = useTranslation(["app", "tasks"]);
  const { t: tr } = useTranslation("chat");
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<CanvasViewportHandle>(null);
  const [observerRoot, setObserverRoot] = useState<Element | null>(null);

  const session = usePlanSession(zone.id);
  const { setSelectedKey, setOverrides } = session;
  const groups = useStore((s) => s.groups) ?? EMPTY_GROUPS;
  const canCreateTask = takesWork(groups, zone.id);
  const { owner: threadOwner, resting: ownerResting } = useMemo(() => threadOwnerState(zone, groups), [zone, groups]);
  const realDoneCount = useMemo(() => completedTaskCount(zone), [zone]);
  const hasRealTasks = useMemo(() => zone.steps.some((s) => s.id > 0), [zone.steps]);
  const onlyDone = useMemo(() => !zone.steps.some((s) => s.state !== "done"), [zone.steps]);

  const clearSelected = useCallback(() => setSelectedKey(null), [setSelectedKey]);
  const selectedTaskId = session.selectedKey?.startsWith("task:") ? Number(session.selectedKey.slice(5)) : null;

  const onAllTasksFinished = useCallback(
    (finishedIds: number[]) => {
      const finished = new Set(finishedIds);
      const historyRoute = flatRoute(zone.steps, new Map(), "history");
      const next = new Map<string, boolean>();
      for (const area of historyRoute.areas) {
        if (area.done) next.set(area.key, !area.ids.some((id) => finished.has(id)));
      }
      setOverrides(next);
    },
    [zone.steps, setOverrides],
  );

  const focus = useCanvasFocus({
    project,
    threadId: zone.id,
    jobs: zone.steps,
    selectedTaskId: selectedTaskId !== null && Number.isFinite(selectedTaskId) ? selectedTaskId : null,
    viewportRef,
    bottomInset: session.detailHeight,
    onClearSelection: clearSelected,
    onAllTasksFinished,
  });

  useEscapeClear(rootRef, session.selectedKey !== null, clearSelected);

  const now = useStore(
    useMemo(
      () => nowReader({ zones: [zone], links: [] }, (kind) => tr(`run.now.${kind}`), t("app:office.failed")),
      [zone, t, tr],
    ),
  );
  const { uiSize } = usePrefs();
  const byId = useMemo(() => new Map(zone.steps.map((s) => [s.id, s])), [zone.steps]);
  const route = useMemo(
    () => flatRoute(zone.steps, session.overrides, focus.view),
    [zone.steps, session.overrides, focus.view],
  );
  const layout = usePlanLayout(route, session.viewportWidth, uiSize, byId, zone, now);
  const pill = useCanvasFocusLayout(focus, layout.nodes);
  const focusBox = useMemo(() => initialFocusBox(layout.nodes, byId), [layout.nodes, byId]);

  const selectedIndex = session.selectedKey ? route.rows.findIndex((r) => r.key === session.selectedKey) : -1;
  const selectedRow = selectedIndex >= 0 ? route.rows[selectedIndex] : null;
  const selectedJob = selectedRow?.kind === "task" ? selectedRow.job : null;
  const { tracing, litEdges, litNodes } = useTraceState(
    route,
    selectedIndex,
    session.hoveredTaskIndex,
    session.hoveredEdge,
  );
  const hasCanvas = route.rows.length > 0;
  const mapContentHeight = hasCanvas ? Math.ceil(layout.height) : EMPTY_MAP_HEIGHT;

  useLayoutEffect(() => {
    const el = hasCanvas ? (bodyRef.current?.querySelector("[data-canvas-viewport]") ?? null) : null;
    setObserverRoot((prev) => (prev === el ? prev : el));
  }, [hasCanvas]);

  const handlers = usePlanHandlers(session, focus, route);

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
      <CompletedLine
        count={realDoneCount}
        onlyDone={onlyDone}
        expanded={focus.view === "history"}
        onToggle={handlers.onToggleHistory}
      />

      <PlanBody
        bodyRef={bodyRef}
        viewportRef={viewportRef}
        zone={zone}
        project={project}
        owner={threadOwner}
        canCreateTask={canCreateTask}
        hasCanvas={hasCanvas}
        hasRealTasks={hasRealTasks}
        route={route}
        layout={layout}
        byId={byId}
        now={now}
        focus={focus}
        focusBox={focusBox}
        pill={pill}
        selectedKey={session.selectedKey}
        selectedJob={selectedJob}
        selectedRow={selectedRow}
        litNodes={litNodes}
        litEdges={litEdges}
        tracing={tracing}
        viewportWidth={session.viewportWidth}
        actorScale={session.actorScale}
        observerRoot={observerRoot}
        detailHeight={session.detailHeight}
        onViewportSize={handlers.onViewportSize}
        onTransformChange={handlers.onTransformChange}
        onClearSelected={clearSelected}
        onToggleBranch={handlers.onToggleBranch}
        onSelectTask={handlers.onSelectTask}
        onHoverTask={session.setHoveredTaskIndex}
        onHoverEdge={session.setHoveredEdge}
        onDetailHeight={session.setDetailHeight}
        onNewTask={() => session.setCreatingTask(true)}
        onAsk={onAsk}
      />

      {session.creatingTask && <NewTaskDialog groupId={zone.id} onClose={() => session.setCreatingTask(false)} />}
    </div>
  );
}
