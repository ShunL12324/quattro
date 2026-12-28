import "./flat-plan.css";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { shownName } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { canvasLayout } from "./canvas-layout";
import { CanvasViewport } from "./CanvasViewport";
import { activityForJob, initialFocusBox, relatedGraph, restingPeople, urgentCounts } from "./flat-plan-helpers";
import { flatRoute } from "./flat-route";
import { FlatPlanDetail } from "./FlatPlanDetail";
import { FlatPlanEdges } from "./FlatPlanEdges";
import { FlatBranchNode, FlatTaskNode } from "./FlatPlanNode";
import { type Held, nowReader, type Zone } from "./model";

const DEFAULT_WIDTH = 389;

export interface FlatPlanProps {
  zone: Zone;
  project: number;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

function heldNoticeText(held: Held, t: ReturnType<typeof useTranslation<"app">>["t"]): string {
  if (held.is === "waits") return t("flatPlan.heldWaits", { threads: held.says });
  if (held.is === "stopped") return t("flatPlan.heldStopped");
  if (held.is === "failed") return held.says || t("flatPlan.heldFailed");
  return held.says || t("space.blocked");
}

function ThreadNotice({
  zone,
  onAsk,
}: {
  zone: Zone;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}) {
  const { t } = useTranslation("app");
  const { held } = zone;
  if (!held || held.at !== null) return null;
  if (held.is === "ask" && zone.steps.some((s) => s.state === "ask")) return null;
  if (held.is === "handed") return null;
  const tone = held.is === "ask" ? "ask" : held.is === "failed" || held.is === "bad" ? "bad" : "wait";
  return (
    <div className={`fp-notice is-${tone}`}>
      <span className="fp-notice-text">{heldNoticeText(held, t)}</span>
      {held.is === "ask" && held.askId !== null && (
        <button
          type="button"
          className="fp-ask-btn"
          data-flat-ask=""
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onAsk(zone.id, { x: r.left, y: r.bottom }, held.askId ?? undefined);
          }}
        >
          {t("flatPlan.answer")}
        </button>
      )}
    </div>
  );
}

function RestingBar({ zone, project }: { zone: Zone; project: number }) {
  const { t } = useTranslation("app");
  const people = restingPeople(zone);
  if (!people.length) return null;
  return (
    <div className="fp-unlinked" aria-label={t("flatPlan.unlinked")}>
      {people.map(({ one }) => {
        const label = shownName(one.name);
        return (
          <button
            key={one.name}
            type="button"
            className="fp-unlinked-btn"
            aria-label={t("flatPlan.viewMember", { name: label })}
            {...tip(label)}
            onClick={() => actions.openMember(one.name, zone.id)}
          >
            <Avatar form={one.figure} seed={`${project}:${one.name}`} size="sm" />
            <span className="fp-unlinked-name">{label}</span>
            <span className="fp-unlinked-now">{t("threads.state.idle")}</span>
          </button>
        );
      })}
    </div>
  );
}

function PlanHeader({ zone, project }: { zone: Zone; project: number }) {
  const { t } = useTranslation("app");
  const titleText = zone.name || zone.goal || "";
  const goalText = zone.goal && zone.goal !== titleText ? zone.goal : null;
  const { asks, blocked } = urgentCounts(zone);
  return (
    <header className="fp-head">
      <div className="fp-head-bar">
        <button type="button" className="fp-back" data-flat-back="" onClick={() => void actions.open(project)}>
          <Icon name="back" size={14} />
          <span>{t("space.back")}</span>
        </button>
        {(asks > 0 || blocked > 0) && (
          <span className="fp-head-badges">
            {asks > 0 && <span className="fp-head-badge is-ask">{t("office.waitsForYou", { count: asks })}</span>}
            {blocked > 0 && (
              <span className="fp-head-badge is-bad">{t("flatOverview.blockedCount", { count: blocked })}</span>
            )}
          </span>
        )}
      </div>
      <div className="fp-head-main">
        <span className="fp-head-title" {...tip(titleText)}>
          {titleText}
        </span>
        {zone.total > 0 && (
          <span className="fp-head-count">{t("flatPlan.stepsDone", { done: zone.done, total: zone.total })}</span>
        )}
      </div>
      {goalText !== null && (
        <p className="fp-head-goal" {...tip(goalText)}>
          {goalText}
        </p>
      )}
    </header>
  );
}

