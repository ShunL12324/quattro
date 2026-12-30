// The project's threads side by side on one canvas, each with its own map in small: first what moves, below what rests.
import "./flat-plan.css"; // (the header is the same as inside a thread)
import "./flat-overview.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { usePrefs } from "../../lib/prefs";
import { useStore } from "../../lib/store";
import { clampTransform, type ViewportSpace, type ViewportTransform } from "./canvas-viewport-math";
import { CanvasViewport, type CanvasViewportHandle } from "./CanvasViewport";
import { headerCounts } from "./flat-plan-helpers";
import { ZoomBar } from "./FlatPlanChrome";
import type { Model, Now, Zone } from "./model";
import { hasMap, inColumns, isZoneAllDone, splitOverviewZones } from "./overview";
import { OverviewThread } from "./OverviewThread";
import { smallTree } from "./small-tree";
import { treeOf } from "./tree-maps";

export interface FlatOverviewProps {
  model: Model;
  project: number;
  known: boolean;
  now: Record<string, Now>;
  answered: { id: number; name: string } | null;
  asking: { thread: number } | null;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

/** Free on both sides of the canvas, and between two threads. */
const SIDE = 16;
const GAP = 14;
/** As many threads stand side by side as have this much room; what rests needs less. */
const ROOM = { active: 165, resting: 112 };
const MOST = { active: 6, resting: 8 };
/** About how high the name and the lines above a map are. */
const WORDS = 90;

const home = (space: ViewportSpace) => clampTransform({ x: 0, y: 0, scale: 1 }, space);
const isAway = ({ x, y, scale }: ViewportTransform) => Math.abs(scale - 1) > 0.02 || Math.abs(x) > 8 || Math.abs(y) > 8;

export function FlatOverview(props: FlatOverviewProps) {
  const { model, project, known } = props;
  const { t } = useTranslation("app");
  if (!model.zones.length) {
    return (
      <div className="flat-overview" data-flat-view="overview">
        {known && <p className="flat-ov-empty">{t("office.allFree")}</p>}
      </div>
    );
  }
  return <Threads key={project} {...props} />;
}

function Threads({ model, project, now, answered, asking, onAsk }: FlatOverviewProps) {
  const { t } = useTranslation("app");
  const { uiSize } = usePrefs();
  const { active, resting } = useMemo(() => splitOverviewZones(model.zones), [model.zones]);
  const viewport = useRef<CanvasViewportHandle>(null);
  const [width, setWidth] = useState(389);
  const [away, setAway] = useState(false);
  const { ref: world, height } = useHeight();
  const toHome = useCallback(() => viewport.current?.reset(undefined, { smooth: true }), []);

  const words = { uiSize, offCardAsk: t("flatPlan.offCardAsk"), resting: false };

  const section = (zones: Zone[], kind: "active" | "resting") => {
    const inner = width - 2 * SIDE;
    const count = Math.max(1, Math.min(MOST[kind], Math.floor((inner + GAP) / ROOM[kind])));
    const each = Math.floor((inner - GAP * (count - 1)) / count);
    // (by the maps alone, not by the words: those change all the time, and no thread shall change its place for them)
    const trees = new Map(zones.filter(hasMap).map((zone) => [zone.id, treeOf(zone, width, words)]));
    const high = ({ id }: Zone) => WORDS + (trees.has(id) ? smallTree(trees.get(id)!, each).height : 0);
    return (
      <div className={`flat-ov-section is-${kind}`}>
        {inColumns(zones, count, high).map((column, i) => (
          // eslint-disable-next-line @eslint-react/no-array-index-key -- a column is its place
          <div key={i} className="flat-ov-column" style={{ width: each }}>
            {column.map((zone) => (
              <OverviewThread
                key={zone.id}
                zone={zone}
                project={project}
                zones={model.zones}
                links={model.links}
                now={now}
                quiet={kind === "resting"}
                answered={answered?.id === zone.id ? answered.name : undefined}
                asking={asking?.thread === zone.id}
                onAsk={onAsk}
                map={trees.get(zone.id) ?? null}
                width={each}
              />
            ))}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="flat-overview" data-flat-view="overview">
      <OverviewHeader model={model} project={project} resting={resting}>
        <ZoomBar
          middle={away ? "back" : null}
          onZoomOut={() => viewport.current?.zoomOut()}
          onZoomIn={() => viewport.current?.zoomIn()}
          onMiddle={toHome}
        />
      </OverviewHeader>
      <CanvasViewport
        ref={viewport}
        className="flat-ov-viewport"
        worldWidth={width}
        worldHeight={height}
        resetKey={project}
        home={home}
        followHome
        ariaLabel={t("flatOverview.label")}
        onViewportSize={(size) => size.width > 0 && setWidth(size.width)}
        onTransformChange={(view) => setAway(isAway(view))}
        onUserReset={toHome}
      >
        <div ref={world} className="flat-ov-world" style={{ width }}>
          {active.length > 0 && section(active, "active")}
          {resting.length > 0 && (
            <>
              <div className="flat-ov-label">{t("flatOverview.resting")}</div>
              {section(resting, "resting")}
            </>
          )}
        </div>
      </CanvasViewport>
    </div>
  );
}

/** How high the threads are together. Read when they change size, and taken over in the next frame. */
function useHeight() {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => el.offsetHeight && setHeight(el.offsetHeight));
    };
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  return { ref, height };
}

function OverviewHeader({
  model,
  project,
  resting,
  children,
}: {
  model: Model;
  project: number;
  resting: Zone[];
  children: React.ReactNode;
}) {
  const { t } = useTranslation("app");
  const name = useStore((s) => s.groups.find((g) => g.id === project)?.name ?? "");
  const counts = model.zones.map(headerCounts);
  const sum = (of: "asks" | "blocked" | "running") => counts.reduce((all, one) => all + one[of], 0);
  const [asks, blocked, running] = [sum("asks"), sum("blocked"), sum("running")];
  const finished = resting.filter(isZoneAllDone).length;
  return (
    <header className="fp-head">
      <div className="fp-head-bar flat-ov-counts">
        {asks > 0 && <span className="is-ask">{t("flatPlan.countAsk", { count: asks })}</span>}
        {blocked > 0 && <span className="is-bad">{t("flatPlan.countBad", { count: blocked })}</span>}
        {running > 0 && <span className="is-run">{t("flatPlan.countRun", { count: running })}</span>}
      </div>
      {name && <h1 className="fp-head-title">{name}</h1>}
      <div className="flat-ov-sum">
        <p>
          <b>{t("flatOverview.sum", { count: model.zones.length })}</b>
          {resting.length > 0 && ` · ${t("flatOverview.sumResting", { count: resting.length })}`}
          {finished > 0 && `${t("flatOverview.comma")}${t("flatOverview.sumFinished", { count: finished })}`}
        </p>
        {children}
      </div>
    </header>
  );
}
