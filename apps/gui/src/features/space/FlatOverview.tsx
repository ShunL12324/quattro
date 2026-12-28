// The flat 2D project overview inside the Members panel: active threads with small 3D heads, quiet waiting/resting
// threads, inter-thread links, live actions, and direct answering.
import "./flat-overview.css";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { headOf } from "../../design/figures";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { type Link, type Model, type Now, personKey, type Zone } from "./model";
import {
  type ActiveHead,
  activeHeadsOf,
  isZoneAllDone,
  mainTargetCard,
  overviewLinkPairs,
  restingNameOf,
  splitOverviewZones,
  zoneGlyph,
  zoneRelations,
} from "./overview";

export interface FlatOverviewProps {
  model: Model;
  project: number;
  known: boolean;
  now: Record<string, Now>;
  answered: { id: number; name: string } | null;
  asking: { thread: number } | null;
  onAsk: (thread: number, at: { x: number; y: number }) => void;
}

interface LinkGeometry {
  width: number;
  height: number;
  paths: { key: string; kind: "waits" | "shares"; d: string; arrow?: string }[];
}

export function FlatOverview({ model, project, known, now, answered, asking, onAsk }: FlatOverviewProps) {
  const { t } = useTranslation("app");
  const listRef = useRef<HTMLDivElement>(null);
  const { active, resting } = useMemo(() => splitOverviewZones(model.zones), [model.zones]);
  const pairs = useMemo(() => overviewLinkPairs(model.links), [model.links]);
  const [geom, setGeom] = useState<LinkGeometry>({ width: 0, height: 0, paths: [] });

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const rect = list.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(list.scrollHeight);
      if (!width || !height || !pairs.length) {
        setGeom((prev) => (prev.paths.length ? { width, height, paths: [] } : prev));
        return;
      }
      const centers = new Map<number, number>();
      for (const el of list.querySelectorAll<HTMLElement>("[data-ov-row]")) {
        const id = Number(el.dataset.ovRow);
        const r = el.getBoundingClientRect();
        centers.set(id, r.top - rect.top + r.height / 2);
      }
      const wide = width >= 440;
      const xEnd = wide ? 22 : 13;
      const xCurve = wide ? 9 : 4;
      const paths: LinkGeometry["paths"] = [];
      for (const p of pairs) {
        const yFrom = centers.get(p.from);
        const yTo = centers.get(p.to);
        if (yFrom === undefined || yTo === undefined) continue;
        const d = `M${xEnd} ${yFrom} C${xCurve} ${yFrom}, ${xCurve} ${yTo}, ${xEnd} ${yTo}`;
        const arrow =
          p.kind === "waits"
            ? `M${xEnd - 3.5} ${yTo - 2.8} L${xEnd + 0.5} ${yTo} L${xEnd - 3.5} ${yTo + 2.8}`
            : undefined;
        paths.push({ key: `${p.kind}:${p.from}-${p.to}`, kind: p.kind, d, arrow });
      }
      setGeom({ width, height, paths });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(list);
    return () => ro.disconnect();
  }, [model, pairs, project]);

  if (!model.zones.length) {
    return (
      <div className="flat-overview" data-flat-view="overview">
        {known && <p className="flat-ov-empty">{t("office.allFree")}</p>}
      </div>
    );
  }

  return (
    <div className="flat-overview" data-flat-view="overview">
      <div className="flat-ov-body">
        <div ref={listRef} className="flat-ov-list">
          {geom.paths.length > 0 && (
            <svg
              className="flat-ov-links"
              data-layout-ignore=""
              aria-hidden="true"
              viewBox={`0 0 ${geom.width} ${geom.height}`}
            >
              {geom.paths.map((p) => (
                <g key={p.key}>
                  <path className={p.kind === "waits" ? "flat-ov-link-waits" : "flat-ov-link-shares"} d={p.d} />
                  {p.arrow && <path className="flat-ov-link-arrow" d={p.arrow} />}
                </g>
              ))}
            </svg>
          )}
          {active.map((zone) => (
            <OverviewRow
              key={zone.id}
              zone={zone}
              project={project}
              zones={model.zones}
              links={model.links}
              now={now}
              quiet={false}
              answered={answered?.id === zone.id ? answered.name : undefined}
              asking={asking?.thread === zone.id}
              onAsk={onAsk}
            />
          ))}
          {resting.length > 0 && (
            <>
              <div className="flat-ov-section">{t("flatOverview.resting")}</div>
              {resting.map((zone) => (
                <OverviewRow
                  key={zone.id}
                  zone={zone}
                  project={project}
                  zones={model.zones}
                  links={model.links}
                  now={now}
                  quiet
                  answered={answered?.id === zone.id ? answered.name : undefined}
                  asking={asking?.thread === zone.id}
                  onAsk={onAsk}
                />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface RowProps {
  zone: Zone;
  project: number;
  zones: Zone[];
  links: Link[];
  now: Record<string, Now>;
  quiet: boolean;
  answered?: string;
  asking: boolean;
  onAsk: (thread: number, at: { x: number; y: number }) => void;
}

function OverviewRow({ zone, project, zones, links, now, quiet, answered, asking, onAsk }: RowProps) {
  const { t } = useTranslation("app");
  const isMain = zone.id === project && zone.goal === null;
  const mainCard = isMain ? mainTargetCard(zone) : null;
  const navigable = !isMain || mainCard !== null;
  const { heads, more } = activeHeadsOf(zone);
  const allDone = isZoneAllDone(zone);
  const isAsk = !answered && zone.held?.is === "ask";
  const isBad = !answered && !isAsk && (zone.held?.is === "failed" || zone.held?.is === "bad");
  const countText = zone.total > 0 ? t("flatOverview.count", { done: zone.done, total: zone.total }) : "";

  const rowClass = [
    "flat-ov-row",
    navigable && "is-navigable",
    isAsk && "is-urgent",
    isBad && "is-bad",
    quiet && "is-quiet",
  ]
    .filter(Boolean)
    .join(" ");

  const openTarget = () => {
    if (!isMain) return void actions.open(zone.id);
    if (mainCard !== null) actions.openCard(mainCard);
  };

  const mainContent = (
    <>
      <span className="flat-ov-line1">
        <span className="flat-ov-title" {...tip(zone.name)}>
          {zone.name}
        </span>
        <span className="flat-ov-right">
          {countText && (
            <span className={allDone ? "flat-ov-count is-done" : "flat-ov-count"}>
              {allDone && <Icon name="check" size={12} />}
              {allDone ? t("flatOverview.doneCount", { done: zone.done, total: zone.total }) : countText}
            </span>
          )}
          {navigable && (
            <span className="flat-ov-chev" aria-hidden="true">
              <Icon name="next" size={12} />
            </span>
          )}
        </span>
      </span>
      <span className="flat-ov-line2">
        <SummaryLine zone={zone} zones={zones} links={links} now={now} answered={answered} />
      </span>
    </>
  );

  return (
    <div className={rowClass} data-ov-row={zone.id}>
      <div className="flat-ov-lead">
        {heads.length > 0 ? (
          <div className="flat-ov-heads faces">
            {heads.map((h) => (
              <HeadButton
                key={h.one.name}
                head={h}
                thread={zone.id}
                action={now[personKey(zone.id, h.one.name)]?.words}
              />
            ))}
            {more > 0 && <span className="flat-ov-head-more">+{more}</span>}
          </div>
        ) : (
          <QuietGlyph kind={zoneGlyph(zone)} />
        )}
      </div>
      {navigable ? (
        <button
          type="button"
          className="flat-ov-main"
          data-flat-thread=""
          data-thread-id={zone.id}
          data-full-title={zone.name}
          onClick={openTarget}
        >
          {mainContent}
        </button>
      ) : (
        <div
          className="flat-ov-main is-static"
          data-flat-thread=""
          data-thread-id={zone.id}
          data-full-title={zone.name}
        >
          {mainContent}
        </div>
      )}
      {isAsk && (
        <button
          type="button"
          className="flat-ov-ask"
          data-flat-ask=""
          aria-expanded={asking}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onAsk(zone.id, { x: r.left, y: r.bottom });
          }}
        >
          {t("flatOverview.answer")}
        </button>
      )}
    </div>
  );
}

function HeadButton({ head, thread, action }: { head: ActiveHead; thread: number; action?: string }) {
  const { t } = useTranslation("app");
  const src = headOf(head.one.figure);
  const name = shownName(head.one.name);
  const label = action ? `${name} · ${action}` : name;
  return (
    <button
      type="button"
      className="flat-ov-head"
      aria-label={t("flatOverview.openMember", { name })}
      {...tip(label)}
      onClick={() => actions.openMember(head.one.name, thread)}
    >
      <span className="flat-ov-head-crop">
        {src ? <img src={src} alt="" draggable={false} /> : <Avatar form={head.one.figure} size="sm" />}
      </span>
      <span className={`flat-ov-mark is-${head.mark}`} aria-hidden="true">
        {head.mark === "ask" ? "?" : head.mark === "bad" ? "!" : ""}
      </span>
    </button>
  );
}

function QuietGlyph({ kind }: { kind: "done" | "wait" | "rest" }) {
  return (
    <span className={`flat-ov-glyph is-${kind}`} aria-hidden="true">
      {kind === "done" ? <Icon name="check" size={12} /> : kind === "wait" ? "○" : "z"}
    </span>
  );
}

function SummaryLine({
  zone,
  zones,
  links,
  now,
  answered,
}: {
  zone: Zone;
  zones: Zone[];
  links: Link[];
  now: Record<string, Now>;
  answered?: string;
}) {
  const { t } = useTranslation("app");
  if (answered) {
    return <span className="flat-ov-k-good">{t("office.answered", { name: shownName(answered) })}</span>;
  }
  const { waitsOn, shares } = zoneRelations(zone, links, zones);
  const extra = shares.length ? ` · ${t("space.shares", { count: shares[0].count, thread: shares[0].thread })}` : "";

  if (zone.held) return <HeldSummary zone={zone} extra={extra} />;
  return <ActiveOrIdleSummary zone={zone} now={now} waitsOn={waitsOn} extra={extra} />;
}

function HeldSummary({ zone, extra }: { zone: Zone; extra: string }) {
  const { t } = useTranslation("app");
  const held = zone.held!;
  if (held.is === "ask") return <AskSummary zone={zone} extra={extra} />;
  if (held.is === "failed" || held.is === "bad") {
    const prefix = held.is === "failed" ? t("flatOverview.failedPrefix") : t("flatOverview.blockedPrefix");
    return (
      <>
        <span className="flat-ov-k-bad">{prefix}</span>
        {held.says || (held.who ? shownName(held.who) : "")}
        {extra}
      </>
    );
  }
  if (held.is === "waits") {
    const owner = restingNameOf(zone);
    return (
      <>
        {t("threads.waitsOn", { threads: held.says })}
        {owner ? ` · ${shownName(owner)}` : ""}
        {extra}
      </>
    );
  }
  if (held.is === "stopped") {
    const owner = held.who || restingNameOf(zone);
    return (
      <span className="flat-ov-k-dim">
        {owner ? `${t("threads.stopped")} · ${shownName(owner)}` : t("threads.stopped")}
        {extra}
      </span>
    );
  }
  const who = held.who ? ` · ${shownName(held.who)}` : "";
  return (
    <>
      {t("space.handed")}
      {who}
      {extra}
    </>
  );
}

function AskSummary({ zone, extra }: { zone: Zone; extra: string }) {
  const { t } = useTranslation("app");
  const held = zone.held!;
  const blocked = zone.steps.filter((s) => s.state === "bad").length;
  const worker = zone.people.find((p) => p.one.does === "work");
  const tail = blocked
    ? ` · ${t("flatOverview.blockedCount", { count: blocked })}`
    : worker
      ? ` · ${t("flatOverview.workingOne", { name: shownName(worker.one.name) })}`
      : "";
  const body = held.says || (held.who ? shownName(held.who) : (zone.goal ?? ""));
  return (
    <span className="flat-ov-split">
      <span className="flat-ov-ask-body">
        <span className="flat-ov-k-warn">{t("flatOverview.asksPrefix")}</span>
        {body}
        {blocked === 0 && tail}
        {extra}
      </span>
      {blocked > 0 && <span className="flat-ov-k-bad">{tail}</span>}
    </span>
  );
}

function ActiveOrIdleSummary({
  zone,
  now,
  waitsOn,
  extra,
}: {
  zone: Zone;
  now: Record<string, Now>;
  waitsOn: string[];
  extra: string;
}) {
  const { t } = useTranslation("app");
  const worker = zone.people.find((p) => p.one.does === "work");
  if (worker) {
    const live = now[personKey(zone.id, worker.one.name)]?.words;
    const step = worker.at !== null ? zone.steps.find((s) => s.id === worker.at)?.title : "";
    const detail = live || step || zone.goal || "";
    const name = shownName(worker.one.name);
    return (
      <>
        {detail ? `${name} · ${detail}` : t("flatOverview.workingOne", { name })}
        {extra}
      </>
    );
  }
  const owner = restingNameOf(zone);
  if (isZoneAllDone(zone)) {
    const text = owner ? t("flatOverview.restingDoneOwner", { name: shownName(owner) }) : t("flatOverview.restingDone");
    return (
      <span className="flat-ov-k-dim">
        {text}
        {extra}
      </span>
    );
  }
  const waitText = waitsOn.length ? t("threads.waitsOn", { threads: waitsOn.join(", ") }) : "";
  const restText = waitText
    ? owner
      ? `${waitText} · ${shownName(owner)}`
      : waitText
    : owner
      ? t("flatOverview.restingOwner", { name: shownName(owner) })
      : zone.goal || t("threads.still");
  return (
    <span className="flat-ov-k-dim">
      {restText}
      {extra}
    </span>
  );
}