export function FlatPlan({ zone, project, onAsk }: FlatPlanProps) {
  const { t } = useTranslation("app");
  const { t: tr } = useTranslation("chat");
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const [zoneWas, setZoneWas] = useState(zone.id);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [viewportWidth, setViewportWidth] = useState(DEFAULT_WIDTH);
  const [actorScale, setActorScale] = useState(1);
  const [observerRoot, setObserverRoot] = useState<Element | null>(null);

  if (zoneWas !== zone.id) {
    setZoneWas(zone.id);
    setOverrides(new Map());
    setSelectedKey(null);
    setActorScale(1);
  }

  const clearSelected = useCallback(() => setSelectedKey(null), []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && selectedKey) {
        e.stopPropagation();
        clearSelected();
      }
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [selectedKey, clearSelected]);

  const now = useStore(
    useMemo(
      () => nowReader({ zones: [zone], links: [] }, (kind) => tr(`run.now.${kind}`), t("office.failed")),
      [zone, t, tr],
    ),
  );

  const byId = useMemo(() => new Map(zone.steps.map((s) => [s.id, s])), [zone.steps]);
  const route = useMemo(() => flatRoute(zone.steps, overrides), [zone.steps, overrides]);
  const layout = useMemo(
    () => canvasLayout(route, viewportWidth > 0 ? viewportWidth : DEFAULT_WIDTH),
    [route, viewportWidth],
  );
  const focusBox = useMemo(() => initialFocusBox(layout.nodes, byId), [layout.nodes, byId]);

  const selectedIndex = useMemo(
    () => (selectedKey ? route.rows.findIndex((r) => r.key === selectedKey) : -1),
    [route.rows, selectedKey],
  );
  const selectedJob =
    selectedIndex >= 0 && route.rows[selectedIndex]?.kind === "task" ? route.rows[selectedIndex].job : null;
  const related = useMemo(() => relatedGraph(route.edges, selectedIndex), [route.edges, selectedIndex]);

  const hasCanvas = route.rows.length > 0;
  useLayoutEffect(() => {
    const el = hasCanvas ? (bodyRef.current?.querySelector("[data-canvas-viewport]") ?? null) : null;
    setObserverRoot((prev) => (prev === el ? prev : el));
  }, [hasCanvas]);

  const onViewportSize = useCallback((size: { width: number; height: number }) => {
    if (size.width > 0) setViewportWidth((prev) => (Math.abs(prev - size.width) < 1 ? prev : Math.floor(size.width)));
  }, []);

  const onTransformChange = useCallback((view: { scale: number }) => {
    const snapped = Math.round(Math.min(2.5, Math.max(0.5, view.scale)) * 4) / 4;
    setActorScale((prev) => (prev === snapped ? prev : snapped));
  }, []);

  const onToggleBranch = useCallback((key: string, folded: boolean) => {
    setOverrides((prev) => {
      const next = new Map(prev);
      next.set(key, folded);
      return next;
    });
  }, []);

  const onSelectTask = useCallback((key: string) => {
    setSelectedKey((prev) => (prev === key ? null : key));
  }, []);

  return (
    <div ref={rootRef} className="flat-plan" data-flat-view="plan" data-thread-id={zone.id}>
      <PlanHeader zone={zone} project={project} />
      <ThreadNotice zone={zone} onAsk={onAsk} />
      <RestingBar zone={zone} project={project} />

      <div ref={bodyRef} className="fp-body">
        {route.rows.length === 0 ? (
          <p className="fp-empty">{t("flatPlan.empty")}</p>
        ) : (
          <CanvasViewport
            worldWidth={layout.width}
            worldHeight={layout.height}
            resetKey={zone.id}
            initialFocus={focusBox}
            ariaLabel={t("flatPlan.label")}
            className="fp-viewport"
            onViewportSize={onViewportSize}
            onTransformChange={onTransformChange}
            onBackgroundClick={clearSelected}
          >
            <div
              className={`fp-world${selectedIndex >= 0 ? " has-selection" : ""}`}
              style={{ width: layout.width, height: layout.height }}
            >
              <FlatPlanEdges
                width={layout.width}
                height={layout.height}
                rows={route.rows}
                edges={layout.edges}
                litEdges={related.edges}
              />
              {layout.nodes.map((node) =>
                node.row.kind === "branch" ? (
                  <FlatBranchNode
                    key={node.row.key}
                    node={node}
                    row={node.row}
                    related={related.nodes.has(node.index)}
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
                    related={related.nodes.has(node.index)}
                    actorScale={actorScale}
                    observerRoot={observerRoot}
                    onSelect={onSelectTask}
                    onAsk={onAsk}
                  />
                ),
              )}
            </div>
          </CanvasViewport>
        )}
      </div>

      {selectedJob !== null && (
        <FlatPlanDetail
          job={selectedJob}
          zone={zone}
          project={project}
          byId={byId}
          now={activityForJob(zone, selectedJob, now)}
          onClose={clearSelected}
          onAsk={onAsk}
        />
      )}
    </div>
  );
}
