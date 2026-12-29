// One thread among the others: its name, how it stands, the line that matters, and its own map in small.
import { type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { headOf } from "../../design/figures";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { figureForName, headerCounts } from "./flat-plan-helpers";
import { buildMiniMap, type MiniStop } from "./mini-map";
import { type Link, type Now, personKey, type Zone } from "./model";
import {
  type ActiveHead,
  activeHeadsOf,
  hasMap,
  isZoneAllDone,
  mainTargetCard,
  restingNameOf,
  zoneRelations,
  zoneStateOf,
} from "./overview";
import { SmallMap } from "./SmallMap";

export interface OverviewThreadProps {
  zone: Zone;
  project: number;
  zones: Zone[];
  links: Link[];
  now: Record<string, Now>;
  quiet: boolean;
  /** Whom the boss answered just now. */
  answered?: string;
  asking: boolean;
  onAsk: (thread: number, at: { x: number; y: number }, askId?: number) => void;
  /** How wide the map is inside the thread, and here. */
  fullWidth: number;
  width: number;
}

export function OverviewThread(props: OverviewThreadProps) {
  const { zone, project, now, quiet, answered, asking, onAsk, fullWidth, width } = props;
  const { t } = useTranslation("app");
  const isMain = zone.id === project && zone.goal === null;
  const mainCard = isMain ? mainTargetCard(zone) : null;
  const navigable = !isMain || mainCard !== null;
  const map = useMemo(
    () => (hasMap(zone) ? buildMiniMap(zone.steps, fullWidth, width) : null),
    [zone, fullWidth, width],
  );
  const seated = map?.stops.flatMap((stop) => (stop.seated ? [stop.job!.who] : []));
  const { heads, more } = activeHeadsOf(zone, seated);
  const state = answered ? null : zoneStateOf(zone);

  const words = (
    <>
      <span className="flat-ov-title" {...tip(zone.name, { clipped: true })}>
        {zone.name}
      </span>
      <Standing zone={zone} state={state} />
      {answered ? (
        <span className="flat-ov-line is-good">{t("office.answered", { name: shownName(answered) })}</span>
      ) : (
        <Lines {...props} />
      )}
    </>
  );
  const same = { "data-flat-thread": "", "data-thread-id": zone.id, "data-full-title": zone.name };

  return (
    <div
      className={["flat-ov-thread", navigable && "is-navigable", quiet && "is-quiet"].filter(Boolean).join(" ")}
      data-ov-row={zone.id}
    >
      {navigable ? (
        <button
          type="button"
          className="flat-ov-main"
          {...same}
          onClick={() => {
            if (!isMain) void actions.open(zone.id);
            else if (mainCard !== null) actions.openCard(mainCard);
          }}
        >
          {words}
        </button>
      ) : (
        <div className="flat-ov-main" {...same}>
          {words}
        </div>
      )}
      {state === "ask" && (
        <button
          type="button"
          className="flat-ov-ask"
          data-flat-ask=""
          aria-expanded={asking}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            // (the question its line shows, not just the first one)
            onAsk(zone.id, { x: r.left, y: r.bottom }, zone.held?.askId ?? undefined);
          }}
        >
          {t("flatOverview.answer")}
          <Icon name="next" size={12} />
        </button>
      )}
      {heads.length > 0 && (
        <div className="flat-ov-heads">
          {heads.map(({ one, mark }) => (
            <Head
              key={one.name}
              name={one.name}
              figure={one.figure}
              mark={mark}
              thread={zone.id}
              does={now[personKey(zone.id, one.name)]?.words}
            />
          ))}
          {more > 0 && <span className="flat-ov-head-more">+{more}</span>}
        </div>
      )}
      {map && (
        <SmallMap
          map={map}
          head={(stop) => <SeatedHead zone={zone} stop={stop} does={now[personKey(zone.id, stop.job!.who)]?.words} />}
        />
      )}
    </div>
  );
}

function Standing({ zone, state }: { zone: Zone; state: ReturnType<typeof zoneStateOf> }) {
  const { t } = useTranslation("app");
  // (the header adds these up, so its number is the one the threads show)
  const { asks } = headerCounts(zone);
  const word =
    state === "failed"
      ? t("threads.failed")
      : state === "stopped"
        ? t("threads.stopped")
        : state === "ask" && asks > 1
          ? t("flatPlan.countAsk", { count: asks })
          : state && t(`flatPlan.status.${state}`);
  const allDone = zone.total > 0 && zone.done === zone.total;
  const count = zone.total
    ? t(allDone ? "flatPlan.sumAll" : "flatPlan.sumDone", { done: zone.done, count: zone.total })
    : zone.goal === null || state
      ? ""
      : t("flatPlan.emptyTitle");
  if (!word && !count) return null;
  return (
    <span className="flat-ov-standing">
      {word && <b className={`is-${state}`}>{word}</b>}
      {allDone && (
        <span className="flat-ov-tick" aria-hidden="true">
          <Icon name="check" size={9} />
        </span>
      )}
      {count && <span>{count}</span>}
    </span>
  );
}

