// The office of a project: every thread somebody is at as a room, those with a question for the boss first. It takes
// the place of the conversation and the side panel; a click on a room opens its thread.
import { type CSSProperties, memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { ThreadHeading } from "../../app/Threads";
import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import i18n from "../../i18n";
import { type Group } from "../../lib/api";
import { plain } from "../../lib/format";
import { prepares } from "../../lib/prepare";
import { actions, getState, useStore, useTeam } from "../../lib/store";
import { threadsOf, threadTitle } from "../../lib/threads";
import { tip } from "../../ui/tooltip";
import { useNow } from "../chat/runs";
import { brief, currentAction, waitingText } from "../runs/format";
import { across, type Office, officeOf, type OfficeRoom } from "./office";
import { Room, type Seated } from "./Room";
import { TurnBack } from "./TurnBack";

export function OfficePage({ project }: { project: number }) {
  const { t } = useTranslation("app");
  const main = useStore((s) => s.groups.find((g) => g.id === project));
  const connected = useStore((s) => s.connected);
  const threads = useStore((s) =>
    threadsOf(s.groups, project)
      .filter((g) => !g.closed_at && !g.draft)
      .map((g) => g.id)
      .join(),
  );
  // the threads not opened yet are read together; after that the events keep them up to date
  const [read, setRead] = useState(false);
  useEffect(() => {
    if (connected !== false) void actions.loadOffice(project).finally(() => setRead(true));
  }, [project, threads, connected]);
  const now = useNow(true, 60_000);
  // (the same text while members only go from step to step: those draw nothing here)
  const key = useStore((s) => {
    const open = [project, ...threads.split(",").filter(Boolean).map(Number)];
    return JSON.stringify(
      officeOf(
        s.groups.filter((g) => open.includes(g.id)),
        s.members,
        now,
      ),
    );
  });
  const office = useMemo(() => JSON.parse(key) as Office, [key]);
  // no room moves under the pointer: the order holds while it is over them, until one comes or goes
  const [over, setOver] = useState(false);
  const [held, setHeld] = useState(office.rooms);
  const same = held.length === office.rooms.length && held.every((h) => office.rooms.some((r) => r.id === h.id));
  if (!(over && same) && held !== office.rooms) setHeld(office.rooms);
  const team = useTeam(project);
  const forms = useForms(team);
  if (!main) return null;
  const { free, working, stuck } = office;
  const rooms = over && same ? held.map((h) => office.rooms.find((r) => r.id === h.id)!) : office.rooms;
  return (
    <>
      <header className="group-head office-head" data-tauri-drag-region="deep">
        <ThreadHeading group={main} page={t("office.title")} />
        <span className="office-sum">
          {t("office.working", { count: working })}
          {stuck > 0 && <em>{t("office.stuck", { count: stuck })}</em>}
        </span>
        <TurnBack />
      </header>
      <section className="office-page" aria-label={t("office.title")}>
        <div
          className="office-rooms"
          style={{ "--across": across(rooms.length) } as CSSProperties}
          onPointerEnter={() => setOver(true)}
          onPointerLeave={() => setOver(false)}
        >
          {rooms.map((r) => (
            <Tile key={r.id} room={r} people={JSON.stringify(r.people)} forms={forms} />
          ))}
        </div>
        {read && !rooms.length && <p className="office-quiet">{t("office.quiet")}</p>}
        {read && free.length > 0 && (
          <button type="button" className="office-free" onClick={() => void actions.open(project)}>
            <span className="clip fill">
              <b>{threadTitle(main)}</b>
              <small>{t("office.free", { count: free.length })}</small>
            </span>
            <span className="office-faces">
              {free.map((n) => (
                <span key={n} {...tip(n)}>
                  <Avatar form={forms[n]} size="md" />
                </span>
              ))}
            </span>
          </button>
        )}
      </section>
    </>
  );
}

/** What a member does in a thread now, for the hint over its figure. */
function stepOf(thread: number, name: string) {
  const m = getState().members[thread]?.find((x) => x.name === name);
  if (!m) return name;
  const step = m.status === "working" ? currentAction(m) : null;
  const now = step
    ? `${i18n.t(`chat:run.action.${step.kind}`)} ${brief(step)}`
    : m.waiting
      ? waitingText(m.waiting)
      : "";
  return [name, now].filter(Boolean).join(" · ");
}

const Tile = memo(function Tile({
  room,
  people,
  forms,
}: {
  room: OfficeRoom;
  /** Its people as text: the drawing stays as it is while they do the same. */
  people: string;
  forms: Record<string, string>;
}) {
  const { t } = useTranslation("app");
  const g = useStore((s) => s.groups.find((x) => x.id === room.id)) as Group | undefined;
  const seated = useMemo(
    () => (JSON.parse(people) as OfficeRoom["people"]).map((p): Seated => ({ ...p, figure: forms[p.name] })),
    [people, forms],
  );
  const known = useStore((s) => !!s.members[room.id]?.length);
  const hint = useMemo(() => (name: string) => stepOf(room.id, name), [room.id]);
  if (!g) return null;
  const stuck = seated.filter((p) => p.doing === "stuck").length;
  const working = seated.filter((p) => p.doing === "work").length;
  const last = g.last_line;
  return (
    <button
      type="button"
      className={`office-tile${room.asks ? " asks" : ""}`}
      data-group={g.id}
      {...prepares(() => g.id)}
      onClick={() => void actions.open(g.id)}
    >
      <span className="office-cap">
        <span className="clip fill">
          <b className="clip">{threadTitle(g)}</b>
          <small className="clip">
            {last &&
              t("threads.line", { who: last.who === "boss" ? t("threads.you") : last.who, text: plain(last.text) })}
          </small>
        </span>
        {stuck > 0 && <em>{t("office.stuck", { count: stuck })}</em>}
        {room.asks ? (
          <span className="pill need">
            <Icon name="beacon" size={12} />
            {t("rail.decide")}
          </span>
        ) : (
          working > 0 && (
            <span className="office-count" {...tip(t("office.working", { count: working }))}>
              {working}
            </span>
          )
        )}
      </span>
      <Room id={room.id} people={seated} known={known} hint={hint} />
    </button>
  );
});
