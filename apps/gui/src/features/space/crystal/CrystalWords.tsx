// The words over the crystal picture, and what can be clicked: the tasks with their people, the platforms, the goal.
import { useTranslation } from "react-i18next";

import { Avatar } from "../../../design";
import { goToFailure } from "../../../lib/failed";
import { goTo } from "../../../lib/focus";
import { shownName } from "../../../lib/format";
import { rough } from "../../../lib/span";
import { actions } from "../../../lib/store";
import { tip } from "../../../ui/tooltip";
import { useNow } from "../../chat/runs";
import type { Job, Zone } from "../../work/model";
import { checkpointCount, figureForName, type JobKind, jobKind, statusKey, stepHeading } from "../flat-plan-helpers";
import { isAnswerable } from "../tree-map";
import type { Box, CrystalLayout, Hidden, TaskPlace, TierPlace } from "./layout";
import { openJob } from "./open-job";

const placeOf = ({ x, y, width, height }: Box) => ({ left: x, top: y, width, height });

function Face({ zone, project, who, job }: { zone: Zone; project: number; who: string; job?: number }) {
  const { t } = useTranslation("app");
  return (
    <button
      type="button"
      className="cm-face"
      aria-label={t("flatPlan.viewMember", { name: shownName(who) })}
      {...tip(shownName(who))}
      onClick={() => actions.openMember(who, zone.id)}
    >
      <Avatar form={figureForName(zone, who, job)} seed={`${project}:${who}`} size="sm" />
    </button>
  );
}

/** What stands below the name of a task that is at work, waits or failed. What matters least goes first when the room
 *  is short: it is at the end. */
function Second({ zone, job, kind }: { zone: Zone; job: Job; kind: JobKind }) {
  const { t } = useTranslation("app");
  const count = checkpointCount(job);
  const since = zone.people.find((p) => p.at === job.id && p.one.name === job.who && p.one.does === "work")?.one.since;
  const started = Date.parse(since ?? "");
  const now = useNow(!Number.isNaN(started), 60_000);
  const status = t(`flatPlan.status.${statusKey(job, kind)}`);
  const steps = count && (
    <span className="cm-steps" aria-label={t("flatPlan.crystal.steps", count)} role="img">
      {count.done}/{count.total}
    </span>
  );
  const failed = job.member === "broke";
  if (failed || isAnswerable(job))
    return (
      <span className="cm-second">
        <button
          type="button"
          className="cm-go"
          {...tip(job.says || undefined)}
          onClick={() => void (failed ? goToFailure(zone.id, job.who) : goTo(zone.id, job.askId ?? null))}
        >
          {failed ? t("flatPlan.crystal.seeWhy") : status}
        </button>
        {steps}
      </span>
    );
  const working = kind === "run" && !job.idle;
  const more = working || kind === "handed" ? "" : kind === "run" ? shownName(job.who) : job.says;
  return (
    <span className="cm-second" {...tip(job.says || undefined)}>
      <span className="cm-say">{working ? shownName(job.who) : status}</span>
      {steps}
      {working && !Number.isNaN(started) && <span>{rough(Math.max(0, (now - started) / 1000))}</span>}
      {Boolean(more) && <span className="cm-also">{more}</span>}
    </span>
  );
}

interface TaskWordsProps {
  zone: Zone;
  project: number;
  place: TaskPlace;
  job: Job;
  byId: ReadonlyMap<number, Job>;
  /** Another task is pointed at, and this one has nothing to do with it. */
  faint: boolean;
  onHover: (id: number | null) => void;
}

function TaskWords({ zone, project, place, job, byId, faint, onHover }: TaskWordsProps) {
  const { t } = useTranslation("app");
  const kind = jobKind(job, byId);
  const title = stepHeading(job, t("flatPlan.offCardAsk"));
  const count = checkpointCount(job);
  const open = () => openJob(zone, job);
  return (
    <div
      className={`cm-task is-${place.state}${place.big ? " is-big" : ""}${place.tall ? " is-tall" : ""}${faint ? " is-faint" : ""}`}
      data-row-key={`task:${job.id}`}
      data-flat-task=""
      data-card-id={job.id > 0 ? job.id : undefined}
      data-job-state={kind}
      data-full-title={title}
      // (only a pointer that moves points: the map can come to lie under one that rests)
      onPointerMove={(e) => (e.movementX || e.movementY) && onHover(job.id)}
      onPointerLeave={() => onHover(null)}
    >
      {/* (the keyboard has the name) */}
      <button
        type="button"
        className="cm-blocks"
        tabIndex={-1}
        aria-hidden="true"
        style={placeOf(place.blocks)}
        {...tip(title)}
        onClick={open}
      />
      <div className="cm-label" style={placeOf(place.label)}>
        {place.big && Boolean(job.who) && <Face zone={zone} project={project} who={job.who} job={job.id} />}
        <span className="cm-words">
          <button
            type="button"
            className="cm-name"
            aria-label={[
              title,
              t(`flatPlan.status.${statusKey(job, kind)}`),
              count && t("flatPlan.crystal.steps", count),
            ]
              .filter(Boolean)
              .join(", ")}
            {...tip(title, { clipped: true })}
            onClick={open}
          >
            {title}
          </button>
          {place.big && <Second zone={zone} job={job} kind={kind} />}
        </span>
      </div>
    </div>
  );
}