/** Who works here, and on what. */
const workerLines = (zone: Zone, now: Record<string, Now>, said: (who: string, text: string) => string) =>
  zone.people
    .filter((p) => p.one.does === "work")
    .map(({ one, at }) => {
      const task = at === null ? "" : (zone.steps.find((s) => s.id === at)?.title ?? "");
      const live = now[personKey(zone.id, one.name)]?.words ?? "";
      // (what somebody does this second changes all the time: it stays one line, so nothing below it moves)
      return (
        <span key={one.name} className={task ? "flat-ov-line" : "flat-ov-line is-live"}>
          {said(one.name, task || live)}
        </span>
      );
    });

/** Of a thread with work left where nobody goes on. */
const stillLines = (zone: Zone, quiet: boolean, text: string) =>
  zone.standing === "quiet" && !quiet
    ? [
        <span key="still" className="flat-ov-line">
          {text}
        </span>,
      ]
    : [];

function Lines({ zone, zones, links, now, quiet }: OverviewThreadProps) {
  const { t } = useTranslation("app");
  const said = (who: string, text: string) =>
    who && text ? t("threads.line", { who: shownName(who), text }) : text || (who && shownName(who));

  const { held } = zone;
  const { waitsOn, shares } = zoneRelations(zone, links, zones);
  const workers = workerLines(zone, now, said);
  const owner = restingNameOf(zone);
  const lines: ReactNode[] = [];

  if (held?.over)
    lines.push(
      <span key="held" className="flat-ov-line">
        {t("flatPlan.heldBrokeOff", { name: shownName(held.who) })}
      </span>,
    );
  else if (held?.is === "ask" || held?.is === "bad" || held?.is === "failed") {
    lines.push(
      <span key="held" className="flat-ov-line is-urgent">
        {said(held.who, held.says) || zone.goal}
      </span>,
    );
    const blocked = held.is === "ask" ? zone.steps.filter((s) => s.state === "bad").length : 0;
    if (blocked)
      lines.push(
        <span key="blocked" className="flat-ov-line is-bad">
          {t("flatPlan.countBad", { count: blocked })}
        </span>,
      );
    else lines.push(...workers.slice(0, 1));
  } else if (held?.is === "waits")
    lines.push(
      <span key="held" className="flat-ov-line">
        {t("threads.waitsOn", { threads: held.says })}
      </span>,
    );
  else {
    lines.push(...stillLines(zone, quiet, t("threads.stoppedLine")));
    if (waitsOn.length)
      lines.push(
        <span key="waits" className="flat-ov-line">
          {t("threads.waitsOn", { threads: waitsOn.join(", ") })}
        </span>,
      );
    if (held?.who)
      lines.push(
        <span key="held" className="flat-ov-line">
          {shownName(held.who)}
        </span>,
      );
    lines.push(...workers.slice(0, 2));
  }
  if (shares.length)
    lines.push(
      <span key="shares" className="flat-ov-line">
        {t("space.shares", { count: shares[0].count, thread: shares[0].thread })}
      </span>,
    );
  // who answers for it, where nobody else is named
  if (owner && !workers.length && !held?.who)
    lines.push(
      <span key="owner" className="flat-ov-line">
        {shownName(owner)}
      </span>,
    );
  if (!lines.length && !quiet && !isZoneAllDone(zone))
    lines.push(
      <span key="rest" className="flat-ov-line">
        {t("threads.still")}
      </span>,
    );
  return lines;
}

function SeatedHead({ zone, stop, does }: { zone: Zone; stop: MiniStop; does?: string }) {
  const { who, state, member, title, id } = stop.job!;
  const mark = member === "broke" || state === "bad" ? "bad" : state === "ask" || state === "question" ? "ask" : "run";
  return <Head name={who} figure={figureForName(zone, who, id)} mark={mark} thread={zone.id} does={does || title} />;
}

interface HeadProps {
  name: string;
  figure: string;
  mark: ActiveHead["mark"];
  thread: number;
  does?: string;
}

function Head({ name: member, figure, mark, thread, does }: HeadProps) {
  const { t } = useTranslation("app");
  const src = headOf(figure);
  const name = shownName(member);
  return (
    <button
      type="button"
      className={`flat-ov-head is-${mark}`}
      aria-label={t("flatOverview.openMember", { name })}
      {...tip(does ? `${name} · ${does}` : name)}
      onClick={() => actions.openMember(member, thread)}
    >
      <span className="flat-ov-head-crop">
        {src ? <img src={src} alt="" draggable={false} /> : <Avatar form={figure} size="sm" />}
      </span>
      {mark !== "run" && (
        <span className="flat-ov-mark" aria-hidden="true" data-layout-ignore="">
          {mark === "ask" ? "?" : "!"}
        </span>
      )}
    </button>
  );
}
