// The task map: a tree of cards that grows downwards, drawn as glass where the computer can, and as calm plain cards
// where it cannot. Words, places, lines and clicks are the same in both. The map is as large as it has to be; the panel
// shows a part of it, and whoever looks moves it by hand.
import "./glassmap.css";

import { type RefObject, useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { usePrefs } from "../../lib/prefs";
import { GoalCard, TaskCard } from "./Card";
import type { GlassMapProps, MapTask, TaskState } from "./contract";
import { modelOf } from "./glass/scene";
import { useGlass } from "./glass/useGlass";
import { Lens } from "./lens";
import { linesOf, pathOf } from "./lines";
import { type MapView, type Picture } from "./mapView";
import { CARD_WIDTH, placeOf } from "./place";
import { type NodeId, planOf } from "./plan";
import type { Room } from "./sight";
import { useMapView } from "./useMapView";
import { useShown } from "./useShown";
import { useSizes } from "./useSizes";

/** The goal: as wide as the panel lets it be, and not wider than this. */
const GOAL = { most: 380, side: 20 };
/** The row with the files, and what is free below the goal with it and without it (glassmap.css). */
const FILES = 32;
const BELOW = { goal: 6, files: 12, alone: 22 };

function useBox(ref: RefObject<HTMLElement | null>) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const read = () =>
      setBox((old) =>
        old.width === el.clientWidth && old.height === el.clientHeight
          ? old
          : { width: el.clientWidth, height: el.clientHeight },
      );
    const observer = new ResizeObserver(read);
    observer.observe(el);
    read();
    return () => observer.disconnect();
  }, [ref]);
  return box;
}

/** What stays at the bottom of the panel, whatever the map does. */
const heldOf = (goal: number, files: boolean): number => {
  if (files) return (goal ? goal + BELOW.goal : 0) + FILES + BELOW.files;
  return goal ? goal + BELOW.alone : 0;
};

