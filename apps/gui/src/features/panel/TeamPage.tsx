// The new look's side panel in Headquarters (#card-1197, design/explore/final): the members with what each of them
// does anywhere in the project, those who need the boss first, the free ones at the end. A click on a row opens the
// thread it is about, on a free one the member's page.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { type Group, type Member } from "../../lib/api";
import { goTo } from "../../lib/focus";
import { nameAndTitle, runError, shownName } from "../../lib/format";
import { LONG } from "../../lib/span";
import { actions, EMPTY, type Teammate, useStore, useTeam } from "../../lib/store";
import { threadsOf, threadTitle } from "../../lib/threads";
import { Since } from "../../ui/Since";
import { tip } from "../../ui/tooltip";
import { Recruit } from "../members/Recruit";
import { currentAction, useLastRun, useLiveRun, waitingText } from "../runs/format";
import { ActionLine } from "../runs/RunParts";
import { MemberMenu } from "./MemberMenu";
import { Fold, Part, Row, Sep } from "./parts";
import { OpenSteps } from "./Steps";
import { type Seat, type Team, teamOf } from "./team";

/** The parts in their order, by the words the list of threads has for them. */
const PARTS = [
  ["ask", "asks"],
  ["stuck", "failed"],
  ["work", "working"],
  ["wait", "waits"],
] as const;
type Kind = (typeof PARTS)[number][0];

export function TeamPage({ group: g }: { group: Group }) {
  const { t } = useTranslation("panel");
  const project = g.id;
  const connected = useStore((s) => s.connected);
  const members = useTeam(project);
  const forms = useForms(members);
  const [adding, setAdding] = useState(false);
  const threads = useStore((s) =>
    [
      project,
      ...threadsOf(s.groups, project)
        .filter((x) => x.id !== project && !x.closed_at && !x.draft)
        .map((x) => x.id),
    ].join(),
  );
  // the threads not opened yet are read together; after that the events keep them up to date
  const [read, setRead] = useState(false);
  useEffect(() => {
    if (connected !== false) void actions.loadOffice(project).finally(() => setRead(true));
  }, [project, threads, connected]);
  // nobody is said to be free before it is known what they do elsewhere
  const known = useStore((s) => read || threads.split(",").every((id) => s.members[Number(id)]?.length));
  // (the same text while members only go from step to step: each row reads its own)
  const key = useStore((s) => JSON.stringify(teamOf(threads.split(",").map(Number), s.members)));
  const team = useMemo(() => JSON.parse(key) as Team, [key]);
  // (cards from before a thread was the task)
  const cards = useStore((s) => s.cards[project] ?? EMPTY);
  const open = cards.filter((c) => c.status !== "done").length;

  return (
    <>
      <div className="rp-top">
        <b>{t("team.members")}</b>
        <span className="rp-count">{members.length || ""}</span>
      </div>
      {PARTS.map(
        ([kind, word]) =>
          team[kind].length > 0 && (
            <Part key={kind} name={kind} label={t(`thread.state.${word}`)} count={team[kind].length}>
              {team[kind].map((s) => (
                <Person key={s.name} project={project} seat={s} kind={kind} form={forms[s.name]} />
              ))}
            </Part>
          ),
      )}
      {known && team.free.length > 0 && (
        <Part name="free" label={t("team.free")} count={team.free.length}>
          <div className="rp-resting">
            {members
              .filter((m) => team.free.includes(m.name))
              .map((m) => (
                <Resting key={m.name} project={project} m={m} form={forms[m.name]} />
              ))}
          </div>
        </Part>
      )}
      <button type="button" className="rp-foldline rp-add" onClick={() => setAdding(true)}>
        <Icon name="plus" size={16} />
        <span className="rp-foldlabel">{t("team.add")}</span>
      </button>
      {open > 0 && (
        <Part name="cards">
          <Fold id={`${project}/cards`} label={t("team.tasks", { count: open })}>
            <OpenSteps groupId={project} cards={cards} forms={forms} />
          </Fold>
        </Part>
      )}
      {adding && <Recruit groupId={project} onClose={() => setAdding(false)} />}
    </>
  );
}

function Person({ project, seat, kind, form }: { project: number; seat: Seat; kind: Kind; form?: string }) {
  const m = useStore((s) => s.members[seat.thread]?.find((x) => x.name === seat.name));
  return m ? <PersonRow project={project} m={m} kind={kind} more={seat.more} form={form} /> : null;
}

function PersonRow({
  project,
  m,
  kind,
  more,
  form,
}: {
  project: number;
  m: Member;
  kind: Kind;
  more: number;
  form?: string;
}) {
  const { t } = useTranslation(["panel", "members"]);
  const thread = m.group_id;
  const title = useStore((s) => {
    const g = s.groups.find((x) => x.id === thread);
    return g && threadTitle(g);
  });
  const ask = useStore((s) => (kind === "ask" ? s.asks[thread]?.filter((a) => a.sender === m.name).pop() : undefined));
  const { run } = useLiveRun(thread, m, false);
  const w = m.waiting;
  const last = useLastRun(thread, m, kind === "stuck");
  const said =
    kind === "work" ? (
      <ActionLine action={currentAction(m)} live />
    ) : kind === "ask" ? (
      w?.what || ask?.text || t("members:row.asks")
    ) : kind === "wait" ? (
      waitingText(w!, true)
    ) : last?.error ? (
      runError(last.error)
    ) : (
      t("members:list.error")
    );
  // (an older daemon says only when the turn began)
  const since = kind === "work" ? (m.action?.since ?? run?.started_at) : kind === "stuck" ? undefined : w?.since;
  return (
    <MemberMenu chat={project} m={m}>
      <Row
        mark={<Avatar form={form} seed={`${project}:${m.name}`} size="md" />}
        title={
          <>
            {shownName(m.name)}
            {m.title && <i>{m.title}</i>}
          </>
        }
        className={`rp-person ${kind === "ask" ? "is-ask" : kind === "stuck" ? "is-stuck" : ""}`}
        sub={<span className="rp-doing">{said}</span>}
        end={
          (more > 0 || since) && (
            <>
              {more > 0 && t("team.more", { count: more })}
              {more > 0 && since && <Sep />}
              {since && (
                <Since
                  at={since}
                  from={60}
                  long={kind === "work" ? LONG.step : kind === "ask" ? LONG.asks : LONG.waits}
                />
              )}
            </>
          )
        }
        hint={title}
        opens={thread === project ? undefined : thread}
        onClick={() => {
          if (ask) void goTo(thread, ask.id);
          else if (thread !== project) void actions.open(thread);
          else if (kind === "ask" && w?.card != null) actions.openCard(w.card);
          else actions.setView("member", m.name);
        }}
      />
    </MemberMenu>
  );
}

function Resting({ project, m, form }: { project: number; m: Teammate; form?: string }) {
  const { t } = useTranslation("members");
  return (
    <MemberMenu chat={project} m={m}>
      <button
        type="button"
        className="rp-rest-one"
        {...tip([nameAndTitle(m), m.status === "stopped" ? t("list.stopped") : ""].filter(Boolean).join(" · "))}
        onClick={() => actions.setView("member", m.name)}
      >
        <Avatar form={form} seed={`${project}:${m.name}`} size="sm" />
        <span>{shownName(m.name)}</span>
      </button>
    </MemberMenu>
  );
}
