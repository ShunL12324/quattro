// The task map of a thread as blocks of crystal on metal platforms, with the way to the goal between them. What it says
// and where it leads is the same as on the plain map; only the picture is another.
import "../flat-plan.css";
import "./crystal.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Group } from "../../../lib/api";
import { usePrefs } from "../../../lib/prefs";
import { useStore } from "../../../lib/store";
import type { Job, Zone } from "../../work/model";
import { fitTransform, MIN_HOME_SCALE, overviewStep, type ViewportSpace } from "../canvas-viewport-math";
import { CanvasViewport, type CanvasViewportHandle } from "../CanvasViewport";
import { threadOwnerState } from "../flat-plan-helpers";
import { FocusPill, MapControls, ThreadNotice } from "../FlatPlanChrome";
import { goalOf } from "../tree-maps";
import { useCanvasFocus, useCanvasFocusLayout } from "../useCanvasFocus";
import { CrystalPicture } from "./CrystalPicture";
import { CrystalWords } from "./CrystalWords";
import { type Box, type CrystalLayout, crystalLayout, lineHeights } from "./layout";
import { openJob } from "./open-job";

const DEFAULT_SIZE = { width: 389, height: 560 };
const NO_GROUPS: Group[] = [];

const around = (a: Box, b: Box): Box => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  const [x1, y1] = [Math.max(a.x + a.width, b.x + b.width), Math.max(a.y + a.height, b.y + b.height)];
  return { x, y, width: x1 - x, height: y1 - y };
};

/** What a task needs, and what needs it, as far as it is drawn. */
function traceOf(needs: CrystalLayout["needs"], from: number): Set<number> {
  const found = new Set([from]);
  const walk = (next: (id: number) => readonly number[]) => {
    const open = [from];
    for (let id = open.pop(); id !== undefined; id = open.pop())
      for (const other of next(id))
        if (!found.has(other)) {
          found.add(other);
          open.push(other);
        }
  };
  walk((id) => needs.get(id) ?? []);
  walk((id) => [...needs].filter(([, before]) => before.includes(id)).map(([other]) => other));
  return found;
}

/** Whole when that can be read, else from the top as wide as the view: the goal and how far it is come first. */
function homeOf(layout: CrystalLayout, space: ViewportSpace) {
  const whole = fitTransform(space);
  if (whole.scale >= MIN_HOME_SCALE) return { ...whole, x: Math.round(whole.x), y: Math.round(whole.y) };
  const scale = Math.min(1, space.viewport.width / layout.width);
  const room = space.viewport.height - layout.height * scale;
  return {
    x: Math.round((space.viewport.width - layout.width * scale) / 2),
    // (wide: the goal stands in the middle of the height)
    y: layout.narrow ? 0 : Math.min(0, Math.round(room / 2)),
    scale,
  };
}

function useLayoutOf(zone: Zone, size: { width: number; height: number }) {
  const { uiSize } = usePrefs();
  const { steps, done, total } = zone;
  const { width, height } = size;
  return useMemo(
    () => crystalLayout({ steps, done, total, width, height, uiSize }),
    [steps, done, total, width, height, uiSize],
  );
}

