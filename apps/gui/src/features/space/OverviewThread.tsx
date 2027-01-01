// One thread among the others: its name, how it stands, the line that matters, and its own map in small.
import { useId, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { headOf } from "../../design/figures";
import { failureTitle } from "../../lib/failed";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { useLastRun } from "../runs/format";
import { figureForName, firstTasks } from "./flat-plan-helpers";
import { type Job, type Link, type Now, personKey, type Zone } from "./model";
import {
  type ActiveHead,
  activeHeadsOf,
  isZoneAllDone,
  mainTargetCard,
  restingNameOf,
  zoneRelations,
  type ZoneState,
  zoneStateOf,
} from "./overview";
import { smallTree } from "./small-tree";
import { SmallMap } from "./SmallMap";
import type { TreeMap } from "./tree-map";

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
  /** The tree of its tasks, if it has any, and how wide it may be here. */
  map: TreeMap | null;
  width: number;
}

export function OverviewThread(props: OverviewThreadProps) {
  const { zone, project, now, quiet, answered, asking, onAsk, map, width } = props;
  const { t } = useTranslation("app");
  const isMain = zone.id === project && zone.goal === null;
  const mainCard = isMain ? mainTargetCard(zone) : null;
  const navigable = !isMain || mainCard !== null;
  const small = useMemo(() => map && smallTree(map, width), [map, width]);
  const seated = small?.seats.map(({ node }) => node.node.job!.who);
  const { heads, more } = activeHeadsOf(zone, seated);
  const state = answered ? null : zoneStateOf(zone);

  const allDone = isZoneAllDone(zone);
  const words = (
    <>
      <span className="flat-ov-title" {...tip(zone.name, { clipped: true })}>
        {zone.name}
      </span>
      {zone.total > 0 && (
        <span className="flat-ov-count">
          {allDone && <Icon name="check" size={12} />}
          {t("flatOverview.count", { done: zone.done, total: zone.total })}
        </span>
      )}
    </>
  );
  const line = useLine(props);
  const standingId = useId();
  const same = {
    "aria-describedby": standingId,
    "data-flat-thread": "",
    "data-thread-id": zone.id,
    "data-full-title": zone.name,
  };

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
      <div className="flat-ov-row">
        <span id={standingId} className="flat-ov-standing">
          {state && (
            <b className={`is-${state}`}>
              <StateWord zone={zone} state={state} />
            </b>
          )}
          {answered ? (
            <span className="flat-ov-line is-good">{t("office.answered", { name: shownName(answered) })}</span>
          ) : (
            line && <span className="flat-ov-line">{line}</span>
          )}
        </span>
        {state === "ask" && (
          <button
            type="button"
            className="row-word flat-ov-ask"
            data-flat-ask=""
            aria-expanded={asking}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              // (the question its line shows, not just the first one)
              onAsk(zone.id, { x: r.left, y: r.bottom }, zone.held?.askId ?? undefined);
            }}
          >
            {t("flatOverview.answer")}
          </button>
        )}
      </div>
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
      {map && small && (
        <SmallMap
          zone={zone}
          map={map}
          small={small}
          head={(job) => <SeatedHead zone={zone} job={job} does={now[personKey(zone.id, job.who)]?.words} />}
        />
      )}
    </div>
  );
}

function StateWord({ zone, state }: { zone: Zone; state: ZoneState }) {
  const { t } = useTranslation("app");
  if (state === "failed") return t("threads.failed");
  if (state === "stopped") return t("threads.stopped");
  const { asks } = firstTasks(zone);
  return state === "ask" && asks > 1 ? t("flatPlan.countAsk", { count: asks }) : t(`flatPlan.status.${state}`);
}

/** The one line that matters most: what holds the thread up, else what is done in it, else who answers for it. */
function useLine({ zone, zones, links, now, quiet }: OverviewThreadProps): string {
  const { t } = useTranslation("app");
  const said = (who: string, text: string) =>
    who && text ? t("threads.line", { who: shownName(who), text }) : text || (who && shownName(who));

  const { held } = zone;
  const says = useHeldWords(zone);
  if (held?.over) return t("flatPlan.heldBrokeOff", { name: shownName(held.who) });
  if (held && ["ask", "bad", "failed"].includes(held.is)) return said(held.who, says) || (zone.goal ?? "");
  if (held?.is === "waits") return t("threads.waitsOn", { threads: held.says });
  // (work is left, and nobody goes on)
  if (zone.standing === "quiet" && !quiet) return t("threads.stoppedLine");
  const { waitsOn, shares } = zoneRelations(zone, links, zones);
  if (waitsOn.length) return t("threads.waitsOn", { threads: waitsOn.join(", ") });
  if (held?.who) return shownName(held.who);
  const worker = zone.people.find((p) => p.one.does === "work");
  if (worker) {
    const task = zone.steps.find((step) => step.id === worker.at)?.title;
    return said(worker.one.name, task || (now[personKey(zone.id, worker.one.name)]?.words ?? ""));
  }
  const last = lastSaid(zone, quiet);
  if (last) return said(last.who === "boss" ? t("threads.you") : last.who, last.text);
  if (shares.length) return t("space.shares", { count: shares[0].count, thread: shares[0].thread });
  const owner = restingNameOf(zone);
  if (owner) return shownName(owner);
  return quiet || isZoneAllDone(zone) ? "" : t("threads.still");
}

/** What was said last, where nobody is at it and work is left: it waits for somebody outside, and this tells for whom. */
const lastSaid = (zone: Zone, quiet: boolean) => (quiet || isZoneAllDone(zone) ? null : zone.last);

/** What holds the thread up, in words; of a turn that broke off its error, where the member's own line does not say it. */
function useHeldWords({ id, held }: Zone): string {
  const unsaid = held?.is === "failed" && !held.over && !held.says;
  const run = useLastRun(id, { name: held?.who ?? "", status: "error" }, unsaid);
  return unsaid && run?.error ? failureTitle(run.engine, run.error).split("\n")[0] : (held?.says ?? "");
}

function SeatedHead({ zone, job, does }: { zone: Zone; job: Job; does?: string }) {
  const { who, state, member, title, id } = job;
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