interface MoreProps {
  done: number;
  todo: number;
  hidden: Hidden;
  /** Opens the list at this task. */
  onOpen: (id: number) => void;
}

/** How many tasks are not drawn; each count leads to its tasks in the list. */
function More({ done, todo, hidden, onOpen }: MoreProps) {
  const { t } = useTranslation("app");
  if (!done && !todo) return null;
  return (
    <span className="cm-more">
      {hidden.done !== undefined && (
        <button type="button" onClick={() => onOpen(hidden.done!)}>
          {t("flatPlan.crystal.moreDone", { count: done })}
        </button>
      )}
      {done > 0 && todo > 0 && " · "}
      {hidden.todo !== undefined && (
        <button type="button" onClick={() => onOpen(hidden.todo!)}>
          {t(hidden.live ? "flatPlan.crystal.moreOpen" : "flatPlan.crystal.moreTodo", { count: todo })}
        </button>
      )}
    </span>
  );
}

function TierWords({ tier, onOpen }: { tier: TierPlace; onOpen: MoreProps["onOpen"] }) {
  return (
    <div className="cm-tier" style={placeOf(tier.label)}>
      {Boolean(tier.name) && (
        <span className="cm-tier-name" {...tip(tier.name, { clipped: true })}>
          <b>{tier.name}</b>
          <span>
            {tier.done}/{tier.total}
          </span>
        </span>
      )}
      <More done={tier.hiddenDone} todo={tier.hiddenTodo} hidden={tier.hidden} onOpen={onOpen} />
    </div>
  );
}

/** Rounded, but never whole before it is. */
const percentOf = (done: number, total: number) =>
  done >= total ? 100 : Math.min(99, Math.round((done / total) * 100));

interface Resting {
  name: string;
  asleep: boolean;
}

/** What all of it is for, and how far it is. Once everything is finished, the lead is here. */
function GoalWords({ zone, project, goal, rests, place }: GoalProps & { place: Box }) {
  const { t } = useTranslation("app");
  const { done, total } = zone;
  return (
    <div className="cm-goal" style={placeOf(place)} data-flat-goal="">
      {total > 0 && <span className="cm-percent">{percentOf(done, total)}%</span>}
      <h2 className="cm-goal-name" {...tip(goal, { clipped: true })}>
        {goal}
      </h2>
      {total > 0 && (
        <span className="cm-goal-sum" data-flat-sum="">
          {done < total ? t("flatPlan.crystal.tasksDone", { done, count: total }) : t("flatPlan.allDone")}
        </span>
      )}
      {rests && (
        <span className="cm-rest" data-flat-rest="">
          <Face zone={zone} project={project} who={rests.name} />
          <span className="cm-say">
            {rests.asleep ? t("flatPlan.restingOwner", { name: shownName(rests.name) }) : shownName(rests.name)}
          </span>
        </span>
      )}
    </div>
  );
}

interface GoalProps {
  zone: Zone;
  project: number;
  goal: string;
  rests: Resting | null;
}

export interface CrystalWordsProps extends GoalProps {
  layout: CrystalLayout;
  byId: ReadonlyMap<number, Job>;
  /** The tasks on the way to and from the one pointed at; null when none is. */
  trace: ReadonlySet<number> | null;
  onHover: (id: number | null) => void;
}

export function CrystalWords({ layout, byId, trace, onHover, ...goal }: CrystalWordsProps) {
  const { zone, project } = goal;
  const onOpen = (id: number) => openJob(zone, byId.get(id)!);
  const sizes = { width: layout.width, height: layout.height };
  return (
    <div className={`cm-world${layout.narrow ? " is-narrow" : ""}${layout.stacked ? " is-stacked" : ""}`} style={sizes}>
      <GoalWords {...goal} place={layout.goal.label} />
      {layout.tiers.map((tier) => (
        <TierWords key={tier.id} tier={tier} onOpen={onOpen} />
      ))}
      {layout.tasks.map((place) => (
        <TaskWords
          key={place.id}
          {...{ zone, project, place, byId, onHover }}
          job={byId.get(place.id)!}
          faint={trace !== null && !trace.has(place.id)}
        />
      ))}
      {layout.rest && (
        <div className="cm-tier" style={placeOf(layout.rest.label)}>
          <More done={layout.rest.done} todo={layout.rest.todo} hidden={layout.rest.hidden} onOpen={onOpen} />
        </div>
      )}
    </div>
  );
}