export function CrystalMap({
  zone,
  project,
  onUnavailable,
}: {
  zone: Zone;
  project: number;
  onUnavailable: () => void;
}) {
  const { t } = useTranslation("app");
  const { uiSize } = usePrefs();
  const rootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<CanvasViewportHandle>(null);
  const [size, setSize] = useState(DEFAULT_SIZE);
  /** The task pointed at, or the one that was jumped to. */
  const [pointed, setPointed] = useState<number | null>(null);
  const clear = useCallback(() => setPointed(null), []);

  const groups = useStore((s) => s.groups) ?? NO_GROUPS;
  const { owner, resting } = useMemo(() => threadOwnerState(zone, groups), [zone, groups]);
  const allDone = zone.total > 0 && zone.steps.every((step) => step.state === "done");
  const rests = allDone && owner ? { name: owner, asleep: resting } : null;

  const byId = useMemo(() => new Map<number, Job>(zone.steps.map((step) => [step.id, step])), [zone.steps]);
  const layout = useLayoutOf(zone, size);
  const trace = useMemo(
    () => (pointed !== null && layout.needs.has(pointed) ? traceOf(layout.needs, pointed) : null),
    [layout.needs, pointed],
  );

  const focus = useCanvasFocus({
    project,
    threadId: zone.id,
    jobs: zone.steps,
    selectedTaskId: null,
    viewportRef,
    onClearSelection: clear,
  });
  const nodes = useMemo(
    () => layout.tasks.map(({ id, label, blocks }) => ({ id, ...around(label, blocks) })),
    [layout.tasks],
  );
  const pill = useCanvasFocusLayout(focus, nodes, undefined, true);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || pointed === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      clear();
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [pointed, clear]);

  const { onViewportSize: tellSize, camera, revealTask, goHome } = focus;
  const onViewportSize = useCallback(
    (next: { width: number; height: number }) => {
      tellSize(next);
      if (next.width <= 0 || next.height <= 0) return;
      const [width, height] = [Math.floor(next.width), Math.floor(next.height)];
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    },
    [tellSize],
  );
  const home = useCallback((space: ViewportSpace) => homeOf(layout, space), [layout]);
  const middle = overviewStep(camera.transform, { world: layout, viewport: camera.viewportSize });
  const onJump = (id: number) => {
    const job = byId.get(id);
    if (job && !layout.needs.has(id)) return openJob(zone, job);
    setPointed(id);
    revealTask(id);
  };

  // (a new task that is not drawn is in the list)
  const onShow = () => {
    const job = pill && !layout.needs.has(pill.taskId) ? byId.get(pill.taskId) : undefined;
    if (job) openJob(zone, job);
    else focus.showCurrentWork();
  };

  const lines = lineHeights(uiSize);
  const style = {
    "--cm-name": `${lines.name}px`,
    "--cm-second": `${lines.second}px`,
    "--cm-percent": `${lines.percent}px`,
  } as React.CSSProperties;

  return (
    <div
      ref={rootRef}
      className="flat-plan crystal-map"
      style={style}
      data-flat-view="plan"
      data-map-look="crystal"
      data-thread-id={zone.id}
      data-map-content-height={Math.ceil(layout.height)}
      data-detail-height={0}
    >
      <ThreadNotice zone={zone} />
      <div className="fp-body">
        <CanvasViewport
          ref={viewportRef}
          worldWidth={layout.width}
          worldHeight={layout.height}
          resetKey={focus.resetKey}
          home={home}
          followHome={!focus.reading}
          ariaLabel={t("flatPlan.label")}
          className="fp-viewport"
          onViewportSize={onViewportSize}
          onTransformChange={focus.onTransformChange}
          onBackgroundClick={clear}
          onUserInteract={focus.onUserInteract}
          onUserReset={focus.onUserReset}
          backdrop={
            <CrystalPicture
              layout={layout}
              view={camera.transform}
              size={camera.viewportSize}
              thread={focus.resetKey}
              onUnavailable={onUnavailable}
            />
          }
        >
          <CrystalWords {...{ layout, zone, project, byId, trace, rests }} goal={goalOf(zone)} onHover={setPointed} />
        </CanvasViewport>
        {pill !== null && <FocusPill pill={pill} aboveDetail={false} onShow={onShow} />}
      </div>
      <MapControls
        zone={zone}
        middle={middle}
        onZoomOut={() => viewportRef.current?.zoomOut()}
        onZoomIn={() => viewportRef.current?.zoomIn()}
        onMiddle={() => (middle === "back" ? goHome() : viewportRef.current?.showAll())}
        onJumpTask={onJump}
      />
    </div>
  );
}
