// The project's threads below each other, each with its own map in small: first what moves, behind one line what rests.
import "./flat-plan.css"; // (the controls are the same as below a thread's map)
import "./flat-overview.css";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { usePrefs } from "../../lib/prefs";
import { projectLine } from "../../lib/projectLine";
import { useStore } from "../../lib/store";
import { QuietLine } from "../../ui/QuietLine";
import { ZoomLine } from "./FlatPlanChrome";
import type { Model, Now, Zone } from "./model";
import { hasMap, splitOverviewZones } from "./overview";
import { OverviewThread } from "./OverviewThread";
import { treeOf } from "./tree-maps";
import { useColumnZoom } from "./useColumnZoom";

export interface FlatOverviewProps {
  model: Model;
  project: number;
  known: boolean;
  now: Record<string, Now>;
  answered: { id: number; name: string } | null;
  asking: { thread: number } | null;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
}

export function FlatOverview(props: FlatOverviewProps) {
  const { model, project, known } = props;
  const { t } = useTranslation("app");
  return (
    <section className="flat-overview" data-flat-view="overview" aria-label={t("flatOverview.label")}>
      {model.zones.length > 0 ? <Threads key={project} {...props} /> : known && <Empty project={project} />}
    </section>
  );
}

/** Nothing to draw does not mean that nobody waits: it says what Headquarters' row says. */
function Empty({ project }: { project: number }) {
  const { t } = useTranslation(["app", "common"]);
  return <p className="flat-ov-empty">{useStore((s) => projectLine(s, project, t))}</p>;
}

function Threads({ model, project, now, answered, asking, onAsk }: FlatOverviewProps) {
  const { t } = useTranslation("app");
  const { uiSize } = usePrefs();
  const { active, resting } = useMemo(() => splitOverviewZones(model.zones), [model.zones]);
  const { ref, width } = useWidth();
  const { ref: scroller, scale, zoomIn, zoomOut, reset, drag } = useColumnZoom();
  const [open, setOpen] = useState(false);
  const words = { uiSize, offCardAsk: t("flatPlan.offCardAsk"), resting: false };

  const row = (zone: Zone, quiet: boolean) => (
    <OverviewThread
      key={zone.id}
      zone={zone}
      project={project}
      zones={model.zones}
      links={model.links}
      now={now}
      quiet={quiet}
      answered={answered?.id === zone.id ? answered.name : undefined}
      asking={asking?.thread === zone.id}
      onAsk={onAsk}
      map={hasMap(zone) ? treeOf(zone, width, words) : null}
      width={width}
    />
  );

  return (
    <>
      <div ref={scroller} className="flat-ov-scroll" data-scale={scale.toFixed(3)} {...drag}>
        <div className="flat-ov-world" style={scale === 1 ? undefined : { zoom: scale, width: `${scale * 100}%` }}>
          <div ref={ref} className="flat-ov-list">
            {active.map((zone) => row(zone, false))}
          </div>
          {resting.length > 0 && (
            <QuietLine open={open} count={resting.length} onClick={() => setOpen(!open)}>
              {t("flatOverview.resting")}
            </QuietLine>
          )}
          {open && <div className="flat-ov-list is-resting">{resting.map((zone) => row(zone, true))}</div>}
        </div>
      </div>
      <ZoomLine
        middle={scale === 1 ? null : { step: "back", label: t("flatOverview.fitWidth"), onClick: reset }}
        onZoomOut={zoomOut}
        onZoomIn={zoomIn}
      />
    </>
  );
}

/** How wide a thread may be. Read when the panel changes size, and taken over in the next frame. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(330);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const now = el.clientWidth;
        // (hidden, it has no width: the last one stays; and zooming rounds it by a pixel, which is no change)
        if (now) setWidth((was) => (Math.abs(now - was) > 1 ? now : was));
      });
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  return { ref, width };
}
