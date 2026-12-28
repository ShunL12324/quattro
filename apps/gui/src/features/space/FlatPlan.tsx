import "./flat-plan.css";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { shownName } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { railMetrics, unlinkedPeople } from "./flat-plan-helpers";
import { flatRoute } from "./flat-route";
import { FlatPlanDetail } from "./FlatPlanDetail";
import { FlatBranchRow, FlatTaskRow } from "./FlatPlanRow";
import { FlatPlanSvg } from "./FlatPlanSvg";
import { type Held, type Now, nowReader, personKey, type Zone } from "./model";

const WIDE_PX = 460;

export interface FlatPlanProps {
  zone: Zone;
  project: number;
  onAsk: (thread: number, at: { x: number; y: number }) => void;
}

function heldNoticeText(held: Held, t: ReturnType<typeof useTranslation<"app">>["t"]): string {
  if (held.is === "waits") return t("flatPlan.heldWaits", { threads: held.says });
  if (held.is === "stopped") return t("flatPlan.heldStopped");
  if (held.is === "failed") return held.says || t("flatPlan.heldFailed");
  return held.says || t("space.blocked");
}

function useRowCenters(listRef: React.RefObject<HTMLDivElement | null>, shapeKey: string) {
  const [measure, setMeasure] = useState<{ centers: number[]; height: number }>({ centers: [], height: 0 });
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const read = () => {
      const box = list.getBoundingClientRect();
      const items = [...list.querySelectorAll<HTMLElement>("[data-row-key]")];
      const centers = items.map((el) => {
        const r = el.getBoundingClientRect();
        return Math.round((r.top - box.top + r.height / 2) * 2) / 2;
      });
      const height = Math.ceil(list.scrollHeight);
      setMeasure((prev) =>
        prev.height === height &&
        prev.centers.length === centers.length &&
        prev.centers.every((v, i) => v === centers[i])
          ? prev
          : { centers, height },
      );
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(list);
    return () => ro.disconnect();
  }, [listRef, shapeKey]);
  return measure;
}

function ThreadNotice({ zone, onAsk }: { zone: Zone; onAsk: (thread: number, at: { x: number; y: number }) => void }) {
  const { t } = useTranslation("app");
  const { held } = zone;
  if (!held || held.at !== null) return null;
  if (held.is === "ask" && zone.steps.some((s) => s.state === "ask")) return null;
  if (held.is === "handed") return null;
  const tone = held.is === "ask" ? "ask" : held.is === "failed" || held.is === "bad" ? "bad" : "wait";
  return (
    <div className={`fp-notice is-${tone}`}>
      <span className="fp-notice-text">{heldNoticeText(held, t)}</span>
      {held.is === "ask" && (
        <button
          type="button"
          className="fp-ask-btn"
          data-flat-ask=""
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onAsk(zone.id, { x: r.left, y: r.bottom });
          }}
        >
          {t("flatPlan.answer")}
        </button>
      )}
    </div>
  );
}

function UnlinkedBar({ zone, project, now }: { zone: Zone; project: number; now: Record<string, Now> }) {
  const { t } = useTranslation("app");
  const people = unlinkedPeople(zone);
  if (!people.length) return null;
  return (
    <div className="fp-unlinked" aria-label={t("flatPlan.unlinked")}>
      {people.map(({ one }) => {
        const label = shownName(one.name);
        const live = now[personKey(zone.id, one.name)]?.words;
        return (
          <button
            key={one.name}
            type="button"
            className="fp-unlinked-btn"
            aria-label={t("flatPlan.viewMember", { name: label })}
            {...tip(live ? `${label} · ${live}` : label)}
            onClick={() => actions.openMember(one.name, zone.id)}
          >
            <Avatar form={one.figure} seed={`${project}:${one.name}`} size="sm" working={one.does === "work"} />
            <span className="fp-unlinked-name">{label}</span>
            {Boolean(live) && <span className="fp-unlinked-now">{live}</span>}
          </button>
        );
      })}
    </div>
  );
}

function useWide(rootRef: React.RefObject<HTMLDivElement | null>) {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const sync = () => {
      if (el.clientWidth > 0) setWide(el.clientWidth >= WIDE_PX);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [rootRef]);
  return wide;
}

