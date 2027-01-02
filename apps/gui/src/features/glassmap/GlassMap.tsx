// The task map: a tree of cards that grows downwards, drawn as glass where the computer can, and as calm plain cards
// where it cannot. Words, places, lines and clicks are the same in both.
import "./glassmap.css";

import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { usePrefs } from "../../lib/prefs";
import { GoalCard, TaskCard } from "./Card";
import type { GlassMapProps, MapTask } from "./contract";
import { sceneOf } from "./glass/scene";
import { useGlass } from "./glass/useGlass";
import { Lens } from "./lens";
import { columnsOf, FILES, linesOf, pathOf, placeOf } from "./place";
import { type NodeId, planOf } from "./plan";
import { useShown } from "./useShown";
import { useSizes } from "./useSizes";

function useBox(ref: RefObject<HTMLElement | null>) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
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

export function GlassMap({ tasks, goal, files, hidden = false, onTask, onAnswer, onFiles }: GlassMapProps) {
  const { t } = useTranslation("app");
  const ref = useRef<HTMLElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const { width, height } = useBox(ref);
  const reduced = usePrefs().motion === "reduce";
  const [unfolded, setUnfolded] = useState({ done: false, later: false });
  const [hover, setHover] = useState<number | null>(null);
  const { sizes, words } = useSizes();

  const columns = useMemo(() => columnsOf(width || 600), [width]);
  const plan = useMemo(() => planOf(tasks, !!goal, columns.count, unfolded), [tasks, goal, columns, unfolded]);
  const withFiles = files !== undefined;
  const placed = useMemo(
    () => placeOf(plan, columns, width || 600, height, (id) => sizes.get(id)?.h ?? 0, withFiles),
    [plan, columns, width, height, sizes, withFiles],
  );
  const lens = useMemo(() => new Lens(width || 600, placed.height), [width, placed.height]);
  const byId = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const homeOf = useCallback(
    (id: NodeId): NodeId => (typeof id === "number" && byId.get(id)?.state === "done" ? "done" : "later"),
    [byId],
  );

  const { on, quick, show } = useGlass(ref, holder, hidden, reduced);
  const inPlan = plan.rows.flatMap((row) => row.ids);
  const known = width > 0 && inPlan.every((id) => id === "done" || id === "later" || sizes.has(id));
  const shown = useShown(placed.spots, `${width} ${sizes.size > 0}`, reduced || (on && !quick), homeOf);
  const lines = useMemo(
    () => (inPlan.every((id) => shown.has(id)) ? linesOf(plan, shown, width) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- inPlan is plan
    [plan, shown, width],
  );

  useEffect(() => {
    if (!known) return;
    show(sceneOf({ width, height: placed.height, spots: shown, sizes, lines, tasks: byId, goal, hover }));
  }, [show, known, width, placed.height, shown, sizes, lines, byId, goal, hover]);

  const last = shown.get("goal");
  const filesAt = last ? last.y + last.h + FILES.above : placed.files;
  // (in the order they are read; whoever is on the way out comes last)
  const ids = [...inPlan, ...[...shown.keys()].filter((id) => !inPlan.includes(id))];
  const cards = ids.map((id) => byId.get(id as number)).filter((task): task is MapTask => !!task);
  const toggle = (id: "done" | "later") => setUnfolded((old) => ({ ...old, [id]: !old[id] }));
  const fold = (id: "done" | "later", count: number) => {
    const spot = shown.get(id);
    if (!spot || !count) return null;
    const open = unfolded[id];
    const label = t(id === "done" ? "glassmap.done" : "glassmap.later", { count });
    return (
      <button
        type="button"
        className={`gm-fold ${open ? "is-open" : ""}`}
        style={{ top: `${Math.round(spot.y)}px` }}
        aria-expanded={open}
        onClick={() => toggle(id)}
      >
        {(!open || id === "done") && <span>{label}</span>}
        {open && <span>{t("glassmap.fold")}</span>}
        {!open && <Icon name="chevron-down" size={14} />}
      </button>
    );
  };

  return (
    <section ref={ref} className={`gm ${on ? "is-glass" : ""}`} aria-label={t("glassmap.label")}>
      <div className="gm-sheet" style={{ height: `${placed.height}px` }}>
        <div ref={holder} className="gm-glass" aria-hidden />
        <svg className="gm-lines" width={width} height={placed.height} aria-hidden>
          {lines.map((line) => (
            <path key={line.key} d={pathOf(line)} className={line.past ? "is-past" : ""} opacity={line.seen} />
          ))}
        </svg>
        {fold("done", plan.done)}
        {cards.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            spot={shown.get(task.id)}
            lens={lens}
            width={columns.card}
            words={words}
            onTask={onTask}
            onAnswer={onAnswer}
            onHover={setHover}
          />
        ))}
        {fold("later", plan.far)}
        {goal && <GoalCard goal={goal} spot={shown.get("goal")} lens={lens} width={columns.goal} words={words} />}
        {withFiles && known && (
          <button
            type="button"
            className="gm-files"
            style={{ top: `${Math.round(filesAt)}px`, width: `${columns.goal - 24}px` }}
            onClick={onFiles}
          >
            <span>{t("glassmap.files")}</span>
            <span>{t("glassmap.fileCount", { count: files })}</span>
            <Icon name="chevron-right" size={14} />
          </button>
        )}
      </div>
    </section>
  );
}