export function GlassMap({ tasks, goal, files, hidden = false, onTask, onFiles }: GlassMapProps) {
  const { t } = useTranslation("app");
  const ref = useRef<HTMLElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const { width, height } = useBox(ref);
  const reduced = usePrefs().motion === "reduce";
  const [unfolded, setUnfolded] = useState(false);
  const { sizes, words } = useSizes();

  const plan = useMemo(() => planOf(tasks, !!goal, unfolded), [tasks, goal, unfolded]);
  const withFiles = files !== undefined;
  const goalWidth = Math.min(GOAL.most, (width || 600) - 2 * GOAL.side);
  const goalHeight = goal ? (sizes.get("goal")?.h ?? 0) : 0;
  const held = heldOf(goalHeight, withFiles);
  const placed = useMemo(
    () => placeOf(plan, !!goal, (id) => sizes.get(id)?.h ?? 0, height - held),
    [plan, goal, sizes, height, held],
  );
  const lens = useMemo(() => new Lens(width || 600, height || 800), [width, height]);
  const byId = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const folds = useCallback((id: NodeId) => typeof id === "number" && byId.get(id)?.state === "done", [byId]);

  const { face, quick, show } = useGlass(ref, holder, hidden, reduced);
  const on = face === "glass";
  const inPlan = useMemo(() => plan.ranks.flatMap((rank) => rank.ids), [plan]);
  const known = width > 0 && inPlan.every((id) => sizes.has(id)) && (!goal || sizes.has("goal"));
  const shown = useShown(placed, String(known), reduced || (on && !quick), folds);
  const lines = useMemo(
    () =>
      plan.links.every(({ from, to }) => shown.spots.has(from) && (to === "goal" || shown.spots.has(to)))
        ? linesOf(plan, shown.spots, shown.frame)
        : [],
    [plan, shown],
  );

  const picture = useMemo((): Picture | null => {
    // (for a moment after they are measured the cards still stand where they were without any height)
    if (!known || [...shown.spots.values()].some((s) => !s.h)) return null;
    const those = (...states: TaskState[]) => inPlan.filter((id) => states.includes(byId.get(id)!.state));
    const room: Room = { width, height, map: shown.frame, goal: { w: goalWidth, h: goalHeight }, held };
    return {
      spots: shown.spots,
      room,
      lens,
      model: modelOf({ lines, spots: shown.spots, sizes, tasks: byId }),
      goal,
      waiting: those("waiting"),
      failed: those("failed", "stuck"),
      running: those("running"),
      moving: shown !== placed,
      drawn: face === "plain",
    };
  }, [known, inPlan, byId, goalHeight, held, width, height, shown, goalWidth, lens, lines, sizes, goal, placed, face]);
  // (a weak graphics card only lights the edge of the card under the pointer)
  const turns = !reduced && (!on || quick);
  const view = useMapView(ref, Math.min(...byId.keys()), show, picture, { still: reduced, turns });

  // (in the order they are read; whoever is on the way out comes last)
  const ids = [...inPlan, ...[...shown.spots.keys()].filter((id) => typeof id === "number" && !inPlan.includes(id))];
  const cards = ids.map((id) => byId.get(id as number)).filter((task): task is MapTask => !!task);
  const toggle = () => {
    view.hold("done");
    setUnfolded((old) => !old);
  };

  return (
    <section ref={ref} className={`gm is-${face}`} aria-label={t("glassmap.label")}>
      <div ref={holder} className="gm-glass" aria-hidden />
      <div className="gm-sheet">
        {face === "plain" && (
          <svg className="gm-lines" width={width} height={height} aria-hidden>
            {lines.map((line) => (
              <path key={line.key} d={pathOf(line)} className={line.past ? "is-past" : ""} opacity={line.seen} />
            ))}
          </svg>
        )}
        {shown.spots.has("done") && plan.done > 0 && (
          <button
            type="button"
            className={`gm-fold ${unfolded ? "is-open" : ""}`}
            data-card="done"
            aria-expanded={unfolded}
            onClick={toggle}
          >
            <span>{t("glassmap.done", { count: plan.done })}</span>
            {unfolded ? <span>{t("glassmap.fold")}</span> : <Icon name="chevron-down" size={14} />}
          </button>
        )}
        {cards.map((task) => (
          <TaskCard key={task.id} task={task} width={CARD_WIDTH} words={words} onTask={onTask} />
        ))}
      </div>
      {goal && <GoalCard goal={goal} width={goalWidth} words={words} />}
      {withFiles && known && (
        <button type="button" className="gm-files" style={{ width: `${goalWidth - 24}px` }} onClick={onFiles}>
          <span>{t("glassmap.files")}</span>
          <span>{t("glassmap.fileCount", { count: files })}</span>
          <Icon name="chevron-right" size={14} />
        </button>
      )}
      <OutOfSight view={view} />
    </section>
  );
}

/** One line at the edge next to what is out of sight and matters. */
function OutOfSight({ view }: { view: MapView }) {
  const { t } = useTranslation("app");
  const far = useSyncExternalStore(view.subscribe, view.farAway);
  if (!far) return null;
  const { side, along, count, asks, nearest } = far;
  const upright = side === "left" || side === "right";
  const at = upright
    ? { [side]: "6px", top: `clamp(6px, ${along}px, var(--bottom) - 32px)`, translate: "0 -50%" }
    : {
        left: `clamp(70px, ${along}px, 100% - 70px)`,
        translate: "-50% 0",
        top: side === "top" ? "6px" : "calc(var(--bottom) - 32px)",
      };
  const icon = <Icon name="chevron-down" size={14} />;
  return (
    <button
      type="button"
      className={`gm-far is-${side} ${asks ? "is-asking" : ""}`}
      style={at}
      onClick={() => view.glideTo(nearest)}
    >
      {side === "left" && icon}
      <span>{t(asks ? "glassmap.waitsFar" : "glassmap.runsFar", { count })}</span>
      {side !== "left" && icon}
    </button>
  );
}