function usePlanKeys(
  rootRef: React.RefObject<HTMLDivElement | null>,
  listRef: React.RefObject<HTMLDivElement | null>,
  selectedKey: string | null,
  onClear: () => void,
) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && selectedKey) {
        e.stopPropagation();
        onClear();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const list = listRef.current;
      if (!list || !list.contains(e.target as Node)) return;
      const items = [...list.querySelectorAll<HTMLButtonElement>(".fp-task-btn, .fp-branch")];
      const cur = items.findIndex((b) => b === document.activeElement);
      if (cur < 0) return;
      e.preventDefault();
      const next = Math.max(0, Math.min(items.length - 1, cur + (e.key === "ArrowDown" ? 1 : -1)));
      items[next]?.focus();
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [rootRef, listRef, selectedKey, onClear]);
}

function PlanHeader({ zone, project }: { zone: Zone; project: number }) {
  const { t } = useTranslation("app");
  const titleText = zone.name || zone.goal || "";
  const goalText = zone.goal && zone.goal !== titleText ? zone.goal : null;
  return (
    <header className="fp-head">
      <div className="fp-head-bar">
        <button type="button" className="fp-back" data-flat-back="" onClick={() => void actions.open(project)}>
          <Icon name="back" size={14} />
          <span>{t("space.back")}</span>
        </button>
        <span className="fp-head-title" {...tip(titleText)}>
          {titleText}
        </span>
        {zone.total > 0 && (
          <span className="fp-head-count">{t("flatPlan.progress", { done: zone.done, total: zone.total })}</span>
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
  const listRef = useRef<HTMLDivElement>(null);
  const wide = useWide(rootRef);

  const [zoneWas, setZoneWas] = useState(zone.id);
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  if (zoneWas !== zone.id) {
    setZoneWas(zone.id);
    setOverrides(new Map());
    setSelectedKey(null);
  }

  const clearSelected = useCallback(() => setSelectedKey(null), []);
  usePlanKeys(rootRef, listRef, selectedKey, clearSelected);

  const now = useStore(
    useMemo(
      () => nowReader({ zones: [zone], links: [] }, (kind) => tr(`run.now.${kind}`), t("office.failed")),
      [zone, t, tr],
    ),
  );

  const byId = useMemo(() => new Map(zone.steps.map((s) => [s.id, s])), [zone.steps]);
  const route = useMemo(() => flatRoute(zone.steps, overrides), [zone.steps, overrides]);
  const metrics = useMemo(() => railMetrics(route.lanes, wide), [route.lanes, wide]);

  const shapeKey = `${zone.id}:${wide ? 1 : 0}:${route.rows.map((r) => (r.kind === "branch" ? `${r.key}:${r.folded ? 1 : 0}` : r.key)).join(",")}`;
  const { centers, height } = useRowCenters(listRef, shapeKey);

  const selectedIndex = useMemo(
    () => (selectedKey ? route.rows.findIndex((r) => r.key === selectedKey) : -1),
    [route.rows, selectedKey],
  );
  const selectedJob =
    selectedIndex >= 0 && route.rows[selectedIndex]?.kind === "task" ? route.rows[selectedIndex].job : null;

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
      <UnlinkedBar zone={zone} project={project} now={now} />

      <div className="fp-body">
        {route.rows.length === 0 ? (
          <p className="fp-empty">{t("flatPlan.empty")}</p>
        ) : (
          <div className="fp-canvas">
            <FlatPlanSvg
              rows={route.rows}
              edges={route.edges}
              byId={byId}
              centers={centers}
              height={height}
              nodeX={metrics.nodeX}
              laneGap={metrics.laneGap}
              railWidth={metrics.railWidth}
              selectedIndex={selectedIndex}
            />
            <div ref={listRef} className="fp-rows" role="list" aria-label={t("flatPlan.label")}>
              {route.rows.map((row) =>
                row.kind === "branch" ? (
                  <FlatBranchRow key={row.key} row={row} railWidth={metrics.railWidth} onToggle={onToggleBranch} />
                ) : (
                  <FlatTaskRow
                    key={row.key}
                    rowKey={row.key}
                    job={row.job}
                    zone={zone}
                    project={project}
                    byId={byId}
                    now={row.job.who ? now[personKey(zone.id, row.job.who)] : undefined}
                    railWidth={metrics.railWidth}
                    selected={row.key === selectedKey}
                    onSelect={onSelectTask}
                    onAsk={onAsk}
                  />
                ),
              )}
            </div>
          </div>
        )}
      </div>

      {selectedJob !== null && (
        <FlatPlanDetail
          job={selectedJob}
          zone={zone}
          project={project}
          byId={byId}
          now={selectedJob.who ? now[personKey(zone.id, selectedJob.who)] : undefined}
          onClose={clearSelected}
          onAsk={onAsk}
        />
      )}
    </div>
  );
}
